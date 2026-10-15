-- =====================================================================
-- 56. `users_update_self`: saca la autodefensa anti-escalada de la recursion.
--
-- S-5: la politica validaba el rol con `(select role_id from public.users where
--   id = auth.uid())` DENTRO de una politica de `users`. Postgres la rechaza con
--   "infinite recursion detected in policy": cualquier UPDATE propio lanzaba
--   42P17. No se noto porque la app casi no escribe en `users`, pero quien
--   "arreglara" el error quitando el WITH CHECK abriria la escalada a ADMIN.
--
--   Se mueve la comprobacion a helpers `security definer` (evitan la RLS, por
--   lo tanto la recursion y se blindan tambien `branch_id` y `status`: el
--   usuario solo puede editar sus propios datos de contacto, no su rol, su sede
--   ni su estado.
-- =====================================================================

create or replace function public.self_role_id()
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select u.role_id from public.users u where u.id = auth.uid()
$$;

create or replace function public.self_branch_id()
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select u.branch_id from public.users u where u.id = auth.uid()
$$;

create or replace function public.self_status()
returns user_status
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select u.status from public.users u where u.id = auth.uid()
$$;

comment on function public.self_role_id() is
  'Rol del usuario autenticado, sin disparar la RLS de users (helper anti-recursion).';
comment on function public.self_branch_id() is
  'Sede del usuario autenticado (helper anti-recursion para users_update_self).';
comment on function public.self_status() is
  'Estado del usuario autenticado, sin disparar la RLS de users.';

drop policy if exists users_update_self on users;
create policy users_update_self on users for update to authenticated
  using (id = auth.uid())
  with check (
    id = auth.uid()
    and role_id is not distinct from public.self_role_id()
    and branch_id is not distinct from public.self_branch_id()
    and status is not distinct from public.self_status()
  );

-- S-11: la politica legada `users_write` (mig. 3) dejaba a quien tiene
-- `customers.manage` (BANCO) escribir filas de `users` con rol CUSTOMER. Desde
-- la migracion 40 los clientes viven en `customers`, no en `users`, asi que ya
-- no aplica: la escritura de `users` queda solo para `users.manage`.
drop policy if exists users_write on users;
drop policy if exists users_write_admin on users;
create policy users_write_admin on users for all to authenticated
  using (public.has_permission('users.manage'))
  with check (public.has_permission('users.manage'));
