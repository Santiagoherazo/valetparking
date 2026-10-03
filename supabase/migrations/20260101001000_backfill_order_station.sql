-- ---------------------------------------------------------------------------
-- Backfill de `orders.station_id`
--
-- Las ordenes creadas antes de que existiera la columna (o sin estacion
-- asignada) quedaron a nivel de sede (`station_id is null`). Para que las
-- vistas por estacion las incluyan, se les asigna la estacion activa mas
-- antigua de su sede como punto de recepcion por defecto.
--
-- Idempotente: solo toca filas con `station_id is null`.
-- ---------------------------------------------------------------------------

with primary_station as (
  select distinct on (branch_id) branch_id, id
  from public.stations
  where is_active and branch_id is not null
  order by branch_id, created_at asc, code asc
)
update public.orders o
set station_id = ps.id
from primary_station ps
where o.station_id is null
  and o.branch_id = ps.branch_id;
