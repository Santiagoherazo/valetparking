-- =====================================================================
-- Modulos de la aplicacion + bitacora de auditoria
-- =====================================================================
-- Objetivo:
--   * Un catalogo de "modulos" (areas funcionales) que el DESARROLLADOR puede
--     activar/desactivar y decidir que roles los ven. El desarrollador siempre
--     ve todo (sin restricciones).
--   * Una bitacora (`audit_log`) donde quedan las acciones de los usuarios y el
--     resultado de los procesos (RPC, edge functions, cron), incluidos los
--     fallos, para poder diagnosticar que paso.
--
-- Caso de uso:
--   El negocio quiere apagar areas que aun no usa (p.ej. Inspecciones) o
--   esconderlas de ciertos roles sin tocar el codigo, y poder revisar despues
--     que hizo cada usuario o si un proceso fallo.
--
-- Notas de diseno:
--   * `permissions.module` ya agrupaba permisos, pero no existia un catalogo de
--     modulos ni visibilidad por rol: eso es lo que agrega este archivo.
--   * La visibilidad efectiva = modulo activo AND rol del usuario mapeado en
--     `module_roles`; el rol DEVELOPER se salta la regla.
--   * `audit_log` NO entra al dataset (para no inflar el refresco en vivo); se
--     consulta por la RPC filtrable `list_audit_log`.
-- =====================================================================

-- ---------------------------------------------------------------------------
-- 1. Catalogo de modulos
-- ---------------------------------------------------------------------------

create table if not exists public.modules (
  id          uuid        primary key default extensions.gen_random_uuid(),
  key         text        not null unique,
  label       text        not null,
  description text,
  icon        text,
  sort_order  integer     not null default 100,
  is_active   boolean     not null default true,
  is_system   boolean     not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

comment on table public.modules is
  'Catalogo de areas funcionales de la app que se pueden activar/desactivar y limitar por rol.';
comment on column public.modules.key is
  'Identificador estable usado por el front (registro de rutas -> modulo).';
comment on column public.modules.is_active is
  'Interruptor global: si es false, nadie (salvo DEVELOPER) ve el modulo.';

-- Visibilidad por rol: que roles ven cada modulo.
create table if not exists public.module_roles (
  module_id  uuid        not null references public.modules (id) on delete cascade,
  role_code  text        not null references public.roles (code) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (module_id, role_code)
);

comment on table public.module_roles is
  'Roles que ven cada modulo. Si un modulo no tiene filas, solo DEVELOPER lo ve.';

create index if not exists module_roles_role_idx on public.module_roles (role_code);

-- Trigger updated_at del catalogo.
drop trigger if exists modules_set_updated_at on public.modules;
create trigger modules_set_updated_at before update on public.modules
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- 2. Bitacora de auditoria
-- ---------------------------------------------------------------------------

create table if not exists public.audit_log (
  id          uuid        primary key default extensions.gen_random_uuid(),
  created_at  timestamptz not null default now(),
  actor_id    uuid        references public.users (id) on delete set null,
  actor_role  text,
  branch_id   uuid        references public.branches (id) on delete set null,
  kind        text        not null default 'user_action',
  source      text,
  module      text,
  action      text        not null,
  entity_type text,
  entity_id   text,
  status      text        not null default 'success',
  message     text,
  detail      jsonb,
  duration_ms integer,
  request_id  text
);

comment on table public.audit_log is
  'Bitacora de acciones de usuario y procesos, con su resultado (success/error).';
comment on column public.audit_log.kind is
  'user_action | process | system.';
comment on column public.audit_log.source is
  'web | rpc | edge | cron | db.';
comment on column public.audit_log.status is
  'success | error.';

create index if not exists audit_log_created_idx on public.audit_log (created_at desc);
create index if not exists audit_log_actor_idx on public.audit_log (actor_id, created_at desc);
create index if not exists audit_log_kind_idx on public.audit_log (kind, created_at desc);
create index if not exists audit_log_status_idx on public.audit_log (status, created_at desc)
  where status <> 'success';

-- ---------------------------------------------------------------------------
-- 3. Permisos nuevos + RLS
-- ---------------------------------------------------------------------------

insert into public.permissions (code, module, action, description) values
  ('modules.manage', 'modules', 'manage', 'Activar/desactivar modulos y su visibilidad por rol'),
  ('audit.view',     'audit',   'view',   'Ver la bitacora de auditoria')
on conflict (code) do nothing;

-- DEVELOPER recibe automaticamente todos los permisos solo en su migracion de
-- creacion; los permisos nuevos hay que otorgarlos explicitamente.
insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from public.roles r
cross join public.permissions p
where r.code = 'DEVELOPER'
  and p.code in ('modules.manage', 'audit.view')
on conflict do nothing;

alter table public.modules      enable row level security;
alter table public.module_roles enable row level security;
alter table public.audit_log    enable row level security;

-- Catalogo legible por cualquier usuario autenticado; se administra por RPC.
drop policy if exists modules_select on public.modules;
create policy modules_select on public.modules
  for select to authenticated
  using (true);

drop policy if exists modules_write on public.modules;
create policy modules_write on public.modules
  for all to authenticated
  using ((select public.has_permission('modules.manage')))
  with check ((select public.has_permission('modules.manage')));

drop policy if exists module_roles_select on public.module_roles;
create policy module_roles_select on public.module_roles
  for select to authenticated
  using (true);

drop policy if exists module_roles_write on public.module_roles;
create policy module_roles_write on public.module_roles
  for all to authenticated
  using ((select public.has_permission('modules.manage')))
  with check ((select public.has_permission('modules.manage')));

-- La bitacora solo la lee quien tiene `audit.view`; las escrituras pasan por
-- RPC (security definer) o service_role (edge/cron).
drop policy if exists audit_log_select on public.audit_log;
create policy audit_log_select on public.audit_log
  for select to authenticated
  using ((select public.has_permission('audit.view')));

-- ---------------------------------------------------------------------------
-- 4. Helpers
-- ---------------------------------------------------------------------------

-- El rol activo del usuario ve el modulo (o es DEVELOPER, que ve todo).
-- Fail-open: si el modulo no existe (despliegue viejo), se considera visible.
create or replace function public.has_module(p_key text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select case
    when public.current_role_code() = 'DEVELOPER' then true
    else coalesce((
      select m.is_active
        and exists (
          select 1
          from public.module_roles mr
          where mr.module_id = m.id
            and mr.role_code in (select public.my_roles())
        )
      from public.modules m
      where m.key = p_key
    ), true)
  end
$$;

comment on function public.has_module(text) is
  'El rol del usuario ve el modulo indicado. DEVELOPER siempre: true.';

revoke execute on function public.has_module(text) from public, anon;
grant execute on function public.has_module(text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. RPC de administracion de modulos
-- ---------------------------------------------------------------------------

create or replace function public.set_module_active(p_key text, p_active boolean)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.has_permission('modules.manage') then
    raise exception 'No autorizado para administrar modulos' using errcode = '42501';
  end if;

  update public.modules set is_active = p_active where key = p_key;
  if not found then
    raise exception 'Modulo % no encontrado', p_key;
  end if;

  perform public.log_audit_event(
    p_action => 'module.' || (case when p_active then 'activar' else 'desactivar' end),
    p_kind => 'user_action',
    p_module => 'modules',
    p_entity_type => 'module',
    p_entity_id => p_key,
    p_detail => jsonb_build_object('isActive', p_active)
  );
end;
$$;

comment on function public.set_module_active(text, boolean) is
  'Activa o desactiva un modulo para toda la plataforma (salvo DEVELOPER).';

revoke execute on function public.set_module_active(text, boolean) from public, anon;
grant execute on function public.set_module_active(text, boolean) to authenticated;

create or replace function public.set_module_role(p_key text, p_role text, p_enabled boolean)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_module_id uuid;
begin
  if not public.has_permission('modules.manage') then
    raise exception 'No autorizado para administrar modulos' using errcode = '42501';
  end if;

  select id into v_module_id from public.modules where key = p_key;
  if v_module_id is null then
    raise exception 'Modulo % no encontrado', p_key;
  end if;

  if p_enabled then
    insert into public.module_roles (module_id, role_code)
    values (v_module_id, p_role)
    on conflict do nothing;
  else
    delete from public.module_roles
    where module_id = v_module_id and role_code = p_role;
  end if;

  perform public.log_audit_event(
    p_action => 'module.' || (case when p_enabled then 'mostrar_a' else 'ocultar_a' end),
    p_kind => 'user_action',
    p_module => 'modules',
    p_entity_type => 'module',
    p_entity_id => p_key,
    p_detail => jsonb_build_object('role', p_role, 'enabled', p_enabled)
  );
end;
$$;

comment on function public.set_module_role(text, text, boolean) is
  'Muestra u oculta un modulo para un rol.';

revoke execute on function public.set_module_role(text, text, boolean) from public, anon;
grant execute on function public.set_module_role(text, text, boolean) to authenticated;

-- ---------------------------------------------------------------------------
-- 6. RPC de auditoria
-- ---------------------------------------------------------------------------

create or replace function public.log_audit_event(
  p_action      text,
  p_kind        text default 'user_action',
  p_module      text default null,
  p_entity_type text default null,
  p_entity_id   text default null,
  p_status      text default 'success',
  p_message     text default null,
  p_detail      jsonb default null,
  p_duration_ms integer default null,
  p_source      text default 'web',
  p_request_id  text default null
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id     uuid;
  v_uid    uuid := auth.uid();
  v_branch uuid;
  v_role   text;
begin
  if v_uid is null then
    raise exception 'Se requiere una sesion para registrar auditoria';
  end if;
  if p_action is null or length(trim(p_action)) = 0 then
    raise exception 'La accion de auditoria es obligatoria';
  end if;

  select u.branch_id into v_branch
  from public.users u
  where u.id = v_uid and u.deleted_at is null;

  v_role := public.current_role_code();

  insert into public.audit_log
    (actor_id, actor_role, branch_id, kind, source, module, action,
     entity_type, entity_id, status, message, detail, duration_ms, request_id)
  values
    (v_uid, v_role, v_branch, coalesce(p_kind, 'user_action'), coalesce(p_source, 'web'),
     p_module, p_action, p_entity_type,
     nullif(p_entity_id, ''),
     case when p_status in ('error', 'success') then p_status else 'success' end,
     left(p_message, 500), p_detail, p_duration_ms, p_request_id)
  returning id into v_id;

  return v_id;
end;
$$;

comment on function public.log_audit_event is
  'Registra un evento de auditoria a nombre del usuario de la sesion (actor derivado de auth.uid()).';

revoke execute on function public.log_audit_event from public, anon;
grant execute on function public.log_audit_event to authenticated, service_role;

create or replace function public.list_audit_log(
  p_limit  integer default 100,
  p_before timestamptz default null,
  p_actor  uuid default null,
  p_kind   text default null,
  p_status text default null,
  p_module text default null,
  p_search text default null
)
returns setof jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.has_permission('audit.view') then
    raise exception 'No autorizado para ver la auditoria' using errcode = '42501';
  end if;

  return query
  select to_jsonb(t)
  from (
    select a.id, a.created_at, a.actor_id, a.actor_role, a.branch_id, a.kind, a.source,
           a.module, a.action, a.entity_type, a.entity_id, a.status, a.message,
           a.detail, a.duration_ms, a.request_id,
           case when us.id is null then null
                else jsonb_build_object('name', us.name, 'last_name', us.last_name) end as actor,
           case when b.id is null then null
                else jsonb_build_object('name', b.name) end as branch
    from public.audit_log a
    left join public.users us on us.id = a.actor_id
    left join public.branches b on b.id = a.branch_id
    where (p_before is null or a.created_at < p_before)
      and (p_actor  is null or a.actor_id = p_actor)
      and (p_kind   is null or a.kind = p_kind)
      and (p_status is null or a.status = p_status)
      and (p_module is null or a.module = p_module)
      and (
        p_search is null
        or (coalesce(a.action, '') || ' ' || coalesce(a.message, '') || ' ' || coalesce(a.entity_id, ''))
           ilike '%' || p_search || '%'
      )
    order by a.created_at desc
    limit greatest(1, least(p_limit, 500))
  ) t;
end;
$$;

comment on function public.list_audit_log is
  'Bitacora filtrable (solo audit.view): por actor, tipo, resultado, modulo y texto.';

revoke execute on function public.list_audit_log from public, anon;
grant execute on function public.list_audit_log to authenticated;

-- ---------------------------------------------------------------------------
-- 7. Seed del catalogo de modulos y su visibilidad por defecto
-- ---------------------------------------------------------------------------

insert into public.modules (key, label, description, icon, sort_order, is_system) values
  ('dashboard',       'Resumen',      'Tablero general del negocio',        'dashboard',       10,  true),
  ('live',            'En vivo',      'Operacion en tiempo real',           'activity',        20,  true),
  ('orders',          'Órdenes',      'Consola de órdenes',                 'clipboard-check', 30,  true),
  ('parking',         'Parqueo',      'Consola de parqueadero',             'warehouse',       40,  true),
  ('payments',        'Pagos',        'Consola de pagos',                   'credit-card',     50,  true),
  ('inspections',     'Inspecciones', 'Consola de inspecciones',            'shield',          60,  true),
  ('assignments',     'Asignaciones', 'Consola de asignaciones',            'user-cog',        70,  true),
  ('history',         'Historial',    'Historial de órdenes',               'clipboard',       80,  true),
  ('spaces',          'Espacios',     'Mapa de espacios',                   'parking',         90,  true),
  ('kpis',            'KPIs',         'Catálogo de indicadores',            'gauge',           100, true),
  ('admin.branches',  'Sedes',        'Datos y capacidad de cada sede',     'building',        200, true),
  ('admin.stations',  'Estaciones',   'Puntos de recepción y horario',      'warehouse',       210, true),
  ('admin.parking',   'Parqueaderos', 'Ubicaciones y sectores',             'parking',         220, true),
  ('admin.shifts',    'Turnos',       'Horarios del personal',              'clock',           230, true),
  ('admin.schedule',  'Cronograma',   'Turnos, puestos y personal por fecha','calendar',        240, true),
  ('admin.incidents', 'Novedades',    'Daños reportados en las entregas',   'warning',         250, true),
  ('admin.services',  'Servicios',    'Precios y cobro',                    'boxes',           260, true),
  ('admin.users',     'Cuentas',      'Usuarios, roles y estaciones',       'users',           270, true),
  ('audit',           'Auditoría',    'Bitácora de acciones y procesos',    'file-text',       300, true),
  ('modules',         'Módulos',      'Activar módulos y visibilidad por rol', 'settings',     310, true)
on conflict (key) do update
  set label = excluded.label,
      description = excluded.description,
      icon = excluded.icon,
      sort_order = excluded.sort_order;

-- Por defecto, ADMIN y DEVELOPER ven todo salvo el panel de desarrollo.
insert into public.module_roles (module_id, role_code)
select m.id, rc.code
from public.modules m
cross join (values ('ADMIN'), ('DEVELOPER')) as rc(code)
where m.key not in ('audit', 'modules')
on conflict do nothing;

-- El panel de desarrollo es exclusivo del DEVELOPER.
insert into public.module_roles (module_id, role_code)
select m.id, 'DEVELOPER'
from public.modules m
where m.key in ('audit', 'modules')
on conflict do nothing;

-- ---------------------------------------------------------------------------
-- 8. dataset_load: se agrega el bloque `modules` (con sus roles)
-- ---------------------------------------------------------------------------

create or replace function public.dataset_load()
returns jsonb
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'roles', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.id)
      from (
        select id, code, name
        from public.roles
      ) t
    ), '[]'::jsonb),

    'branches', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.id)
      from (
        select id, code, name, city, address, total_capacity, timezone
        from public.branches
      ) t
    ), '[]'::jsonb),

    'users', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.id)
      from (
        select u.id, u.role_id, u.branch_id, u.name, u.last_name, u.document_type,
               u.document_number, u.email, u.phone, u.status, u.created_at, u.last_login_at,
               case when ro.id is null then null
                    else jsonb_build_object('code', ro.code) end as roles
        from public.users u
        left join public.roles ro on ro.id = u.role_id
      ) t
    ), '[]'::jsonb),

    'customers', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.id)
      from (
        select c.id, c.branch_id, c.name, c.last_name, c.document_type,
               c.document_number, c.email, c.phone, c.status, c.created_at
        from public.customers c
      ) t
    ), '[]'::jsonb),

    'vehicles', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.id)
      from (
        select v.id, v.customer_id as user_id, v.plate, v.brand, v.model, v.year, v.color, v.vehicle_type, v.status
        from public.vehicles v
      ) t
    ), '[]'::jsonb),

    'services', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.id)
      from (
        select id, code, name, description, service_type, billing_unit, price, tax_rate, is_active
        from public.services
      ) t
    ), '[]'::jsonb),

    'serviceRates', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.id)
      from (
        select id, service_id, branch_id, vehicle_type, price, valid_from, valid_to
        from public.service_rates
      ) t
    ), '[]'::jsonb),

    'coupons', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.id)
      from (
        select id, code, type, value, valid_from, valid_to, max_uses, is_active
        from public.coupons
      ) t
    ), '[]'::jsonb),

    'spaces', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.id)
      from (
        select id, branch_id, code, zone, floor, space_type, status
        from public.parking_spaces
      ) t
    ), '[]'::jsonb),

    'orders', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.id)
      from (
        select o.id, o.order_number, o.branch_id, o.customer_id as user_id, o.vehicle_id, o.station_id,
               o.destination_station_id, o.sector_id, o.delivery_location,
               o.received_by, o.delivered_by, o.delivery_assigned_to, o.payment_delegated_to, o.coupon_id, o.status,
               o.source, o.subtotal, o.discount, o.tax, o.total, o.cancel_reason,
               o.requested_at, o.completed_at, o.cancelled_at, o.created_at,
               coalesce((
                 select jsonb_agg(to_jsonb(i) order by i.id)
                 from (
                   select id, order_id, service_id, quantity, unit_price, discount, subtotal, status
                   from public.order_items
                   where order_id = o.id
                 ) i
               ), '[]'::jsonb) as order_items
        from public.orders o
      ) t
    ), '[]'::jsonb),

    'history', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.id)
      from (
        select h.id, h.order_id, h.from_status, h.to_status, h.changed_at,
               case when us.id is null then null
                    else jsonb_build_object('name', us.name, 'last_name', us.last_name) end as users
        from public.order_status_history h
        left join public.users us on us.id = h.changed_by
      ) t
    ), '[]'::jsonb),

    'payments', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.id)
      from (
        select id, order_id, amount, tip, method, status, reference, refunded_amount,
               paid_at, refunded_at, created_at
        from public.payments
      ) t
    ), '[]'::jsonb),

    'operations', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.id)
      from (
        select p.id, p.order_item_id, p.parking_space_id, p.vehicle_id, p.ticket_code,
               p.entry_at, p.parked_at, p.exit_requested_at, p.ready_at, p.exit_at,
               p.billed_minutes, p.status,
               case when oi.id is null then null
                    else jsonb_build_object('order_id', oi.order_id) end as order_items
        from public.parking_operations p
        left join public.order_items oi on oi.id = p.order_item_id
      ) t
    ), '[]'::jsonb),

    'assignments', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.id)
      from (
        select a.id, a.order_item_id, a.staff_id, a.assignment_role, a.status,
               a.assigned_at, a.accepted_at, a.started_at, a.finished_at, a.reject_reason,
               case when oi.id is null then null
                    else jsonb_build_object('order_id', oi.order_id) end as order_items
        from public.service_assignments a
        left join public.order_items oi on oi.id = a.order_item_id
      ) t
    ), '[]'::jsonb),

    'inspections', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.id)
      from (
        select i.id, i.order_id, i.vehicle_id, i.inspected_by, i.inspection_type, i.mileage,
               i.fuel_level, i.has_damage, i.customer_signed, i.observations, i.created_at,
               coalesce((
                 select jsonb_agg(to_jsonb(p) order by p.id)
                 from (
                   select id, inspection_id, photo_type, photo_url
                   from public.vehicle_inspection_photos
                   where inspection_id = i.id
                 ) p
               ), '[]'::jsonb) as vehicle_inspection_photos
        from public.vehicle_inspections i
      ) t
    ), '[]'::jsonb),

    'damageClaims', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.id)
      from (
        select id, order_id, description, estimated_cost, paid_cost, status, opened_at, resolved_at
        from public.damage_claims
      ) t
    ), '[]'::jsonb),

    'ratings', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.id)
      from (
        select id, order_id, customer_id as user_id, staff_id, score, nps, comment, created_at
        from public.ratings
      ) t
    ), '[]'::jsonb),

    'shifts', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.id)
      from (
        select id, code, name, start_time, end_time, is_active
        from public.shift_schedules
      ) t
    ), '[]'::jsonb),

    'tracking', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.occurred_at desc)
      from (
        select id, order_id, branch_id, user_id, parking_lot_id, station_id,
               event_type, latitude, longitude, accuracy_m, distance_m, occurred_at
        from public.tracking_events
        order by occurred_at desc
        limit 1000
      ) t
    ), '[]'::jsonb),

    'modules', coalesce((
      select jsonb_agg(to_jsonb(t) order by t.sort_order, t.key)
      from (
        select m.id, m.key, m.label, m.description, m.icon, m.sort_order,
               m.is_active, m.is_system,
               coalesce((
                 select jsonb_agg(mr.role_code order by mr.role_code)
                 from public.module_roles mr
                 where mr.module_id = m.id
               ), '[]'::jsonb) as roles
        from public.modules m
      ) t
    ), '[]'::jsonb)
  );
$$;

comment on function public.dataset_load() is
  'Dataset completo con customers separado de users en un solo jsonb. Colapsa las peticiones de recarga en una.';

revoke execute on function public.dataset_load() from public, anon;
grant execute on function public.dataset_load() to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 9. Realtime: el panel de modulos se refresca en vivo al cambiar el catalogo
-- ---------------------------------------------------------------------------

do $$
declare
  v_table text;
begin
  foreach v_table in array array['modules', 'module_roles']
  loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = v_table
    ) then
      execute format('alter publication supabase_realtime add table public.%I', v_table);
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 9b. dataset_change_marker: se agregan `modules` y `module_roles`
-- ---------------------------------------------------------------------------

create or replace function public.dataset_change_marker()
returns jsonb
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  select jsonb_object_agg(t, jsonb_build_object('l', l, 'n', n))
  from (
    select 'roles' as t, max(updated_at) as l, count(*) as n from public.roles
    union all select 'branches', max(updated_at), count(*) from public.branches
    union all select 'users', max(updated_at), count(*) from public.users
    union all select 'vehicles', max(updated_at), count(*) from public.vehicles
    union all select 'services', max(updated_at), count(*) from public.services
    union all select 'service_rates', max(updated_at), count(*) from public.service_rates
    union all select 'coupons', max(updated_at), count(*) from public.coupons
    union all select 'parking_spaces', max(updated_at), count(*) from public.parking_spaces
    union all select 'orders', max(updated_at), count(*) from public.orders
    union all select 'order_items', max(updated_at), count(*) from public.order_items
    union all select 'order_status_history', max(changed_at), count(*) from public.order_status_history
    union all select 'payments', max(updated_at), count(*) from public.payments
    union all select 'parking_operations', max(updated_at), count(*) from public.parking_operations
    union all select 'service_assignments', max(updated_at), count(*) from public.service_assignments
    union all select 'vehicle_inspections', max(updated_at), count(*) from public.vehicle_inspections
    union all select 'vehicle_inspection_photos', max(created_at), count(*) from public.vehicle_inspection_photos
    union all select 'damage_claims', max(updated_at), count(*) from public.damage_claims
    union all select 'ratings', max(created_at), count(*) from public.ratings
    union all select 'shift_schedules', max(updated_at), count(*) from public.shift_schedules
    union all select 'tracking_events', max(occurred_at), count(*) from public.tracking_events
    union all select 'modules', max(updated_at), count(*) from public.modules
    union all select 'module_roles', max(created_at), count(*) from public.module_roles
  ) t;
$$;

revoke execute on function public.dataset_change_marker() from public, anon;
grant execute on function public.dataset_change_marker() to authenticated, service_role;
