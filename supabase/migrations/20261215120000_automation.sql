-- Automation: the weekly keyword pull and the weekly batch of blog posts, run on Supabase.
--
--   pg_cron (every minute) -> automation_tick() -> queues due schedules in automation_runs, and
--   when a run is waiting calls the `automation` Edge Function through pg_net. The function claims
--   one run, does one step of it in the background and saves its progress; the next minute's tick
--   calls it again for the next step. Edge Functions have a short time limit, so a post is written
--   over several calls.
--
-- Admins change the schedules on the Settings page (Automation). The cron job itself never changes:
-- the tick reads automation_schedules. Both schedules start switched off.

create extension if not exists pg_net;
create extension if not exists pg_cron with schema pg_catalog;
grant usage on schema cron to postgres;
grant all privileges on all tables in schema cron to postgres;

-- ---------------------------------------------------------------------------
-- Schedules
-- ---------------------------------------------------------------------------

/* The next time it is `p_time` on weekday `p_weekday` (0 = Sunday) in Hobart, strictly after `p_after`. */
create function public.automation_next_weekly(p_weekday integer, p_time time, p_after timestamptz)
returns timestamptz
language sql
stable
set search_path = ''
as $$
  select min(slot.at)
  from generate_series(0, 8) as d(n)
  cross join lateral (
    select ((p_after at time zone 'Australia/Hobart')::date + d.n) as day
  ) as local
  cross join lateral (
    select (local.day + p_time) at time zone 'Australia/Hobart' as at
  ) as slot
  where extract(dow from local.day) = p_weekday
    and slot.at > p_after;
$$;

create table public.automation_schedules (
  task text primary key check (task in ('seo_keywords', 'blog_posts')),
  enabled boolean not null default false,
  -- 0 = Sunday ... 6 = Saturday, with run_time in Hobart time.
  weekday smallint not null default 1 check (weekday between 0 and 6),
  run_time time not null default '07:00',
  -- Read with parseBlogOptions / parseKeywordOptions (supabase/functions/_shared/automation/options.ts).
  options jsonb not null default '{}'::jsonb
    check (jsonb_typeof(options) = 'object' and pg_column_size(options) < 4000),
  next_run_at timestamptz,
  last_run_at timestamptz,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users (id) on delete set null
);

comment on table public.automation_schedules is
  'When the weekly keyword pull and the weekly blog batch run (Hobart time), and their options. Edited on the admin Settings page.';
comment on column public.automation_schedules.next_run_at is
  'Worked out by a trigger when the schedule changes, and by automation_tick() after each run. Null while switched off.';

create function public.automation_schedules_plan()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if not new.enabled then
    new.next_run_at := null;
  elsif tg_op = 'INSERT'
    or not old.enabled
    or new.weekday is distinct from old.weekday
    or new.run_time is distinct from old.run_time
  then
    new.next_run_at := public.automation_next_weekly(new.weekday, new.run_time, now());
  end if;
  -- The tick has no signed-in user: it leaves who changed the schedule last, and when, alone.
  if auth.uid() is not null then
    new.updated_at := now();
    new.updated_by := auth.uid();
  end if;
  return new;
end;
$$;

create trigger automation_schedules_plan
  before insert or update on public.automation_schedules
  for each row
  execute function public.automation_schedules_plan();

insert into public.automation_schedules (task, weekday, run_time) values
  ('seo_keywords', 1, '06:00'),
  ('blog_posts', 1, '07:00');

alter table public.automation_schedules enable row level security;
revoke all on public.automation_schedules from anon, authenticated;
grant select on public.automation_schedules to authenticated;
grant update (enabled, weekday, run_time, options) on public.automation_schedules to authenticated;
grant all on public.automation_schedules to service_role;

create policy "Admins can read automation schedules"
  on public.automation_schedules for select to authenticated
  using (public.is_admin());

create policy "Admins can edit automation schedules"
  on public.automation_schedules for update to authenticated
  using (public.is_admin())
  with check (public.is_admin());

-- ---------------------------------------------------------------------------
-- Runs: the queue and the history
-- ---------------------------------------------------------------------------
create table public.automation_runs (
  id bigint generated always as identity primary key,
  -- blog_week queues one blog_post per publishing slot; blog_live clears the site's cache when a post goes live.
  kind text not null check (kind in ('seo_keywords', 'blog_week', 'blog_post', 'blog_live')),
  trigger text not null default 'schedule' check (trigger in ('schedule', 'manual')),
  status text not null default 'queued'
    check (status in ('queued', 'running', 'done', 'failed', 'cancelled')),
  -- What was asked for, e.g. {"type": "recipe", "draft": true} for a post.
  input jsonb not null default '{}'::jsonb,
  step text not null default '',
  -- Progress between steps (plan, research, article). Not readable by admins: it can be large.
  state jsonb not null default '{}'::jsonb,
  note text not null default '',
  error text,
  -- Goes at the current step. A step that dies without an answer is tried again when its lease ends.
  attempts smallint not null default 0,
  lease_until timestamptz,
  not_before timestamptz not null default now(),
  publish_at timestamptz,
  parent_id bigint references public.automation_runs (id) on delete set null,
  post_id bigint references public.blog_posts (id) on delete set null,
  cost_usd numeric(12, 4) not null default 0,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz
);

comment on table public.automation_runs is
  'Queue and history of the automation Edge Function. Written by the service role and the automation_* functions; admins can read.';

create index automation_runs_open_idx on public.automation_runs (not_before, id)
  where status in ('queued', 'running');
create index automation_runs_created_at_idx on public.automation_runs (created_at desc);
-- One keyword pull and one batch at a time, however often they are asked for.
create unique index automation_runs_one_open_idx on public.automation_runs (kind)
  where status in ('queued', 'running') and kind in ('seo_keywords', 'blog_week');

alter table public.automation_runs enable row level security;
revoke all on public.automation_runs from anon, authenticated;
grant select (
  id, kind, trigger, status, input, step, note, error, attempts, not_before, publish_at, parent_id,
  post_id, cost_usd, created_by, created_at, started_at, finished_at
) on public.automation_runs to authenticated;
grant all on public.automation_runs to service_role;

create policy "Admins can read automation runs"
  on public.automation_runs for select to authenticated
  using (public.is_admin());

-- ---------------------------------------------------------------------------
-- Admin actions
-- ---------------------------------------------------------------------------

/*
 * Queues a task now, whether or not its schedule is on.
 * p_count: for blog posts, write only this many (1-10) instead of filling the week.
 * p_draft: for blog posts, save them as drafts whatever the options say.
 */
create function public.automation_run_now(p_task text, p_count integer default null, p_draft boolean default false)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_kind text;
  v_id bigint;
begin
  if not public.is_admin() then
    raise exception 'Only admins can start a run.' using errcode = '42501';
  end if;
  v_kind := case p_task when 'seo_keywords' then 'seo_keywords' when 'blog_posts' then 'blog_week' end;
  if v_kind is null then
    raise exception 'Unknown task: %', p_task using errcode = '22023';
  end if;
  if p_count is not null and p_count not between 1 and 10 then
    raise exception 'Between 1 and 10 posts can be written at once.' using errcode = '22023';
  end if;

  insert into public.automation_runs (kind, trigger, input, created_by)
  values (
    v_kind,
    'manual',
    case when v_kind = 'blog_week'
      then jsonb_strip_nulls(jsonb_build_object('count', p_count, 'draft', case when p_draft then true end))
      else '{}'::jsonb
    end,
    auth.uid()
  )
  on conflict (kind) where status in ('queued', 'running') and kind in ('seo_keywords', 'blog_week')
  do nothing
  returning id into v_id;

  if v_id is null then
    raise exception 'This is already running or waiting to run.' using errcode = '55006';
  end if;
  return v_id;
end;
$$;

/* Stops a waiting or running run. A step already under way finishes, but nothing it made is saved. */
create function public.automation_cancel(p_id bigint)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'Only admins can stop a run.' using errcode = '42501';
  end if;
  update public.automation_runs
  set status = 'cancelled', finished_at = now(), lease_until = null, state = '{}'::jsonb
  where id = p_id and status in ('queued', 'running') and kind <> 'blog_live';
  return found;
end;
$$;

revoke all on function public.automation_run_now(text, integer, boolean) from public, anon;
revoke all on function public.automation_cancel(bigint) from public, anon;
grant execute on function public.automation_run_now(text, integer, boolean) to authenticated;
grant execute on function public.automation_cancel(bigint) to authenticated;

-- ---------------------------------------------------------------------------
-- The Edge Function's side (service role only)
-- ---------------------------------------------------------------------------

/*
 * Hands out the next step to do, or nothing while another step is under way (one at a time).
 * Order: a post going live, then the run already started, then the oldest waiting one.
 */
create function public.automation_claim(p_lease_seconds integer default 420)
returns setof public.automation_runs
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtext('public.automation_claim'));
  if exists (
    select 1 from public.automation_runs where status = 'running' and lease_until > now()
  ) then
    return;
  end if;
  return query
    update public.automation_runs r
    set status = 'running',
        attempts = r.attempts + 1,
        lease_until = now() + make_interval(secs => p_lease_seconds),
        started_at = coalesce(r.started_at, now())
    where r.id = (
      select c.id
      from public.automation_runs c
      where c.status in ('queued', 'running') and c.not_before <= now()
      order by (c.kind = 'blog_live') desc, (c.status = 'running') desc, c.id
      limit 1
    )
    returning r.*;
end;
$$;

/* Whether `p_secret` is the one the cron job sends. */
create function public.automation_check_secret(p_secret text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from vault.decrypted_secrets
    where name = 'automation_cron_secret' and decrypted_secret = p_secret
  );
$$;

/* Every minute: queue what is due, then wake the Edge Function if a run is waiting. */
create function public.automation_tick()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_schedule record;
  v_url text;
  v_secret text;
begin
  for v_schedule in
    select * from public.automation_schedules
    where enabled and next_run_at <= now()
    order by task desc
    for update skip locked
  loop
    insert into public.automation_runs (kind, trigger)
    values (case v_schedule.task when 'blog_posts' then 'blog_week' else 'seo_keywords' end, 'schedule')
    on conflict (kind) where status in ('queued', 'running') and kind in ('seo_keywords', 'blog_week')
    do nothing;

    update public.automation_schedules
    set last_run_at = now(),
        next_run_at = public.automation_next_weekly(v_schedule.weekday, v_schedule.run_time, now())
    where task = v_schedule.task;
  end loop;

  if exists (select 1 from public.automation_runs where status = 'running' and lease_until > now())
    or not exists (
      select 1 from public.automation_runs where status in ('queued', 'running') and not_before <= now()
    )
  then
    return;
  end if;

  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'automation_function_url';
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'automation_cron_secret';
  if v_url is null or v_secret is null then
    raise warning 'automation_tick: the Vault secrets automation_function_url / automation_cron_secret are missing';
    return;
  end if;
  perform net.http_post(
    url := v_url,
    body := '{"action": "tick"}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-automation-secret', v_secret),
    timeout_milliseconds := 10000
  );
end;
$$;

revoke all on function public.automation_next_weekly(integer, time, timestamptz) from public, anon, authenticated;
revoke all on function public.automation_schedules_plan() from public, anon, authenticated;
revoke all on function public.automation_claim(integer) from public, anon, authenticated;
revoke all on function public.automation_check_secret(text) from public, anon, authenticated;
revoke all on function public.automation_tick() from public, anon, authenticated;
grant execute on function public.automation_claim(integer) to service_role;
grant execute on function public.automation_check_secret(text) to service_role;
-- The schedule trigger runs as the admin who edits the row.
grant execute on function public.automation_next_weekly(integer, time, timestamptz) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Trend runs collected by the schedule
-- ---------------------------------------------------------------------------
alter table public.seo_trend_runs drop constraint seo_trend_runs_origin_check;
alter table public.seo_trend_runs add constraint seo_trend_runs_origin_check
  check (origin in ('admin', 'cli', 'schedule'));

-- ---------------------------------------------------------------------------
-- Secrets and cron jobs
-- ---------------------------------------------------------------------------
-- Made here and kept in Vault: nobody has to copy it. The function checks it with automation_check_secret.
select vault.create_secret(
  replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  'automation_cron_secret',
  'Sent by automation_tick() to the automation Edge Function'
)
where not exists (select 1 from vault.secrets where name = 'automation_cron_secret');

select vault.create_secret(
  'https://gwjwndshezauqvwnbueh.supabase.co/functions/v1/automation',
  'automation_function_url',
  'The Edge Function automation_tick() calls'
)
where not exists (select 1 from vault.secrets where name = 'automation_function_url');

select cron.schedule('automation-tick', '* * * * *', $cron$select public.automation_tick()$cron$);

-- Daily, 3 am in Hobart (2 am in winter): old cron logs, finished progress and go-live notes.
select cron.schedule(
  'automation-cleanup',
  '0 16 * * *',
  $cron$
    delete from cron.job_run_details where end_time < now() - interval '7 days';
    update public.automation_runs set state = '{}'::jsonb
      where finished_at < now() - interval '14 days' and state <> '{}'::jsonb;
    delete from public.automation_runs
      where kind = 'blog_live' and finished_at < now() - interval '30 days';
  $cron$
);
