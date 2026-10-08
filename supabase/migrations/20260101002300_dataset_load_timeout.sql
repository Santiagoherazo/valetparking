-- =====================================================================
-- 23. dataset_load(): margen propio de timeout para el arranque en frio
-- =====================================================================
--
-- Con 30 dispositivos cargando a la vez, cada RPC espera su turno en el pool de
-- PostgREST. El `statement_timeout` de 8 s de `authenticated` hacia que las que
-- quedaban al final de la cola se cancelaran aunque el trabajo real fuese bajo.
-- La funcion se da a si misma un margen mayor (solo ella; el rol conserva sus
-- 8 s para el resto), para que una carga en frio concurrente termine en vez de
-- fallar.
-- =====================================================================

alter function public.dataset_load() set statement_timeout = '20s';
alter function public.dataset_change_marker() set statement_timeout = '20s';