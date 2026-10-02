-- ============================================================================
-- Parking & Valet - RBAC dinamico
--
-- Objetivo:
--   * Roles definibles por el administrador (sin CHECK de codigos fijos).
--   * Multi-rol por usuario + permisos individuales GRANT/DENY.
--   * Catalogo de permisos por modulo/accion.
--   * Puntos de trabajo (sedes/cliente servido, p.ej. restaurante "Mistura").
--   * Enforzamiento real en RLS via public.has_permission(code).
--
-- Compatibilidad: se preservan las funciones y el comportamiento actual
-- (propietario / sede / global) agregando la capa de permisos encima.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. roles: permitir codigos personalizados + metadatos
-- ---------------------------------------------------------------------------

do $$
declare
  v_name text;
begin
  for v_name in
    select con.conname
    from pg_constraint con
    join pg_class rel on rel.oid = con.conrelid
    join pg_namespace ns on ns.oid = rel.relnamespace
    where ns.nspname = 'public'
      and rel.relname = 'roles'
      and con.contype = 'c'
      and pg_get_constraintdef(con.oid) ilike '%code%'
  loop
    execute format('alter table public.roles drop constraint %I', v_name);
  end loop;
end;
$$;

alter table public.roles
  add column if not exists is_system   boolean not null default false,
  add column if not exists description text,
  add column if not exists priority    integer not null default 100;

comment on column public.roles.is_system is
  'Los roles de sistema no pueden eliminarse y sirven de arquetipo.';

-- ---------------------------------------------------------------------------
-- 2. permissions / role_permissions / user_permissions / user_roles
-- ---------------------------------------------------------------------------

create type permission_effect as enum ('GRANT', 'DENY');

create table if not exists permissions (
  id          uuid        primary key default extensions.gen_random_uuid(),
  code        text        not null unique,
  module      text        not null,
  action      text        not null,
  description text,
  is_active   boolean     not null default true,
  created_at  timestamptz not null default now()
);

comment on table permissions is
  'Catalogo de permisos con formato modulo.accion (p.ej. orders.manage).';

create table if not exists role_permissions (
  role_id       uuid        not null references roles (id) on delete cascade,
  permission_id uuid        not null references permissions (id) on delete cascade,
  created_at    timestamptz not null default now(),
  primary key (role_id, permission_id)
);

create table if not exists user_roles (
  user_id     uuid        not null references users (id) on delete cascade,
  role_id     uuid        not null references roles (id) on delete cascade,
  assigned_by uuid        references users (id) on delete set null,
  assigned_at timestamptz not null default now(),
  primary key (user_id, role_id)
);

comment on table user_roles is
  'Roles adicionales del usuario. El rol primario sigue viviendo en users.role_id.';

create table if not exists user_permissions (
  id            uuid              primary key default extensions.gen_random_uuid(),
  user_id       uuid              not null references users (id) on delete cascade,
  permission_id uuid              not null references permissions (id) on delete cascade,
  effect        permission_effect not null,
  created_at    timestamptz       not null default now(),
  constraint user_permissions_unique unique (user_id, permission_id)
);

comment on table user_permissions is
  'Permisos individuales. DENY gana sobre rol y sobre GRANT.';

create index if not exists user_roles_user_idx       on user_roles (user_id);
create index if not exists user_permissions_user_idx on user_permissions (user_id);

-- ---------------------------------------------------------------------------
-- 3. work_points / user_work_points
-- ---------------------------------------------------------------------------

create table if not exists work_points (
  id         uuid        primary key default extensions.gen_random_uuid(),
  branch_id  uuid        references branches (id) on delete set null,
  code       text        not null,
  name       text        not null,
  type       text,
  address    text,
  is_active  boolean     not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint work_points_code_unique unique (code)
);

comment on table work_points is
  'Punto de trabajo / cliente servido (restaurante, banco, hotel...). Puede asociarse a una sede.';

create index if not exists work_points_branch_idx on work_points (branch_id) where is_active;

create table if not exists user_work_points (
  user_id       uuid        not null references users (id) on delete cascade,
  work_point_id uuid        not null references work_points (id) on delete cascade,
  created_at    timestamptz not null default now(),
  primary key (user_id, work_point_id)
);

-- Orden asociada a un punto de trabajo (nullable: ordenes de sede sin punto).
alter table public.orders
  add column if not exists work_point_id uuid references work_points (id) on delete set null;

create index if not exists orders_work_point_idx on orders (work_point_id) where work_point_id is not null;

-- ---------------------------------------------------------------------------
-- 4. Catalogo de permisos
-- ---------------------------------------------------------------------------

insert into permissions (code, module, action, description) values
  ('data.scope.global',   'core',        'scope',  'Acceso a datos de todas las sedes'),
  ('reports.dashboard',   'reports',     'view',   'Ver el tablero de resumen'),
  ('reports.kpi',         'reports',     'view',   'Ver el catalogo de KPIs'),
  ('reports.financial',   'reports',     'view',   'Ver indicadores financieros'),
  ('orders.view',         'orders',      'view',   'Ver ordenes'),
  ('orders.create',       'orders',      'create', 'Crear ordenes'),
  ('orders.manage',       'orders',      'manage', 'Editar y cambiar estado de ordenes'),
  ('parking.view',        'parking',     'view',   'Ver operaciones de parqueo'),
  ('parking.operate',     'parking',     'manage', 'Operar parqueo (entrada / salida)'),
  ('spaces.view',         'spaces',      'view',   'Ver espacios'),
  ('spaces.manage',       'spaces',      'manage', 'Gestionar espacios'),
  ('payments.view',       'payments',    'view',   'Ver pagos'),
  ('payments.manage',     'payments',    'manage', 'Registrar y aprobar pagos'),
  ('payments.refund',     'payments',    'refund', 'Reembolsar pagos'),
  ('inspections.view',    'inspections', 'view',   'Ver inspecciones'),
  ('inspections.manage',  'inspections', 'manage', 'Registrar inspecciones'),
  ('assignments.view',    'assignments', 'view',   'Ver asignaciones'),
  ('assignments.manage',  'assignments', 'manage', 'Gestionar asignaciones'),
  ('customers.view',      'customers',   'view',   'Ver clientes y vehiculos'),
  ('customers.manage',    'customers',   'manage', 'Gestionar clientes y vehiculos'),
  ('services.view',       'catalog',     'view',   'Ver servicios y tarifas'),
  ('services.manage',     'catalog',     'manage', 'Gestionar servicios y tarifas'),
  ('coupons.view',        'catalog',     'view',   'Ver cupones'),
  ('coupons.manage',      'catalog',     'manage', 'Gestionar cupones'),
  ('users.view',          'users',       'view',   'Ver usuarios'),
  ('users.manage',        'users',       'manage', 'Crear y editar usuarios'),
  ('roles.view',          'roles',       'view',   'Ver roles y permisos'),
  ('roles.manage',        'roles',       'manage', 'Gestionar roles y permisos'),
  ('branches.view',       'branches',    'view',   'Ver parqueaderos / sedes'),
  ('branches.manage',     'branches',    'manage', 'Gestionar parqueaderos / sedes'),
  ('work_points.view',    'work_points', 'view',   'Ver puntos de trabajo'),
  ('work_points.manage',  'work_points', 'manage', 'Gestionar puntos de trabajo')
on conflict (code) do nothing;

-- Asegura la existencia de los roles de sistema.
insert into roles (code, name, is_system) values
  ('CLIENT',      'Cliente',              true),
  ('VALET',       'Valet',                true),
  ('DRIVER',      'Conductor',            true),
  ('CASHIER',     'Cajero',               true),
  ('SUPERVISOR',  'Supervisor',           true),
  ('SUPER_ADMIN', 'Super Administrador',  true)
on conflict (code) do update set is_system = true;

-- Permisos por rol de sistema (idempotente).
with mapping(role_code, perm_code) as (
  values
    -- Cliente: solo lectura de lo suyo + crear ordenes propias.
    ('CLIENT', 'reports.dashboard'),
    ('CLIENT', 'orders.view'),
    ('CLIENT', 'orders.create'),
    ('CLIENT', 'payments.view'),
    ('CLIENT', 'inspections.view'),
    ('CLIENT', 'customers.view'),
    -- Valet / Conductor: operacion de campo en su sede.
    ('VALET', 'reports.dashboard'),
    ('VALET', 'orders.view'),
    ('VALET', 'orders.create'),
    ('VALET', 'orders.manage'),
    ('VALET', 'parking.view'),
    ('VALET', 'parking.operate'),
    ('VALET', 'spaces.view'),
    ('VALET', 'inspections.view'),
    ('VALET', 'inspections.manage'),
    ('VALET', 'assignments.view'),
    ('VALET', 'assignments.manage'),
    ('VALET', 'customers.view'),
    ('DRIVER', 'reports.dashboard'),
    ('DRIVER', 'orders.view'),
    ('DRIVER', 'orders.create'),
    ('DRIVER', 'orders.manage'),
    ('DRIVER', 'parking.view'),
    ('DRIVER', 'parking.operate'),
    ('DRIVER', 'spaces.view'),
    ('DRIVER', 'inspections.view'),
    ('DRIVER', 'inspections.manage'),
    ('DRIVER', 'assignments.view'),
    ('DRIVER', 'assignments.manage'),
    ('DRIVER', 'customers.view'),
    -- Cajero: operacion + dinero.
    ('CASHIER', 'reports.dashboard'),
    ('CASHIER', 'reports.kpi'),
    ('CASHIER', 'reports.financial'),
    ('CASHIER', 'orders.view'),
    ('CASHIER', 'orders.create'),
    ('CASHIER', 'orders.manage'),
    ('CASHIER', 'parking.view'),
    ('CASHIER', 'spaces.view'),
    ('CASHIER', 'payments.view'),
    ('CASHIER', 'payments.manage'),
    ('CASHIER', 'payments.refund'),
    ('CASHIER', 'inspections.view'),
    ('CASHIER', 'customers.view'),
    ('CASHIER', 'customers.manage'),
    ('CASHIER', 'services.view'),
    ('CASHIER', 'coupons.view'),
    -- Supervisor: alcance global y gestion operativa.
    ('SUPERVISOR', 'data.scope.global'),
    ('SUPERVISOR', 'reports.dashboard'),
    ('SUPERVISOR', 'reports.kpi'),
    ('SUPERVISOR', 'reports.financial'),
    ('SUPERVISOR', 'orders.view'),
    ('SUPERVISOR', 'orders.create'),
    ('SUPERVISOR', 'orders.manage'),
    ('SUPERVISOR', 'parking.view'),
    ('SUPERVISOR', 'parking.operate'),
    ('SUPERVISOR', 'spaces.view'),
    ('SUPERVISOR', 'spaces.manage'),
    ('SUPERVISOR', 'payments.view'),
    ('SUPERVISOR', 'payments.manage'),
    ('SUPERVISOR', 'payments.refund'),
    ('SUPERVISOR', 'inspections.view'),
    ('SUPERVISOR', 'inspections.manage'),
    ('SUPERVISOR', 'assignments.view'),
    ('SUPERVISOR', 'assignments.manage'),
    ('SUPERVISOR', 'customers.view'),
    ('SUPERVISOR', 'customers.manage'),
    ('SUPERVISOR', 'services.view'),
    ('SUPERVISOR', 'services.manage'),
    ('SUPERVISOR', 'coupons.view'),
    ('SUPERVISOR', 'coupons.manage'),
    ('SUPERVISOR', 'users.view'),
    ('SUPERVISOR', 'users.manage'),
    ('SUPERVISOR', 'roles.view'),
    ('SUPERVISOR', 'branches.view'),
    ('SUPERVISOR', 'branches.manage'),
    ('SUPERVISOR', 'work_points.view'),
    ('SUPERVISOR', 'work_points.manage')
)
insert into role_permissions (role_id, permission_id)
select r.id, p.id
from mapping m
join roles r on r.code = m.role_code
join permissions p on p.code = m.perm_code
on conflict do nothing;

-- SUPER_ADMIN: todos los permisos.
insert into role_permissions (role_id, permission_id)
select r.id, p.id
from roles r
cross join permissions p
where r.code = 'SUPER_ADMIN'
on conflict do nothing;

-- ---------------------------------------------------------------------------
-- 5. Funciones de permisos
-- ---------------------------------------------------------------------------

create or replace function public.user_has_permission(p_uid uuid, p_code text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select
    p_uid is not null
    and exists (
      select 1 from public.users u
      where u.id = p_uid and u.deleted_at is null and u.status = 'ACTIVE'
    )
    and case
      when exists (
        select 1
        from public.user_permissions up
        join public.permissions p on p.id = up.permission_id
        where up.user_id = p_uid and p.code = p_code and up.effect = 'DENY'
      ) then false
      when exists (
        select 1
        from public.user_permissions up
        join public.permissions p on p.id = up.permission_id
        where up.user_id = p_uid and p.code = p_code and up.effect = 'GRANT'
      ) then true
      else exists (
        select 1
        from public.permissions p
        where p.code = p_code
          and (
            exists (
              select 1
              from public.users u
              join public.role_permissions rp on rp.role_id = u.role_id
              where u.id = p_uid and rp.permission_id = p.id
            )
            or exists (
              select 1
              from public.user_roles ur
              join public.role_permissions rp on rp.role_id = ur.role_id
              where ur.user_id = p_uid and rp.permission_id = p.id
            )
          )
      )
    end
$$;

comment on function public.user_has_permission(uuid, text) is
  'Permiso efectivo de un usuario: DENY > GRANT > roles (primario + adicionales).';

create or replace function public.has_permission(p_code text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select public.user_has_permission(auth.uid(), p_code)
$$;

create or replace function public.has_global_scope()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select public.has_permission('data.scope.global')
$$;

create or replace function public.can_access_branch(v_branch_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select
    public.has_global_scope()
    or (v_branch_id is not null and public.current_branch_id() = v_branch_id)
$$;

comment on function public.can_access_branch(uuid) is
  'Alcance global por permiso data.scope.global; el resto, solo su sede.';

-- Permisos efectivos del usuario actual (para gating en la UI).
create or replace function public.my_permissions()
returns setof text
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with base as (
    select p.code
    from public.permissions p
    where exists (
        select 1 from public.users u
        join public.role_permissions rp on rp.role_id = u.role_id
        where u.id = auth.uid() and rp.permission_id = p.id and p.is_active)
      or exists (
        select 1 from public.user_roles ur
        join public.role_permissions rp on rp.role_id = ur.role_id
        where ur.user_id = auth.uid() and rp.permission_id = p.id and p.is_active)
  ), grants as (
    select p.code from public.user_permissions up
    join public.permissions p on p.id = up.permission_id
    where up.user_id = auth.uid() and up.effect = 'GRANT' and p.is_active
  ), denies as (
    select p.code from public.user_permissions up
    join public.permissions p on p.id = up.permission_id
    where up.user_id = auth.uid() and up.effect = 'DENY'
  )
  select code from (select code from base union select code from grants) t
  where code not in (select code from denies)
$$;

comment on function public.my_permissions() is
  'Codigos de permiso efectivos del usuario autenticado (union de roles + GRANT - DENY).';

-- ---------------------------------------------------------------------------
-- 6. Alta de usuarios: respetar rol provisto por la Edge Function (admin)
-- ---------------------------------------------------------------------------

create or replace function public.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role_id   uuid;
  v_name      text;
  v_last_name text;
  v_doc_type  document_type;
  v_doc_number text;
begin
  v_role_id := nullif(new.raw_user_meta_data ->> 'role_id', '')::uuid;

  if v_role_id is null then
    select id into v_role_id
    from public.roles
    where code = coalesce(nullif(new.raw_user_meta_data ->> 'role_code', ''), 'CLIENT');
  end if;

  if v_role_id is null then
    select id into v_role_id from public.roles where code = 'CLIENT';
  end if;

  if v_role_id is null then
    raise exception 'No existe un rol para asignar al nuevo usuario.';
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
    v_role_id,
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

-- ---------------------------------------------------------------------------
-- 7. El staff asignable debe tener permiso de asignaciones
-- ---------------------------------------------------------------------------

create or replace function public.assert_assignment_staff_role()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.user_has_permission(new.staff_id, 'assignments.manage') then
    raise exception 'El usuario % no tiene permiso para recibir asignaciones (assignments.manage)', new.staff_id;
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- 8. RLS de las tablas nuevas y reescritura de politicas por permisos
-- ---------------------------------------------------------------------------

alter table public.permissions      enable row level security;
alter table public.role_permissions enable row level security;
alter table public.user_roles       enable row level security;
alter table public.user_permissions enable row level security;
alter table public.work_points      enable row level security;
alter table public.user_work_points enable row level security;

-- --- Catalogo de RBAC -------------------------------------------------------

drop policy if exists permissions_select on permissions;
create policy permissions_select on permissions for select to authenticated
  using (true);
drop policy if exists permissions_write on permissions;
create policy permissions_write on permissions for all to authenticated
  using (public.has_permission('roles.manage'))
  with check (public.has_permission('roles.manage'));

drop policy if exists role_permissions_select on role_permissions;
create policy role_permissions_select on role_permissions for select to authenticated
  using (public.has_permission('roles.view') or public.has_permission('roles.manage'));
drop policy if exists role_permissions_write on role_permissions;
create policy role_permissions_write on role_permissions for all to authenticated
  using (public.has_permission('roles.manage'))
  with check (public.has_permission('roles.manage'));

drop policy if exists user_roles_select on user_roles;
create policy user_roles_select on user_roles for select to authenticated
  using (user_id = auth.uid() or public.has_permission('users.view') or public.has_permission('users.manage'));
drop policy if exists user_roles_write on user_roles;
create policy user_roles_write on user_roles for all to authenticated
  using (public.has_permission('users.manage'))
  with check (public.has_permission('users.manage'));

drop policy if exists user_permissions_select on user_permissions;
create policy user_permissions_select on user_permissions for select to authenticated
  using (user_id = auth.uid() or public.has_permission('users.view') or public.has_permission('users.manage'));
drop policy if exists user_permissions_write on user_permissions;
create policy user_permissions_write on user_permissions for all to authenticated
  using (public.has_permission('users.manage'))
  with check (public.has_permission('users.manage'));

-- --- Roles / sedes / catalogos ---------------------------------------------

drop policy if exists roles_select on roles;
create policy roles_select on roles for select to authenticated
  using (is_active or public.has_permission('roles.view'));
drop policy if exists roles_write on roles;
create policy roles_write on roles for all to authenticated
  using (public.has_permission('roles.manage'))
  with check (public.has_permission('roles.manage'));

drop policy if exists branches_select on branches;
create policy branches_select on branches for select to authenticated
  using (is_active or public.has_permission('branches.view'));
drop policy if exists branches_write on branches;
create policy branches_write on branches for all to authenticated
  using (public.has_permission('branches.manage'))
  with check (public.has_permission('branches.manage'));

drop policy if exists services_select on services;
create policy services_select on services for select to authenticated
  using (is_active or public.has_permission('services.view'));
drop policy if exists services_write on services;
create policy services_write on services for all to authenticated
  using (public.has_permission('services.manage'))
  with check (public.has_permission('services.manage'));

drop policy if exists service_rates_select on service_rates;
create policy service_rates_select on service_rates for select to authenticated
  using (public.can_access_branch(branch_id) or branch_id is null);
drop policy if exists service_rates_write on service_rates;
create policy service_rates_write on service_rates for all to authenticated
  using (public.has_permission('services.manage'))
  with check (public.has_permission('services.manage'));

drop policy if exists coupons_select on coupons;
create policy coupons_select on coupons for select to authenticated
  using (is_active or public.has_permission('coupons.view'));
drop policy if exists coupons_write on coupons;
create policy coupons_write on coupons for all to authenticated
  using (public.has_permission('coupons.manage'))
  with check (public.has_permission('coupons.manage'));

-- --- Usuarios ---------------------------------------------------------------

drop policy if exists users_select on users;
create policy users_select on users for select to authenticated
  using (
    id = auth.uid()
    or (
      public.has_permission('users.view')
      and (
        public.has_global_scope()
        or (public.current_branch_id() is not null and branch_id = public.current_branch_id())
      )
    )
  );

drop policy if exists users_update_self on users;
create policy users_update_self on users for update to authenticated
  using (id = auth.uid())
  with check (id = auth.uid() and role_id = (select role_id from public.users where id = auth.uid()));

drop policy if exists users_write_admin on users;
create policy users_write_admin on users for all to authenticated
  using (public.has_permission('users.manage'))
  with check (public.has_permission('users.manage'));

-- --- Vehiculos --------------------------------------------------------------

drop policy if exists vehicles_select on vehicles;
create policy vehicles_select on vehicles for select to authenticated
  using (
    user_id = auth.uid()
    or (
      public.has_permission('customers.view')
      and (
        public.has_global_scope()
        or exists (select 1 from public.users u where u.id = vehicles.user_id
                   and u.branch_id = public.current_branch_id())
      )
    )
  );
drop policy if exists vehicles_insert on vehicles;
create policy vehicles_insert on vehicles for insert to authenticated
  with check (
    user_id = auth.uid()
    or (public.has_permission('customers.manage') and public.has_global_scope())
  );
drop policy if exists vehicles_update on vehicles;
create policy vehicles_update on vehicles for update to authenticated
  using (
    user_id = auth.uid()
    or (public.has_permission('customers.manage') and public.has_global_scope())
  )
  with check (
    user_id = auth.uid()
    or (public.has_permission('customers.manage') and public.has_global_scope())
  );
drop policy if exists vehicles_delete on vehicles;
create policy vehicles_delete on vehicles for delete to authenticated
  using (public.has_permission('customers.manage'));

-- --- Ordenes ----------------------------------------------------------------

drop policy if exists orders_select on orders;
create policy orders_select on orders for select to authenticated
  using (user_id = auth.uid() or (public.has_permission('orders.view') and public.can_access_branch(branch_id)));
drop policy if exists orders_insert on orders;
create policy orders_insert on orders for insert to authenticated
  with check (user_id = auth.uid() or (public.has_permission('orders.create') and public.can_access_branch(branch_id)));
drop policy if exists orders_update on orders;
create policy orders_update on orders for update to authenticated
  using (user_id = auth.uid() or (public.has_permission('orders.manage') and public.can_access_branch(branch_id)))
  with check (user_id = auth.uid() or (public.has_permission('orders.manage') and public.can_access_branch(branch_id)));
drop policy if exists orders_delete on orders;
create policy orders_delete on orders for delete to authenticated
  using (public.has_permission('orders.manage') and public.has_global_scope());

-- --- Tablas dependientes de orders ------------------------------------------

drop policy if exists order_items_select on order_items;
create policy order_items_select on order_items for select to authenticated
  using (exists (
    select 1 from public.orders o where o.id = order_items.order_id
      and (o.user_id = auth.uid() or (public.has_permission('orders.view') and public.can_access_branch(o.branch_id)))));
drop policy if exists order_items_write on order_items;
create policy order_items_write on order_items for all to authenticated
  using (exists (
    select 1 from public.orders o where o.id = order_items.order_id
      and (o.user_id = auth.uid() or (public.has_permission('orders.manage') and public.can_access_branch(o.branch_id)))))
  with check (exists (
    select 1 from public.orders o where o.id = order_items.order_id
      and (o.user_id = auth.uid() or (public.has_permission('orders.manage') and public.can_access_branch(o.branch_id)))));

drop policy if exists order_status_history_select on order_status_history;
create policy order_status_history_select on order_status_history for select to authenticated
  using (exists (
    select 1 from public.orders o where o.id = order_status_history.order_id
      and (o.user_id = auth.uid() or (public.has_permission('orders.view') and public.can_access_branch(o.branch_id)))));
drop policy if exists order_status_history_insert on order_status_history;
create policy order_status_history_insert on order_status_history for insert to authenticated
  with check (exists (
    select 1 from public.orders o where o.id = order_status_history.order_id
      and (o.user_id = auth.uid() or (public.has_permission('orders.manage') and public.can_access_branch(o.branch_id)))));

drop policy if exists payments_select on payments;
create policy payments_select on payments for select to authenticated
  using (exists (
    select 1 from public.orders o where o.id = payments.order_id
      and (o.user_id = auth.uid() or (public.has_permission('payments.view') and public.can_access_branch(o.branch_id)))));
drop policy if exists payments_write on payments;
create policy payments_write on payments for all to authenticated
  using (exists (
    select 1 from public.orders o where o.id = payments.order_id
      and (o.user_id = auth.uid() or (public.has_permission('payments.manage') and public.can_access_branch(o.branch_id)))))
  with check (exists (
    select 1 from public.orders o where o.id = payments.order_id
      and (o.user_id = auth.uid() or (public.has_permission('payments.manage') and public.can_access_branch(o.branch_id)))));

drop policy if exists vehicle_inspections_select on vehicle_inspections;
create policy vehicle_inspections_select on vehicle_inspections for select to authenticated
  using (exists (
    select 1 from public.orders o where o.id = vehicle_inspections.order_id
      and (o.user_id = auth.uid() or (public.has_permission('inspections.view') and public.can_access_branch(o.branch_id)))));
drop policy if exists vehicle_inspections_write on vehicle_inspections;
create policy vehicle_inspections_write on vehicle_inspections for all to authenticated
  using (exists (
    select 1 from public.orders o where o.id = vehicle_inspections.order_id
      and (o.user_id = auth.uid() or (public.has_permission('inspections.manage') and public.can_access_branch(o.branch_id)))))
  with check (exists (
    select 1 from public.orders o where o.id = vehicle_inspections.order_id
      and (o.user_id = auth.uid() or (public.has_permission('inspections.manage') and public.can_access_branch(o.branch_id)))));

drop policy if exists vehicle_inspection_photos_select on vehicle_inspection_photos;
create policy vehicle_inspection_photos_select on vehicle_inspection_photos for select to authenticated
  using (exists (
    select 1 from public.vehicle_inspections vi
    join public.orders o on o.id = vi.order_id
    where vi.id = vehicle_inspection_photos.inspection_id
      and (o.user_id = auth.uid() or (public.has_permission('inspections.view') and public.can_access_branch(o.branch_id)))));
drop policy if exists vehicle_inspection_photos_write on vehicle_inspection_photos;
create policy vehicle_inspection_photos_write on vehicle_inspection_photos for all to authenticated
  using (exists (
    select 1 from public.vehicle_inspections vi
    join public.orders o on o.id = vi.order_id
    where vi.id = vehicle_inspection_photos.inspection_id
      and (o.user_id = auth.uid() or (public.has_permission('inspections.manage') and public.can_access_branch(o.branch_id)))))
  with check (exists (
    select 1 from public.vehicle_inspections vi
    join public.orders o on o.id = vi.order_id
    where vi.id = vehicle_inspection_photos.inspection_id
      and (o.user_id = auth.uid() or (public.has_permission('inspections.manage') and public.can_access_branch(o.branch_id)))));

drop policy if exists damage_claims_select on damage_claims;
create policy damage_claims_select on damage_claims for select to authenticated
  using (exists (
    select 1 from public.orders o where o.id = damage_claims.order_id
      and (o.user_id = auth.uid() or (public.has_permission('orders.view') and public.can_access_branch(o.branch_id)))));
drop policy if exists damage_claims_write on damage_claims;
create policy damage_claims_write on damage_claims for all to authenticated
  using (exists (
    select 1 from public.orders o where o.id = damage_claims.order_id
      and (o.user_id = auth.uid() or (public.has_permission('orders.manage') and public.can_access_branch(o.branch_id)))))
  with check (exists (
    select 1 from public.orders o where o.id = damage_claims.order_id
      and (o.user_id = auth.uid() or (public.has_permission('orders.manage') and public.can_access_branch(o.branch_id)))));

drop policy if exists ratings_select on ratings;
create policy ratings_select on ratings for select to authenticated
  using (
    user_id = auth.uid()
    or (public.has_permission('customers.view')
        and (public.has_global_scope()
             or exists (select 1 from public.orders o where o.id = ratings.order_id
                        and o.branch_id = public.current_branch_id())))
  );
drop policy if exists ratings_insert on ratings;
create policy ratings_insert on ratings for insert to authenticated
  with check (user_id = auth.uid() or (public.has_permission('customers.manage') and public.has_global_scope()));
drop policy if exists ratings_write on ratings;
create policy ratings_write on ratings for all to authenticated
  using (public.has_permission('customers.manage'))
  with check (public.has_permission('customers.manage'));

-- --- Parqueo ----------------------------------------------------------------

drop policy if exists parking_spaces_select on parking_spaces;
create policy parking_spaces_select on parking_spaces for select to authenticated
  using (public.has_permission('spaces.view') and public.can_access_branch(branch_id));
drop policy if exists parking_spaces_write on parking_spaces;
create policy parking_spaces_write on parking_spaces for all to authenticated
  using (public.has_permission('spaces.manage') and public.can_access_branch(branch_id))
  with check (public.has_permission('spaces.manage') and public.can_access_branch(branch_id));

drop policy if exists parking_operations_select on parking_operations;
create policy parking_operations_select on parking_operations for select to authenticated
  using (exists (
    select 1 from public.order_items oi
    join public.orders o on o.id = oi.order_id
    where oi.id = parking_operations.order_item_id
      and (o.user_id = auth.uid() or (public.has_permission('parking.view') and public.can_access_branch(o.branch_id)))));
drop policy if exists parking_operations_write on parking_operations;
create policy parking_operations_write on parking_operations for all to authenticated
  using (exists (
    select 1 from public.order_items oi
    join public.orders o on o.id = oi.order_id
    where oi.id = parking_operations.order_item_id
      and (o.user_id = auth.uid() or (public.has_permission('parking.operate') and public.can_access_branch(o.branch_id)))))
  with check (exists (
    select 1 from public.order_items oi
    join public.orders o on o.id = oi.order_id
    where oi.id = parking_operations.order_item_id
      and (o.user_id = auth.uid() or (public.has_permission('parking.operate') and public.can_access_branch(o.branch_id)))));

-- --- Asignaciones -----------------------------------------------------------

drop policy if exists service_assignments_select on service_assignments;
create policy service_assignments_select on service_assignments for select to authenticated
  using (
    staff_id = auth.uid()
    or (public.has_permission('assignments.view') and exists (
      select 1 from public.order_items oi
      join public.orders o on o.id = oi.order_id
      where oi.id = service_assignments.order_item_id
        and public.can_access_branch(o.branch_id)))
  );
drop policy if exists service_assignments_write on service_assignments;
create policy service_assignments_write on service_assignments for all to authenticated
  using (
    staff_id = auth.uid()
    or (public.has_permission('assignments.manage') and exists (
      select 1 from public.order_items oi
      join public.orders o on o.id = oi.order_id
      where oi.id = service_assignments.order_item_id
        and public.can_access_branch(o.branch_id)))
  )
  with check (
    staff_id = auth.uid()
    or (public.has_permission('assignments.manage') and exists (
      select 1 from public.order_items oi
      join public.orders o on o.id = oi.order_id
      where oi.id = service_assignments.order_item_id
        and public.can_access_branch(o.branch_id)))
  );

-- --- Puntos de trabajo ------------------------------------------------------

drop policy if exists work_points_select on work_points;
create policy work_points_select on work_points for select to authenticated
  using (public.has_permission('work_points.view') and public.can_access_branch(branch_id));
drop policy if exists work_points_write on work_points;
create policy work_points_write on work_points for all to authenticated
  using (public.has_permission('work_points.manage') and public.can_access_branch(branch_id))
  with check (public.has_permission('work_points.manage') and public.can_access_branch(branch_id));

drop policy if exists user_work_points_select on user_work_points;
create policy user_work_points_select on user_work_points for select to authenticated
  using (user_id = auth.uid() or public.has_permission('users.view') or public.has_permission('users.manage'));
drop policy if exists user_work_points_write on user_work_points;
create policy user_work_points_write on user_work_points for all to authenticated
  using (public.has_permission('users.manage'))
  with check (public.has_permission('users.manage'));

-- ---------------------------------------------------------------------------
-- 9. updated_at para work_points
-- ---------------------------------------------------------------------------

drop trigger if exists work_points_set_updated_at on public.work_points;
create trigger work_points_set_updated_at before update on public.work_points
  for each row execute function public.set_updated_at();
