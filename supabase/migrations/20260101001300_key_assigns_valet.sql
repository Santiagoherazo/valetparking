-- ---------------------------------------------------------------------------
-- El KEY (parqueadero) deja el vehiculo a cargo de un valet.
--
-- El rol KEY ya podia estacionar (`parking.operate`) y ver el patio, pero no
-- podia crear la asignacion de servicio ni ver a quien se la asigna:
--
--   1. `service_assignments_write` exige `assignments.manage`, que KEY no tenia.
--      Sin el, el INSERT rebotaba con "new row violates row-level security
--      policy" aunque la UI lo pidiera bien.
--
--   2. La lista de valets sale de `users`, y `users_select` exige `users.view`
--      para ver compañeros de sede. KEY solo tiene `customers.view`, que esta
--      acotado a usuarios con rol CUSTOMER, asi que el selector de valets
--      llegaba vacío.
--
-- En vez de abrir `users.view` al KEY (eso le expondría `document_number`,
-- `phone` y `email` de los clientes de la sede) se expone una funcion que
-- devuelve solo los valets de su sede y solo tres columnas.
-- ---------------------------------------------------------------------------

-- 1. Permiso para crear asignaciones de servicio.

insert into role_permissions (role_id, permission_id)
select r.id, p.id
from roles r
cross join permissions p
where r.code = 'KEY'
  and p.code = 'assignments.manage'
on conflict do nothing;

-- 2. Valets asignables, sin abrir la tabla `users`.

create or replace function public.list_assignable_valets()
returns table (id uuid, name text, last_name text)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select u.id, u.name, u.last_name
  from public.users u
  join public.roles r on r.id = u.role_id
  where u.deleted_at is null
    and u.status = 'ACTIVE'
    and r.code = 'VALET'
    -- Solo quien ya puede ver asignaciones abre el catalogo de valets.
    and public.has_permission('assignments.view')
    -- `can_access_branch`: alcance global por `data.scope.global`, si no, solo
    -- los valets de la sede de quien pregunta.
    and public.can_access_branch(u.branch_id)
  order by u.name, u.last_name
$$;

comment on function public.list_assignable_valets() is
  'Valets ACTIVE que el usuario actual puede asignar: los de su sede, o todos si tiene data.scope.global. Solo id y nombre; no expone datos de clientes.';
