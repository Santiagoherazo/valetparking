-- ---------------------------------------------------------------------------
-- El valet elige el parqueadero al recibir las llaves
--
-- El vehiculo no siempre entra al mismo parqueadero: la sede puede tener varios
-- (P1, P2, P3...). El valet es quien sabe a cual va, asi que se le pregunta al
-- recibir las llaves y se guarda en `parking_operations.parking_lot_id`.
--
-- Se agrega la columna `parking_lot_id` a `parking_operations` para registrar
-- donde quedo el vehiculo. El `parking_space_id` (plaza) se sigue usando para
-- indicar la plaza exacta dentro del parqueadero cuando aplique.
-- ---------------------------------------------------------------------------

alter table public.parking_operations
  add column if not exists parking_lot_id uuid references public.parking_lots (id) on delete set null;

create index if not exists parking_operations_parking_lot_idx
  on public.parking_operations (parking_lot_id) where parking_lot_id is not null;

comment on column public.parking_operations.parking_lot_id is
  'Parqueadero elegido por el valet al recibir las llaves (puede ser uno de varios de la sede).';
