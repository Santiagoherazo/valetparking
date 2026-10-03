-- ============================================================================
-- Entrega del vehiculo (aviso de retiro + cobro en BANCO) y novedades
--
--   * `media_kind` agrega `DAMAGE` para la evidencia de una novedad/dano.
--   * `orders.delivered_by`: usuario que entrega/cobra el vehiculo (BANCO u
--     otra persona a quien delegue el cobro).
--   * BANCO pasa a operar el retiro y el cobro: necesita `parking.operate`
--     (mover el parqueo) y `payments.view`/`payments.manage` (efectivo o
--     transferencia).
-- ============================================================================

do $$ begin
  alter type media_kind add value if not exists 'DAMAGE';
exception when duplicate_object then null; end $$;

alter table public.orders
  add column if not exists delivered_by uuid references public.users (id) on delete set null;

comment on column public.orders.delivered_by is
  'Usuario que entrega/cobra el vehiculo al cliente (BANCO o persona delegada).';

with mapping(role_code, perm_code) as (
  values
    ('BANCO', 'parking.operate'),
    ('BANCO', 'payments.view'),
    ('BANCO', 'payments.manage')
)
insert into role_permissions (role_id, permission_id)
select r.id, p.id
from mapping m
join roles r on r.code = m.role_code
join permissions p on p.code = m.perm_code
on conflict do nothing;
