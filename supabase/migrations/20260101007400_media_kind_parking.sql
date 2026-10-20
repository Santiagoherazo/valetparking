-- ============================================================================
-- Evidencia de parqueo
--
--   * `media_kind` agrega `PARKING` para la foto/video que toma el VALET al
--     confirmar que dejo el vehiculo en el parqueadero. Se separa de `VEHICLE`
--     (evidencia del ingreso) para mostrarla en su propio bloque
--     "Evidencia de parqueo".
-- ============================================================================

do $$ begin
  alter type media_kind add value if not exists 'PARKING';
exception when duplicate_object then null; end $$;
