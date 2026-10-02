// Edge Function `admin-users`
//
// Unica via para crear cuentas de acceso: las contrasenas y `auth.users` solo se
// tocan con service_role, nunca desde el navegador. Verifica que quien llama sea
// ADMIN y opera sobre el trigger `handle_new_auth_user` (que crea public.users).
//
// Acciones: create | update_auth | delete

import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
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

interface Body {
  action: string;
  [key: string]: unknown;
}

function roleCodeOf(value: unknown): string | null {
  if (Array.isArray(value)) return (value[0] as { code?: string } | undefined)?.code ?? null;
  return (value as { code?: string } | null)?.code ?? null;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'Metodo no permitido' }, 405);

  try {
    const authHeader = req.headers.get('Authorization') ?? '';
    if (!authHeader.startsWith('Bearer ')) return json({ error: 'Falta el token' }, 401);

    const admin = createClient(SUPABASE_URL, SERVICE_ROLE, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const callerClient = createClient(SUPABASE_URL, ANON_KEY, {
      global: { headers: { Authorization: authHeader } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: userData, error: userError } = await callerClient.auth.getUser();
    if (userError || !userData.user) return json({ error: 'Token invalido' }, 401);

    const { data: caller, error: callerError } = await admin
      .from('users')
      .select('id, roles!users_role_id_fkey(code)')
      .eq('id', userData.user.id)
      .maybeSingle();
    if (callerError) return json({ error: callerError.message }, 500);
    if (roleCodeOf(caller?.roles) !== 'ADMIN') {
      return json({ error: 'Solo un administrador puede gestionar cuentas' }, 403);
    }

    const body = (await req.json()) as Body;
    switch (body.action) {
      case 'create':
        return await createUser(admin, body);
      case 'update_auth':
        return await updateAuth(admin, body);
      case 'delete':
        return await deleteUser(admin, body);
      default:
        return json({ error: `Accion desconocida: ${body.action}` }, 400);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Error inesperado';
    return json({ error: message }, 500);
  }
});

async function createUser(admin: SupabaseClient, body: Body): Promise<Response> {
  const email = String(body.email ?? '').trim().toLowerCase();
  const password = String(body.password ?? '');
  if (!email || !password) return json({ error: 'Correo y contrasena son obligatorios' }, 400);
  if (password.length < 8) {
    return json({ error: 'La contrasena debe tener al menos 8 caracteres' }, 400);
  }

  const roleCode = String(body.role_code ?? 'VALET').toUpperCase();
  const { data: role, error: roleError } = await admin
    .from('roles')
    .select('id, code')
    .eq('code', roleCode)
    .maybeSingle();
  if (roleError) return json({ error: roleError.message }, 500);
  if (!role) return json({ error: `Rol desconocido: ${roleCode}` }, 400);

  const { data: created, error: createError } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: {
      role_code: roleCode,
      role_id: role.id,
      name: body.name ?? email.split('@')[0],
      last_name: body.last_name ?? '',
      phone: body.phone ?? null,
      document_type: body.document_type ?? null,
      document_number: body.document_number ?? null,
    },
  });
  if (createError || !created.user) {
    return json({ error: createError?.message ?? 'No se pudo crear la cuenta' }, 400);
  }

  const uid = created.user.id;
  const profilePatch: Record<string, unknown> = {};
  if (body.name !== undefined) profilePatch.name = String(body.name);
  if (body.last_name !== undefined) profilePatch.last_name = String(body.last_name);
  if (body.branch_id !== undefined) profilePatch.branch_id = body.branch_id || null;
  if (body.phone !== undefined) profilePatch.phone = body.phone || null;
  if (body.document_type !== undefined) profilePatch.document_type = body.document_type || null;
  if (body.document_number !== undefined) {
    profilePatch.document_number = body.document_number || null;
  }
  if (Object.keys(profilePatch).length > 0) {
    const { error: updateError } = await admin.from('users').update(profilePatch).eq('id', uid);
    if (updateError) return json({ error: updateError.message }, 500);
  }

  const workPointIds = Array.isArray(body.work_point_ids) ? (body.work_point_ids as string[]) : [];
  if (workPointIds.length > 0) {
    const { error: wpError } = await admin
      .from('user_work_points')
      .insert(workPointIds.map((workPointId) => ({ user_id: uid, work_point_id: workPointId })));
    if (wpError) return json({ error: wpError.message }, 500);
  }

  return json({ id: uid, email, role: roleCode });
}

async function updateAuth(admin: SupabaseClient, body: Body): Promise<Response> {
  const userId = String(body.user_id ?? '');
  if (!userId) return json({ error: 'Falta user_id' }, 400);

  const { data: row } = await admin
    .from('users')
    .select('auth_user_id')
    .eq('id', userId)
    .maybeSingle();
  const authId = (row?.auth_user_id as string | null) ?? null;
  if (!authId) return json({ error: 'El usuario no tiene cuenta de acceso' }, 400);

  const patch: Record<string, unknown> = {};
  if (body.email) patch.email = String(body.email).trim().toLowerCase();
  if (body.password) {
    if (String(body.password).length < 8) {
      return json({ error: 'La contrasena debe tener al menos 8 caracteres' }, 400);
    }
    patch.password = String(body.password);
  }
  if (Object.keys(patch).length === 0) return json({ error: 'Nada que actualizar' }, 400);

  const { error } = await admin.auth.admin.updateUserById(authId, patch);
  if (error) return json({ error: error.message }, 500);
  if (patch.email) await admin.from('users').update({ email: patch.email }).eq('id', userId);
  return json({ ok: true });
}

async function deleteUser(admin: SupabaseClient, body: Body): Promise<Response> {
  const userId = String(body.user_id ?? '');
  if (!userId) return json({ error: 'Falta user_id' }, 400);

  const { data: row } = await admin
    .from('users')
    .select('auth_user_id')
    .eq('id', userId)
    .maybeSingle();
  const authId = (row?.auth_user_id as string | null) ?? null;

  const { error: deleteError } = await admin.from('users').delete().eq('id', userId);
  if (deleteError) return json({ error: deleteError.message }, 500);

  if (authId) {
    const { error: authError } = await admin.auth.admin.deleteUser(authId);
    if (authError) return json({ error: authError.message }, 500);
  }
  return json({ ok: true });
}
