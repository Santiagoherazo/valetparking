# Migraciones de Supabase

El proyecto usa migraciones SQL versionadas (`supabase/migrations/`). Una
migración se considera aplicada por su **versión** (el prefijo de fecha del
nombre); por eso dos archivos nunca deben compartir el mismo prefijo, o
`supabase db push` saltará en silencio el segundo.

## Estado actual

| Versión        | Archivo                                                       | Estado              |
| -------------- | ------------------------------------------------------------- | ------------------- |
| 000000–001300  | esquema, reglas de negocio, RBAC, roles operativos, ...       | Aplicada            |
| `20260101001400` | `payments_tip_and_receipt_media.sql`                        | Aplicada (remoto)   |
| `20260101001500` | `concurrent_intake.sql`                                     | Aplicada (remoto)   |
| `20260101001600` | `secure_order_number_counters.sql`                          | Aplicada (remoto)   |
| `20260101001700` | `updated_at_polling.sql`                                    | Aplicada (remoto)   |
| `20260101001800` | `inspection_photos_bucket.sql`                              | Aplicada (remoto)   |
| `20260101001900` | `dataset_change_marker.sql`                                 | Aplicada (remoto)   |
| `20260101002000` | `realtime_dataset.sql`                                      | Aplicada (remoto)   |
| `20260101002100` | `dataset_load_rpc.sql`                                      | Aplicada (remoto)   |
| `20260101002200` | `rls_initplan.sql`                                          | Aplicada (remoto)   |
| `20260101002300` | `dataset_load_timeout.sql`                                  | Aplicada (remoto)   |
| `20260101002400` | `sectors_and_destination.sql`                               | Aplicada (remoto)   |
| `20260101002500` | `tax_rate_zero.sql`                                         | Aplicada (remoto)   |
| `20260101002600` | `media_allowed_mime_types.sql`                              | Aplicada (remoto)   |
| `20260101002700` | `media_bigger_files.sql`                              | Aplicada (remoto)   |
| `20260101002900` | `reserve_order_numbers.sql`                                 | Aplicada (remoto)   |
| `20260101003000` | `storage_policies_hardening.sql`                             | Aplicada (remoto)   |
| `20260101003100` | `push_token_upsert.sql`                                     | Aplicada (remoto)   |
| `20260101003300` | `dataset_load_destination.sql`                              | Aplicada (remoto)   |

La migración `20260101001500_concurrent_intake.sql` (numeración de órdenes
atómica + índice parcial para el patio) nació con el prefijo
`20260101001400`, el mismo que ya usaba `payments_tip_and_receipt_media.sql`,
así que `supabase db push` la habría saltado. Se renumeró a `001500`.

Las migraciones `001600`–`001800` salen de la auditoría del esquema real:
`01600` habilita RLS y revoca el acceso directo a `order_number_counters` (había
quedado abierta a `anon`/`authenticated`); `01700` añade `updated_at` + trigger a
`payments`, `service_rates` y `vehicle_inspections` para el sondeo incremental;
`001800` crea el bucket `inspection-photos` que el código ya esperaba. `001900`
añade `dataset_change_marker()`, la huella por tabla que el polling compara para
no recargar cuando nada cambió. `002000` añade las tablas del dataset a la
publicación `supabase_realtime` para el refresco en vivo. `002100`–`002600`
(alimentación del dataset, planes de consulta, sectores/destino, tipos de media)
ya están en remoto: `20260101002700_media_bigger_files.sql` (bucket `media` a
200 MB y tipos admitidos al día) y `20260101002900_reserve_order_numbers.sql`
se aplicaron con `supabase db push --db-url` (pooler de `us-east-2`, usuario
`postgres.<ref>`). La reserva se verificó en remoto: `reserve_order_numbers(1)`
devuelve `ORD-YYYYMMDD-NNNNNN` y `authenticated` tiene EXECUTE.

`20260101002900_reserve_order_numbers.sql` añade `reserve_order_numbers(batch)`,
la función que entrega bloques de números del día para el **cork offline**: cada
dispositivo reserva 20 números al conectar y los consume localmente durante un
corte de minutos, sin colisiones con el camino de un número a la vez.

Del pase de auditoría salieron tres más, ya aplicadas con `supabase db push`
contra el pooler:
- `003000` endurece Storage (quita `update`/`delete` a `authenticated` en `media`
  e `inspection-photos`; la app solo sube objetos).
- `003100` añade `register_push_token(uuid, text, text, text)`, `security
  definer`, que realinea tokens de un usuario a otro con un upsert atómico
  (el delete-then-insert del cliente chocaba con RLS y el unique).
- `003300` recrea `dataset_load()` para incluir `destination_station_id` y
  `sector_id` en `orders` (se escribían pero nunca se cargaban; verificado:
  la definición remota ya los selecciona).

Antes de empujar, conviene confirmar el estado remoto una vez:

```sh
supabase migration list   # todo Local | Remote al día (incluye 002700 y 002900)
```

## Cómo aplicarlas

Requiere sesión de Supabase CLI o una `--db-url` de conexión. Si no se tiene
token de Personal Access Token, se puede empujar directamente contra el pooler
(IPv4) sin `login` ni `link`:

```sh
# Este proyecto está en us-east-2: el pooler IPv4 correcto es aws-0-us-east-2.
supabase db push \
  --db-url "postgresql://postgres.<project-ref>:<password>@aws-0-us-east-2.pooler.supabase.com:5432/postgres"
```

Con sesión de CLI (una sola vez, en el navegador):

```sh
supabase login
# ^ abre el navegador y pide el token de Personal Access Token

supabase link --project-ref ofvsdzqiuztddkdqxoqo   # solo el primer link
supabase migration list                            # verifica el estado
supabase db push                                   # aplica las pendientes
```

Tras `db push` se puede confirmar que la migración quedó registrada con:

```sh
supabase migration list   # `20260101001500` debe aparecer como Local | Remote
```
| `20260101004000` | `split_customers_from_users.sql`                             | Aplicada (remoto)   |
| `20260101004100` | `dataset_load_customers.sql`                                 | Aplicada (remoto)   |
| `20260101004200` | `payment_security.sql`                                       | Aplicada (remoto)   |
| `20260101004300` | `parking_evidence.sql`                                        | Aplicada (remoto)   |
| `20260101004400` | `drop_order_customer_user_fk.sql`                             | Aplicada (remoto)   |
| `20260101004500` | `parking_lots_and_tracking.sql`                               | Aplicada (remoto)   |
| `20260101004600` | `station_geofence.sql`                                        | Aplicada (remoto)   |
| `20260101004700` | `developer_role.sql`                                          | Aplicada (remoto)   |
| `20260101004800` | `multirole.sql`                                              | Aplicada (remoto)   |
| `20260101004900` | `customer_email_optional.sql`                                | Aplicada (remoto)   |
| `20260101005000` | `enable_customers_rls.sql`                                   | Aplicada (remoto)   |
| `20260101005100` | `fix_set_user_roles_order.sql`                               | Aplicada (remoto)   |
| `20260101005200` | `whatsapp.sql`                                               | Aplicada (remoto)   |
| `20260101005800` | `retiro_reminder.sql`                                        | Aplicada (remoto)   |
| `20260101005900` | `order_delivery_location.sql`                                | Aplicada (remoto)   |

`20260101005200` monta la integración con la WhatsApp Cloud API de Meta:
agrega el valor `WHATSAPP` al enum `order_source`, la función
`normalize_phone()` (dígitos con indicativo, sin `+`), la tabla
`whatsapp_messages` (bitácora entrante/saliente + acuses de entrega, con RLS de
solo lectura por sede/permiso) y tres funciones para el webhook,
`find_customer_by_phone()`, `active_parking_for_customer()` y
`staff_user_ids()` (solo `service_role`). Las Edge Functions `whatsapp-send` y
`whatsapp-webhook` viven en `supabase/functions/`.

`20260101005100` corrige `set_user_roles`: antes deduplicaba con
`array_agg(distinct ...)`, que en PostgreSQL ordena alfabeticamente y hacia que
el rol primario (`v_codes[1]`) fuera siempre el primero por alfabeto
(ADMIN < BANCO < DEVELOPER < KEY < VALET) en vez del elegido. Ahora deduplica
conservando el orden de primera aparicion con `WITH ORDINALITY`.

`20260101004000` y `20260101004700` se ajustaron para incluir `CUSTOMER` y
`CLIENT` en la constraint `roles_code_check`: la migracion `00300` inserta esas
filas en `roles` y solo se borran sus permisos, asi que una base creada desde
cero fallaba al validar la constraint. Tambien se restauro el
`coalesce(..., '')` de `last_name` en el trigger `handle_new_auth_user` de la 47.

`20260101004500` introduce `parking_lots` (parqueaderos por sede con geocerca
lat/lng/radio), las relaciones `sectors.parking_lot_id` /
`parking_spaces.parking_lot_id` y `tracking_events` (bitacora de entradas y
salidas del valet a la geocerca de un parqueadero). Reutiliza los permisos
`stations.view` / `stations.manage`; la bitacora la lee quien tenga
`orders.view` dentro de su sede.

`20260101004600` agrega `latitude` / `longitude` / `radius_m` a `stations`
(restaurantes y puntos de referencia de la ruta), para el sistema de progreso
del valet. Los permisos siguen siendo `stations.view` / `stations.manage`.
Aplicada con `supabase db push --db-url` (pooler `us-east-2`).

`20260101005800` avisa al KEY cuando un vehiculo lleva 15 minutos con el retiro
pedido (`parking_operations.status = 'EXIT_REQUESTED'`) sin marcarse listo. El
aviso debe llegar con la app abierta o cerrada, en web y en nativo, asi que lo
dispara el **servidor**: habilita `pg_cron` + `pg_net`, y programa el job
`retiro-reminder` (cada minuto) que llama a `public.retiro_reminder_dispatch()`;
este hace `net.http_post` a la Edge Function `retiro-reminder` (desplegada con
`--no-verify-jwt`), que resuelve los usuarios `KEY` de la sede y delega el push
en `push-send`. La funcion se autentica con la cabecera `x-cron-secret` contra
`public.internal_secrets.retiro_reminder` (valor aleatorio que genera la
migracion; la tabla solo es legible por `service_role`). La columna
`parking_operations.exit_reminder_at` marca cuando ya se aviso para no repetir.
Verificado en remoto: el tick del cron llamo a la funcion y esta respondio
`{"stale":1,"notified":1}`.

`20260101005900` agrega `orders.delivery_location` (texto libre) para anotar en
que ubicacion quedo el vehiculo al entregarse (el punto de entrega puede no ser
el restaurante/sector pedido al solicitar el retiro) y recrea `dataset_load()`
para exponer la columna en el RPC que carga el tablero.

`20260101006000` separa en `orders` la entrega del pago. Agrega
`payment_delegated_to` / `payment_delegated_at`: cuando el BANCO elige un valet
en el campo "Delegar a (opcional)" de la entrega, la orden pasa a ese valet la
entrega **y** el cobro (`delivery_assigned_to` = quien entrega,
`payment_delegated_to` = quien cobra) sin que el banco entregue; el pago queda
registrado a nombre del banco que delego. El valet ve "Entregar y pagar" si
`payment_delegated_to` es el; si solo tiene la entrega (`delivery_assigned_to`)
ve "Entregar el vehiculo" sin cobro. Incluye el RPC `delegate_delivery_and_payment`
(SECURITY DEFINER, exige `assignments.manage` + acceso a la sede) y recrea
`dataset_load()` con la nueva columna.

`20260101006100` agrega el cierre de caja automatico por turno. Nueva tabla
`shift_closures` (sede, turno, dia operativo, ventana, cobrado, pendientes,
reasignados) y dos funciones `security definer`: `close_shift(sede, turno, dia)`
(idempotente por sede/turno/dia) que registra el cierre —cobrado del turno segun
`payments` y pendientes = ordenes con vehiculo no entregado
(`RECEIVED`/`PARKED`/`EXIT_REQUESTED`/`READY_FOR_DELIVERY`)— y reasigna esos
pendientes round-robin al personal del turno entrante tomado de
`schedule_entries`; y `close_shift_dispatch()` (cada minuto por `pg_cron`,
job `shift-close-dispatch`) que detecta el turno cuyo `end_time` cae en el minuto
actual y cierra su caja en cada sede. `shift_closures` es de solo lectura para
`authenticated` (por sede); las funciones solo las ejecuta `service_role`.

`20260101006200` agrega la bitacora por puntos de referencia. Agrega
`station_id` a `tracking_events` para registrar tambien los cruces de las
geocercas de `stations` (puntos de referencia), no solo de los parqueaderos: asi
el BANCO ve la ruta actualizarse sola cuando el valet sale del parqueadero
(inicio de ruta) y cada vez que pasa por un punto, sin marcarlo a mano. Recrea
`dataset_load()` con el bloque `tracking` (ultimos 1000 eventos),
`dataset_change_marker()` con la tabla y publica `tracking_events` en Realtime.


`20260101006300` agrega los **modulos de la aplicacion** y la **bitacora de
auditoria**. Crea el catalogo `modules` (key estable, label, icono, orden,
`is_active`, `is_system`) con su visibilidad por rol en `module_roles`
(fk a `roles.code`): un modulo se ve si `is_active` y el rol activo esta
mapeado; el rol `DEVELOPER` siempre ve todo (helper `has_module(key)`). Se
seedearon 20 modulos (areas del panel admin y de operacion) con visibilidad por
defecto ADMIN+DEVELOPER, salvo `audit` y `modules` que son solo DEVELOPER. Crea
`audit_log` (actor, rol, sede, tipo, fuente, modulo, accion, entidad, resultado
`success`/`error`, mensaje, detalle jsonb, duracion) con RLS de solo lectura para
quien tenga `audit.view`. Agrega los permisos `modules.manage` y `audit.view`
(otorgados a DEVELOPER) y las RPC `set_module_active`, `set_module_role`,
`log_audit_event` (actor derivado de `auth.uid()`) y `list_audit_log`
(filtrable). Recrea `dataset_load()` con el bloque `modules` (con sus roles),
`dataset_change_marker()` con `modules`/`module_roles` y publica ambas tablas en
Realtime.

`20260101006600` cierra brechas de permisos de los roles de campo detectadas al
probar el BANCO. Las politicas de `stations` exigen `stations.view`, pero el
renombrado desde `work_points.view` no habia llegado a la base remota y los
roles de campo conservaban el permiso viejo: la lista de estaciones (restaurante
de recogida y destino del retiro) salia vacia. Ademas el BANCO necesita
`parking.operate` (mueve `parking_operations` al solicitar el retiro) y
`payments.view` / `payments.manage` (registra el cobro de la entrega); sin
`parking.operate`, la actualizacion la filtraba RLS **en silencio** (0 filas,
sin error) y "Solicitar retiro" no hacia nada. La migracion otorga
`stations.view` a BANCO/VALET/KEY y `parking.operate`, `payments.view`,
`payments.manage` al BANCO (idempotente).

Ademas, `whatsapp-webhook` ahora guarda el mensaje entrante con `order_id` y
`branch_id` del vehiculo activo del cliente (antes quedaban nulos), para que el
BANCO vea el entrante por RLS y se marque "pidio por WhatsApp" en el retiro.

`20260101006700` permite **deshacer una solicitud de retiro** pedida por
equivocacion, sin anular la orden. Recrea `assert_parking_status_transition`
para permitir el retroceso `EXIT_REQUESTED -> PARKED` solo cuando el RPC lo pide
(`app.cancel_exit_request = on`; el resto de transiciones sigue igual) y agrega
el RPC `cancel_parking_exit_request(op)`: SECURITY DEFINER, exige
`parking.operate` y acceso a la sede, verifica que la operacion este en
`EXIT_REQUESTED`, la devuelve a `PARKED` (limpia `exit_requested_at` y
`exit_reminder_at`), borra el destino elegido (`destination_station_id`,
`sector_id`, `delivery_location`) y deja el evento en la auditoria. Asi el
vehiculo reaparece en "Recibidos" para volver a solicitar su retiro.
