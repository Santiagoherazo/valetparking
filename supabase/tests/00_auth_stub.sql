-- ============================================================================
-- Bootstrap minimo que imita el esquema `auth` de Supabase.
--
-- Solo para validar las migraciones contra un Postgres plano (Docker / CI).
-- En un proyecto real de Supabase este esquema ya existe y NO debe aplicarse.
-- ============================================================================

create schema if not exists auth;

-- Supabase precrea este esquema y es donde instala pgcrypto / pg_trgm.
create schema if not exists extensions;

create table if not exists auth.users (
  id                  uuid primary key default gen_random_uuid(),
  email               text unique,
  encrypted_password  text,
  raw_user_meta_data  jsonb default '{}'::jsonb,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz
);

-- auth.uid() lee el claim del JWT. En Supabase lo inyecta el gateway; aqui lo
-- inyectamos con `set_config('request.jwt.claims', ...)` en los tests.
create or replace function auth.uid()
returns uuid
language sql
stable
as $$
  select nullif(
    coalesce(
      current_setting('request.jwt.claim.sub', true),
      current_setting('request.jwt.claims', true)::jsonb ->> 'sub'
    ),
    ''
  )::uuid
$$;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    create role service_role;
  end if;
end;
$$;

grant usage on schema public to authenticated, anon, service_role;
