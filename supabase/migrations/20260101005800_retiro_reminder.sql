-- =====================================================================
-- Aviso al KEY a los 15 minutos de pedido el retiro
-- =====================================================================
-- Cuando un cliente pide el retiro (`EXIT_REQUESTED`) el KEY de la sede debe
-- marcarlo listo. Si pasan 15 minutos sin hacerlo, se le envia un push. El
-- aviso tiene que llegar con la app abierta o cerrada, en web y en nativo,
-- asi que no puede ser una alarma local del dispositivo: lo dispara el
-- servidor con pg_cron + pg_net cada minuto, que llama a la Edge Function
-- `retiro-reminder` (que a su vez delega en `push-send`).
--
-- Idempotencia: `parking_operations.exit_reminder_at` marca cuando ya se aviso,
-- para no repetir el aviso en cada tick. Los avisos se agrupan por tick
-- (ventana de 1 minuto): mientras el cron corra a cada minuto, cada retiro
-- recibe exactamente un aviso.
--
-- Secreto cron -> funcion: la funcion valida la cabecera `x-cron-secret`
-- contra `public.internal_secrets.retiro_reminder`, un valor aleatorio que
-- genera esta misma migracion. La tabla no es accesible a `anon`/
-- `authenticated` (solo `service_role` y el cron).

alter table public.parking_operations
  add column if not exists exit_reminder_at timestamptz;

comment on column public.parking_operations.exit_reminder_at is
  'Momento en que se aviso al KEY del retiro de 15 min; evita repetir el aviso.';

create table if not exists public.internal_secrets (
  name text primary key,
  value text not null,
  created_at timestamptz not null default now()
);

comment on table public.internal_secrets is
  'Secretos internos compartidos entre la base y las Edge Functions (no expuestos a clientes).';

alter table public.internal_secrets enable row level security;
revoke all on table public.internal_secrets from public, anon, authenticated;
grant select on table public.internal_secrets to service_role;

insert into public.internal_secrets (name, value)
values ('retiro_reminder', encode(extensions.gen_random_bytes(32), 'hex'))
on conflict (name) do nothing;

-- URL base del proyecto para las Edge Functions. Si el proyecto se muda, basta
-- con `alter database postgres set app.settings.functions_base_url = '...'`
-- (tiene prioridad) o actualizar esta fila. Asi las migraciones no quedan
-- atadas a un project-ref concreto.
insert into public.internal_secrets (name, value)
values ('functions_base_url', 'https://hhucglbdlmcnyrbevljp.supabase.co')
on conflict (name) do nothing;

create extension if not exists pg_cron;
create extension if not exists pg_net;

create or replace function public.retiro_reminder_dispatch()
returns bigint
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_secret text;
  v_base text;
  v_url text;
  v_request bigint;
begin
  select value into v_secret
    from public.internal_secrets
   where name = 'retiro_reminder';
  if v_secret is null then
    return null;
  end if;

  select coalesce(
           nullif(current_setting('app.settings.functions_base_url', true), ''),
           (select value from public.internal_secrets where name = 'functions_base_url')
         )
    into v_base;
  if v_base is null then
    return null;
  end if;
  v_url := rtrim(v_base, '/') || '/functions/v1/retiro-reminder';

  select net.http_post(
    url := v_url,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', v_secret
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 5000
  ) into v_request;

  return v_request;
end;
$$;

comment on function public.retiro_reminder_dispatch() is
  'Dispara la Edge Function retiro-reminder (aviso de retiro a 15 min). La invoca pg_cron cada minuto.';

revoke all on function public.retiro_reminder_dispatch() from public, anon, authenticated;
grant execute on function public.retiro_reminder_dispatch() to service_role;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'retiro-reminder') then
    perform cron.unschedule('retiro-reminder');
  end if;
end;
$$;

select cron.schedule('retiro-reminder', '* * * * *', 'select public.retiro_reminder_dispatch();');
