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
| `20260101002700` | `media_bigger_files.sql`                                    | **PENDIENTE**       |
| `20260101002900` | `reserve_order_numbers.sql`                                 | **PENDIENTE**       |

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
ya están en remoto: **quedan pendientes solo las indicadas en la tabla** — ahora
`20260101002700_media_bigger_files.sql`, que sube el bucket `media` de 60 MB a
200 MB y deja los tipos admitidos al día (el video del vehículo es obligatorio
al recibir y los celulares modernos superan 60 MB con facilidad).

`20260101002900_reserve_order_numbers.sql` añade `reserve_order_numbers(batch)`,
la función que entrega bloques de números del día para el **cork offline**: cada
dispositivo reserva 20 números al conectar y los consume localmente durante un
corte de minutos, sin colisiones con el camino de un número a la vez.

Antes de empujar, conviene confirmar el estado remoto una vez:

```sh
supabase migration list   # 001400-002600 deben aparecer como Local | Remote
supabase db push          # aplica la 002700 y la 002900 (la 002800 no existe: se saltó)
```

## Cómo aplicarlas

Requiere sesión de Supabase CLI o una `--db-url` de conexión. Si no se tiene
token de Personal Access Token, se puede empujar directamente contra el pooler
(IPv4) sin `login` ni `link`:

```sh
supabase db push \
  --db-url "postgresql://postgres.<project-ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres"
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