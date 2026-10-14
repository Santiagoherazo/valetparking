-- ============================================================================
-- 48. Multirol
--
-- El esquema ya soporta varios roles por usuario: `users.role_id` es el rol
-- primario (el espacio de trabajo por defecto) y `user_roles` guarda los roles
-- adicionales. `user_has_permission()` / `my_permissions()` ya unen ambos.
--
-- Faltaba, en cambio, una via limpia para (a) que el propio usuario conozca el
-- conjunto de roles habilitados y (b) que un administrador asigne varios roles
-- de forma atomica. Este archivo agrega ambas funciones.
-- ============================================================================

-- Roles del usuario autenticado: primario + adicionales, sin duplicados.
create or replace function public.my_roles()
returns setof text
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select r.code
  from public.roles r
  where r.id = (select role_id from public.users where id = auth.uid())
  union
  select r.code
  from public.user_roles ur
  join public.roles r on r.id = ur.role_id
  where ur.user_id = auth.uid()
$$;

comment on function public.my_roles() is
  'Codigos de los roles habilitados del usuario autenticado (primario + adicionales).';

-- Reemplaza los roles de un usuario. El primero de la lista queda como rol
-- primario (`users.role_id`) y el resto como roles adicionales (`user_roles`).
-- Requiere el permiso users.manage.
create or replace function public.set_user_roles(p_user_id uuid, p_role_codes text[])
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_primary uuid;
  v_id      uuid;
  v_code    text;
  v_codes   text[];
  v_extra   text[];
begin
  if not public.has_permission('users.manage') then
    raise exception 'No autorizado para gestionar roles' using errcode = '42501';
  end if;

  -- Normaliza: mayusculas, sin vacios, sin duplicados (conserva el orden).
  select array_agg(distinct upper(btrim(c)))
  into v_codes
  from unnest(coalesce(p_role_codes, array[]::text[])) as c
  where btrim(c) <> '';

  if v_codes is null or array_length(v_codes, 1) is null then
    raise exception 'Debe asignar al menos un rol';
  end if;

  select id into v_primary from public.roles where code = v_codes[1];
  if v_primary is null then
    raise exception 'Rol desconocido: %', v_codes[1];
  end if;

  update public.users set role_id = v_primary where id = p_user_id;
  if not found then
    raise exception 'Usuario no encontrado';
  end if;

  delete from public.user_roles where user_id = p_user_id;

  v_extra := v_codes[2:array_upper(v_codes, 1)];
  foreach v_code in array v_extra loop
    select id into v_id from public.roles where code = v_code;
    if v_id is null then
      raise exception 'Rol desconocido: %', v_code;
    end if;
    insert into public.user_roles (user_id, role_id)
    values (p_user_id, v_id)
    on conflict do nothing;
  end loop;
end
$$;

comment on function public.set_user_roles(uuid, text[]) is
  'Reemplaza los roles de un usuario: el primero es el primario y el resto adicionales.';
