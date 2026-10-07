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
| `20260101001500` | `concurrent_intake.sql` **PENDIENTE**                       | **Sin aplicar**     |

La migración `20260101001500_concurrent_intake.sql` (numeración de órdenes
atómica + índice parcial para el patio) **no se ha aplicado** a la base real:
nació con el prefijo `20260101001400`, el mismo que ya usaba
`payments_tip_and_receipt_media.sql`, así que `supabase db push` la habría
saltado. Se renumeró a `001500` para que se aplique de forma garantizada.

## Cómo aplicarlas

Requiere tener sesión de Supabase CLI (una sola vez, en el navegador):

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