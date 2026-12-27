# ValetParking

**Sistema de gestión de parqueadero y servicio de valet**: recepción de vehículos, órdenes, patio, inspecciones con evidencia, pagos, turnos, KPIs y notificaciones, en una SPA instalable (PWA) y apps Android/iOS.

![Vue](https://img.shields.io/badge/Vue-3.5-42b883?logo=vue.js&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178c6?logo=typescript&logoColor=white)
![Vite](https://img.shields.io/badge/Vite-6-646cff?logo=vite&logoColor=white)
![Supabase](https://img.shields.io/badge/Supabase-Postgres%20%C2%B7%20Auth%20%C2%B7%20RLS-3ecf8e?logo=supabase&logoColor=white)
![Capacitor](https://img.shields.io/badge/Capacitor-8-119eff?logo=capacitor&logoColor=white)
![PWA](https://img.shields.io/badge/PWA-instalable-5a0fc8)
![License](https://img.shields.io/badge/license-MIT-green)

---

## Capturas

Vistas del **modo demo** (sin Supabase) con datos de ejemplo:

| Resumen | Recepción |
|---|---|
| ![Resumen del negocio](docs/screenshots/resumen.png) | ![Recepción de vehículo](docs/screenshots/recepcion.png) |
| **Órdenes** | **KPIs** |
| ![Órdenes](docs/screenshots/ordenes.png) | ![Catálogo de KPIs](docs/screenshots/kpis.png) |

---

## Qué resuelve

ValetParking cubre el flujo operativo completo de un parqueadero con valet:

- **Recepción y entrega de vehículos** con inspección visual, fotos y video como evidencia, y registro de daños/novedades.
- **Órdenes** con numeración atómica, estados e historial de transiciones, asignación de servicios, cupones y tarifas.
- **Patio y espacios** por sede, sectores, destinos y geocercas, con operaciones de parqueo y seguimiento en tiempo real.
- **Pagos** con tarifa por servicio, propinas, comprobantes, medios de pago y control de caja.
- **Operación por roles**: recepción, llaves, valet, asignaciones, turnos y horarios; con RBAC dinámico por módulos.
- **Inspecciones** con OCR de placas en el cliente (`tesseract.js`) y almacenamiento de evidencias en Supabase Storage.
- **Tableros y KPIs** en vivo (ECharts + Supabase Realtime) y catálogo de indicadores.
- **Notificaciones** push (Firebase Cloud Messaging en web + Capacitor Push en nativo) y flujos de WhatsApp vía Edge Functions.
- **Administración** de sedes, estaciones, espacios, servicios, tarifas, usuarios, turnos e incidencias; sin registro público: las cuentas las crea un administrador.

## Stack

| Capa | Tecnología |
|---|---|
| Frontend | Vue 3.5 · TypeScript 5.7 · Vite 6 · Pinia · Vue Router 4 · ECharts |
| Backend / datos | Supabase: PostgreSQL 17, Auth, Storage, Realtime, RLS y Edge Functions (Deno) |
| Móvil / escritorio | Capacitor 8 (Android/iOS) · PWA con Workbox |
| Notificaciones | Firebase Cloud Messaging · Capacitor Push · WhatsApp Cloud API |
| OCR | Tesseract.js (lectura de placas en el dispositivo) |
| Entrega | Vercel (web) · Docker + nginx · GitHub Actions (web + APK) |
| Tooling | ESLint · Prettier · vue-tsc · scripts de validación y pruebas de carga |

## Arquitectura

```mermaid
flowchart LR
  U[Web · PWA · Android · iOS] --> V[Vue 3 + TypeScript + Pinia]
  V --> S[(Supabase<br/>Auth · PostgreSQL + RLS · Storage · Realtime)]
  V --> E[Edge Functions<br/>WhatsApp · Push · Recordatorios · Entrega]
  E --> S
  V -.push web.-> F[Firebase Cloud Messaging]
  V -.push nativo.-> C[Capacitor Push]
```

- **RBAC dinámico**: el catálogo de módulos, su estado y los roles autorizados vive en la base y llega al cliente; las rutas y el menú se filtran con `apps/web/src/lib/modules.ts`. El rol `DEVELOPER` tiene visibilidad total.
- **Seguridad en datos**: políticas RLS en Supabase, funciones RPC de carga acotada del dataset y separación de clientes/usuarios. La CSP y cabeceras de seguridad se declaran en `vercel.json` y `nginx.conf`.
- **Modo demo**: sin variables de Supabase la app arranca con un perfil ADMIN sintético y datos de demostración, sin login.
- **Liberación coordinada**: el workflow `release.yml` compila la web, publica la versión web y el APK en Supabase Storage (`apk`) y registra la versión en `app_releases`.

## Estructura del repositorio

```text
.
├── apps/
│   ├── web/                 # SPA Vue 3 + TypeScript + Capacitor (Android/iOS) + PWA
│   │   ├── src/views/       # Operación, órdenes, patio, pagos, inspecciones, admin, desarrollo
│   │   ├── src/stores/      # Pinia: auth, dataset, UI
│   │   ├── src/lib/         # modules.ts (RBAC), plate-ocr.ts, utilidades
│   │   └── android/         # Proyecto Capacitor Android
│   └── api/                 # Espacio reservado para API NestJS (aún sin implementación)
├── packages/shared/         # Tipos y lógica compartida del monorepo
├── supabase/
│   ├── migrations/          # 71 migraciones SQL versionadas (esquema, RBAC, RLS, RPC...)
│   ├── functions/           # Edge Functions: admin-users, entrega-auto, push-send, retiro-reminder, whatsapp-*
│   └── tests/               # Pruebas SQL de políticas/auxiliares
├── scripts/                 # Seed, publicación de releases, loadtest, WhatsApp, demo-push
├── Dockerfile / nginx.conf  # Imagen de runtime de la SPA
└── vercel.json              # Build, rewrite SPA y cabeceras de seguridad
```

## Inicio rápido

**Requisitos:** Node.js >= 20.11 (recomendado 22), npm. Opcional: Docker, Supabase CLI.

```bash
npm install
npm run dev
```

Abre `http://localhost:5173`. Sin variables de entorno la app inicia en **modo demo** (no pide login).

### Conectar Supabase (modo real)

1. Crea un proyecto en [Supabase](https://supabase.com) y copia la URL y la `anon key`.
2. Configura el frontend:

   ```bash
   cp apps/web/.env.example apps/web/.env
   # VITE_SUPABASE_URL=https://<proyecto>.supabase.co
   # VITE_SUPABASE_ANON_KEY=<anon key>
   # VITE_DEMO_MODE=false
   ```

3. Aplica las migraciones SQL en orden (con Supabase CLI: `supabase link --project-ref <ref>` y `supabase db push`, o ejecutando `supabase/migrations/*.sql` en el SQL Editor).
4. (Opcional) Carga datos de demostración:

   ```bash
   cp .env.seed.example .env.seed   # SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SEED_PASSWORD
   npm run seed
   ```

5. Vuelve a levantar `npm run dev`. Las variables de Firebase son opcionales: sin ellas la web funciona igual y la app nativa sigue notificando.

### Scripts principales

| Comando | Descripción |
|---|---|
| `npm run dev` | Servidor de desarrollo (Vite) |
| `npm run build` | Build de producción de la SPA (`apps/web/dist`) |
| `npm run typecheck` | Chequeo de tipos de shared + web |
| `npm run lint` | ESLint del frontend |
| `npm run validate:data` | Valida el dataset demo contra el esquema compartido |
| `npm run verify` | `typecheck` + `build` + `validate:data` |
| `npm run seed` | Siembra Supabase con roles, sedes, servicios, cuentas y órdenes demo |
| `npm run build:android` | Build web + `cap sync android` |
| `npm run build:api` | Compila el paquete NestJS (en preparación) |

## Despliegue

- **Web:** conecta el repo en Vercel; el `vercel.json` ya define `installCommand`, `buildCommand`, `outputDirectory` y el rewrite de SPA.
- **Docker:**

  ```bash
  npm run build
  docker build -t valetparking .
  docker run --rm -p 8080:80 valetparking
  ```

- **Android:** `npm run build:android` y abre `apps/web/android`; el workflow `.github/workflows/release.yml` construye el APK, lo publica en el bucket `apk` y registra la versión en `app_releases`.

## Notas

- El detalle de migraciones aplicadas y su versionado está en [`supabase/migraciones.md`](supabase/migraciones.md).
- El contrato visual y de componentes para nuevas vistas está en [`apps/web/DESIGN_SYSTEM.md`](apps/web/DESIGN_SYSTEM.md).
- Los secretos (`apps/web/.env`, `.env.seed`, `google-services.json`) están ignorados por Git; usa siempre los archivos `.example` como plantilla.

---

Desarrollado por [Santiago Herazo](https://github.com/Santiagoherazo).
