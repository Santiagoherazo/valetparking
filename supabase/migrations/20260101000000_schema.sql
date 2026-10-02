-- ============================================================================
-- Parking & Valet - Esquema base (18 tablas)
-- Fuente: "Parking_Modelo_Datos_y_KPIs" v1.0, seccion 3 (modelo de datos mejorado)
--
-- 11 tablas AJUSTADA + 7 tablas NUEVA = 18
-- Nombres en ingles / snake_case / plural, segun el hallazgo #1 del documento.
-- ============================================================================

create extension if not exists pgcrypto with schema extensions;
create extension if not exists pg_trgm with schema extensions;

-- ---------------------------------------------------------------------------
-- Enums
-- ---------------------------------------------------------------------------

create type user_status            as enum ('ACTIVE', 'SUSPENDED', 'BLOCKED');
create type document_type          as enum ('CC', 'CE', 'NIT', 'PASSPORT', 'OTHER');
create type vehicle_type           as enum ('CAR', 'SUV', 'MOTORCYCLE', 'VAN', 'TRUCK');
create type vehicle_status         as enum ('ACTIVE', 'INACTIVE');
create type service_type           as enum ('PARKING', 'VALET', 'DRIVER', 'OTHER');
create type billing_unit           as enum ('FIXED', 'HOUR', 'DAY');
create type coupon_type            as enum ('PERCENT', 'AMOUNT');
create type order_status           as enum ('PENDING', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED');
create type order_source           as enum ('APP', 'WEB', 'WALK_IN', 'PHONE');
create type order_item_status      as enum ('ACTIVE', 'COMPLETED', 'CANCELLED');
create type space_type             as enum ('STANDARD', 'VIP', 'MOTORCYCLE', 'EV', 'ACCESSIBLE');
create type space_status           as enum ('AVAILABLE', 'OCCUPIED', 'RESERVED', 'MAINTENANCE');
create type parking_operation_status as enum (
  'RECEIVED', 'PARKED', 'EXIT_REQUESTED', 'READY_FOR_DELIVERY',
  'DELIVERED', 'COMPLETED', 'CANCELLED'
);
create type assignment_role        as enum ('VALET', 'DRIVER');
create type assignment_status      as enum (
  'PENDING', 'ASSIGNED', 'ACCEPTED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'
);
create type inspection_type        as enum ('ENTRY', 'EXIT');
create type photo_type             as enum (
  'FRONT', 'BACK', 'LEFT', 'RIGHT', 'INTERIOR', 'DASHBOARD', 'OTHER'
);
create type payment_method         as enum ('CASH', 'CARD', 'PSE', 'TRANSFER', 'WALLET');
create type payment_status         as enum ('PENDING', 'APPROVED', 'REJECTED', 'REFUNDED');
create type damage_claim_status    as enum ('OPEN', 'IN_REVIEW', 'APPROVED', 'REJECTED', 'PAID');

-- ---------------------------------------------------------------------------
-- 1. roles (NUEVA)
-- ---------------------------------------------------------------------------

create table roles (
  id          uuid        primary key default extensions.gen_random_uuid(),
  code        text        not null unique
                        check (code in ('CLIENT','VALET','DRIVER','CASHIER','SUPERVISOR','SUPER_ADMIN')),
  name        text        not null,
  is_active   boolean     not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

comment on table roles is 'Catalogo de roles. Reemplaza el enum/role_id suelto de users.';

-- ---------------------------------------------------------------------------
-- 2. branches (NUEVA)
-- ---------------------------------------------------------------------------

create table branches (
  id              uuid        primary key default extensions.gen_random_uuid(),
  code            text        not null unique,
  name            text        not null,
  city            text,
  address         text,
  total_capacity  integer     not null default 0 check (total_capacity >= 0),
  timezone        text        not null default 'America/Bogota',
  is_active       boolean     not null default true,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

comment on table branches is 'Sedes / parqueaderos. Habilita KPIs por sede y operacion multi-sucursal.';

-- ---------------------------------------------------------------------------
-- 3. users (AJUSTADA)
-- id == auth.users.id: Supabase Auth es la fuente de identidad y esta tabla
-- guarda el perfil de dominio. Ver hallazgo #7 del documento.
-- branch_id es un añadido de implementacion: sin el no se puede hacer RLS por sede.
-- ---------------------------------------------------------------------------

create table users (
  id              uuid          primary key references auth.users (id) on delete cascade,
  role_id         uuid          not null references roles (id),
  branch_id       uuid          references branches (id),
  name            text          not null,
  last_name       text          not null,
  document_type   document_type,
  document_number text,
  email           text          not null unique,
  phone           text,
  -- El hash de contrasena vive en auth.users; se conserva la columna del
  -- diccionario por compatibilidad, pero nunca se escribe.
  password_hash   text,
  status          user_status   not null default 'ACTIVE',
  last_login_at   timestamptz,
  created_at      timestamptz  not null default now(),
  updated_at      timestamptz  not null default now(),
  deleted_at      timestamptz,
  constraint users_document_unique unique (document_type, document_number),
  constraint users_not_deleted check (deleted_at is null or deleted_at <= updated_at)
);

comment on table users is 'Personas: clientes, staff y administradores. 1:1 con auth.users.';
comment on column users.password_hash is
  'Residual del modelo original. La autenticacion la resuelve Supabase Auth; esta columna no se escribe.';

create index users_role_id_idx   on users (role_id);
create index users_branch_id_idx on users (branch_id) where deleted_at is null;
create index users_created_at_idx on users (created_at);

-- ---------------------------------------------------------------------------
-- 4. vehicles (AJUSTADA)
-- ---------------------------------------------------------------------------

create table vehicles (
  id            uuid           primary key default extensions.gen_random_uuid(),
  user_id       uuid           not null references users (id) on delete restrict,
  plate         text           not null unique,
  brand         text,
  model         text,
  year          smallint       check (year between 1900 and 2100),
  color         text,
  vehicle_type  vehicle_type   not null default 'CAR',
  status        vehicle_status not null default 'ACTIVE',
  created_at    timestamptz    not null default now(),
  updated_at    timestamptz    not null default now(),
  constraint vehicles_plate_format check (plate = upper(plate) and plate ~ '^[A-Z0-9]{3,10}$')
);

comment on table vehicles is 'Vehiculos de los clientes.';

create index vehicles_user_id_idx on vehicles (user_id);
create index vehicles_vehicle_type_idx on vehicles (vehicle_type);

-- ---------------------------------------------------------------------------
-- 5. services (AJUSTADA)
-- ---------------------------------------------------------------------------

create table services (
  id           uuid         primary key default extensions.gen_random_uuid(),
  code         text         not null unique,
  name         text         not null,
  description  text,
  service_type service_type not null,
  billing_unit billing_unit not null default 'FIXED',
  price        numeric(12,2) not null default 0 check (price >= 0),
  tax_rate     numeric(5,4)  not null default 0.19 check (tax_rate >= 0 and tax_rate <= 1),
  is_active    boolean      not null default true,
  created_at   timestamptz  not null default now(),
  updated_at   timestamptz  not null default now()
);

comment on table services is 'Catalogo dinamico de servicios.';

create index services_service_type_idx on services (service_type) where is_active;

-- ---------------------------------------------------------------------------
-- 6. service_rates (NUEVA)
-- ---------------------------------------------------------------------------

create table service_rates (
  id           uuid          primary key default extensions.gen_random_uuid(),
  service_id   uuid          not null references services (id) on delete cascade,
  branch_id    uuid          references branches (id) on delete cascade,
  vehicle_type vehicle_type,
  price        numeric(12,2) not null check (price >= 0),
  valid_from   date          not null default current_date,
  valid_to     date,
  created_at   timestamptz   not null default now(),
  constraint service_rates_validity check (valid_to is null or valid_to >= valid_from)
);

comment on table service_rates is
  'Tarifas por vehiculo/vigencia. Evita sobrescribir services.price y permite historico.';

create index service_rates_lookup_idx on service_rates (service_id, valid_from desc);

-- ---------------------------------------------------------------------------
-- 7. coupons (NUEVA)
-- ---------------------------------------------------------------------------

create table coupons (
  id         uuid          primary key default extensions.gen_random_uuid(),
  code       text          not null unique,
  type       coupon_type   not null,
  value      numeric(12,2) not null check (value >= 0),
  valid_from date          not null default current_date,
  valid_to   date,
  max_uses   integer       check (max_uses is null or max_uses > 0),
  is_active  boolean       not null default true,
  created_at timestamptz   not null default now(),
  updated_at timestamptz   not null default now(),
  constraint coupons_percent_range check (type <> 'PERCENT' or value <= 100),
  constraint coupons_validity check (valid_to is null or valid_to >= valid_from)
);

comment on table coupons is 'Descuentos y promociones.';

-- ---------------------------------------------------------------------------
-- 8. orders (AJUSTADA)
-- ---------------------------------------------------------------------------

create table orders (
  id            uuid          primary key default extensions.gen_random_uuid(),
  order_number  text          not null unique,
  branch_id     uuid          not null references branches (id) on delete restrict,
  user_id       uuid          not null references users (id) on delete restrict,
  vehicle_id    uuid          not null references vehicles (id) on delete restrict,
  coupon_id     uuid          references coupons (id) on delete set null,
  status        order_status  not null default 'PENDING',
  source        order_source  not null default 'WEB',
  subtotal      numeric(12,2) not null default 0 check (subtotal >= 0),
  discount      numeric(12,2) not null default 0 check (discount >= 0),
  tax           numeric(12,2) not null default 0 check (tax >= 0),
  total         numeric(12,2) not null default 0 check (total >= 0),
  cancel_reason text,
  requested_at  timestamptz,
  completed_at  timestamptz,
  cancelled_at  timestamptz,
  created_at    timestamptz   not null default now(),
  updated_at    timestamptz   not null default now(),
  constraint orders_completed_has_timestamp
    check (status <> 'COMPLETED' or completed_at is not null),
  constraint orders_cancelled_has_reason
    check (status <> 'CANCELLED' or (cancel_reason is not null and cancelled_at is not null))
);

comment on table orders is 'Operacion comercial completa del cliente.';

create index orders_user_created_idx   on orders (user_id, created_at desc);
create index orders_branch_status_idx  on orders (branch_id, status, created_at desc);
create index orders_status_idx         on orders (status);
create index orders_created_at_idx     on orders (created_at desc);
create index orders_coupon_id_idx      on orders (coupon_id) where coupon_id is not null;

-- ---------------------------------------------------------------------------
-- 9. order_status_history (NUEVA)
-- ---------------------------------------------------------------------------

create table order_status_history (
  id          uuid         primary key default extensions.gen_random_uuid(),
  order_id    uuid         not null references orders (id) on delete cascade,
  from_status order_status,
  to_status   order_status not null,
  changed_by  uuid         references users (id) on delete set null,
  changed_at  timestamptz  not null default now()
);

comment on table order_status_history is
  'Bitacora de cambios de estado. Base para medir tiempos de ciclo y cuellos de botella.';

create index order_status_history_order_idx on order_status_history (order_id, changed_at);

-- ---------------------------------------------------------------------------
-- 10. order_items (AJUSTADA)
-- ---------------------------------------------------------------------------

create table order_items (
  id         uuid             primary key default extensions.gen_random_uuid(),
  order_id   uuid             not null references orders (id) on delete cascade,
  service_id uuid             not null references services (id) on delete restrict,
  quantity   integer          not null default 1 check (quantity > 0),
  unit_price numeric(12,2)    not null check (unit_price >= 0),
  discount   numeric(12,2)    not null default 0 check (discount >= 0),
  subtotal   numeric(12,2)    not null default 0 check (subtotal >= 0),
  status     order_item_status not null default 'ACTIVE',
  created_at timestamptz      not null default now(),
  updated_at timestamptz      not null default now(),
  constraint order_items_unique_service unique (order_id, service_id),
  constraint order_items_subtotal_matches
    check (subtotal = round(quantity * unit_price - discount, 2))
);

comment on table order_items is
  'Servicios contratados dentro de una orden. unit_price se congela al contratar.';

create index order_items_order_idx   on order_items (order_id);
create index order_items_service_idx on order_items (service_id);
create index order_items_status_idx  on order_items (status);

-- ---------------------------------------------------------------------------
-- 11. parking_spaces (AJUSTADA)
-- ---------------------------------------------------------------------------

create table parking_spaces (
  id         uuid         primary key default extensions.gen_random_uuid(),
  branch_id  uuid         not null references branches (id) on delete cascade,
  code       text         not null,
  zone       text,
  floor      smallint,
  space_type space_type   not null default 'STANDARD',
  status     space_status not null default 'AVAILABLE',
  created_at timestamptz  not null default now(),
  updated_at timestamptz  not null default now(),
  constraint parking_spaces_branch_code_unique unique (branch_id, code)
);

comment on table parking_spaces is 'Espacios fisicos del parqueadero.';

create index parking_spaces_status_idx     on parking_spaces (status);
create index parking_spaces_branch_type_idx on parking_spaces (branch_id, space_type);

-- ---------------------------------------------------------------------------
-- 12. parking_operations (AJUSTADA)
-- ---------------------------------------------------------------------------

create table parking_operations (
  id                uuid                    primary key default extensions.gen_random_uuid(),
  order_item_id     uuid                    not null unique references order_items (id) on delete cascade,
  parking_space_id  uuid                    references parking_spaces (id) on delete set null,
  vehicle_id        uuid                    not null references vehicles (id) on delete restrict,
  ticket_code       text                    unique,
  entry_at          timestamptz,
  parked_at         timestamptz,
  exit_requested_at timestamptz,
  ready_at          timestamptz,
  exit_at           timestamptz,
  billed_minutes    integer                 check (billed_minutes is null or billed_minutes >= 0),
  status            parking_operation_status not null default 'RECEIVED',
  created_at        timestamptz             not null default now(),
  updated_at        timestamptz             not null default now()
);

comment on table parking_operations is 'Operacion fisica de parqueo (entrada, permanencia, salida).';

-- Regla: un espacio solo puede tener una operacion activa (seccion 3.3).
-- Indice unico parcial: mientras la operacion este activa, el espacio es unico.
create unique index parking_operations_one_active_per_space_idx
  on parking_operations (parking_space_id)
  where status in ('RECEIVED','PARKED','EXIT_REQUESTED','READY_FOR_DELIVERY','DELIVERED');

comment on index parking_operations_one_active_per_space_idx is
  'Impide dos operaciones simultaneas en el mismo espacio mientras alguna este activa.';

create index parking_operations_space_status_idx on parking_operations (parking_space_id, status);create index parking_operations_entry_at_idx     on parking_operations (entry_at desc);
create index parking_operations_exit_at_idx      on parking_operations (exit_at desc);
create index parking_operations_status_idx       on parking_operations (status);
create index parking_operations_vehicle_idx      on parking_operations (vehicle_id);

-- ---------------------------------------------------------------------------
-- 13. service_assignments (AJUSTADA)
-- 1:N con order_items: un servicio puede requerir varios empleados (hallazgo #6).
-- ---------------------------------------------------------------------------

create table service_assignments (
  id              uuid              primary key default extensions.gen_random_uuid(),
  order_item_id   uuid              not null references order_items (id) on delete cascade,
  staff_id        uuid              not null references users (id) on delete restrict,
  assignment_role assignment_role   not null,
  status          assignment_status not null default 'PENDING',
  assigned_at     timestamptz,
  accepted_at     timestamptz,
  started_at      timestamptz,
  finished_at     timestamptz,
  reject_reason   text,
  created_at      timestamptz       not null default now(),
  updated_at      timestamptz       not null default now(),
  constraint service_assignments_timestamps_ordered check (
    (assigned_at is null or accepted_at  is null or accepted_at  >= assigned_at) and
    (accepted_at is null or started_at   is null or started_at   >= accepted_at) and
    (started_at  is null or finished_at  is null or finished_at  >= started_at)
  )
);

comment on table service_assignments is
  'Asignacion de un servicio a un empleado (valet / conductor). Un order_item puede tener varias.';

create index service_assignments_staff_status_idx on service_assignments (staff_id, status);
create index service_assignments_order_item_idx  on service_assignments (order_item_id);
create index service_assignments_status_idx     on service_assignments (status);

-- ---------------------------------------------------------------------------
-- 14. vehicle_inspections (AJUSTADA)
-- ---------------------------------------------------------------------------

create table vehicle_inspections (
  id              uuid            primary key default extensions.gen_random_uuid(),
  order_id        uuid            not null references orders (id) on delete cascade,
  vehicle_id      uuid            not null references vehicles (id) on delete restrict,
  inspected_by    uuid            references users (id) on delete set null,
  inspection_type inspection_type not null,
  mileage         integer         check (mileage is null or mileage >= 0),
  fuel_level      numeric(5,2)    check (fuel_level is null or (fuel_level >= 0 and fuel_level <= 100)),
  has_damage      boolean         not null default false,
  customer_signed boolean         not null default false,
  observations    text,
  created_at      timestamptz     not null default now(),
  -- Normalmente 2 por orden: ENTRY y EXIT (seccion 3.2).
  constraint vehicle_inspections_order_type_unique unique (order_id, inspection_type)
);

comment on table vehicle_inspections is 'Inspeccion fisica al recibir y entregar el vehiculo.';

create index vehicle_inspections_order_type_idx on vehicle_inspections (order_id, inspection_type);
create index vehicle_inspections_vehicle_idx     on vehicle_inspections (vehicle_id);
create index vehicle_inspections_inspected_by_idx on vehicle_inspections (inspected_by);

-- ---------------------------------------------------------------------------
-- 15. vehicle_inspection_photos (AJUSTADA)
-- ---------------------------------------------------------------------------

create table vehicle_inspection_photos (
  id            uuid       primary key default extensions.gen_random_uuid(),
  inspection_id uuid       not null references vehicle_inspections (id) on delete cascade,
  photo_type    photo_type not null,
  photo_url     text       not null,
  created_at    timestamptz not null default now(),
  constraint vehicle_inspection_photos_unique_type unique (inspection_id, photo_type)
);

comment on table vehicle_inspection_photos is 'Evidencia fotografica de cada inspeccion.';

create index vehicle_inspection_photos_inspection_idx on vehicle_inspection_photos (inspection_id);

-- ---------------------------------------------------------------------------
-- 16. damage_claims (NUEVA)
-- ---------------------------------------------------------------------------

create table damage_claims (
  id                  uuid                primary key default extensions.gen_random_uuid(),
  order_id            uuid                not null references orders (id) on delete cascade,
  entry_inspection_id uuid                references vehicle_inspections (id) on delete set null,
  exit_inspection_id  uuid                references vehicle_inspections (id) on delete set null,
  description         text                not null,
  estimated_cost      numeric(12,2)       check (estimated_cost is null or estimated_cost >= 0),
  paid_cost           numeric(12,2)       check (paid_cost is null or paid_cost >= 0),
  status              damage_claim_status not null default 'OPEN',
  opened_at           timestamptz         not null default now(),
  resolved_at         timestamptz,
  created_at          timestamptz         not null default now(),
  updated_at          timestamptz         not null default now(),
  constraint damage_claims_resolved check (status = 'PAID' implies resolved_at is not null)
);

comment on table damage_claims is 'Reclamos por danos. Permite medir costo de siniestralidad.';

create index damage_claims_order_idx  on damage_claims (order_id);
create index damage_claims_status_idx on damage_claims (status);

-- ---------------------------------------------------------------------------
-- 17. payments (AJUSTADA)
-- 1:N con orders: pagos parciales, reintentos y reembolsos (hallazgo #5).
-- ---------------------------------------------------------------------------

create table payments (
  id              uuid           primary key default extensions.gen_random_uuid(),
  order_id        uuid           not null references orders (id) on delete restrict,
  amount          numeric(12,2)  not null check (amount > 0),
  method          payment_method not null,
  status          payment_status not null default 'PENDING',
  reference       text           not null unique,
  refunded_amount numeric(12,2)  not null default 0 check (refunded_amount >= 0),
  created_by      uuid           references users (id) on delete set null,
  paid_at         timestamptz,
  refunded_at     timestamptz,
  created_at      timestamptz    not null default now(),
  constraint payments_refund_not_exceeding check (refunded_amount <= amount),
  constraint payments_approved_has_paid_at
    check (status <> 'APPROVED' or paid_at is not null),
  constraint payments_refunded_has_refunded_at
    check (status <> 'REFUNDED' or (refunded_at is not null and refunded_amount > 0))
);

comment on table payments is
  'Transacciones financieras. Relacion 1:N con orders (pagos parciales, reintentos, reembolsos).';

create index payments_order_id_idx      on payments (order_id);
create index payments_status_paid_idx   on payments (status, paid_at desc);
create index payments_method_idx        on payments (method);
create index payments_created_at_idx    on payments (created_at desc);

-- ---------------------------------------------------------------------------
-- 18. ratings (NUEVA)
-- ---------------------------------------------------------------------------

create table ratings (
  id         uuid        primary key default extensions.gen_random_uuid(),
  order_id   uuid        not null unique references orders (id) on delete cascade,
  user_id    uuid        not null references users (id) on delete cascade,
  staff_id   uuid        references users (id) on delete set null,
  score      smallint    not null check (score between 1 and 5),
  nps        smallint    check (nps is null or nps between 0 and 10),
  comment    text,
  created_at timestamptz not null default now()
);

comment on table ratings is 'Satisfaccion del cliente por orden y por empleado.';

create index ratings_staff_idx   on ratings (staff_id) where staff_id is not null;
create index ratings_created_idx on ratings (created_at desc);

-- ---------------------------------------------------------------------------
--(updated_at automatico)
-- ---------------------------------------------------------------------------

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

do $$
declare
  t text;
begin
  foreach t in array array[
    'roles','branches','users','vehicles','services','coupons','orders','order_items',
    'parking_spaces','parking_operations','service_assignments','damage_claims'
  ] loop
    execute format(
      'create trigger %I_set_updated_at before update on public.%I
         for each row execute function public.set_updated_at()', t, t);
  end loop;
end;
$$;
