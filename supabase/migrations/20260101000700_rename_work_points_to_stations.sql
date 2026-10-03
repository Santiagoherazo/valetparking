-- ============================================================================
-- Renombra el concepto "puntos de trabajo" a "estaciones" (stations).
--
--   * work_points       -> stations
--   * user_work_points  -> user_stations
--   * work_point_id     -> station_id (orders, user_stations)
--   * work_points.view/manage -> stations.view/manage
--   * work_point_accepts_intake -> station_accepts_intake
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Tablas y columnas
-- ---------------------------------------------------------------------------

alter table if exists public.work_points rename to stations;
alter table if exists public.user_work_points rename to user_stations;

alter table if exists public.user_stations rename column work_point_id to station_id;
alter table if exists public.orders rename column work_point_id to station_id;

-- ---------------------------------------------------------------------------
-- 2. Nombres de constraints e indices (cosmetico, resuelto en runtime)
-- ---------------------------------------------------------------------------

do $$
declare r record;
begin
  for r in
    select con.conname, rel.relname
    from pg_constraint con
    join pg_class rel on rel.oid = con.conrelid
    join pg_namespace ns on ns.oid = rel.relnamespace
    where ns.nspname = 'public'
      and rel.relname in ('stations', 'user_stations', 'orders')
      and con.conname ilike '%work_point%'
  loop
    execute format(
      'alter table public.%I rename constraint %I to %I',
      r.relname, r.conname, replace(r.conname, 'work_point', 'station')
    );
  end loop;
end $$;

do $$
declare r record;
begin
  for r in
    select c.relname as idx
    from pg_index i
    join pg_class c on c.oid = i.indexrelid
    join pg_class t on t.oid = i.indrelid
    join pg_namespace ns on ns.oid = t.relnamespace
    where ns.nspname = 'public'
      and t.relname in ('stations', 'user_stations', 'orders')
      and c.relname ilike '%work_point%'
  loop
    execute format('alter index public.%I rename to %I', r.idx, replace(r.idx, 'work_point', 'station'));
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 3. Permisos
-- ---------------------------------------------------------------------------

update public.permissions
   set code = 'stations.view', module = 'stations', description = 'Ver estaciones'
 where code = 'work_points.view';

update public.permissions
   set code = 'stations.manage', module = 'stations', description = 'Gestionar estaciones'
 where code = 'work_points.manage';

-- ---------------------------------------------------------------------------
-- 4. Policies (recreadas con la nueva tabla y permisos)
-- ---------------------------------------------------------------------------

drop policy if exists work_points_select on public.stations;
drop policy if exists work_points_write on public.stations;
drop policy if exists stations_select on public.stations;
drop policy if exists stations_write on public.stations;

create policy stations_select on public.stations for select to authenticated
  using (public.has_permission('stations.view') and public.can_access_branch(branch_id));
create policy stations_write on public.stations for all to authenticated
  using (public.has_permission('stations.manage') and public.can_access_branch(branch_id))
  with check (public.has_permission('stations.manage') and public.can_access_branch(branch_id));

drop policy if exists user_work_points_select on public.user_stations;
drop policy if exists user_work_points_write on public.user_stations;
drop policy if exists user_stations_select on public.user_stations;
drop policy if exists user_stations_write on public.user_stations;

create policy user_stations_select on public.user_stations for select to authenticated
  using (user_id = auth.uid() or public.has_permission('users.view') or public.has_permission('users.manage'));
create policy user_stations_write on public.user_stations for all to authenticated
  using (public.has_permission('users.manage'))
  with check (public.has_permission('users.manage'));

-- ---------------------------------------------------------------------------
-- 5. Trigger updated_at
-- ---------------------------------------------------------------------------

drop trigger if exists work_points_set_updated_at on public.stations;
drop trigger if exists stations_set_updated_at on public.stations;
create trigger stations_set_updated_at before update on public.stations
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- 6. Funcion de ventana de recepcion
-- ---------------------------------------------------------------------------

alter function public.work_point_accepts_intake(uuid, timestamptz) rename to station_accepts_intake;

-- ---------------------------------------------------------------------------
-- 7. Comentarios
-- ---------------------------------------------------------------------------

comment on table public.stations is
  'Estacion / cliente servido (restaurante, banco, hotel...). Puede asociarse a una sede.';
comment on column public.stations.receive_start is
  'Hora de inicio de la ventana de recepcion de vehiculos en la estacion.';
comment on column public.stations.receive_end is
  'Hora de fin de recepcion; despues solo se entregan vehiculos.';
comment on function public.station_accepts_intake(uuid, timestamptz) is
  'Indica si la estacion recibe vehiculos ahora. Despues de receive_end solo entrega.';
