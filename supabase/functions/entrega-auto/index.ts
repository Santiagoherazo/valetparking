// Edge Function `entrega-auto`
//
// Confirma automaticamente la entrega cuando el valet deja el vehiculo en el
// punto de entrega y se va sin marcar "Entregue el vehiculo". La operacion se
// queda en READY_FOR_DELIVERY y el valet no puede tomar mas trabajo, asi que
// la presencia en la geocerca del destino (tracking_events ENTER/EXIT) se usa
// como evidencia:
//
//   ENTER -> permanencia >= 3 min -> EXIT -> recordatorio a los 5 min ->
//   cierre automatico a los 10 min.
//
// Solo aplica a entregas: el pago nunca se toca. Si no hay geocerca ni GPS, a
// los 15 min se le recuerda solo al valet; nada se cierra a ciegas.
//
// La dispara pg_cron cada minuto (migracion 20260101007500) a traves de
// `public.entrega_auto_dispatch()` y pg_net.
//
// Variables de entorno:
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY  los inyecta Supabase.
//   PUSH_SEND_SECRET                         secreto para delegar el push.
//
// Autenticacion: cabecera `x-cron-secret` con `internal_secrets.entrega_auto`.
// Cuerpo: { dryRun?: boolean }  (cuenta sin escribir ni notificar).
//
// Ajustes en `app_settings` (se pueden cambiar sin desplegar):
//   auto_delivery.enabled                  1/0
//   auto_delivery.dwell_minutes            3
//   auto_delivery.reminder_minutes         5
//   auto_delivery.grace_minutes            10
//   auto_delivery.no_gps_reminder_minutes  15

import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type, x-cron-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  });
}

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const PUSH_SEND_SECRET = Deno.env.get('PUSH_SEND_SECRET') ?? '';

const DEFAULTS = {
  dwell: 3,
  reminder: 5,
  grace: 10,
  noGps: 15,
};
const MAX_OPS = 50;

/** Comparacion de secretos en tiempo constante (evita filtrar por temporizacion). */
function secretEquals(a: string, b: string): boolean {
  if (a.length === 0 || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function minutes(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/**
 * Precision aceptable: si el GPS no la reporta se confia en la geocerca; si la
 * reporta, se exige que no supere el radio ni 100 m (evita un punto de red
 * movil a kilometros del restaurante).
 */
function accuracyOk(accuracy: number | null, radius: number | null): boolean {
  if (accuracy == null) return true;
  return accuracy <= Math.max(radius ?? 50, 100);
}

async function sendPush(body: Record<string, unknown>): Promise<void> {
  if (!PUSH_SEND_SECRET) return;
  await fetch(`${SUPABASE_URL}/functions/v1/push-send`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-push-secret': PUSH_SEND_SECRET },
    body: JSON.stringify(body),
  }).catch(() => undefined);
}

type Candidate = {
  op_id: string;
  order_id: string;
  order_number: string;
  branch_id: string;
  plate: string | null;
  valet_id: string;
  station_name: string | null;
  station_radius_m: number | null;
  ready_at: string;
  reminder_at: string | null;
  enter_at: string | null;
  exit_at: string;
  enter_accuracy_m: number | null;
  exit_accuracy_m: number | null;
};

async function loadSettings(admin: SupabaseClient) {
  const { data } = await admin
    .from('app_settings')
    .select('key, value')
    .like('key', 'auto_delivery.%');
  const map = new Map<string, string>();
  for (const row of data ?? []) {
    const r = row as { key: string; value: string | null };
    if (r.value != null) map.set(r.key, r.value);
  }
  return {
    enabled: (map.get('auto_delivery.enabled') ?? '1') !== '0',
    dwell: minutes(map.get('auto_delivery.dwell_minutes'), DEFAULTS.dwell),
    reminder: minutes(map.get('auto_delivery.reminder_minutes'), DEFAULTS.reminder),
    grace: minutes(map.get('auto_delivery.grace_minutes'), DEFAULTS.grace),
    noGps: minutes(map.get('auto_delivery.no_gps_reminder_minutes'), DEFAULTS.noGps),
  };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'Método no permitido' }, 405);

  try {
    const admin = createClient(SUPABASE_URL, SERVICE_ROLE, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data: secret } = await admin
      .from('internal_secrets')
      .select('value')
      .eq('name', 'entrega_auto')
      .maybeSingle();
    const provided = req.headers.get('x-cron-secret') ?? '';
    if (!secret?.value || !secretEquals(provided, secret.value)) {
      return json({ error: 'No autorizado' }, 403);
    }

    const body = (await req.json().catch(() => ({}))) as { dryRun?: boolean };
    const dryRun = body.dryRun === true;
    const settings = await loadSettings(admin);
    if (!settings.enabled) return json({ ok: true, disabled: true, dryRun });

    const now = Date.now();
    const result = {
      ok: true,
      dryRun,
      candidates: 0,
      autoDelivered: 0,
      reminded: 0,
      fallbackReminded: 0,
      skipped: 0,
      errors: [] as string[],
    };

    const { data: candidateRows, error: candidatesError } = await admin.rpc(
      'auto_delivery_candidates',
    );
    if (candidatesError) return json({ error: candidatesError.message }, 500);

    for (const raw of (candidateRows ?? []) as Candidate[]) {
      result.candidates += 1;

      const exitMs = Date.parse(raw.exit_at);
      const enterMs = raw.enter_at ? Date.parse(raw.enter_at) : null;
      if (!Number.isFinite(exitMs) || enterMs == null || !Number.isFinite(enterMs)) {
        result.skipped += 1;
        continue;
      }

      const dwellMin = (exitMs - enterMs) / 60_000;
      const visited =
        dwellMin >= settings.dwell &&
        accuracyOk(raw.enter_accuracy_m, raw.station_radius_m) &&
        accuracyOk(raw.exit_accuracy_m, raw.station_radius_m);
      const autoDue = visited && exitMs + settings.grace * 60_000 <= now;

      if (autoDue) {
        if (dryRun) {
          result.autoDelivered += 1;
          continue;
        }

        const { data: closed, error: closeError } = await admin.rpc('auto_deliver_confirm', {
          p_op_id: raw.op_id,
          p_enter_at: raw.enter_at,
          p_exit_at: raw.exit_at,
        });
        if (closeError) {
          result.errors.push(`${raw.op_id}: ${closeError.message}`);
          continue;
        }
        const closedRow = (closed ?? [])[0] as
          | {
              out_order_id: string;
              out_order_number: string;
              out_plate: string | null;
              out_valet_id: string;
            }
          | undefined;
        if (!closedRow) {
          // El valet confirmo manualmente entre la consulta y el cierre.
          result.skipped += 1;
          continue;
        }

        result.autoDelivered += 1;
        const plate = closedRow.out_plate ?? 'vehículo';
        const station = raw.station_name ?? 'el destino';
        await sendPush({
          toRoles: ['BANCO'],
          branchId: raw.branch_id,
          title: `Entrega confirmada por GPS · ${plate}`,
          body: `El vehículo ${plate} (orden ${closedRow.out_order_number}) se entregó en ${station}. Falta el cobro.`,
          url: '/?v=entregas',
        });
        await sendPush({
          userIds: [closedRow.out_valet_id],
          title: `Entrega cerrada automáticamente · ${plate}`,
          body: `${plate} (orden ${closedRow.out_order_number}) se marcó entregada por GPS. Revisa tu historial.`,
          url: '/?v=history',
        });
        continue;
      }

      // Recordatorio al valet a los `reminder` minutos del EXIT. Se marca antes
      // de enviar para no repetirlo en el siguiente tick.
      if (!raw.reminder_at && exitMs + settings.reminder * 60_000 <= now) {
        if (dryRun) {
          result.reminded += 1;
          continue;
        }
        await admin
          .from('parking_operations')
          .update({ delivery_reminder_at: new Date().toISOString() })
          .eq('id', raw.op_id)
          .is('delivery_reminder_at', null);
        result.reminded += 1;
        await sendPush({
          userIds: [raw.valet_id],
          title: `Confirma la entrega · ${raw.plate ?? 'vehículo'}`,
          body: `${raw.plate ?? 'El vehículo'} (orden ${raw.order_number}) sigue como no entregado en ${raw.station_name ?? 'el destino'}. Confírmalo para liberar tu turno.`,
          url: '/?v=deliveries',
        });
      }
    }

    // Sin GPS ni geocerca: a los 15 min de READY_FOR_DELIVERY se le recuerda
    // solo al valet. Se exige que no haya ninguna marca en el destino, para no
    // duplicar el recordatorio de la visita.
    const cutoff = new Date(now - settings.noGps * 60_000).toISOString();
    const { data: ops } = await admin
      .from('parking_operations')
      .select('id, order_item_id, vehicle_id, ready_at')
      .eq('status', 'READY_FOR_DELIVERY')
      .is('delivery_reminder_at', null)
      .not('ready_at', 'is', null)
      .lte('ready_at', cutoff)
      .limit(MAX_OPS);

    const rows = (ops ?? []) as {
      id: string;
      order_item_id: string;
      vehicle_id: string | null;
      ready_at: string;
    }[];

    if (rows.length) {
      const itemIds = [...new Set(rows.map((r) => r.order_item_id))];
      const vehicleIds = [
        ...new Set(rows.map((r) => r.vehicle_id).filter((id): id is string => Boolean(id))),
      ];

      const [{ data: items }, { data: vehicles }] = await Promise.all([
        admin.from('order_items').select('id, order_id').in('id', itemIds),
        vehicleIds.length
          ? admin.from('vehicles').select('id, plate').in('id', vehicleIds)
          : Promise.resolve({ data: [] as { id: string; plate: string }[] }),
      ]);

      const orderByItem = new Map<string, string>();
      for (const it of items ?? []) {
        const row = it as { id: string; order_id: string };
        orderByItem.set(row.id, row.order_id);
      }
      const plateByVehicle = new Map<string, string>();
      for (const v of vehicles ?? []) {
        const row = v as { id: string; plate: string };
        plateByVehicle.set(row.id, row.plate);
      }

      const orderIds = [...new Set(orderByItem.values())];
      const { data: orderRows } = orderIds.length
        ? await admin
            .from('orders')
            .select('id, order_number, branch_id, status, delivery_assigned_to, destination_station_id')
            .in('id', orderIds)
        : { data: [] as Record<string, unknown>[] };

      const orderById = new Map<
        string,
        {
          id: string;
          order_number: string;
          branch_id: string;
          status: string;
          delivery_assigned_to: string | null;
          destination_station_id: string | null;
        }
      >();
      for (const o of orderRows ?? []) {
        const row = o as {
          id: string;
          order_number: string;
          branch_id: string;
          status: string;
          delivery_assigned_to: string | null;
          destination_station_id: string | null;
        };
        orderById.set(row.id, row);
      }

      const stationIds = [
        ...new Set(
          [...orderById.values()]
            .map((o) => o.destination_station_id)
            .filter((id): id is string => Boolean(id)),
        ),
      ];
      const { data: events } = orderIds.length && stationIds.length
        ? await admin
            .from('tracking_events')
            .select('order_id, station_id, user_id, occurred_at')
            .in('order_id', orderIds)
            .in('station_id', stationIds)
        : { data: [] as Record<string, unknown>[] };

      for (const row of rows) {
        const order = orderById.get(orderByItem.get(row.order_item_id) ?? '');
        if (!order || order.status !== 'IN_PROGRESS' || !order.delivery_assigned_to) continue;

        const gpsSeen = (events ?? []).some((e) => {
          const ev = e as {
            order_id: string;
            station_id: string;
            user_id: string | null;
            occurred_at: string;
          };
          return (
            ev.order_id === order.id &&
            ev.station_id === order.destination_station_id &&
            ev.user_id === order.delivery_assigned_to &&
            Date.parse(ev.occurred_at) >= Date.parse(row.ready_at)
          );
        });
        if (gpsSeen) continue;

        if (dryRun) {
          result.fallbackReminded += 1;
          continue;
        }
        await admin
          .from('parking_operations')
          .update({ delivery_reminder_at: new Date().toISOString() })
          .eq('id', row.id)
          .is('delivery_reminder_at', null);

        result.fallbackReminded += 1;
        const plate = row.vehicle_id ? (plateByVehicle.get(row.vehicle_id) ?? '') : '';
        const mins = Math.round(settings.noGps);
        await sendPush({
          userIds: [order.delivery_assigned_to],
          title: `Entrega pendiente · ${plate}`,
          body: `${plate} (orden ${order.order_number}) lleva ${mins} minutos lista para entregar. Confírmala para liberar tu turno.`,
          url: '/?v=deliveries',
        });
      }
    }

    return json(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Error inesperado';
    return json({ error: message }, 500);
  }
});
