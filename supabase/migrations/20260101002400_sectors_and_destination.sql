-- =====================================================================
-- 24. Sectores y destino del vehiculo
-- =====================================================================
--
-- El banco registra a donde va el vehiculo: al restaurante que el cliente va a
-- visitar y al sector del patio en el que se aparca.
--
--  * `sectors`                      catalogo de sectores, uno por sede.
--  * `orders.destination_station_id` restaurante (otra estacion de la sede).
--  * `orders.sector_id`             sector asignado a la orden.
--  * `stations.default_sector_id`   sector que trae por defecto cada banco: el
--    form del banco lo rellena al cargar y el operador puede cambiarlo.
--
-- `station_id` de la orden NO cambia: sigue siendo el banco donde se recibio,
-- asi la lista "mis vehiculos" del banco y el filtro por estacion siguen
-- funcionando igual.
--
-- Los permisos de `sectors` reutilizan los de `stations`
-- (`stations.view` / `stations.manage`): los dos catalogos los maneja el mismo
-- administrador y los dos los lee el banco, asi no hay que tocar el catalogo de
-- permisos ni los roles.
-- =====================================================================

create table if not exists sectors (
  id         uuid        primary key default extensions.gen_random_uuid(),
  branch_id  uuid        not null references branches (id) on delete cascade,
  code       text        not null,
  name       text        not null,
  is_active  boolean     not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint sectors_code_unique unique (code)
);

comment on table sectors is
  'Sector del patio por sede. El banco lo trae por defecto desde su estacion.';

create index if not exists sectors_branch_idx on sectors (branch_id) where is_active;

drop trigger if exists sectors_set_updated_at on sectors;
create trigger sectors_set_updated_at
  before update on sectors
  for each row execute function set_updated_at();

alter table public.sectors enable row level security;

drop policy if exists sectors_select on sectors;
create policy sectors_select on sectors
  for select to authenticated
  using (
    (select has_permission('stations.view'))
    and ((select has_global_scope()) or (branch_id = (select current_branch_id())))
  );

drop policy if exists sectors_write on sectors;
create policy sectors_write on sectors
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
-- Destino de la orden
-- ---------------------------------------------------------------------------

alter table public.orders
  add column if not exists destination_station_id uuid references stations (id) on delete set null;

alter table public.orders
  add column if not exists sector_id uuid references sectors (id) on delete set null;

create index if not exists orders_destination_station_idx
  on orders (destination_station_id) where destination_station_id is not null;
create index if not exists orders_sector_idx
  on orders (sector_id) where sector_id is not null;

comment on column orders.destination_station_id is
  'Restaurante / punto al que va el cliente. El banco lo elige en el formulario.';
comment on column orders.sector_id is
  'Sector del patio asignado. Viene por defecto de la estacion del banco.';

-- ---------------------------------------------------------------------------
-- Sector por defecto de cada estacion
-- ---------------------------------------------------------------------------

alter table public.stations
  add column if not exists default_sector_id uuid references sectors (id) on delete set null;

create index if not exists stations_default_sector_idx
  on stations (default_sector_id) where default_sector_id is not null;

comment on column stations.default_sector_id is
  'Sector que se preselecciona en el form del banco de esa estacion.';

-- ---------------------------------------------------------------------------
-- Datos de arranque: dos sectores por sede y el sector por defecto de los
-- bancos que ya existen (para que la pantalla funcione sin configurar nada).
-- ---------------------------------------------------------------------------

insert into sectors (branch_id, code, name)
select b.id, b.code || '-A', 'Sector A'
from branches b
on conflict (code) do nothing;

insert into sectors (branch_id, code, name)
select b.id, b.code || '-B', 'Sector B'
from branches b
on conflict (code) do nothing;

update stations s
set default_sector_id = (
  select sec.id from sectors sec
  where sec.branch_id = s.branch_id
  order by sec.code
  limit 1
)
where s.type = 'BANK'
  and s.default_sector_id is null
  and s.branch_id is not null;
