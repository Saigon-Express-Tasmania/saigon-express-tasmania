-- Admin AI assistant: private provider settings (API keys), conversation and call logs, and a
-- per-record log of every change the assistant proposed or made.
--
-- ai_settings is service-role only: the admin-ai Edge Function reads and writes it, and the API
-- keys never reach a browser. Never put AI keys in public.settings: anon can read that table.

-- ---------------------------------------------------------------------------
-- ai_settings
-- ---------------------------------------------------------------------------
create table public.ai_settings (
  key text primary key,
  value text not null,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users (id) on delete set null,
  constraint ai_settings_key_allowed check (
    key in ('anthropic_api_key', 'gemini_api_key', 'gemini_image_model')
  )
);

comment on table public.ai_settings is
  'Admin AI assistant provider settings, including API keys. Service role only (admin-ai Edge Function).';

alter table public.ai_settings enable row level security;

revoke all on public.ai_settings from anon, authenticated;
grant all on public.ai_settings to service_role;

-- ---------------------------------------------------------------------------
-- ai_conversations
-- ---------------------------------------------------------------------------
create table public.ai_conversations (
  id uuid primary key,
  user_id uuid references auth.users (id) on delete set null,
  scope text not null,
  title text not null default '',
  model text not null default '',
  input_tokens bigint not null default 0,
  output_tokens bigint not null default 0,
  cost_usd numeric(12, 4) not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.ai_conversations is
  'One admin AI assistant chat. Written by the admin-ai Edge Function; admins can read.';

create index ai_conversations_created_at_idx on public.ai_conversations (created_at desc);

alter table public.ai_conversations enable row level security;

revoke all on public.ai_conversations from anon, authenticated;
grant select on public.ai_conversations to authenticated;
grant all on public.ai_conversations to service_role;

create policy "Admins can read AI conversations"
  on public.ai_conversations for select to authenticated
  using (public.is_admin());

-- ---------------------------------------------------------------------------
-- ai_interactions
-- ---------------------------------------------------------------------------
create table public.ai_interactions (
  id bigint generated always as identity primary key,
  conversation_id uuid references public.ai_conversations (id) on delete cascade,
  user_id uuid references auth.users (id) on delete set null,
  kind text not null,
  scope text,
  provider text not null,
  model text not null default '',
  effort text,
  input jsonb not null default '[]'::jsonb,
  output jsonb not null default '[]'::jsonb,
  stop_reason text,
  usage jsonb not null default '{}'::jsonb,
  cost_usd numeric(12, 4) not null default 0,
  duration_ms integer,
  error text,
  created_at timestamptz not null default now(),
  constraint ai_interactions_kind_allowed check (kind in ('chat', 'image', 'config')),
  constraint ai_interactions_provider_allowed check (provider in ('anthropic', 'gemini'))
);

comment on table public.ai_interactions is
  'One call to an AI provider (a chat step, an image, or a key change). Written by the admin-ai Edge Function only.';
comment on column public.ai_interactions.input is
  'For chat: the messages added since the previous step (the user message or the tool results).';
comment on column public.ai_interactions.output is
  'For chat: the assistant content blocks. For image: the prompt and reference URLs, never the image bytes.';

create index ai_interactions_conversation_idx on public.ai_interactions (conversation_id, id);
create index ai_interactions_created_at_idx on public.ai_interactions (created_at desc);

alter table public.ai_interactions enable row level security;

revoke all on public.ai_interactions from anon, authenticated;
grant select on public.ai_interactions to authenticated;
grant all on public.ai_interactions to service_role;

create policy "Admins can read AI interactions"
  on public.ai_interactions for select to authenticated
  using (public.is_admin());

-- ---------------------------------------------------------------------------
-- ai_changes
-- ---------------------------------------------------------------------------
create table public.ai_changes (
  id bigint generated always as identity primary key,
  conversation_id uuid references public.ai_conversations (id) on delete set null,
  interaction_id bigint references public.ai_interactions (id) on delete set null,
  proposal_id uuid not null,
  user_id uuid default auth.uid() references auth.users (id) on delete set null,
  tool text not null,
  summary text not null default '',
  table_name text not null,
  record_id text not null,
  label text not null default '',
  before jsonb,
  after jsonb,
  status text not null default 'proposed',
  error text,
  created_at timestamptz not null default now(),
  applied_at timestamptz,
  reverted_at timestamptz,
  constraint ai_changes_table_allowed check (
    table_name in (
      'products',
      'product_categories',
      'categories',
      'product_customizations',
      'product_customization_options'
    )
  ),
  constraint ai_changes_status_allowed check (
    status in ('proposed', 'applied', 'rejected', 'failed', 'reverted')
  )
);

comment on table public.ai_changes is
  'One record the admin AI assistant proposed to change, with its values before and after and what happened to it.';
comment on column public.ai_changes.proposal_id is
  'Groups the rows of one proposal (one tool call).';
comment on column public.ai_changes.before is
  'The touched fields as they were when the change was proposed. null for a new record.';

create index ai_changes_conversation_idx on public.ai_changes (conversation_id, id);
create index ai_changes_record_idx on public.ai_changes (table_name, record_id);
create index ai_changes_proposal_idx on public.ai_changes (proposal_id);
create index ai_changes_created_at_idx on public.ai_changes (created_at desc);

alter table public.ai_changes enable row level security;

revoke all on public.ai_changes from anon, authenticated;
grant select, insert, update on public.ai_changes to authenticated;
grant all on public.ai_changes to service_role;

create policy "Admins can read AI changes"
  on public.ai_changes for select to authenticated
  using (public.is_admin());

create policy "Admins can log AI changes"
  on public.ai_changes for insert to authenticated
  with check (public.is_admin());

create policy "Admins can update AI changes"
  on public.ai_changes for update to authenticated
  using (public.is_admin())
  with check (public.is_admin());
