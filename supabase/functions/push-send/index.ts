// Edge Function `push-send`
//
// Envia notificaciones push (Firebase Cloud Messaging, API HTTP v1) a los
// dispositivos de uno o varios usuarios.
//
// Variables de entorno (Supabase -> Edge Functions -> Secrets):
//   FIREBASE_SERVICE_ACCOUNT  JSON completo de la cuenta de servicio de Firebase
//                             (Firebase Console -> Configuracion -> Cuentas de servicio).
//   PUSH_SEND_SECRET          Secreto compartido opcional para invocarla desde
//                             triggers/webhooks sin token de usuario.
//
// Autenticacion: admin autenticado (rol ADMIN), quien tenga `orders.manage`,
// `users.manage` o `push.send` (KEY y VALET avisan desde su puesto de trabajo),
// o la cabecera `x-push-secret` para triggers/webhooks.
//
// Cuerpo: { userIds?: string[], toRoles?: string[], branchId?: string,
//           title: string, body: string, url?: string, data?: object }
//
// `toRoles` resuelve los destinatarios en el servidor. Es necesario para roles
// sin `users.view` (KEY, VALET): no pueden leer la tabla `users` para saber
// quien es BANCO en su sede, y el catalogo de la app no se los expone.
// Se toman el rol primario y los roles adicionales (`user_roles`).

import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type, x-push-secret',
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
const FIREBASE_SERVICE_ACCOUNT = Deno.env.get('FIREBASE_SERVICE_ACCOUNT') ?? '';
const PUSH_SEND_SECRET = Deno.env.get('PUSH_SEND_SECRET') ?? '';

const TOKEN_URI = 'https://oauth2.googleapis.com/token';
const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';

/** Comparacion de secretos en tiempo constante (evita filtrar por temporizacion). */
function secretEquals(a: string, b: string): boolean {
  if (a.length === 0 || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

interface Body {
  userIds?: string[];
  toRoles?: string[];
  branchId?: string | null;
  title?: string;
  body?: string;
  url?: string;
  data?: Record<string, string>;
}

const MAX_TITLE = 120;
const MAX_BODY = 500;

/**
 * Solo rutas internas. Un `url` arbitrario llegaba a `clients.openWindow(url)` y
 * a `fcm_options.link`: `//evil.com`, `/\evil.com` o `https://evil.com` abren
 * un sitio externo (phishing) desde una notificacion de la app.
 */
function internalUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '/';
  return /^\/(?![/\\])/.test(raw) ? raw : '/';
}

/** Normaliza el aviso: acota el texto y deja el `url` como ruta interna. */
function normalizedNotice(body: Body): Body {
  return {
    title: (typeof body.title === 'string' ? body.title : '').slice(0, MAX_TITLE) || undefined,
    body: typeof body.body === 'string' ? body.body.slice(0, MAX_BODY) : undefined,
    url: internalUrl(body.url),
    data: body.data,
  };
}

interface ServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
}

function base64Url(input: Uint8Array | string): string {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function accessToken(account: ServiceAccount): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = base64Url(
    JSON.stringify({
      iss: account.client_email,
      scope: FCM_SCOPE,
      aud: TOKEN_URI,
      iat: now,
      exp: now + 3600,
    }),
  );
  const unsigned = `${header}.${claims}`;

  const keyData = account.private_key
    .replace('-----BEGIN PRIVATE KEY-----', '')
    .replace('-----END PRIVATE KEY-----', '')
    .replace(/\s+/g, '');
  const raw = Uint8Array.from(atob(keyData), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey(
    'pkcs8',
    raw,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    key,
    new TextEncoder().encode(unsigned),
  );
  const assertion = `${unsigned}.${base64Url(new Uint8Array(signature))}`;

  const response = await fetch(TOKEN_URI, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
  });
  const payload = (await response.json()) as { access_token?: string; error?: string };
  if (!response.ok || !payload.access_token) {
    throw new Error(payload.error ?? 'No se pudo obtener el token de FCM');
  }
  return payload.access_token;
}

async function sendToToken(
  projectId: string,
  token: string,
  bearer: string,
  message: Body,
): Promise<'ok' | 'invalid' | 'error'> {
  const response = await fetch(`https://fcm.googleapis.com/v1/projects/${projectId}/messages:send`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      message: {
        token,
        notification: { title: message.title ?? 'Cars Parking', body: message.body ?? '' },
        data: { ...(message.data ?? {}), url: message.url ?? '/' },
        // Android: prioridad alta y canal propio (creado por la app) para que el
        // aviso suene y salga como emergente aun con el telefono en reposo.
        android: {
          priority: 'HIGH',
          notification: { channel_id: 'valet_alerts', sound: 'default' },
        },
        webpush: {
          fcm_options: { link: message.url ?? '/' },
          notification: { icon: '/icon-192.png', badge: '/icon-192.png' },
        },
      },
    }),
  });
  if (response.ok) return 'ok';
  const payload = (await response.json().catch(() => ({}))) as {
    error?: { status?: string; details?: unknown };
  };
  const status = payload.error?.status ?? '';
  if (response.status === 404 || status === 'UNREGISTERED' || status === 'NOT_FOUND') {
    return 'invalid';
  }
  return 'error';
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

  const { data: caller } = await admin
    .from('users')
    .select('roles!users_role_id_fkey(code)')
    .eq('id', data.user.id)
    .maybeSingle();
  const roles = caller?.roles as unknown;
  const code = Array.isArray(roles)
    ? (roles[0] as { code?: string } | undefined)?.code
    : (roles as { code?: string } | null)?.code;
  if (code === 'ADMIN') return true;

  const [orders, users, push] = await Promise.all([
    admin.rpc('user_has_permission', { p_uid: data.user.id, p_code: 'orders.manage' }),
    admin.rpc('user_has_permission', { p_uid: data.user.id, p_code: 'users.manage' }),
    admin.rpc('user_has_permission', { p_uid: data.user.id, p_code: 'push.send' }),
  ]);
  return orders.data === true || users.data === true || push.data === true;
}

/**
 * Destinatarios del aviso: los `userIds` explicitos mas los usuarios de los
 * roles pedidos (`toRoles`), acotados a la sede `branchId` si viene. Los roles
 * adicionales cuentan igual que el primario. El rol CUSTOMER se ignora: son
 * clientes, no personal (y saldrian de la tabla `users` por la policy de
 * `customers.view`).
 */
async function recipients(admin: SupabaseClient, body: Body): Promise<string[]> {
  const ids = new Set((body.userIds ?? []).filter(Boolean));
  const roles = (body.toRoles ?? []).filter((r): r is string => Boolean(r) && r !== 'CUSTOMER');
  const branch = body.branchId || null;
  if (roles.length === 0) return [...ids];

  const [primary, extras] = await Promise.all([
    admin
      .from('users')
      .select('id, branch_id, roles!users_role_id_fkey!inner(code)')
      .in('roles.code', roles)
      .is('deleted_at', null)
      .eq('status', 'ACTIVE'),
    admin
      .from('user_roles')
      .select(
        'user_id, users!user_roles_user_id_fkey!inner(branch_id, status, deleted_at), roles!user_roles_role_id_fkey!inner(code)',
      )
      .in('roles.code', roles)
      .is('users.deleted_at', null)
      .eq('users.status', 'ACTIVE'),
  ]);

  const inBranch = (row: { branch_id?: string | null } | null | undefined): boolean =>
    !branch || row?.branch_id === branch;

  const { data: primaryRows, error: primaryError } = primary;
  if (primaryError) throw new Error(primaryError.message);
  for (const row of (primaryRows ?? []) as { id: string; branch_id?: string | null }[]) {
    if (inBranch(row)) ids.add(row.id);
  }

  const { data: extraRows, error: extraError } = extras;
  if (extraError) throw new Error(extraError.message);
  for (const row of (extraRows ?? []) as {
    user_id: string;
    users: { branch_id?: string | null } | { branch_id?: string | null }[] | null;
  }[]) {
    const link = Array.isArray(row.users) ? row.users[0] : row.users;
    if (inBranch(link)) ids.add(row.user_id);
  }

  return [...ids];
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'Método no permitido' }, 405);

  try {
    const admin = createClient(SUPABASE_URL, SERVICE_ROLE, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const providedSecret = req.headers.get('x-push-secret') ?? '';
    const secretOk = PUSH_SEND_SECRET.length > 0 && secretEquals(providedSecret, PUSH_SEND_SECRET);
    if (!secretOk && !(await isPrivilegedCaller(admin, req))) {
      return json({ error: 'No autorizado' }, 403);
    }

    if (!FIREBASE_SERVICE_ACCOUNT) {
      return json({ error: 'Falta configurar FIREBASE_SERVICE_ACCOUNT' }, 500);
    }
    const account = JSON.parse(FIREBASE_SERVICE_ACCOUNT) as ServiceAccount;

    const body = (await req.json()) as Body;
    const userIds = await recipients(admin, body);
    if (userIds.length === 0) return json({ error: 'Sin destinatarios para el aviso' }, 400);

    const { data: rows, error } = await admin
      .from('push_tokens')
      .select('token')
      .in('user_id', userIds);
    if (error) return json({ error: error.message }, 500);

    const tokens = [...new Set((rows ?? []).map((r) => r.token as string))];
    if (tokens.length === 0) return json({ ok: true, sent: 0, tokens: 0 });

    const notice = normalizedNotice(body);
    const bearer = await accessToken(account);
    let sent = 0;
    const invalid: string[] = [];
    for (const token of tokens) {
      const result = await sendToToken(account.project_id, token, bearer, notice);
      if (result === 'ok') sent += 1;
      else if (result === 'invalid') invalid.push(token);
    }
    if (invalid.length > 0) {
      await admin.from('push_tokens').delete().in('token', invalid);
    }
    return json({ ok: true, sent, tokens: tokens.length, removed: invalid.length });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Error inesperado';
    return json({ error: message }, 500);
  }
});
