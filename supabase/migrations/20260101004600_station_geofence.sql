-- ============================================================================
-- 46. Geocerca por estacion (restaurante / punto de referencia)
-- ============================================================================
--
-- Las estaciones (`stations`) son los puntos servidos por una sede: restaurantes,
-- bancos, hoteles o puntos de referencia de la ruta (p. ej. "Puente"). Hasta
-- ahora solo los `parking_lots` tenian geolocalizacion; se agrega lat/lng + radio
-- a `stations` para que el sistema de progreso del valet sepa cuando sale de un
-- restaurante, pasa por un punto de referencia o llega al parqueadero.
--
-- Los permisos siguen siendo `stations.view` / `stations.manage`.
-- ============================================================================

alter table public.stations
  add column if not exists latitude  double precision;

alter table public.stations
  add column if not exists longitude double precision;

alter table public.stations
  add column if not exists radius_m  integer not null default 150;

alter table public.stations
  drop constraint if exists stations_radius_range;

alter table public.stations
  add constraint stations_radius_range check (radius_m between 20 and 5000);

comment on column public.stations.latitude  is 'Latitud del punto servido (geocerca).';
comment on column public.stations.longitude is 'Longitud del punto servido (geocerca).';
comment on column public.stations.radius_m  is 'Radio en metros de la geocerca del punto.';

create index if not exists stations_geo_idx
  on public.stations (branch_id)
  where is_active and latitude is not null and longitude is not null;
