-- ============================================================================
-- Permiso `push.send`: disparar avisos push a otros usuarios
--
-- El KEY (al dar salida al vehiculo) y el VALET (novedad en una entrega) llaman
-- a la Edge Function `push-send`, que solo aceptaba llamadores con
-- `orders.manage` o `users.manage`: ADMIN y BANCO. Los avisos del KEY y del
-- VALET salian con 403 "No autorizado" y, como `notifyPush` es best-effort, la
-- falla era silenciosa: el valet nunca recibia a donde llevar el vehiculo.
--
-- Se agrega un permiso acotado a esto en vez de abrirles `orders.manage`, que
-- es amplio (editar ordenes, pagos, medios, clientes).
--
-- Idempotente: se puede correr varias veces.
-- ============================================================================

insert into public.permissions (code, module, action, description)
values ('push.send', 'push', 'send', 'Enviar avisos push a otros usuarios')
on conflict (code) do nothing;

with mapping(role_code) as (
  values ('KEY'), ('VALET'), ('BANCO')
)
insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from mapping m
join public.roles r on r.code = m.role_code
join public.permissions p on p.code = 'push.send'
on conflict do nothing;
