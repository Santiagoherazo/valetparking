// Edge Function `retiro-reminder`
//
// Avisa al KEY de la sede cuando un vehiculo lleva 15 minutos con el retiro
// solicitado (`parking_operations.status = 'EXIT_REQUESTED'`) y todavia no se
// marca listo. La dispara pg_cron cada minuto (migracion 20260101005800) a
// traves de `public.retiro_reminder_dispatch()` y pg_net, asi que funciona con
// la app abierta o cerrada, en web y en nativo: el aviso es un push del
// servidor (FCM / Web Push), no una alarma local del dispositivo.
//
// Variables de entorno (Supabase -> Edge Functions -> Secrets):
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY  los inyecta Supabase.
//   PUSH_SEND_SECRET                         secreto para delegar el push.
//
// Autenticacion: cabecera `x-cron-secret` con el valor aleatorio de
// `public.internal_secrets` (solo el cron lo conoce).
//
// Cuerpo: { dryRun?: boolean }  (dryRun cuenta sin notificar ni marcar).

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

const MINUTES = 15;
const MAX_OPS = 50;

/** Comparacion de secretos en tiempo constante (evita filtrar por temporizacion). */
function secretEquals(a: string, b: string): boolean {
  if (a.length === 0 || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function roleCode(roles: unknown): string | undefined {
  if (Array.isArray(roles)) return (roles[0] as { code?: string } | undefined)?.code;
  return (roles as { code?: string } | null)?.code;
}

/** Ids de los usuarios KEY activos de la sede. */
async function keyUserIds(admin: SupabaseClient, branchId: string): Promise<string[]> {
  const { data } = await admin
    .from('users')
    .select('id, roles!users_role_id_fkey(code)')
    .eq('branch_id', branchId)
    .eq('status', 'ACTIVE')
    .is('deleted_at', null);
  return (data ?? [])
    .filter((u) => roleCode((u as { roles?: unknown }).roles) === 'KEY')
    .map((u) => (u as { id: string }).id);
}

async function sendPush(userIds: string[], title: string, body: string): Promise<unknown> {
  if (userIds.length === 0 || !PUSH_SEND_SECRET) return { skipped: true };
  const response = await fetch(`${SUPABASE_URL}/functions/v1/push-send`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-push-secret': PUSH_SEND_SECRET },
    body: JSON.stringify({ userIds, title, body, url: '/' }),
  });
  return await response.json().catch(() => ({ ok: response.ok }));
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
      .eq('name', 'retiro_reminder')
      .maybeSingle();
    const provided = req.headers.get('x-cron-secret') ?? '';
    if (!secret?.value || !secretEquals(provided, secret.value)) {
      return json({ error: 'No autorizado' }, 403);
    }

    const body = (await req.json().catch(() => ({}))) as { dryRun?: boolean };
    const dryRun = body.dryRun === true;
    const cutoff = new Date(Date.now() - MINUTES * 60_000).toISOString();

    const { data: ops, error } = await admin
      .from('parking_operations')
      .select('id, order_item_id, vehicle_id')
      .eq('status', 'EXIT_REQUESTED')
      .is('exit_reminder_at', null)
      .not('exit_requested_at', 'is', null)
      .lte('exit_requested_at', cutoff)
      .limit(MAX_OPS);
    if (error) return json({ error: error.message }, 500);
    if (!ops?.length) return json({ ok: true, stale: 0, notified: 0, dryRun });

    const itemIds = [...new Set(ops.map((o) => (o as { order_item_id: string }).order_item_id))];
    const vehicleIds = [
      ...new Set(
        ops
          .map((o) => (o as { vehicle_id: string | null }).vehicle_id)
          .filter((id): id is string => Boolean(id)),
      ),
    ];

    const [{ data: items }, { data: vehicles }] = await Promise.all([
      admin.from('order_items').select('id, order_id').in('id', itemIds),
      vehicleIds.length
        ? admin.from('vehicles').select('id, plate').in('id', vehicleIds)
        : Promise.resolve({ data: [] as { id: string; plate: string }[] }),
    ]);

    const orderByItem = new Map<string, string>();
    for (const it of items ?? []) {
      orderByItem.set((it as { id: string }).id, (it as { order_id: string }).order_id);
    }
    const plateByVehicle = new Map<string, string>();
    for (const v of vehicles ?? []) {
      plateByVehicle.set((v as { id: string }).id, (v as { plate: string }).plate);
    }

    const orderIds = [...new Set(orderByItem.values())];
    const { data: orderRows } = orderIds.length
      ? await admin.from('orders').select('id, order_number, branch_id, status').in('id', orderIds)
      : { data: [] as { id: string; order_number: string; branch_id: string; status: string }[] };
    const orderById = new Map<
      string,
      { id: string; order_number: string; branch_id: string; status: string }
    >();
    for (const o of orderRows ?? []) {
      const row = o as { id: string; order_number: string; branch_id: string; status: string };
      orderById.set(row.id, row);
    }

    const keyCache = new Map<string, string[]>();
    let notified = 0;

    for (const op of ops) {
      const row = op as { id: string; order_item_id: string; vehicle_id: string | null };
      const order = orderById.get(orderByItem.get(row.order_item_id) ?? '');
      if (!order || order.status === 'CANCELLED' || order.status === 'COMPLETED') continue;

      if (!dryRun) {
        await admin
          .from('parking_operations')
          .update({ exit_reminder_at: new Date().toISOString() })
          .eq('id', row.id);

        let userIds = keyCache.get(order.branch_id);
        if (!userIds) {
          userIds = await keyUserIds(admin, order.branch_id);
          keyCache.set(order.branch_id, userIds);
        }

        const plate = row.vehicle_id ? (plateByVehicle.get(row.vehicle_id) ?? '') : '';
        await sendPush(
          userIds,
          'Retiro esperando',
          `El vehículo ${plate} (${order.order_number}) lleva 15 minutos con retiro solicitado. Márcalo listo.`,
        );
      }
      notified += 1;
    }

    return json({ ok: true, stale: ops.length, notified, dryRun });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Error inesperado';
    return json({ error: message }, 500);
  }
});
