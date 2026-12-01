-- Chat com Matemática • módulo beta E2EE
-- Executar no SQL Editor do projeto Supabase destinado ao backend.
create extension if not exists pgcrypto;

create table if not exists public.e2ee_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  alias text not null check (char_length(alias) between 3 and 32),
  public_key jsonb not null,
  key_fingerprint text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.e2ee_conversations (
  id uuid primary key default gen_random_uuid(),
  user_a uuid not null references auth.users(id) on delete cascade,
  user_b uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  constraint e2ee_distinct_participants check (user_a <> user_b),
  constraint e2ee_sorted_participants check (user_a < user_b),
  constraint e2ee_unique_pair unique (user_a,user_b)
);

create table if not exists public.e2ee_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.e2ee_conversations(id) on delete cascade,
  sender_id uuid not null references auth.users(id) on delete cascade,
  recipient_id uuid not null references auth.users(id) on delete cascade,
  cipher_for_recipient jsonb not null,
  cipher_for_sender jsonb not null,
  created_at timestamptz not null default now(),
  constraint e2ee_message_different_users check (sender_id <> recipient_id)
);
create index if not exists e2ee_messages_conversation_time on public.e2ee_messages(conversation_id,created_at);

alter table public.e2ee_profiles enable row level security;
alter table public.e2ee_conversations enable row level security;
alter table public.e2ee_messages enable row level security;
-- Sem policies para anon/authenticated: acesso apenas pelo backend usando service role.
-- A chave service_role permanece SOMENTE nas variáveis secretas do Render.
revoke all on public.e2ee_profiles from anon, authenticated;
revoke all on public.e2ee_conversations from anon, authenticated;
revoke all on public.e2ee_messages from anon, authenticated;
