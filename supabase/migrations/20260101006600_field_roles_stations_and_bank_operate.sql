-- ============================================================================
-- Cierre de brechas de permisos de los roles de campo
--
--   * Las politicas RLS de `stations` exigen `stations.view`, pero en algunas
--     bases el renombrado desde `work_points.view` quedo a medias y los roles
--     de campo conservan el permiso viejo. Resultado: la lista de estaciones
--     (restaurante de recogida y destino del retiro) salia vacia para el BANCO.
--   * El BANCO solicita el retiro (mueve la operacion de parqueo) y cobra la
--     entrega: necesita `parking.operate` y `payments.view` / `payments.manage`.
--     Ya estaba previsto en `20260101000800_delivery_and_incidents.sql`, pero el
--     otorgamiento no llego a la base; sin el, la actualizacion de
--     `parking_operations` la filtraba RLS en silencio (0 filas, sin error).
--
-- Idempotente: se puede correr varias veces.
-- ============================================================================

with mapping(role_code, perm_code) as (
  values
    ('BANCO', 'stations.view'),
    ('VALET', 'stations.view'),
    ('KEY',   'stations.view'),
    ('BANCO', 'parking.operate'),
    ('BANCO', 'payments.view'),
    ('BANCO', 'payments.manage')
)
insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from mapping m
join public.roles r on r.code = m.role_code
join public.permissions p on p.code = m.perm_code
on conflict do nothing;
