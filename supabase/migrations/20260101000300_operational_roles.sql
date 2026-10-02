-- ============================================================================
-- Parking & Valet - Roles operativos + clientes sin cuenta
--
--   * users deja de ser 1:1 con auth.users: agrega auth_user_id (nullable).
--     El staff tiene cuenta (auth_user_id); los clientes son datos sin login.
--   * Roles de sistema: ADMIN, VALET, BANCO, KEY (+ CUSTOMER para clasificar
--     clientes que no inician sesion).
--   * Se remapean los usuarios existentes y se reotorgan permisos.
--
-- Convencion: para el staff se conserva users.id = auth.uid() (compatibilidad
-- con las politicas RLS existentes). auth_user_id marca si hay cuenta de login.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Desacoplar users de auth.users
-- ---------------------------------------------------------------------------

alter table public.users drop constraint if exists users_id_fkey;
alter table public.users alter column id set default extensions.gen_random_uuid();
alter table public.users add column if not exists auth_user_id uuid;

-- Todos los usuarios actuales tienen cuenta: enlazarlos.
update public.users set auth_user_id = id where auth_user_id is null;

-- Los clientes dejan de tener cuenta (pero conservan su registro y vehiculos).
create temp table _client_auth on commit drop as
  select u.id as user_id, u.auth_user_id
  from public.users u
  join public.roles r on r.id = u.role_id
  where r.code = 'CLIENT' and u.auth_user_id is not null;

update public.users set auth_user_id = null
where id in (select user_id from _client_auth);

delete from auth.users where id in (select auth_user_id from _client_auth);

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'users_auth_user_unique'
  ) then
    alter table public.users add constraint users_auth_user_unique unique (auth_user_id);
  end if;
  if not exists (
    select 1 from pg_constraint
    where conname = 'users_auth_user_fkey'
  ) then
    alter table public.users
      add constraint users_auth_user_fkey
      foreign key (auth_user_id) references auth.users (id) on delete set null;
  end if;
end;
$$;

comment on column public.users.auth_user_id is
  'Cuenta de Supabase Auth asociada. NULL = persona sin login (cliente).';

-- ---------------------------------------------------------------------------
-- 2. Alta de auth.users: setea auth_user_id (id se conserva = auth.uid())
-- ---------------------------------------------------------------------------

create or replace function public.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role_id    uuid;
  v_name       text;
  v_last_name  text;
  v_doc_type   document_type;
  v_doc_number text;
begin
  v_role_id := nullif(new.raw_user_meta_data ->> 'role_id', '')::uuid;

  if v_role_id is null then
    select id into v_role_id
    from public.roles
    where code = coalesce(nullif(new.raw_user_meta_data ->> 'role_code', ''), 'CUSTOMER');
  end if;

  if v_role_id is null then
    select id into v_role_id from public.roles where code = 'CUSTOMER';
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

  insert into public.users (id, auth_user_id, role_id, name, last_name, document_type, document_number, email, phone)
  values (
    new.id,
    new.id,
    v_role_id,
    v_name,
    v_last_name,
    v_doc_type,
    nullif(v_doc_number, ''),
    new.email,
    new.raw_user_meta_data ->> 'phone'
  )
  on conflict (id) do update set auth_user_id = excluded.auth_user_id;

  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Roles operativos
-- ---------------------------------------------------------------------------

insert into roles (code, name, is_system, description) values
  ('ADMIN',    'Administrador',  true, 'Administra toda la operacion'),
  ('VALET',    'Valet',          true, 'Traslada los vehiculos'),
  ('BANCO',    'Banco',          true, 'Recibe el vehiculo en el punto de trabajo'),
  ('KEY',      'Key',            true, 'Recibe el vehiculo en el parqueadero'),
  ('CUSTOMER', 'Cliente',        true, 'Cliente (datos, sin acceso)')
on conflict (code) do update set is_system = true, name = excluded.name, description = excluded.description;

-- Remapeo de usuarios existentes antes de borrar los roles viejos.
update public.users set role_id = (select id from roles where code = 'ADMIN')
where role_id in (select id from roles where code in ('SUPER_ADMIN', 'SUPERVISOR', 'CASHIER'));

update public.users set role_id = (select id from roles where code = 'VALET')
where role_id in (select id from roles where code = 'DRIVER');

update public.users set role_id = (select id from roles where code = 'CUSTOMER')
where role_id in (select id from roles where code = 'CLIENT');

-- ---------------------------------------------------------------------------
-- 4. Permisos de los nuevos roles
-- ---------------------------------------------------------------------------

delete from role_permissions
where role_id in (select id from roles where code in ('ADMIN', 'VALET', 'BANCO', 'KEY', 'CUSTOMER'));

-- ADMIN: todos los permisos.
insert into role_permissions (role_id, permission_id)
select r.id, p.id
from roles r
cross join permissions p
where r.code = 'ADMIN'
on conflict do nothing;

with mapping(role_code, perm_code) as (
  values
    -- VALET: traslada vehiculos.
    ('VALET', 'reports.dashboard'),
    ('VALET', 'orders.view'),
    ('VALET', 'parking.view'),
    ('VALET', 'parking.operate'),
    ('VALET', 'spaces.view'),
    ('VALET', 'inspections.view'),
    ('VALET', 'inspections.manage'),
    ('VALET', 'assignments.view'),
    ('VALET', 'assignments.manage'),
    ('VALET', 'customers.view'),
    ('VALET', 'work_points.view'),
    -- BANCO: recepcion en el punto de trabajo.
    ('BANCO', 'reports.dashboard'),
    ('BANCO', 'orders.view'),
    ('BANCO', 'orders.create'),
    ('BANCO', 'orders.manage'),
    ('BANCO', 'parking.view'),
    ('BANCO', 'spaces.view'),
    ('BANCO', 'inspections.view'),
    ('BANCO', 'inspections.manage'),
    ('BANCO', 'assignments.view'),
    ('BANCO', 'assignments.manage'),
    ('BANCO', 'customers.view'),
    ('BANCO', 'customers.manage'),
    ('BANCO', 'work_points.view'),
    ('BANCO', 'services.view'),
    -- KEY: recepcion/entrega en el parqueadero.
    ('KEY', 'reports.dashboard'),
    ('KEY', 'orders.view'),
    ('KEY', 'parking.view'),
    ('KEY', 'parking.operate'),
    ('KEY', 'spaces.view'),
    ('KEY', 'spaces.manage'),
    ('KEY', 'inspections.view'),
    ('KEY', 'inspections.manage'),
    ('KEY', 'assignments.view'),
    ('KEY', 'customers.view'),
    ('KEY', 'work_points.view')
)
insert into role_permissions (role_id, permission_id)
select r.id, p.id
from mapping m
join roles r on r.code = m.role_code
join permissions p on p.code = m.perm_code
on conflict do nothing;

-- ---------------------------------------------------------------------------
-- 5. Clientes sin sede: permitir su gestion sin alcance global
-- ---------------------------------------------------------------------------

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
    or (
      public.has_permission('customers.view')
      and role_id = (select id from roles where code = 'CUSTOMER')
    )
  );

drop policy if exists users_write_admin on users;
drop policy if exists users_write on users;
create policy users_write on users for all to authenticated
  using (
    public.has_permission('users.manage')
    or (public.has_permission('customers.manage')
        and role_id = (select id from roles where code = 'CUSTOMER'))
  )
  with check (
    public.has_permission('users.manage')
    or (public.has_permission('customers.manage')
        and role_id = (select id from roles where code = 'CUSTOMER'))
  );

drop policy if exists vehicles_select on vehicles;
create policy vehicles_select on vehicles for select to authenticated
  using (
    user_id = auth.uid()
    or (
      public.has_permission('customers.view')
      and (
        public.has_global_scope()
        or exists (
          select 1 from public.users u
          where u.id = vehicles.user_id
            and (
              u.branch_id = public.current_branch_id()
              or u.role_id = (select id from roles where code = 'CUSTOMER')
            )
        )
      )
    )
  );

drop policy if exists vehicles_insert on vehicles;
create policy vehicles_insert on vehicles for insert to authenticated
  with check (user_id = auth.uid() or public.has_permission('customers.manage'));

drop policy if exists vehicles_update on vehicles;
create policy vehicles_update on vehicles for update to authenticated
  using (user_id = auth.uid() or public.has_permission('customers.manage'))
  with check (user_id = auth.uid() or public.has_permission('customers.manage'));

drop policy if exists vehicles_delete on vehicles;
create policy vehicles_delete on vehicles for delete to authenticated
  using (public.has_permission('customers.manage'));

-- Borrar los roles heredados.
delete from roles where code in ('SUPER_ADMIN', 'SUPERVISOR', 'CASHIER', 'DRIVER', 'CLIENT');

comment on table roles is 'Catalogo dinamico de roles. ADMIN/VALET/BANCO/KEY/CUSTOMER son de sistema.';
