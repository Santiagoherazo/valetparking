/**
 * Prueba de mensajes de WhatsApp.
 *
 * Invoca la Edge Function `whatsapp-send` para probar la cadena completa
 * (Meta Cloud API -> dispositivo) sin esperar a que ocurra el flujo en vivo.
 *
 *   node scripts/whatsapp-test.mjs <telefono> received [PLACA] [ORDEN]
 *   node scripts/whatsapp-test.mjs <telefono> exit     [PLACA] [ORDEN]
 *   node scripts/whatsapp-test.mjs <telefono> text     "tu mensaje libre"
 *
 * El telefono es el destino en cualquier formato (ej. +57 300 123 4567). Con el
 * numero de prueba de Meta solo funciona si este numero esta en su allowlist.
 *
 * Necesita un usuario privilegiado (orders.manage o customers.manage):
 *   SB_URL, SB_ANON                 (obligatorios)
 *   SB_EMAIL, SB_PASSWORD           (por defecto la cuenta demo DEVELOPER 111)
 */

const URL = process.env.SB_URL ?? process.env.VITE_SUPABASE_URL;
const ANON = process.env.SB_ANON ?? process.env.VITE_SUPABASE_ANON_KEY;
const EMAIL = process.env.SB_EMAIL ?? '111@valetparking.local';
const PASSWORD = process.env.SB_PASSWORD ?? 'Dev2026*';

const phone = process.argv[2];
const scenario = (process.argv[3] ?? 'received').toLowerCase();
const plate = (process.argv[4] ?? 'ABC123').toUpperCase().replace(/\s+/g, '');
const order = process.argv[5] ?? 'ORD-0001';

if (!URL || !ANON) {
  console.error('Faltan SB_URL y/o SB_ANON.');
  process.exit(1);
}
if (!phone) {
  console.error('Uso: node scripts/whatsapp-test.mjs <telefono> [received|exit|text] [...]');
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

function bodyText() {
  if (scenario === 'received') {
    return (
      `Hola, recibimos tu vehículo ${plate} (orden ${order}). ` +
      'Responde "retiro" por aquí cuando quieras que lo traigamos a la recepción.'
    );
  }
  if (scenario === 'exit') {
    return `Estamos trayendo tu vehículo ${plate} a la recepción (orden ${order}).`;
  }
  return process.argv[4] ?? 'Mensaje de prueba de Cars Parking.';
}

async function main() {
  console.log(`Proyecto : ${URL}`);
  console.log(`Destino  : ${phone}`);
  console.log(`Escenario: ${scenario}\n`);

  const token = await login();
  const res = await fetch(`${URL}/functions/v1/whatsapp-send`, {
    method: 'POST',
    headers: { apikey: ANON, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ to: phone, text: bodyText(), record: true }),
  });
  const out = await res.json().catch(() => ({}));
  console.log(`-> ${res.status} ${JSON.stringify(out)}`);
  if (!res.ok) process.exit(1);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
