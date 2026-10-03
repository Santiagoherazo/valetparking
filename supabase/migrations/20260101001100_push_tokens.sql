-- ---------------------------------------------------------------------------
-- Tokens de notificaciones push (Firebase Cloud Messaging).
--
-- Un usuario puede registrar varios dispositivos/navegadores. El token es
-- unico (un mismo token no se duplica). RLS: cada usuario gestiona solo los
-- suyos; el envio (Edge Function) usa service role.
-- ---------------------------------------------------------------------------

create table if not exists public.push_tokens (
  id          uuid        primary key default extensions.gen_random_uuid(),
  user_id     uuid        not null references public.users (id) on delete cascade,
  token       text        not null,
  platform    text        not null default 'web',
  user_agent  text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint push_tokens_token_unique unique (token)
);

create index if not exists push_tokens_user_idx on public.push_tokens (user_id);

alter table public.push_tokens enable row level security;

drop policy if exists push_tokens_select on public.push_tokens;
create policy push_tokens_select on public.push_tokens for select to authenticated
  using (user_id = auth.uid() or public.has_permission('users.manage'));

drop policy if exists push_tokens_write on public.push_tokens;
create policy push_tokens_write on public.push_tokens for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

drop trigger if exists push_tokens_set_updated_at on public.push_tokens;
create trigger push_tokens_set_updated_at before update on public.push_tokens
  for each row execute function public.set_updated_at();
