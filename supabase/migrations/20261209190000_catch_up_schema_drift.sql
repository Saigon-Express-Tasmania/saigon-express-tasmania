-- Catch-up: bring production in line with migrations that were marked applied on 2026-12-09
-- but whose final versions never reached the live database (they were applied by hand from
-- earlier drafts). Every statement is idempotent, so a database that already matches the
-- migration files (e.g. a fresh `db reset`) is left unchanged.
--
--   20260531160000_orders.sql           -> orders_is_testing_idx
--   20260602180600_draft_orders.sql     -> draft_orders_is_testing_idx
--   20260602201400_archived_orders.sql  -> archived_orders_is_testing_idx
--   20260604120000_email_templates.sql  -> email_templates_set_updated_at trigger
--   20260524120001_user_metadata.sql    -> final versions of the user_metadata functions/triggers
--
-- Function bodies below are copied verbatim from 20260524120001_user_metadata.sql.

-- ---------------------------------------------------------------------------
-- Missing indexes
-- ---------------------------------------------------------------------------
create index if not exists orders_is_testing_idx on public.orders (is_testing);
create index if not exists draft_orders_is_testing_idx on public.draft_orders (is_testing);
create index if not exists archived_orders_is_testing_idx on public.archived_orders (is_testing);

-- ---------------------------------------------------------------------------
-- email_templates.updated_at
-- ---------------------------------------------------------------------------
drop trigger if exists email_templates_set_updated_at on public.email_templates;

create trigger email_templates_set_updated_at
  before update on public.email_templates
  for each row
  execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- user_metadata: drop the is_verified gate
-- ---------------------------------------------------------------------------
-- Production still runs an earlier draft in which non-admin roles only count when
-- app_metadata.is_verified is true, while sync_auth_user_metadata() (already the final
-- version) removes is_verified from app_metadata. Nothing in the app reads is_verified.

-- JWT role helper: admin always effective; others use stored user_role (no verification gate).
create or replace function public.auth_user_role()
returns text
language sql
stable
security invoker
set search_path = public
as $$
  select case
    when coalesce(nullif(auth.jwt() -> 'app_metadata' ->> 'user_role', ''), 'none') = 'admin'
      then 'admin'
    else coalesce(nullif(auth.jwt() -> 'app_metadata' ->> 'user_role', ''), 'none')
  end;
$$;

comment on function public.auth_user_role() is
  'Role from JWT app_metadata. Admin is always effective.';

-- Reject client-controlled privileged fields; only admins/service_role may set them on update
create or replace function public.enforce_user_metadata_privileged_fields()
returns trigger
language plpgsql
as $$
begin
  new.privileges := public.normalize_user_metadata_privileges(new.privileges);

  if cardinality(new.privileges) < 1 then
    new.privileges := array['personal']::public.business_type[];
  end if;

  if tg_op = 'INSERT' then
    if auth.role() = 'service_role' or public.is_admin() then
      return new;
    end if;

    new.user_role := 'user'::public.user_role;
    new.privileges := array['personal']::public.business_type[];
    return new;
  end if;

  if tg_op = 'UPDATE' then
    if auth.role() = 'service_role' or public.is_admin() then
      return new;
    end if;

    raise exception 'Only admins can change user metadata'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

comment on function public.enforce_user_metadata_privileged_fields() is
  'On insert: force user_role=user and privileges=[personal] unless admin/service_role. On update: admin/service_role only.';

drop trigger if exists user_metadata_enforce_privileged_fields on public.user_metadata;

create trigger user_metadata_enforce_privileged_fields
  before insert or update on public.user_metadata
  for each row
  execute function public.enforce_user_metadata_privileged_fields();

-- New auth user → default metadata row + JWT sync
create or replace function public.handle_new_auth_user_metadata()
returns trigger
language plpgsql
security definer
set search_path = public, auth
as $$
begin
  insert into public.user_metadata (id, user_role, privileges)
  values (
    new.id,
    'user'::public.user_role,
    array['personal']::public.business_type[]
  )
  on conflict (id) do nothing;

  -- Remove privileged keys if the client passed them in signUp(options.data)
  update auth.users
  set raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb)
    - 'user_role'
    - 'is_verified'
    - 'privileges'
    - 'business_type'
  where id = new.id;

  perform public.sync_auth_user_metadata(new.id);

  return new;
end;
$$;

comment on function public.handle_new_auth_user_metadata() is
  'Creates user_metadata (user, personal) on signup, strips client role/privilege claims, syncs app_metadata.';

-- Metadata change → auth JWT metadata (replaces the legacy on_user_metadata_role_change trigger)
drop trigger if exists on_user_metadata_role_change on public.user_metadata;
drop function if exists public.handle_user_metadata_role_change();
drop function if exists public.sync_auth_user_role_metadata(uuid, public.user_role, boolean);

create or replace function public.handle_user_metadata_auth_sync()
returns trigger
language plpgsql
security definer
set search_path = public, auth
as $$
begin
  if tg_op = 'UPDATE' then
    if new.user_role is distinct from old.user_role
      or new.privileges is distinct from old.privileges
    then
      perform public.sync_auth_user_metadata(new.id);
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists on_user_metadata_auth_sync on public.user_metadata;

create trigger on_user_metadata_auth_sync
  after update of user_role, privileges on public.user_metadata
  for each row
  execute function public.handle_user_metadata_auth_sync();

-- ---------------------------------------------------------------------------
-- Optional: the live table still has user_metadata.is_verified (boolean not null default false).
-- No migration creates it and nothing reads it after this file, but dropping it deletes its
-- values, so it is left in place. Uncomment to drop it.
-- ---------------------------------------------------------------------------
-- alter table public.user_metadata drop column if exists is_verified;
