-- ============================================================================
-- 45. Parqueaderos, geocercas y seguimiento GPS del valet
-- ============================================================================
--
-- Hasta ahora una sede (`branches`) era el parqueadero, pero una sede puede
-- operar varios parqueaderos fisicos (patios) en direcciones distintas. Se
-- introduce `parking_lots`:
--
--   * `parking_lots`            entidad "parqueadero" de una sede, con
--                               geolocalizacion (geocerca: lat/lng + radio).
--   * `sectors.parking_lot_id`  un sector pertenece a un parqueadero.
--   * `parking_spaces`          idem para los espacios.
--   * `tracking_events`         bitacora de ubicacion del valet: cuando entra
--                               o sale de la geocerca de un parqueadero, con
--                               hora y coordenadas. La lee el banco.
--
-- Los permisos de `parking_lots` reutilizan los de `stations`
-- (`stations.view` / `stations.manage`): el mismo administrador gestiona los
-- dos catalogos, asi no hay que tocar el catalogo de permisos ni los roles.
-- ============================================================================

create table if not exists parking_lots (
  id         uuid             primary key default extensions.gen_random_uuid(),
  branch_id  uuid             not null references branches (id) on delete cascade,
  code       text             not null,
  name       text             not null,
  address    text,
  latitude   double precision,
  longitude  double precision,
  radius_m   integer          not null default 150 check (radius_m between 20 and 5000),
  is_active  boolean          not null default true,
  created_at timestamptz      not null default now(),
  updated_at timestamptz      not null default now(),
  constraint parking_lots_branch_code_unique unique (branch_id, code)
);

comment on table parking_lots is
  'Parqueadero fisico de una sede, con geocerca (lat/lng + radio) para el seguimiento del valet.';
comment on column parking_lots.radius_m is
  'Radio en metros de la geocerca: dentro de este radio el valet se considera en el parqueadero.';

create index if not exists parking_lots_branch_idx on parking_lots (branch_id) where is_active;

drop trigger if exists parking_lots_set_updated_at on parking_lots;
create trigger parking_lots_set_updated_at
  before update on parking_lots
  for each row execute function set_updated_at();

alter table public.parking_lots enable row level security;

drop policy if exists parking_lots_select on parking_lots;
create policy parking_lots_select on parking_lots
  for select to authenticated
  using (
    (select has_permission('stations.view'))
    and ((select has_global_scope()) or (branch_id = (select current_branch_id())))
  );

drop policy if exists parking_lots_write on parking_lots;
create policy parking_lots_write on parking_lots
  for all to authenticated
  using (
    (select has_permission('stations.manage'))
    and ((select has_global_scope()) or (branch_id = (select current_branch_id())))
  )
  with check (
    (select has_permission('stations.manage'))
    and ((select has_global_scope()) or (branch_id = (select current_branch_id())))
  );

-- ---------------------------------------------------------------------------
-- Relaciones: sectores y espacios pertenecen a un parqueadero
-- ---------------------------------------------------------------------------

alter table public.sectors
  add column if not exists parking_lot_id uuid references parking_lots (id) on delete set null;

create index if not exists sectors_parking_lot_idx
  on sectors (parking_lot_id) where parking_lot_id is not null;

alter table public.parking_spaces
  add column if not exists parking_lot_id uuid references parking_lots (id) on delete set null;

create index if not exists parking_spaces_parking_lot_idx
  on parking_spaces (parking_lot_id) where parking_lot_id is not null;

comment on column sectors.parking_lot_id is
  'Parqueadero al que pertenece el sector.';
comment on column parking_spaces.parking_lot_id is
  'Parqueadero al que pertenece el espacio.';

-- ---------------------------------------------------------------------------
-- 46. tracking_events: bitacora de ubicacion del valet
-- ---------------------------------------------------------------------------
--
-- El valet lleva el telefono encima; cuando cruza la geocerca de un parqueadero
-- se registra ENTER o EXIT, con la hora y las coordenadas. La orden es opcional
-- (el rastreo puede iniciar antes de tener una orden concreta), pero cuando el
-- banco pide la bitacora se filtra por las ordenes de su estacion/sede.
-- `branch_id` se denormaliza para que la RLS resuelva el alcance por sede sin
-- saltar a `orders`.
-- ---------------------------------------------------------------------------

create table if not exists tracking_events (
  id             uuid             primary key default extensions.gen_random_uuid(),
  order_id       uuid             references orders (id) on delete cascade,
  branch_id      uuid             references branches (id) on delete set null,
  user_id        uuid             references users (id) on delete set null,
  parking_lot_id uuid             references parking_lots (id) on delete set null,
  event_type     text             not null check (event_type in ('ENTER', 'EXIT')),
  latitude       double precision,
  longitude      double precision,
  accuracy_m     double precision,
  distance_m     double precision,
  occurred_at    timestamptz      not null default now(),
  created_at     timestamptz      not null default now()
);

comment on table tracking_events is
  'Bitacora de geocercas: entradas y salidas del valet a un parqueadero, con hora y coordenadas.';

create index if not exists tracking_events_order_idx
  on tracking_events (order_id, occurred_at desc);
create index if not exists tracking_events_branch_idx
  on tracking_events (branch_id, occurred_at desc);

alter table public.tracking_events enable row level security;

drop policy if exists tracking_events_select on tracking_events;
create policy tracking_events_select on tracking_events
  for select to authenticated
  using (
    (select has_permission('orders.view'))
    and ((select has_global_scope()) or (branch_id = (select current_branch_id())))
  );

drop policy if exists tracking_events_insert on tracking_events;
create policy tracking_events_insert on tracking_events
  for insert to authenticated
  with check (
    (select has_global_scope()) or (branch_id = (select current_branch_id()))
  );
