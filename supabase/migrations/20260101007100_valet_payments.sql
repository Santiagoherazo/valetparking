-- ============================================================================
-- El VALET cobra la entrega delegada
-- ----------------------------------------------------------------------------
-- `20260101000500_role_payments.sql` preveia otorgar a VALET y KEY
-- `payments.view` / `payments.manage` ("VALET atiende la entrega y, cuando el
-- punto ya cerro, cobra"), pero ese otorgamiento no llego a la base, igual que
-- le paso a BANCO con `20260101000800_delivery_and_incidents.sql` (brecha
-- cerrada despues en `20260101006600_field_roles_stations_and_bank_operate.sql`).
--
-- Consecuencia en la practica: el valet veia "Abonado $ 0" por cualquier orden
-- (faltaba `payments.view`) y, cuando le delegaban el cobro, el registro del
-- pago moria en RLS con 42501 "No tienes permiso para realizar esta accion"
-- (faltaba `payments.manage`). La entrega se confirmaba bien, pero el paso de
-- cobro del valet nunca pudo completarse.
--
-- KEY no recibe estos permisos: su pantalla no tiene flujo de cobro.
--
-- Idempotente: se puede correr varias veces.
-- ============================================================================

with mapping(role_code, perm_code) as (
  values
    ('VALET', 'payments.view'),
    ('VALET', 'payments.manage')
)
insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from mapping m
join public.roles r on r.code = m.role_code
join public.permissions p on p.code = m.perm_code
on conflict do nothing;
