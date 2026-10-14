-- ============================================================================
-- 52. WhatsApp (Cloud API): notificar al cliente y recibir sus solicitudes
-- ============================================================================
--
-- Casos de uso:
--   * Avisar al cliente cuando su vehiculo se recibe (y cuando queda listo).
--   * Que el cliente pida su vehiculo por WhatsApp; el webhook lo detecta y
--     avisa al valet/conductor por push.
--
-- Con la API oficial de Meta el negocio NO puede iniciar una conversacion con
-- texto libre: el primer mensaje debe ser una plantilla aprobada (utilidad).
-- Una vez el cliente responde se abre una ventana de 24h en la que si se puede
-- escribir texto libre. Por eso el envio saliente admite ambos: `text` (para
-- dentro de la ventana o el numero de prueba) y `template`.
--
-- El telefono se normaliza a digitos con indicativo (sin `+`), que es el
-- formato que espera la Cloud API en `to` y el que llega en `from` de los
-- webhooks. Se conserva ademas el telefono tal cual vive en `customers.phone`
-- (con `+`) para no romper las busquedas existentes.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 52.1 Origen de orden WHATSAPP
-- ---------------------------------------------------------------------------
-- `order_source` es un enum real; se agrega el valor. En PostgreSQL 12+ esto
-- puede correr dentro de una transaccion siempre que el valor nuevo no se use
-- en la misma transaccion (aqui solo se declara).

alter type order_source add value if not exists 'WHATSAPP';

-- ---------------------------------------------------------------------------
-- 52.2 Normalizacion de telefonos
-- ---------------------------------------------------------------------------
-- Devuelve solo digitos, con indicativo de pais. Los numeros locales (hasta 10
-- digitos) reciben el indicativo por defecto (57 = Colombia). Los que ya
-- superan 10 digitos se asume que traen indicativo y se dejan igual.

create or replace function public.normalize_phone(p_phone text, p_default_cc text default '57')
returns text
language plpgsql
immutable
as $$
declare
  v text;
begin
  if p_phone is null then
    return null;
  end if;
  v := regexp_replace(p_phone, '\D', '', 'g');
  if v = '' then
    return null;
  end if;
  -- Prefijo internacional 00XX -> XX.
  if left(v, 2) = '00' then
    v := substr(v, 3);
  end if;
  -- Numero local: se le antepone el indicativo por defecto.
  if length(v) <= 10 and left(v, length(p_default_cc)) <> p_default_cc then
    v := p_default_cc || v;
  end if;
  return v;
end;
$$;

comment on function public.normalize_phone(text, text) is
  'Normaliza un telefono a digitos con indicativo (sin +). Local (<=10 digitos) recibe el indicativo por defecto.';

-- ---------------------------------------------------------------------------
-- 52.3 whatsapp_messages: bitacora de conversaciones
-- ---------------------------------------------------------------------------
-- Guarda los mensajes entrantes y salientes para auditoria, para emparejar los
-- acuses de entrega (`statuses`) por `wa_message_id` y para saber si hay una
-- ventana de 24h abierta con un cliente.

create table if not exists public.whatsapp_messages (
  id            uuid        primary key default extensions.gen_random_uuid(),
  wa_message_id text        unique,
  direction     text        not null check (direction in ('IN', 'OUT')),
  status        text        not null default 'queued'
                            check (status in ('queued','sent','delivered','read','failed','received')),
  message_type  text        not null default 'text'
                            check (message_type in ('text','template','media','interactive','status','unknown')),
  from_phone    text,
  to_phone      text,
  customer_id   uuid        references public.customers (id) on delete set null,
  order_id      uuid        references public.orders (id) on delete set null,
  branch_id     uuid        references public.branches (id) on delete set null,
  template_name text,
  body          text,
  context_id    text,
  error         text,
  payload       jsonb       not null default '{}'::jsonb,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

comment on table public.whatsapp_messages is
  'Bitacora de mensajes de WhatsApp (Cloud API): entrantes, salientes y acuses de entrega.';
comment on column public.whatsapp_messages.wa_message_id is
  'Id de mensaje de Meta (wamid). Se usa para correlacionar los webhooks de estado.';

create index if not exists whatsapp_messages_order_idx
  on public.whatsapp_messages (order_id, created_at desc);
create index if not exists whatsapp_messages_customer_idx
  on public.whatsapp_messages (customer_id, created_at desc);
create index if not exists whatsapp_messages_phone_idx
  on public.whatsapp_messages (from_phone, to_phone, created_at desc);
create index if not exists whatsapp_messages_created_idx
  on public.whatsapp_messages (created_at desc);

drop trigger if exists whatsapp_messages_set_updated_at on public.whatsapp_messages;
create trigger whatsapp_messages_set_updated_at
  before update on public.whatsapp_messages
  for each row execute function set_updated_at();

alter table public.whatsapp_messages enable row level security;

-- El staff con permiso de ver ordenes puede leer la conversacion de su sede.
-- La escritura la hace solo el service_role (Edge Functions): sin policy de
-- insert/update/delete, los roles de la API no pueden escribir.
drop policy if exists whatsapp_messages_select on public.whatsapp_messages;
create policy whatsapp_messages_select on public.whatsapp_messages
  for select to authenticated
  using (
    (select has_permission('orders.view'))
    and ((select has_global_scope()) or (branch_id = (select current_branch_id())))
  );

-- ---------------------------------------------------------------------------
-- 52.4 Busqueda de cliente y parqueo activo por telefono
-- ---------------------------------------------------------------------------
-- El webhook corre con service_role. `normalize_phone` no es un operador que se
-- pueda filtrar directo desde PostgREST, asi que se encapsula la busqueda.

create or replace function public.find_customer_by_phone(p_phone text)
returns setof public.customers
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select c.*
  from public.customers c
  where c.deleted_at is null
    and public.normalize_phone(c.phone) = public.normalize_phone(p_phone)
  order by c.created_at desc
  limit 1;
$$;

comment on function public.find_customer_by_phone(text) is
  'Cliente cuyo telefono normalizado coincide con el entrante (para el webhook de WhatsApp).';

-- Parqueo activo (aun no entregado) de un cliente: para saber a que orden
-- pertenece una solicitud de retiro entrante.
create or replace function public.active_parking_for_customer(p_customer_id uuid)
returns table (
  order_id         uuid,
  branch_id        uuid,
  order_number     text,
  operation_id     uuid,
  operation_status text,
  plate            text
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select o.id, o.branch_id, o.order_number, po.id, po.status, v.plate
  from public.orders o
  join public.vehicles v on v.id = o.vehicle_id
  join public.order_items oi on oi.order_id = o.id
  join public.parking_operations po on po.order_item_id = oi.id
  where o.customer_id = p_customer_id
    and po.status in ('RECEIVED', 'PARKED', 'EXIT_REQUESTED', 'READY_FOR_DELIVERY')
  order by po.created_at desc
  limit 1;
$$;

comment on function public.active_parking_for_customer(uuid) is
  'Orden y operacion de parqueo activa (no entregada) de un cliente.';

revoke all on function public.find_customer_by_phone(text) from public;
revoke all on function public.active_parking_for_customer(uuid) from public;
grant execute on function public.find_customer_by_phone(text) to service_role;
grant execute on function public.active_parking_for_customer(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 52.5 Destinatarios de push por rol y sede
-- ---------------------------------------------------------------------------
-- El webhook corre con service_role y necesita saber a que valets avisar. En
-- vez de replicar los joins de multirol en la Edge Function, se expone una
-- funcion. Se limita a service_role: el front no la necesita.

create or replace function public.staff_user_ids(p_role_code text, p_branch_id uuid default null)
returns setof uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select u.id
  from public.users u
  where u.deleted_at is null
    and (p_branch_id is null or u.branch_id = p_branch_id)
    and (
      u.role_id in (select id from public.roles where code = p_role_code)
      or exists (
        select 1
        from public.user_roles ur
        join public.roles r on r.id = ur.role_id
        where ur.user_id = u.id and r.code = p_role_code
      )
    );
$$;

comment on function public.staff_user_ids(text, uuid) is
  'Ids de usuarios con un rol (primario o adicional), opcionalmente acotados a una sede.';

revoke all on function public.staff_user_ids(text, uuid) from public;
grant execute on function public.staff_user_ids(text, uuid) to service_role;
