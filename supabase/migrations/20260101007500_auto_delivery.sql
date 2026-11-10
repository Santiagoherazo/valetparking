-- ============================================================================
-- 75. Confirmacion automatica de la entrega por GPS
-- ============================================================================
-- Cuando el valet deja el vehiculo en el punto de entrega y se va sin marcar
-- "Entregue el vehiculo", la operacion se queda en READY_FOR_DELIVERY y el
-- valet no puede tomar mas trabajo. Las geocercas de estaciones ya registran
-- ENTER/EXIT en tracking_events, asi que la visita se puede reconocer:
--
--   ENTER en el destino -> permanencia >= 3 min -> EXIT -> 10 min de gracia
--
-- A los 5 min del EXIT se le recuerda al valet; a los 10 min, si sigue sin
-- confirmar, la entrega se marca automaticamente. Nunca se toca el pago: el
-- BANCO o el valet cobran como siempre.
--
-- Si no hay geocerca o no hay GPS, a los 15 min se le avisa solo al valet.
-- Nada se cierra sin evidencia de ubicacion. La campana de 3 min evita los
-- falsos positivos de un semaforo o de pasar de largo por el punto.
--
-- La deteccion y el cierre corren en el servidor: pg_cron llama cada minuto a
-- la Edge Function `entrega-auto`, que usa `auto_delivery_candidates()` y
-- `auto_deliver_confirm()`. El secreto del cron vive en `internal_secrets`,
-- igual que el de `retiro-reminder`.
-- ============================================================================

alter table public.parking_operations
  add column if not exists delivery_reminder_at timestamptz,
  add column if not exists delivery_auto_at timestamptz;

comment on column public.parking_operations.delivery_reminder_at is
  'Momento en que se le recordo al valet confirmar la entrega; evita repetir el aviso.';
comment on column public.parking_operations.delivery_auto_at is
  'Momento en que la entrega se confirmo automaticamente por GPS (null si fue manual).';

-- ---------------------------------------------------------------------------
-- 1. Ajustes (sin desplegar se pueden cambiar con set_app_setting)
-- ---------------------------------------------------------------------------

insert into public.app_settings (key, value) values
  ('auto_delivery.enabled', '1'),
  ('auto_delivery.dwell_minutes', '3'),
  ('auto_delivery.reminder_minutes', '5'),
  ('auto_delivery.grace_minutes', '10'),
  ('auto_delivery.no_gps_reminder_minutes', '15')
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- 2. Candidatos: operaciones READY_FOR_DELIVERY con una visita completa al
--    destino (ultima marca EXIT y el ENTER inmediatamente anterior).
-- ---------------------------------------------------------------------------

create or replace function public.auto_delivery_candidates()
returns table (
  op_id uuid,
  order_id uuid,
  order_number text,
  branch_id uuid,
  plate text,
  valet_id uuid,
  station_id uuid,
  station_name text,
  station_radius_m integer,
  ready_at timestamptz,
  reminder_at timestamptz,
  enter_at timestamptz,
  exit_at timestamptz,
  enter_accuracy_m double precision,
  exit_accuracy_m double precision
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with ready as (
    select po.id as op_id, po.order_item_id, po.vehicle_id, po.ready_at,
           po.delivery_reminder_at,
           oi.order_id,
           o.order_number, o.branch_id, o.destination_station_id,
           o.delivery_assigned_to as valet_id
    from public.parking_operations po
    join public.order_items oi on oi.id = po.order_item_id
    join public.orders o on o.id = oi.order_id
    join public.stations s on s.id = o.destination_station_id
    where po.status = 'READY_FOR_DELIVERY'
      and po.ready_at is not null
      and o.status = 'IN_PROGRESS'
      and o.delivery_assigned_to is not null
      and s.latitude is not null
      and s.longitude is not null
  ),
  last_ev as (
    select distinct on (r.op_id)
           r.op_id, te.event_type, te.occurred_at, te.accuracy_m
    from ready r
    join public.tracking_events te
      on te.order_id = r.order_id
     and te.station_id = r.destination_station_id
     and te.user_id = r.valet_id
     and te.occurred_at >= r.ready_at
    order by r.op_id, te.occurred_at desc, te.created_at desc
  ),
  prev_enter as (
    select distinct on (r.op_id)
           r.op_id, te.occurred_at, te.accuracy_m
    from ready r
    join last_ev l on l.op_id = r.op_id and l.event_type = 'EXIT'
    join public.tracking_events te
      on te.order_id = r.order_id
     and te.station_id = r.destination_station_id
     and te.user_id = r.valet_id
     and te.event_type = 'ENTER'
     and te.occurred_at >= r.ready_at
     and te.occurred_at <= l.occurred_at
    order by r.op_id, te.occurred_at desc, te.created_at desc
  )
  select r.op_id, r.order_id, r.order_number, r.branch_id, v.plate,
         r.valet_id, s.id, s.name, s.radius_m,
         r.ready_at, r.delivery_reminder_at,
         pe.occurred_at, l.occurred_at,
         pe.accuracy_m, l.accuracy_m
  from ready r
  join public.stations s on s.id = r.destination_station_id
  join public.vehicles v on v.id = r.vehicle_id
  join last_ev l on l.op_id = r.op_id and l.event_type = 'EXIT'
  left join prev_enter pe on pe.op_id = r.op_id
  where not exists (
      select 1 from public.damage_claims dc
      where dc.order_id = r.order_id
        and dc.status in ('OPEN', 'IN_REVIEW', 'APPROVED')
    )
    and not exists (
      select 1 from public.vehicle_inspections vi
      where vi.order_id = r.order_id
        and vi.inspection_type = 'EXIT'
        and vi.has_damage
    );
$$;

comment on function public.auto_delivery_candidates() is
  'Operaciones listas para entrega con una visita completa (ENTER+EXIT) al destino. Solo service_role.';

revoke all on function public.auto_delivery_candidates() from public, anon, authenticated;
grant execute on function public.auto_delivery_candidates() to service_role;

-- ---------------------------------------------------------------------------
-- 3. Cierre automatico (idempotente)
-- ---------------------------------------------------------------------------

create or replace function public.auto_deliver_confirm(
  p_op_id uuid,
  p_enter_at timestamptz default null,
  p_exit_at timestamptz default null
)
returns table (
  out_order_id uuid,
  out_order_number text,
  out_branch_id uuid,
  out_plate text,
  out_valet_id uuid,
  out_station_name text
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_op_id uuid;
  v_item_id uuid;
  v_vehicle_id uuid;
  v_op_status public.parking_operation_status;
  v_order_id uuid;
  v_order_number text;
  v_branch_id uuid;
  v_valet_id uuid;
  v_station_id uuid;
  v_order_status public.order_status;
  v_plate text;
  v_station text;
begin
  select po.id, po.order_item_id, po.vehicle_id, po.status
    into v_op_id, v_item_id, v_vehicle_id, v_op_status
  from public.parking_operations po
  where po.id = p_op_id
  for update;

  if v_op_id is null or v_op_status <> 'READY_FOR_DELIVERY' then
    return;
  end if;

  select o.id, o.order_number, o.branch_id, o.delivery_assigned_to,
         o.destination_station_id, o.status
    into v_order_id, v_order_number, v_branch_id, v_valet_id,
         v_station_id, v_order_status
  from public.order_items oi
  join public.orders o on o.id = oi.order_id
  where oi.id = v_item_id;

  if v_order_id is null
     or v_order_status <> 'IN_PROGRESS'
     or v_valet_id is null then
    return;
  end if;

  -- Primero el cambio de estado: si el valet confirmo manualmente entre la
  -- consulta y este punto, el update no toca filas y no se crea nada mas.
  update public.parking_operations
     set status = 'DELIVERED',
         exit_at = coalesce(p_exit_at, now()),
         delivery_auto_at = now()
   where parking_operations.id = p_op_id
     and parking_operations.status = 'READY_FOR_DELIVERY';

  if not found then
    return;
  end if;

  select v.plate into v_plate from public.vehicles v where v.id = v_vehicle_id;
  select s.name into v_station from public.stations s where s.id = v_station_id;

  -- El cierre de la orden exige inspeccion EXIT. Se crea sin daño y con la
  -- observacion que deja claro que no la hizo una persona en el momento.
  insert into public.vehicle_inspections (
    order_id, vehicle_id, inspected_by, inspection_type, has_damage,
    customer_signed, observations
  ) values (
    v_order_id, v_vehicle_id, v_valet_id, 'EXIT', false,
    false, 'Entrega confirmada automaticamente por GPS'
  )
  on conflict (order_id, inspection_type) do nothing;

  update public.order_items
     set status = 'COMPLETED'
   where order_items.id = v_item_id
     and order_items.status = 'ACTIVE';

  update public.orders
     set delivered_by = v_valet_id
   where orders.id = v_order_id
     and orders.delivered_by is null;

  insert into public.audit_log (
    actor_id, actor_role, branch_id, kind, source, module, action,
    entity_type, entity_id, status, message, detail
  ) values (
    v_valet_id, 'VALET', v_branch_id, 'system', 'cron',
    'orders', 'order.auto_deliver', 'parking_operation', p_op_id::text, 'success',
    format('Entrega automatica por GPS: %s', coalesce(v_plate, 'vehiculo')),
    jsonb_build_object(
      'orderId', v_order_id,
      'orderNumber', v_order_number,
      'plate', v_plate,
      'station', v_station,
      'enterAt', p_enter_at,
      'exitAt', p_exit_at
    )
  );

  return query
    select v_order_id, v_order_number, v_branch_id, v_plate, v_valet_id, v_station;
end;
$$;

comment on function public.auto_deliver_confirm(uuid, timestamptz, timestamptz) is
  'Marca la entrega como DELIVERED por GPS, crea la inspeccion EXIT y audita. Solo service_role.';

revoke all on function public.auto_deliver_confirm(uuid, timestamptz, timestamptz)
  from public, anon, authenticated;
grant execute on function public.auto_deliver_confirm(uuid, timestamptz, timestamptz)
  to service_role;

-- ---------------------------------------------------------------------------
-- 4. Cron: dispara la Edge Function cada minuto
-- ---------------------------------------------------------------------------

insert into public.internal_secrets (name, value)
values ('entrega_auto', encode(extensions.gen_random_bytes(32), 'hex'))
on conflict (name) do nothing;

create or replace function public.entrega_auto_dispatch()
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
   where name = 'entrega_auto';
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
  v_url := rtrim(v_base, '/') || '/functions/v1/entrega-auto';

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

comment on function public.entrega_auto_dispatch() is
  'Dispara la Edge Function entrega-auto (confirmacion por GPS). La invoca pg_cron cada minuto.';

revoke all on function public.entrega_auto_dispatch() from public, anon, authenticated;
grant execute on function public.entrega_auto_dispatch() to service_role;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'entrega-auto') then
    perform cron.unschedule('entrega-auto');
  end if;
end;
$$;

select cron.schedule('entrega-auto', '* * * * *', 'select public.entrega_auto_dispatch();');
