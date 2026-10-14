/**
 * Demo de notificaciones push.
 *
 * Dispara los avisos tipicos de una operacion real para probar la cadena
 * completa (Firebase -> dispositivo) sin esperar a que ocurra el flujo en vivo:
 *
 *   node scripts/demo-push.mjs valet  [PLACA]   # "te asignaron un vehiculo"
 *   node scripts/demo-push.mjs banco  [PLACA]   # "un cliente pidio por WhatsApp"
 *   node scripts/demo-push.mjs all    [PLACA]   # los dos anteriores
 *
 * Necesita un usuario privilegiado (users.manage u orders.manage) para invocar
 * la Edge Function `push-send`. Se toma de:
 *   SB_URL, SB_ANON                 (obligatorios)
 *   SB_EMAIL, SB_PASSWORD           (por defecto la cuenta demo DEVELOPER 111)
 *
 * Antes de enviar, resuelve los destinatarios por rol (VALET / BANCO) en la
 * tabla `users`, de modo que funciona aunque cambien los ids.
 */

const URL = process.env.SB_URL ?? process.env.VITE_SUPABASE_URL;
const ANON = process.env.SB_ANON ?? process.env.VITE_SUPABASE_ANON_KEY;
const EMAIL = process.env.SB_EMAIL ?? '111@valetparking.local';
const PASSWORD = process.env.SB_PASSWORD ?? 'Dev2026*';

const scenario = (process.argv[2] ?? 'all').toLowerCase();
const plate = (process.argv[3] ?? 'ABC123').toUpperCase().replace(/\s+/g, '');

if (!URL || !ANON) {
  console.error('Faltan SB_URL y/o SB_ANON.');
  process.exit(1);
}

async function login() {
  const res = await fetch(`${URL}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: ANON, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
  });
  const body = await res.json();
  if (!res.ok || !body.access_token) {
    throw new Error(`Login fallo: ${body.error_description ?? body.msg ?? res.status}`);
  }
  return body.access_token;
}

/** Usuarios con el rol indicado (primario o adicional). */
async function usersWithRole(token, codes) {
  const res = await fetch(`${URL}/rest/v1/users?select=id,name,last_name,email,role_id`, {
    headers: { apikey: ANON, Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error(`No se pudo leer users: ${res.status}`);
  const users = await res.json();

  const rolesRes = await fetch(`${URL}/rest/v1/roles?select=id,code`, {
    headers: { apikey: ANON, Authorization: `Bearer ${token}` },
  });
  const roles = await rolesRes.json();
  const codeById = new Map(roles.map((r) => [r.id, r.code]));

  return users.filter((u) => codes.includes(codeById.get(u.role_id)));
}

async function send(token, userIds, title, body) {
  if (userIds.length === 0) {
    console.warn('  (sin destinatarios en la base)');
    return;
  }
  const res = await fetch(`${URL}/functions/v1/push-send`, {
    method: 'POST',
    headers: {
      apikey: ANON,
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ userIds, title, body, url: '/' }),
  });
  const out = await res.json();
  console.log(`  -> ${res.status} ${JSON.stringify(out)}`);
}

async function main() {
  console.log(`Proyecto : ${URL}`);
  console.log(`Escenario: ${scenario} · placa ${plate}\n`);

  const token = await login();

  if (scenario === 'valet' || scenario === 'all') {
    const valets = await usersWithRole(token, ['VALET']);
    console.log(`Valet (${valets.map((u) => u.email).join(', ') || 'ninguno'}):`);
    await send(
      token,
      valets.map((u) => u.id),
      'Vehículo asignado',
      `Te asignaron traer el vehículo ${plate} de vuelta a la recepción.`,
    );
  }

  if (scenario === 'banco' || scenario === 'all') {
    const bancos = await usersWithRole(token, ['BANCO']);
    console.log(`Banco (${bancos.map((u) => u.email).join(', ') || 'ninguno'}):`);
    await send(
      token,
      bancos.map((u) => u.id),
      'Solicitud por WhatsApp',
      `Un cliente pidió su vehículo ${plate} por WhatsApp. Confirma el retiro.`,
    );
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
