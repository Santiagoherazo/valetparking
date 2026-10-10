-- ============================================================================
-- 43. Evidencia obligatoria para estacionar (lote 2 de la auditoria)
--
-- La UI del KEY exige la foto de la placa antes de marcar PARKED, pero el
-- servidor no lo verificaba: una llamada directa a
-- `setParkingOperationStatus(op, 'PARKED')` (API, consola de parqueo, sync
-- offline manipulado) dejaba el vehiculo estacionado sin evidencia.
--
-- El trigger valida que exista al menos una foto (`order_media.media_type =
-- 'PHOTO'`) de la orden del item antes de permitir la transicion a PARKED.
-- La app del KEY sube la foto ANTES de estacionar (tambien offline: encola la
-- media antes del cambio de estado), asi que el flujo normal no se ve afectado.
-- ============================================================================

begin;

create or replace function public.parking_requires_evidence()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.status = 'PARKED'::public.parking_operation_status then
    if not exists (
      select 1
      from public.order_items oi
      join public.order_media m on m.order_id = oi.order_id
      where oi.id = new.order_item_id
        and m.media_type = 'PHOTO'
    ) then
      raise exception
        'El vehículo no puede marcarse como estacionado sin la foto de la placa';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists parking_requires_evidence on public.parking_operations;

create trigger parking_requires_evidence
  before insert or update of status on public.parking_operations
  for each row execute function public.parking_requires_evidence();

commit;