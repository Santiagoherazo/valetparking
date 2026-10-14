-- ============================================================================
-- 51. Corregir el rol primario de set_user_roles
-- ============================================================================
--
-- `set_user_roles` normalizaba con `array_agg(distinct upper(btrim(c)))`. En
-- PostgreSQL, un DISTINCT dentro de un agregado ordena el resultado, asi que
-- `v_codes[1]` (el rol primario) acababa siendo SIEMPRE el primero por orden
-- alfabetico (ADMIN < BANCO < DEVELOPER < KEY < VALET), no el que el admin
-- eligio de primero. La interfaz dice "el primero es el principal".
--
-- Aqui se deduplica conservando el orden de primera aparicion usando
-- `WITH ORDINALITY` y agrupando por codigo normalizado.
-- ============================================================================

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

  -- Normaliza: mayusculas, sin vacios, sin duplicados conservando el orden de
  -- la primera aparicion (el primero es el primario). `min(ord)` guarda la
  -- posicion original para ordenar el agregado.
  select array_agg(c order by first_ord)
  into v_codes
  from (
    select upper(btrim(item)) as c, min(ord) as first_ord
    from unnest(coalesce(p_role_codes, array[]::text[])) with ordinality as t(item, ord)
    where btrim(item) <> ''
    group by upper(btrim(item))
  ) s;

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
