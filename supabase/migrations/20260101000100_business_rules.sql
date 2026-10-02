-- ============================================================================
-- Parking & Valet - Reglas de negocio, integridad y seguridad (RLS)
-- Fuente: "Parking_Modelo_Datos_y_KPIs" v1.0, secciones 3.3 y 3.4
--
-- Este archivo implementa:
--   1. Funciones de contexto para las politicas RLS
--   2. Alta automatica de public.users al registrarse en Supabase Auth
--   3. Reglas de negocio de la seccion 3.3
--   4. Transiciones de estado validas de la seccion 3.4
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Funciones de contexto para RLS
-- ---------------------------------------------------------------------------

-- Rol del usuario autenticado. SECURITY DEFINER para poder leer public.users
-- desde las politicas (evita recursion de politicas).
create or replace function public.current_role_code()
returns text
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select r.code
  from public.users u
  join public.roles r on r.id = u.role_id
  where u.id = auth.uid()
    and u.deleted_at is null
    and u.status = 'ACTIVE'
$$;

comment on function public.current_role_code() is
  'Rol del usuario autenticado. NULL si no hay sesion o el usuario esta inactivo.';

-- Sede a la que pertenece el usuario. Para CLIENT y usuarios sin sede es NULL
-- (NULL significa "sin restriccion de sede", solo para roles con vision global).
create or replace function public.current_branch_id()
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select u.branch_id from public.users u where u.id = auth.uid() and u.deleted_at is null
$$;

create or replace function public.is_any_role(v_roles text[])
returns boolean
language sql
stable
as $$
  select public.current_role_code() = any (v_roles)
$$;

-- Roles con vision global (todos los datos, todas las sedes).
create or replace function public.has_global_scope()
returns boolean
language sql
stable
as $$
  select public.is_any_role(array['SUPER_ADMIN', 'SUPERVISOR'])
$$;

-- El usuario puede leer/escribir filas de la sede indicada.
create or replace function public.can_access_branch(v_branch_id uuid)
returns boolean
language sql
stable
as $$
  select
    public.has_global_scope()
    or (
      v_branch_id is not null
      and public.current_branch_id() = v_branch_id
    )
    -- SUPER_ADMIN sin sede sigue viendo todo
    or (v_branch_id is not null and public.current_role_code() = 'SUPER_ADMIN')
$$;

comment on function public.can_access_branch(uuid) is
  'SUPERVISOR y SUPER_ADMIN: global. Resto de personal: solo su sede.';

-- ---------------------------------------------------------------------------
-- 2. Alta de public.users al registrarse en Supabase Auth
-- ---------------------------------------------------------------------------

create or replace function public.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_client_role_id uuid;
  v_name          text;
  v_last_name     text;
  v_doc_type      document_type;
  v_doc_number    text;
begin
  select id into v_client_role_id from public.roles where code = 'CLIENT';
  if v_client_role_id is null then
    raise exception 'No existe el rol CLIENT. Aplique el seed de roles antes de aceptar registros.';
  end if;

  v_name       := coalesce(new.raw_user_meta_data ->> 'name', split_part(coalesce(new.email, ''), '@', 1));
  v_last_name  := coalesce(new.raw_user_meta_data ->> 'last_name', '');
  v_doc_number := new.raw_user_meta_data ->> 'document_number';

  if v_doc_number is not null and v_doc_number <> '' then
    begin
      v_doc_type := coalesce(nullif(new.raw_user_meta_data ->> 'document_type', ''), 'CC')::document_type;
    exception when others then
      v_doc_type := 'OTHER';
    end;
  end if;

  insert into public.users (id, role_id, name, last_name, document_type, document_number, email, phone)
  values (
    new.id,
    v_client_role_id,
    v_name,
    v_last_name,
    v_doc_type,
    nullif(v_doc_number, ''),
    new.email,
    new.raw_user_meta_data ->> 'phone'
  )
  on conflict (id) do nothing;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_auth_user();

-- ---------------------------------------------------------------------------
-- 3. Reglas de negocio (seccion 3.3)
-- ---------------------------------------------------------------------------

-- 3.1 Numeracion de ordenes legible: ORD-20260101-000123
create or replace function public.next_order_number()
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_seq bigint;
begin
  select coalesce(max(substring(order_number from '[0-9]+$')::bigint), 0) + 1
    into v_seq
  from public.orders
  where order_number like 'ORD-' || to_char(current_date, 'YYYYMMDD') || '-%';

  return 'ORD-' || to_char(current_date, 'YYYYMMDD') || '-' || lpad(v_seq::text, 6, '0');
end;
$$;

-- 3.2 Total de la orden: total = subtotal - discount + tax
--     subtotal = suma de order_items.subtotal
-- Requerido por el KPI D05 (ordenes con total mal calculado = 0).
create or replace function public.recalculate_order_totals(p_order_id uuid)
returns void
language plpgsql
as $$
declare
  v_subtotal numeric(12,2);
  v_discount numeric(12,2);
  v_tax      numeric(12,2);
  v_total    numeric(12,2);
  v_has_tax  boolean;
begin
  select
    coalesce(sum(oi.subtotal), 0),
    coalesce(sum(oi.discount), 0),
    bool_or(s.tax_rate is not null and s.tax_rate > 0)
  into v_subtotal, v_discount, v_has_tax
  from public.order_items oi
  join public.services s on s.id = oi.service_id
  where oi.order_id = p_order_id
    and oi.status <> 'CANCELLED';

  v_tax := 0;
  if v_has_tax then
    -- El impuesto se aplica sobre el neto (subtotal - descuento) de cada item.
    select coalesce(sum(round((oi.subtotal - oi.discount) * s.tax_rate, 2)), 0)
      into v_tax
    from public.order_items oi
    join public.services s on s.id = oi.service_id
    where oi.order_id = p_order_id
      and oi.status <> 'CANCELLED';
  end if;

  v_total := round(v_subtotal - v_discount + v_tax, 2);

  update public.orders
     set subtotal = v_subtotal,
         discount = v_discount,
         tax      = v_tax,
         total    = v_total
   where id = p_order_id
     and (subtotal, discount, tax, total) is distinct from (v_subtotal, v_discount, v_tax, v_total);
end;
$$;

comment on function public.recalculate_order_totals(uuid) is
  'Recalcula subtotal, discount, tax y total de una orden a partir de sus items.';

create or replace function public.trg_order_items_recalc()
returns trigger
language plpgsql
as $$
begin
  perform public.recalculate_order_totals(coalesce(new.order_id, old.order_id));
  return coalesce(new, old);
end;
$$;

create trigger order_items_recalc_totals
  after insert or update or delete on public.order_items
  for each row execute function public.trg_order_items_recalc();

-- 3.3 Bitacora de estados (seccion 3.4) y sellado de timestamps de la orden.
create or replace function public.trg_orders_status_history()
returns trigger
language plpgsql
as $$
begin
  if new.status is distinct from old.status then
    insert into public.order_status_history (order_id, from_status, to_status, changed_by)
    values (new.id, old.status, new.status, auth.uid());

    if new.status = 'COMPLETED' and new.completed_at is null then
      new.completed_at := now();
    end if;

    if new.status = 'CANCELLED' then
      if new.cancelled_at is null then
        new.cancelled_at := now();
      end if;
      if new.cancel_reason is null or new.cancel_reason = '' then
        raise exception 'Una orden cancelada exige cancel_reason';
      end if;
    end if;
  end if;
  return new;
end;
$$;

create trigger orders_status_history
  before update of status on public.orders
  for each row execute function public.trg_orders_status_history();

-- 3.4 Orden completada: solo si todos sus items estan completados y la suma de
--     pagos aprobados cubre el total. Regla de la seccion 3.3.
create or replace function public.assert_order_can_complete()
returns trigger
language plpgsql
as $$
declare
  v_pending_items integer;
  v_paid          numeric(12,2);
begin
  if new.status = 'COMPLETED' and old.status is distinct from 'COMPLETED' then

    select count(*) into v_pending_items
    from public.order_items
    where order_id = new.id and status <> 'COMPLETED';

    if v_pending_items > 0 then
      raise exception 'No se puede completar la orden %: % item(s) sin completar',
        new.order_number, v_pending_items;
    end if;

    select coalesce(sum(amount - refunded_amount), 0) into v_paid
    from public.payments
    where order_id = new.id and status = 'APPROVED';

    if v_paid < new.total then
      raise exception 'No se puede completar la orden %: pagos aprobados % < total %',
        new.order_number, v_paid, new.total;
    end if;
  end if;
  return new;
end;
$$;

create trigger orders_assert_completion
  before update of status on public.orders
  for each row execute function public.assert_order_can_complete();

-- 3.5 parkeo por tiempo: billed_minutes se calcula al salir.
create or replace function public.trg_parking_operations_billed_minutes()
returns trigger
language plpgsql
as $$
begin
  if new.exit_at is not null and (new.billed_minutes is null or new.billed_minutes = 0)
     and new.entry_at is not null then
    new.billed_minutes := greatest(0, ceil(extract(epoch from (new.exit_at - new.entry_at)) / 60.0)::int);
  end if;
  return new;
end;
$$;

create trigger parking_operations_billed_minutes
  before insert or update of exit_at on public.parking_operations
  for each row execute function public.trg_parking_operations_billed_minutes();

-- 3.6 Sincronizacion espacio <-> operacion (seccion 3.3).
--     Al entrar: espacio -> OCCUPIED. Al salir o cancelar: -> AVAILABLE.
create or replace function public.sync_parking_space_status()
returns trigger
language plpgsql
as $$
declare
  v_occupied boolean;
begin
  if new.parking_space_id is null then
    return new;
  end if;

  v_occupied := new.status in ('RECEIVED','PARKED','EXIT_REQUESTED','READY_FOR_DELIVERY','DELIVERED');

  update public.parking_spaces ps
     set status = case when v_occupied then 'OCCUPIED'::space_status
                       when ps.status = 'MAINTENANCE' then 'MAINTENANCE'::space_status
                       else 'AVAILABLE'::space_status end
   where ps.id = new.parking_space_id
     and ps.status is distinct from (
       case when v_occupied then 'OCCUPIED'::space_status
            when ps.status = 'MAINTENANCE' then 'MAINTENANCE'::space_status
            else 'AVAILABLE'::space_status end);

  return new;
end;
$$;

create trigger parking_operations_sync_space
  after insert or update of status, parking_space_id on public.parking_operations
  for each row execute function public.sync_parking_space_status();

-- 3.7 Solo los items de servicio tipo PARKING generan operacion de parqueo.
create or replace function public.assert_parking_item()
returns trigger
language plpgsql
as $$
declare
  v_type service_type;
begin
  select s.service_type into v_type
  from public.order_items oi
  join public.services s on s.id = oi.service_id
  where oi.id = new.order_item_id;

  if v_type is distinct from 'PARKING' then
    raise exception 'Solo los order_items de un servicio tipo PARKING pueden tener parking_operation';
  end if;
  return new;
end;
$$;

create trigger parking_operations_require_parking_item
  before insert or update of order_item_id on public.parking_operations
  for each row execute function public.assert_parking_item();

-- 3.8 El empleado asignado debe tener rol VALET o DRIVER.
create or replace function public.assert_assignment_staff_role()
returns trigger
language plpgsql
as $$
declare
  v_role text;
begin
  select r.code into v_role
  from public.users u
  join public.roles r on r.id = u.role_id
  where u.id = new.staff_id and u.deleted_at is null;

  if v_role is null or v_role not in ('VALET', 'DRIVER') then
    raise exception 'El usuario % no tiene un rol de personal asignable (VALET / DRIVER)', new.staff_id;
  end if;
  return new;
end;
$$;

create trigger service_assignments_require_staff_role
  before insert or update of staff_id on public.service_assignments
  for each row execute function public.assert_assignment_staff_role();

-- 3.9 Transiciones validas de parking_operations (seccion 3.4).
create or replace function public.assert_parking_status_transition()
returns trigger
language plpgsql
as $$
declare
  v_allowed text[];
begin
  if new.status = old.status then
    return new;
  end if;

  v_allowed := case old.status
    when 'RECEIVED'          then array['PARKED','CANCELLED']
    when 'PARKED'            then array['EXIT_REQUESTED','CANCELLED']
    when 'EXIT_REQUESTED'    then array['READY_FOR_DELIVERY','CANCELLED']
    when 'READY_FOR_DELIVERY' then array['DELIVERED','CANCELLED']
    when 'DELIVERED'         then array['COMPLETED','CANCELLED']
    else array[]::text[]
  end;

  if not (new.status::text = any (v_allowed)) then
    raise exception 'Transicion de estado invalida en parking_operations: % -> %', old.status, new.status;
  end if;
  return new;
end;
$$;

create trigger parking_operations_status_transition
  before update of status on public.parking_operations
  for each row execute function public.assert_parking_status_transition();

-- 3.10 Transiciones validas de orders (seccion 3.4).
create or replace function public.assert_order_status_transition()
returns trigger
language plpgsql
as $$
declare
  v_allowed text[];
begin
  if new.status = old.status then
    return new;
  end if;

  v_allowed := case old.status
    when 'PENDING'     then array['IN_PROGRESS','CANCELLED']
    when 'IN_PROGRESS' then array['COMPLETED','CANCELLED']
    else array[]::text[]
  end;

  if not (new.status::text = any (v_allowed)) then
    raise exception 'Transicion de estado invalida en orders: % -> %', old.status, new.status;
  end if;
  return new;
end;
$$;

create trigger orders_status_transition
  before update of status on public.orders
  for each row execute function public.assert_order_status_transition();

-- 3.11 Transiciones validas de payments (seccion 3.4).
create or replace function public.assert_payment_status_transition()
returns trigger
language plpgsql
as $$
declare
  v_allowed text[];
begin
  if new.status = old.status then
    return new;
  end if;

  v_allowed := case old.status
    when 'PENDING'  then array['APPROVED','REJECTED']
    when 'APPROVED' then array['REFUNDED']
    else array[]::text[]
  end;

  if not (new.status::text = any (v_allowed)) then
    raise exception 'Transicion de estado invalida en payments: % -> %', old.status, new.status;
  end if;
  return new;
end;
$$;

create trigger payments_status_transition
  before update of status on public.payments
  for each row execute function public.assert_payment_status_transition();

-- 3.12 Transiciones validas de service_assignments (seccion 3.4).
create or replace function public.assert_assignment_status_transition()
returns trigger
language plpgsql
as $$
declare
  v_allowed text[];
begin
  if new.status = old.status then
    return new;
  end if;

  v_allowed := case old.status
    when 'PENDING'     then array['ASSIGNED','CANCELLED']
    when 'ASSIGNED'    then array['ACCEPTED','CANCELLED']
    when 'ACCEPTED'    then array['IN_PROGRESS','CANCELLED']
    when 'IN_PROGRESS' then array['COMPLETED','CANCELLED']
    else array[]::text[]
  end;

  if not (new.status::text = any (v_allowed)) then
    raise exception 'Transicion de estado invalida en service_assignments: % -> %', old.status, new.status;
  end if;
  return new;
end;
$$;

create trigger service_assignments_status_transition
  before update of status on public.service_assignments
  for each row execute function public.assert_assignment_status_transition();

-- 3.13 Inspecciones: una orden con servicio VALET o PARKING debe tener
--      inspeccion ENTRY antes de IN_PROGRESS y EXIT antes de COMPLETED.
create or replace function public.assert_inspections_before_transition()
returns trigger
language plpgsql
as $$
declare
  v_has_entry boolean;
  v_has_exit  boolean;
  v_needs     boolean;
begin
  if new.status is not distinct from old.status then
    return new;
  end if;

  select exists (
    select 1
    from public.order_items oi
    join public.services s on s.id = oi.service_id
    where oi.order_id = new.id
      and s.service_type in ('PARKING', 'VALET')
      and oi.status <> 'CANCELLED'
  ) into v_needs;

  if not v_needs then
    return new;
  end if;

  select
    exists (select 1 from public.vehicle_inspections vi
            where vi.order_id = new.id and vi.inspection_type = 'ENTRY'),
    exists (select 1 from public.vehicle_inspections vi
            where vi.order_id = new.id and vi.inspection_type = 'EXIT')
  into v_has_entry, v_has_exit;

  if new.status = 'IN_PROGRESS' and not v_has_entry then
    raise exception 'La orden % requiere inspeccion ENTRY antes de pasar a IN_PROGRESS', new.order_number;
  end if;

  if new.status = 'COMPLETED' and not v_has_exit then
    raise exception 'La orden % requiere inspeccion EXIT antes de completarse', new.order_number;
  end if;

  return new;
end;
$$;

create trigger orders_require_inspections
  before update of status on public.orders
  for each row execute function public.assert_inspections_before_transition();

-- ---------------------------------------------------------------------------
-- 4. Row Level Security
--
-- CLIENT   : solo sus propias ordenes, vehiculos, pagos y calificacion
-- personal : su sede
-- SUPERVISOR / SUPER_ADMIN : global
-- ---------------------------------------------------------------------------

alter table roles                        enable row level security;
alter table branches                     enable row level security;
alter table users                        enable row level security;
alter table vehicles                     enable row level security;
alter table services                     enable row level security;
alter table service_rates                enable row level security;
alter table coupons                      enable row level security;
alter table orders                       enable row level security;
alter table order_status_history         enable row level security;
alter table order_items                  enable row level security;
alter table parking_spaces               enable row level security;
alter table parking_operations           enable row level security;
alter table service_assignments          enable row level security;
alter table vehicle_inspections          enable row level security;
alter table vehicle_inspection_photos    enable row level security;
alter table damage_claims                enable row level security;
alter table payments                     enable row level security;
alter table ratings                      enable row level security;

-- Catalogo: lectura para cualquiera autenticado, escritura solo administracion.

create policy roles_select on roles for select to authenticated
  using (is_active or public.has_global_scope());
create policy roles_write on roles for all to authenticated
  using (public.has_global_scope()) with check (public.has_global_scope());

create policy branches_select on branches for select to authenticated
  using (is_active or public.has_global_scope());
create policy branches_write on branches for all to authenticated
  using (public.has_global_scope()) with check (public.has_global_scope());

create policy services_select on services for select to authenticated
  using (is_active or public.has_global_scope());
create policy services_write on services for all to authenticated
  using (public.has_global_scope()) with check (public.has_global_scope());

create policy service_rates_select on service_rates for select to authenticated
  using (public.can_access_branch(branch_id) or branch_id is null);
create policy service_rates_write on service_rates for all to authenticated
  using (public.has_global_scope()) with check (public.has_global_scope());

create policy coupons_select on coupons for select to authenticated
  using (is_active or public.has_global_scope());
create policy coupons_write on coupons for all to authenticated
  using (public.has_global_scope()) with check (public.has_global_scope());

-- users: cada uno se ve a si mismo; el personal ve la sede; admin ve todo.
create policy users_select on users for select to authenticated
  using (
    id = auth.uid()
    or public.has_global_scope()
    or (public.current_branch_id() is not null and branch_id = public.current_branch_id())
  );

create policy users_update_self on users for update to authenticated
  using (id = auth.uid())
  with check (id = auth.uid() and role_id = (select role_id from public.users where id = auth.uid()));

create policy users_write_admin on users for all to authenticated
  using (public.has_global_scope())
  with check (public.has_global_scope());

-- vehicles: el dueno, su sede o admin.
create policy vehicles_select on vehicles for select to authenticated
  using (
    user_id = auth.uid()
    or public.has_global_scope()
    or exists (
      select 1 from public.users u where u.id = vehicles.user_id
        and u.branch_id = public.current_branch_id()
    )
  );
create policy vehicles_insert on vehicles for insert to authenticated
  with check (user_id = auth.uid() or public.has_global_scope());
create policy vehicles_update on vehicles for update to authenticated
  using (user_id = auth.uid() or public.has_global_scope())
  with check (user_id = auth.uid() or public.has_global_scope());
create policy vehicles_delete on vehicles for delete to authenticated
  using (public.has_global_scope());

-- orders: cliente propio, personal de la sede, admin.
create policy orders_select on orders for select to authenticated
  using (user_id = auth.uid() or public.can_access_branch(branch_id));
create policy orders_insert on orders for insert to authenticated
  with check (user_id = auth.uid() or public.can_access_branch(branch_id));
create policy orders_update on orders for update to authenticated
  using (user_id = auth.uid() or public.can_access_branch(branch_id))
  with check (user_id = auth.uid() or public.can_access_branch(branch_id));
create policy orders_delete on orders for delete to authenticated
  using (public.has_global_scope());

-- Tablas dependientes de orders: se alcanza via orders para no duplicar reglas.
create policy order_items_select on order_items for select to authenticated
  using (exists (select 1 from public.orders o where o.id = order_items.order_id
                 and (o.user_id = auth.uid() or public.can_access_branch(o.branch_id))));
create policy order_items_write on order_items for all to authenticated
  using (exists (select 1 from public.orders o where o.id = order_items.order_id
                 and (o.user_id = auth.uid() or public.can_access_branch(o.branch_id))))
  with check (exists (select 1 from public.orders o where o.id = order_items.order_id
                      and (o.user_id = auth.uid() or public.can_access_branch(o.branch_id))));

create policy order_status_history_select on order_status_history for select to authenticated
  using (exists (select 1 from public.orders o where o.id = order_status_history.order_id
                 and (o.user_id = auth.uid() or public.can_access_branch(o.branch_id))));
create policy order_status_history_insert on order_status_history for insert to authenticated
  with check (exists (select 1 from public.orders o where o.id = order_status_history.order_id
                      and (o.user_id = auth.uid() or public.can_access_branch(o.branch_id))));

create policy payments_select on payments for select to authenticated
  using (exists (select 1 from public.orders o where o.id = payments.order_id
                 and (o.user_id = auth.uid() or public.can_access_branch(o.branch_id))));
create policy payments_write on payments for all to authenticated
  using (exists (select 1 from public.orders o where o.id = payments.order_id
                 and (o.user_id = auth.uid() or public.can_access_branch(o.branch_id))))
  with check (exists (select 1 from public.orders o where o.id = payments.order_id
                      and (o.user_id = auth.uid() or public.can_access_branch(o.branch_id))));

create policy vehicle_inspections_select on vehicle_inspections for select to authenticated
  using (exists (select 1 from public.orders o where o.id = vehicle_inspections.order_id
                 and (o.user_id = auth.uid() or public.can_access_branch(o.branch_id))));
create policy vehicle_inspections_write on vehicle_inspections for all to authenticated
  using (exists (select 1 from public.orders o where o.id = vehicle_inspections.order_id
                 and (o.user_id = auth.uid() or public.can_access_branch(o.branch_id))))
  with check (exists (select 1 from public.orders o where o.id = vehicle_inspections.order_id
                      and (o.user_id = auth.uid() or public.can_access_branch(o.branch_id))));

create policy vehicle_inspection_photos_select on vehicle_inspection_photos for select to authenticated
  using (exists (
    select 1 from public.vehicle_inspections vi
    join public.orders o on o.id = vi.order_id
    where vi.id = vehicle_inspection_photos.inspection_id
      and (o.user_id = auth.uid() or public.can_access_branch(o.branch_id))));
create policy vehicle_inspection_photos_write on vehicle_inspection_photos for all to authenticated
  using (exists (
    select 1 from public.vehicle_inspections vi
    join public.orders o on o.id = vi.order_id
    where vi.id = vehicle_inspection_photos.inspection_id
      and (o.user_id = auth.uid() or public.can_access_branch(o.branch_id))))
  with check (exists (
    select 1 from public.vehicle_inspections vi
    join public.orders o on o.id = vi.order_id
    where vi.id = vehicle_inspection_photos.inspection_id
      and (o.user_id = auth.uid() or public.can_access_branch(o.branch_id))));

create policy ratings_select on ratings for select to authenticated
  using (user_id = auth.uid() or public.has_global_scope()
         or (public.current_branch_id() is not null
             and exists (select 1 from public.orders o where o.id = ratings.order_id
                         and o.branch_id = public.current_branch_id())));
create policy ratings_insert on ratings for insert to authenticated
  with check (user_id = auth.uid() or public.has_global_scope());
create policy ratings_write on ratings for all to authenticated
  using (public.has_global_scope()) with check (public.has_global_scope());

create policy damage_claims_select on damage_claims for select to authenticated
  using (exists (select 1 from public.orders o where o.id = damage_claims.order_id
                 and (o.user_id = auth.uid() or public.can_access_branch(o.branch_id))));
create policy damage_claims_write on damage_claims for all to authenticated
  using (public.can_access_branch((select o.branch_id from public.orders o where o.id = damage_claims.order_id)))
  with check (public.can_access_branch((select o.branch_id from public.orders o where o.id = damage_claims.order_id)));

-- Parqueo: el personal opera los espacios de su sede.
create policy parking_spaces_select on parking_spaces for select to authenticated
  using (public.can_access_branch(branch_id));
create policy parking_spaces_write on parking_spaces for all to authenticated
  using (public.can_access_branch(branch_id))
  with check (public.can_access_branch(branch_id));

create policy parking_operations_select on parking_operations for select to authenticated
  using (exists (
    select 1 from public.order_items oi
    join public.orders o on o.id = oi.order_id
    where oi.id = parking_operations.order_item_id
      and (o.user_id = auth.uid() or public.can_access_branch(o.branch_id))));
create policy parking_operations_write on parking_operations for all to authenticated
  using (exists (
    select 1 from public.order_items oi
    join public.orders o on o.id = oi.order_id
    where oi.id = parking_operations.order_item_id
      and (o.user_id = auth.uid() or public.can_access_branch(o.branch_id))))
  with check (exists (
    select 1 from public.order_items oi
    join public.orders o on o.id = oi.order_id
    where oi.id = parking_operations.order_item_id
      and (o.user_id = auth.uid() or public.can_access_branch(o.branch_id))));

-- Asignaciones: el empleado ve las suyas; el resto, las de su sede.
create policy service_assignments_select on service_assignments for select to authenticated
  using (staff_id = auth.uid() or public.has_global_scope() or exists (
    select 1 from public.order_items oi
    join public.orders o on o.id = oi.order_id
    where oi.id = service_assignments.order_item_id
      and public.can_access_branch(o.branch_id)));
create policy service_assignments_write on service_assignments for all to authenticated
  using (staff_id = auth.uid() or public.has_global_scope() or exists (
    select 1 from public.order_items oi
    join public.orders o on o.id = oi.order_id
    where oi.id = service_assignments.order_item_id
      and public.can_access_branch(o.branch_id)))
  with check (public.has_global_scope() or staff_id = auth.uid() or exists (
    select 1 from public.order_items oi
    join public.orders o on o.id = oi.order_id
    where oi.id = service_assignments.order_item_id
      and public.can_access_branch(o.branch_id)));
