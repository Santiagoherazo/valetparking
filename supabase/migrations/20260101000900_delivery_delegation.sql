-- ============================================================================
-- Delegacion de la entrega del vehiculo
--
--   * `orders.delivery_assigned_to`: persona (normalmente un VALET) a quien el
--     BANCO delega la entrega/cobro. Mientras este asignada, al valet se le
--     habilita la entrega en su pantalla.
--   * VALET necesita `orders.manage` para marcar delivered_by y cerrar el item.
-- ============================================================================

alter table public.orders
  add column if not exists delivery_assigned_to uuid references public.users (id) on delete set null;

alter table public.orders
  add column if not exists delivery_assigned_at timestamptz;

comment on column public.orders.delivery_assigned_to is
  'Persona a la que el BANCO delego la entrega/cobro del vehiculo.';

with mapping(role_code, perm_code) as (
  values
    ('VALET', 'orders.manage')
)
insert into role_permissions (role_id, permission_id)
select r.id, p.id
from mapping m
join roles r on r.code = m.role_code
join permissions p on p.code = m.perm_code
on conflict do nothing;
