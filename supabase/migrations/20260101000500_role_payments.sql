-- ============================================================================
-- Ajustes de permisos para los flujos por rol
--
--   * VALET atiende la entrega y, cuando el punto ya cerro, cobra: necesita
--     operar pagos.
--   * KEY administra la salida y tambien puede cobrar.
-- ============================================================================

with mapping(role_code, perm_code) as (
  values
    ('VALET', 'payments.view'),
    ('VALET', 'payments.manage'),
    ('KEY',   'payments.view'),
    ('KEY',   'payments.manage')
)
insert into role_permissions (role_id, permission_id)
select r.id, p.id
from mapping m
join roles r on r.code = m.role_code
join permissions p on p.code = m.perm_code
on conflict do nothing;
