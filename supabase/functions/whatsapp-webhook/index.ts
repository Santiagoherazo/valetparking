// Edge Function `whatsapp-webhook`
//
// Recibe los webhooks de la WhatsApp Cloud API de Meta:
//   * GET  -> verificacion del endpoint (hub.challenge).
//   * POST -> mensajes entrantes y acuses de entrega (statuses).
//
// Cuando un cliente escribe pidiendo su vehiculo, se marca la operacion de
// parqueo como EXIT_REQUESTED y se avisa por push a los valets de la sede.
//
// Variables de entorno:
//   WHATSAPP_VERIFY_TOKEN  Cadena secreta que se configura en Meta para el GET.
//   WHATSAPP_APP_SECRET    App Secret de Meta: valida la firma X-Hub-Signature-256.
//   WHATSAPP_TOKEN            Token para responder al cliente.
//   WHATSAPP_PHONE_NUMBER_ID  Numero emisor.
//   WHATSAPP_API_VERSION      Default v21.0.
//   WHATSAPP_GRAPH_BASE       Default https://graph.facebook.com
//   PUSH_SEND_SECRET          Para avisar a los valets via push-send.
//
// Esta funcion debe desplegarse con verify_jwt = false (ver supabase/config.toml).

import { createClient } from 'npm:@supabase/supabase-js@2';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const WHATSAPP_VERIFY_TOKEN = Deno.env.get('WHATSAPP_VERIFY_TOKEN') ?? '';
const WHATSAPP_APP_SECRET = Deno.env.get('WHATSAPP_APP_SECRET') ?? '';
const WHATSAPP_TOKEN = Deno.env.get('WHATSAPP_TOKEN') ?? '';
const WHATSAPP_PHONE_NUMBER_ID = Deno.env.get('WHATSAPP_PHONE_NUMBER_ID') ?? '';
const WHATSAPP_API_VERSION = Deno.env.get('WHATSAPP_API_VERSION') ?? 'v21.0';
const WHATSAPP_GRAPH_BASE = Deno.env.get('WHATSAPP_GRAPH_BASE') ?? 'https://graph.facebook.com';
const PUSH_SEND_SECRET = Deno.env.get('PUSH_SEND_SECRET') ?? '';

const admin = createClient(SUPABASE_URL, SERVICE_ROLE, {
  auth: { persistSession: false, autoRefreshToken: false },
});

function text(body: string, status = 200): Response {
  return new Response(body, { status, headers: { 'Content-Type': 'text/plain' } });
}

async function hmacHex(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
  return [...new Uint8Array(signature)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function verifySignature(raw: string, header: string | null): Promise<boolean> {
  if (!WHATSAPP_APP_SECRET) return true; // Sin secreto configurado no se puede validar.
  if (!header) return false;
  const expected = `sha256=${await hmacHex(WHATSAPP_APP_SECRET, raw)}`;
  return timingSafeEqual(expected, header);
}

/** Envia texto libre y lo registra en la bitacora. */
async function reply(to: string, body: string, orderId: string | null, branchId: string | null) {
  if (!WHATSAPP_TOKEN || !WHATSAPP_PHONE_NUMBER_ID) return;
  let waMessageId: string | null = null;
  let error: string | null = null;
  try {
    const response = await fetch(
      `${WHATSAPP_GRAPH_BASE}/${WHATSAPP_API_VERSION}/${WHATSAPP_PHONE_NUMBER_ID}/messages`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${WHATSAPP_TOKEN}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ messaging_product: 'whatsapp', to, type: 'text', text: { body } }),
      },
    );
    const result = (await response.json().catch(() => ({}))) as {
      messages?: { id: string }[];
      error?: { message?: string };
    };
    waMessageId = result.messages?.[0]?.id ?? null;
    if (!response.ok) error = result.error?.message ?? `HTTP ${response.status}`;
  } catch (cause) {
    error = cause instanceof Error ? cause.message : 'Error al enviar';
  }
  await admin.from('whatsapp_messages').insert({
    wa_message_id: waMessageId,
    direction: 'OUT',
    status: error ? 'failed' : 'sent',
    message_type: 'text',
    to_phone: to,
    order_id: orderId,
    branch_id: branchId,
    body,
    error,
  });
}

/** Aviso push a los valets de la sede. */
async function notifyValets(branchId: string | null, title: string, body: string) {
  if (!PUSH_SEND_SECRET || !branchId) return;
  try {
    const { data: valets } = await admin.rpc('staff_user_ids', {
      p_role_code: 'VALET',
      p_branch_id: branchId,
    });
    const userIds = (valets ?? []) as string[];
    if (userIds.length === 0) return;
    await fetch(`${SUPABASE_URL}/functions/v1/push-send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-push-secret': PUSH_SEND_SECRET },
      body: JSON.stringify({ userIds, title, body, url: '/' }),
    });
  } catch {
    /* push best-effort */
  }
}

const EXIT_KEYWORDS =
  /retir|mi carro|mi auto|mi veh|traer|entreg|sacar|recoger|voy por|ya voy|listo/i;

function wantsExit(body: string): boolean {
  return EXIT_KEYWORDS.test(body);
}

function plateIn(body: string): string | null {
  const match = body.toUpperCase().match(/\b([A-Z]{3})[-\s]?(\d{2})([A-Z0-9])?\b/);
  return match ? `${match[1]}${match[2]}${match[3] ?? ''}` : null;
}

interface IncomingMessage {
  from: string;
  id: string;
  type: string;
  text?: { body?: string };
  button?: { text?: string };
  interactive?: { button_reply?: { title?: string }; list_reply?: { title?: string } };
}

function messageText(message: IncomingMessage): string {
  return (
    message.text?.body ??
    message.button?.text ??
    message.interactive?.button_reply?.title ??
    message.interactive?.list_reply?.title ??
    ''
  );
}

async function handleIncoming(message: IncomingMessage) {
  const from = message.from;
  const bodyText = messageText(message).trim();

  const { data: customers } = await admin.rpc('find_customer_by_phone', { p_phone: from });
  const customer = Array.isArray(customers) ? customers[0] : customers;

  const { data: rows } = customer
    ? await admin.rpc('active_parking_for_customer', { p_customer_id: customer.id })
    : { data: null };
  const active = Array.isArray(rows) ? rows[0] : rows;

  // Se guarda con la orden y la sede del vehiculo activo (cuando existe) para
  // que el BANCO pueda ver el entrante y marcar "pidio por WhatsApp": por RLS
  // solo ve los mensajes de su sede.
  await admin.from('whatsapp_messages').insert({
    wa_message_id: message.id,
    direction: 'IN',
    status: 'received',
    message_type: message.type === 'text' ? 'text' : 'unknown',
    from_phone: from,
    customer_id: customer?.id ?? null,
    order_id: (active?.order_id as string | undefined) ?? null,
    branch_id: (active?.branch_id as string | undefined) ?? null,
    body: bodyText || null,
    payload: message as unknown as Record<string, unknown>,
  });

  const named = customer?.name ? `, ${customer.name}` : '';

  if (!active) {
    await reply(
      from,
      `Hola${named}. No encontramos un vehículo a tu nombre en este momento. Si ya lo dejaste, responde con la placa.`,
      null,
      null,
    );
    return;
  }

  const plate = active.plate as string;
  const orderNumber = active.order_number as string;
  const orderId = active.order_id as string;
  const branchId = active.branch_id as string | null;
  const status = active.operation_status as string;

  const plateMention = plateIn(bodyText);
  const matchedPlate = plateMention === null || plateMention === plate.toUpperCase();
  const shouldRequest = wantsExit(bodyText) && matchedPlate;

  if (!shouldRequest) {
    await reply(
      from,
      `Hola${named}. Tenemos tu vehículo ${plate} (orden ${orderNumber}). Responde "retiro" cuando quieras que lo traigamos.`,
      orderId,
      branchId,
    );
    return;
  }

  if (status === 'PARKED') {
    // PARKED -> EXIT_REQUESTED es la unica transicion valida hacia el retiro
    // (RECEIVED -> EXIT_REQUESTED la rechaza el trigger de estados).
    await admin
      .from('parking_operations')
      .update({ status: 'EXIT_REQUESTED', exit_requested_at: new Date().toISOString() })
      .eq('id', active.operation_id);
    await reply(
      from,
      `Perfecto${named}. Ya avisamos para traer tu vehículo ${plate}. Te esperamos en la recepción.`,
      orderId,
      branchId,
    );
    await notifyValets(
      branchId,
      'Retiro por WhatsApp',
      `${customer?.name ?? 'Un cliente'} pide su vehículo ${plate} (orden ${orderNumber}).`,
    );
  } else if (status === 'READY_FOR_DELIVERY') {
    await reply(
      from,
      `Tu vehículo ${plate} ya está listo en la recepción. Puedes recogerlo cuando quieras.`,
      orderId,
      branchId,
    );
  } else {
    await reply(
      from,
      `Tu vehículo ${plate} ya está en proceso de retiro; te avisamos cuando esté en la recepción.`,
      orderId,
      branchId,
    );
  }
}

interface WebhookStatus {
  id: string;
  status: string;
  recipient_id?: string;
}

async function handleStatus(status: WebhookStatus) {
  if (!status?.id) return;
  await admin
    .from('whatsapp_messages')
    .update({ status: status.status, updated_at: new Date().toISOString() })
    .eq('wa_message_id', status.id);
}

Deno.serve(async (req) => {
  const url = new URL(req.url);

  // Verificacion del endpoint (Meta hace un GET al configurar el webhook).
  if (req.method === 'GET') {
    const mode = url.searchParams.get('hub.mode');
    const token = url.searchParams.get('hub.verify_token');
    const challenge = url.searchParams.get('hub.challenge') ?? '';
    if (mode === 'subscribe' && WHATSAPP_VERIFY_TOKEN && token === WHATSAPP_VERIFY_TOKEN) {
      return text(challenge);
    }
    return text('forbidden', 403);
  }

  if (req.method !== 'POST') return text('method not allowed', 405);

  const raw = await req.text();
  if (!(await verifySignature(raw, req.headers.get('x-hub-signature-256')))) {
    return text('invalid signature', 401);
  }

  let payload: {
    entry?: { changes?: { value?: { messages?: IncomingMessage[]; statuses?: WebhookStatus[] } }[] }[];
  };
  try {
    payload = JSON.parse(raw);
  } catch {
    return text('bad request', 400);
  }

  // Se responde 200 siempre para que Meta no reintente; los errores se ignoran.
  try {
    for (const entry of payload.entry ?? []) {
      for (const change of entry.changes ?? []) {
        const value = change.value ?? {};
        for (const status of value.statuses ?? []) await handleStatus(status);
        for (const message of value.messages ?? []) await handleIncoming(message);
      }
    }
  } catch (error) {
    console.error('[whatsapp-webhook]', error);
  }

  return text('EVENT_RECEIVED');
});
