// Edge Function `whatsapp-send`
//
// Envia mensajes de WhatsApp por la Cloud API de Meta y (opcionalmente) dispara
// una notificacion push a los usuarios indicados, para tener ambos canales en
// el mismo paso.
//
// Variables de entorno (Supabase -> Edge Functions -> Secrets):
//   WHATSAPP_TOKEN            Token de acceso (System User permanente) de Meta.
//   WHATSAPP_PHONE_NUMBER_ID  Id del numero emisor (WhatsApp -> API Setup).
//   WHATSAPP_API_VERSION      Version de la Graph API. Default: v21.0.
//   WHATSAPP_GRAPH_BASE       Base de la Graph API. Default: https://graph.facebook.com
//   WHATSAPP_SEND_SECRET      Secreto compartido opcional para invocarla desde
//                             otros servicios sin token de usuario.
//   PUSH_SEND_SECRET          Secreto de push-send (para delegar el push).
//
// Autenticacion: usuario con permiso `orders.manage`/`customers.manage` o
// cabecera `x-whatsapp-secret`.
//
// Cuerpo:
//   {
//     to?: string,                 // telefono destino (cualquier formato)
//     customerId?: string,         // alterna: resuelve el telefono del cliente
//     orderId?: string,            // se guarda en la bitacora
//     branchId?: string,
//     text?: string,               // texto libre (ventana 24h / numero de prueba)
//     template?: { name, language?, components? },  // plantilla aprobada
//     media?: { link, type, caption? },             // imagen/video/documento
//     push?: { userIds, title, body, url?, data? }, // push combinado
//     record?: boolean             // default true: guardar en whatsapp_messages
//   }

import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type, x-whatsapp-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  });
}

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const WHATSAPP_TOKEN = Deno.env.get('WHATSAPP_TOKEN') ?? '';
const WHATSAPP_PHONE_NUMBER_ID = Deno.env.get('WHATSAPP_PHONE_NUMBER_ID') ?? '';
const WHATSAPP_API_VERSION = Deno.env.get('WHATSAPP_API_VERSION') ?? 'v21.0';
const WHATSAPP_GRAPH_BASE = Deno.env.get('WHATSAPP_GRAPH_BASE') ?? 'https://graph.facebook.com';
const WHATSAPP_SEND_SECRET = Deno.env.get('WHATSAPP_SEND_SECRET') ?? '';
const PUSH_SEND_SECRET = Deno.env.get('PUSH_SEND_SECRET') ?? '';

interface TemplatePayload {
  name: string;
  language?: string;
  components?: unknown[];
}

interface MediaPayload {
  link: string;
  type: 'image' | 'video' | 'document' | 'audio';
  caption?: string;
}

interface PushPayload {
  userIds: string[];
  title: string;
  body: string;
  url?: string;
  data?: Record<string, string>;
}

interface Body {
  to?: string;
  customerId?: string;
  orderId?: string;
  branchId?: string;
  text?: string;
  template?: TemplatePayload;
  media?: MediaPayload;
  push?: PushPayload;
  record?: boolean;
}

/** Normaliza a digitos con indicativo (sin +), como espera la Cloud API. */
function normalizePhone(phone: string | null, defaultCc = '57'): string | null {
  if (!phone) return null;
  let v = phone.replace(/\D/g, '');
  if (!v) return null;
  if (v.startsWith('00')) v = v.slice(2);
  if (v.length <= 10 && !v.startsWith(defaultCc)) v = defaultCc + v;
  return v;
}

async function isPrivilegedCaller(admin: SupabaseClient, req: Request): Promise<boolean> {
  const authHeader = req.headers.get('Authorization') ?? '';
  if (!authHeader.startsWith('Bearer ')) return false;
  const callerClient = createClient(SUPABASE_URL, ANON_KEY, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await callerClient.auth.getUser();
  if (error || !data.user) return false;

  const [{ data: canOrders }, { data: canCustomers }] = await Promise.all([
    admin.rpc('user_has_permission', { p_uid: data.user.id, p_code: 'orders.manage' }),
    admin.rpc('user_has_permission', { p_uid: data.user.id, p_code: 'customers.manage' }),
  ]);
  return canOrders === true || canCustomers === true;
}

function buildMessage(to: string, body: Body): Record<string, unknown> {
  const base = { messaging_product: 'whatsapp', to };
  if (body.template) {
    return {
      ...base,
      type: 'template',
      template: {
        name: body.template.name,
        language: { code: body.template.language ?? 'es' },
        ...(body.template.components ? { components: body.template.components } : {}),
      },
    };
  }
  if (body.media) {
    const mediaType = body.media.type;
    return {
      ...base,
      type: mediaType,
      [mediaType]: {
        link: body.media.link,
        ...(body.media.caption ? { caption: body.media.caption } : {}),
      },
    };
  }
  return { ...base, type: 'text', text: { preview_url: false, body: body.text ?? '' } };
}

function messageType(body: Body): string {
  if (body.template) return 'template';
  if (body.media) return 'media';
  return 'text';
}

async function sendPush(admin: SupabaseClient, push: PushPayload): Promise<unknown> {
  if (!push?.userIds?.length || !PUSH_SEND_SECRET) return { skipped: true };
  const response = await fetch(`${SUPABASE_URL}/functions/v1/push-send`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-push-secret': PUSH_SEND_SECRET },
    body: JSON.stringify(push),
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

    const providedSecret = req.headers.get('x-whatsapp-secret') ?? '';
    const secretOk = WHATSAPP_SEND_SECRET.length > 0 && providedSecret === WHATSAPP_SEND_SECRET;
    if (!secretOk && !(await isPrivilegedCaller(admin, req))) {
      return json({ error: 'No autorizado' }, 403);
    }

    const body = (await req.json()) as Body;

    // Resolver destinatario.
    let to = normalizePhone(body.to ?? null);
    let customerId = body.customerId ?? null;
    if (!to && customerId) {
      const { data } = await admin
        .from('customers')
        .select('id, phone')
        .eq('id', customerId)
        .maybeSingle();
      to = normalizePhone((data?.phone as string | null) ?? null);
    }

    // El push no necesita WhatsApp: se puede pedir solo push.
    if (!to) {
      if (body.push) {
        return json({ ok: true, push: await sendPush(admin, body.push) });
      }
      return json({ error: 'Falta el destinatario (to o customerId con teléfono)' }, 400);
    }

    if (!WHATSAPP_TOKEN || !WHATSAPP_PHONE_NUMBER_ID) {
      return json({ error: 'Falta configurar WHATSAPP_TOKEN / WHATSAPP_PHONE_NUMBER_ID' }, 500);
    }

    // No se puede mandar vacio.
    if (!body.text && !body.template && !body.media) {
      return json({ error: 'Falta text, template o media' }, 400);
    }

    const record = body.record !== false;
    const payload = buildMessage(to, body);

    const response = await fetch(
      `${WHATSAPP_GRAPH_BASE}/${WHATSAPP_API_VERSION}/${WHATSAPP_PHONE_NUMBER_ID}/messages`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${WHATSAPP_TOKEN}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
    );
    const result = (await response.json().catch(() => ({}))) as {
      messages?: { id: string }[];
      error?: { message?: string; code?: number };
    };

    const waMessageId = result.messages?.[0]?.id ?? null;
    const failed = !response.ok || !waMessageId;

    if (record) {
      await admin.from('whatsapp_messages').insert({
        wa_message_id: waMessageId,
        direction: 'OUT',
        status: failed ? 'failed' : 'sent',
        message_type: messageType(body),
        from_phone: WHATSAPP_PHONE_NUMBER_ID,
        to_phone: to,
        customer_id: customerId,
        order_id: body.orderId ?? null,
        branch_id: body.branchId ?? null,
        template_name: body.template?.name ?? null,
        body: body.text ?? body.media?.caption ?? null,
        error: failed ? (result.error?.message ?? `HTTP ${response.status}`) : null,
        payload: payload as Record<string, unknown>,
      });
    }

    const push = body.push ? await sendPush(admin, body.push) : undefined;

    if (failed) {
      return json({ ok: false, error: result.error?.message ?? `HTTP ${response.status}`, push }, 502);
    }
    return json({ ok: true, messageId: waMessageId, push });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Error inesperado';
    return json({ error: message }, 500);
  }
});
