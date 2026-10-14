-- ============================================================================
-- 47. Rol DEVELOPER (superusuario de desarrollo)
-- ============================================================================
--
-- Rol de sistema con TODOS los permisos (igual que ADMIN), pensado para
-- cuentas de prueba/observacion: sirve para iniciar sesion, probar las
-- notificaciones y ver el movimiento completo de la app. Incluye
-- `data.scope.global`, asi que ve todas las sedes.
--
-- La migracion 04000 (split de clientes) volvio a fijar los codigos de rol en
-- la constraint `roles_code_check` y en el trigger `handle_new_auth_user`;
-- aqui se agrega DEVELOPER en ambos, ademas del rol y sus permisos.
--
-- No sustituye a ADMIN: es un arquetipo mas del catalogo dinamico de roles.
-- ============================================================================

-- 1) Permitir el codigo DEVELOPER (y conservar los vigentes, incluidos
--    CUSTOMER/CLIENT que la migracion 04000 mantiene como filas del catalogo).
alter table public.roles drop constraint if exists roles_code_check;
alter table public.roles
  add constraint roles_code_check
  check (code in ('ADMIN', 'DEVELOPER', 'VALET', 'DRIVER', 'CASHIER', 'SUPERVISOR', 'KEY', 'BANCO', 'CUSTOMER', 'CLIENT'));

-- 2) El alta de cuentas (auth.users -> public.users) tambien debe aceptarlo.
create or replace function public.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role_id    uuid;
  v_role_code  text;
  v_name       text;
  v_last_name  text;
  v_doc_type   public.document_type;
  v_doc_number text;
begin
  v_role_id := nullif(new.raw_user_meta_data ->> 'role_id', '')::uuid;
  if v_role_id is null then
    v_role_code := upper(coalesce(nullif(new.raw_user_meta_data ->> 'role_code', ''), ''));
    select id into v_role_id
    from public.roles
    where code = v_role_code
      and code in ('ADMIN', 'DEVELOPER', 'VALET', 'BANCO', 'KEY', 'SUPERVISOR', 'CASHIER', 'DRIVER');
  end if;
  if v_role_id is null then
    raise exception 'No se puede crear una cuenta: se requiere un rol de staff (ADMIN, DEVELOPER, VALET, BANCO, KEY)';
  end if;
  select code into v_role_code from public.roles where id = v_role_id;
  if v_role_code not in ('ADMIN', 'DEVELOPER', 'VALET', 'BANCO', 'KEY', 'SUPERVISOR', 'CASHIER', 'DRIVER') then
    raise exception 'Solo el staff puede tener una cuenta de acceso';
  end if;
  v_name := coalesce(new.raw_user_meta_data ->> 'name', split_part(coalesce(new.email, ''), '@', 1));
  v_last_name := coalesce(new.raw_user_meta_data ->> 'last_name', '');
  v_doc_number := new.raw_user_meta_data ->> 'document_number';
  if v_doc_number is not null and v_doc_number <> '' then
    begin
      v_doc_type := coalesce(nullif(new.raw_user_meta_data ->> 'document_type', ''), 'CC')::public.document_type;
    exception when others then v_doc_type := 'OTHER'; end;
  end if;
  insert into public.users (id, auth_user_id, role_id, name, last_name, document_type, document_number, email, phone)
  values (new.id, new.id, v_role_id, v_name, v_last_name, v_doc_type, nullif(v_doc_number, ''), new.email, new.raw_user_meta_data ->> 'phone')
  on conflict (id) do update set auth_user_id = excluded.auth_user_id;
  return new;
end;
$$;

-- 3) El rol y todos los permisos del catalogo.
insert into public.roles (code, name, is_system, description, priority)
values ('DEVELOPER', 'Desarrollador', true, 'Superusuario de desarrollo (todos los permisos)', 10)
on conflict (code) do update
  set name        = excluded.name,
      is_system    = true,
      description = excluded.description;

insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from public.roles r
cross join public.permissions p
where r.code = 'DEVELOPER'
on conflict do nothing;
