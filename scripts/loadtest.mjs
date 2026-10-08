/**
 * Banco de pruebas de carga: N clientes simultaneos contra el proyecto real.
 *
 * Simula N dispositivos que:
 *  1. comparten una sesion (1 login, evita el rate limit de GoTrue),
 *  2. cargan el dataset con rpc('dataset_load') (una sola peticion),
 *  3. abren una suscripcion Realtime,
 *  4. uno escribe una fila temporal y se mide cuando la ven los demas.
 *
 * Uso:
 *   SB_URL=https://<ref>.supabase.co SB_ANON=<anon-key> node loadtest.mjs
 *
 * Variables: N (por defecto 30), SB_EMAIL, SB_PASSWORD.
 *
 * La prueba se limpia sola: la fila que escribe (un cupon) se borra al final.
 */

import { createClient } from '@supabase/supabase-js';

const URL = process.env.SB_URL;
const ANON = process.env.SB_ANON;
const EMAIL = process.env.SB_EMAIL ?? 'admin@valetparking.local';
const PASSWORD = process.env.SB_PASSWORD ?? 'Valet2026*';
const N = Number(process.env.N ?? 30);

if (!URL || !ANON) {
  console.error('Faltan SB_URL y/o SB_ANON.');
  process.exit(1);
}

async function main() {
  console.log(`Proyecto : ${URL}`);
  console.log(`Clientes : ${N} dispositivos (usuario ${EMAIL})\n`);

  // 1. Un solo login.
  const authClient = createClient(URL, ANON, { auth: { persistSession: false } });
  const t0 = Date.now();
  const { data, error } = await authClient.auth.signInWithPassword({ email: EMAIL, password: PASSWORD });
  if (error) {
    console.error('Login fallo:', error.message);
    process.exit(1);
  }
  const token = data.session.access_token;
  await authClient.auth.signOut();
  console.log(`Login OK en ${Date.now() - t0} ms (uid ${data.user.id})\n`);

  const loadMs = [];
  const subMs = [];
  const errors = [];
  const seenAt = [];
  let loadOk = 0;
  let subOk = 0;

  const clients = [];
  const channels = [];

  // 2. Lanzar los N dispositivos en paralelo.
  await Promise.all(
    Array.from({ length: N }, async (_, i) => {
      const id = i + 1;
      const client = createClient(URL, ANON, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
        global: { headers: { Authorization: `Bearer ${token}` } },
      });
      client.realtime.setAuth(token);
      clients.push(client);

      // Carga del dataset: una sola RPC (lo que ahora hace el loader).
      const s = Date.now();
      try {
        const { error: loadErr } = await client.rpc('dataset_load');
        if (loadErr) throw loadErr;
        loadMs.push(Date.now() - s);
        loadOk++;
      } catch (e) {
        errors.push(`d${id} load: ${e.message}`);
      }

      // Suscripcion Realtime a `coupons`.
      const ch = client.channel(`loadtest-${id}`);
      ch.on('postgres_changes', { event: '*', schema: 'public', table: 'coupons' }, () => {
        seenAt.push(Date.now());
      });
      const ss = Date.now();
      await new Promise((resolve) => {
        const to = setTimeout(() => resolve('timeout'), 15000);
        ch.subscribe((status) => {
          if (status === 'SUBSCRIBED' || status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
            clearTimeout(to);
            subMs.push(Date.now() - ss);
            if (status === 'SUBSCRIBED') subOk++;
            resolve(status);
          }
        });
      });
      channels.push(ch);
    }),
  );

  const q = (arr) => {
    if (!arr.length) return { p50: 0, p95: 0, max: 0 };
    const a = [...arr].sort((x, y) => x - y);
    return {
      p50: a[Math.floor(a.length * 0.5)],
      p95: a[Math.floor(a.length * 0.95)],
      max: a[a.length - 1],
    };
  };

  const lq = q(loadMs);
  const sq = q(subMs);
  console.log(`Carga del dataset:  ${loadOk}/${N} OK  |  p50 ${lq.p50} ms  p95 ${lq.p95} ms  max ${lq.max} ms`);
  console.log(`Realtime subscribe: ${subOk}/${N} OK  |  p50 ${sq.p50} ms  p95 ${sq.p95} ms  max ${sq.max} ms`);
  if (errors.length) console.log(`Errores de carga: ${errors.length}  |  ej: ${errors[0]}`);
  console.log('');

  // 3. Propagacion: un dispositivo inserta un cupon temporal; medir cuanto tarda
  // en llegar a los demas por Realtime.
  const writer = clients[0];
  const code = `LOADTEST-${Date.now()}`;

  console.log('Esperando 2 s a que asiente el Realtime...');
  await new Promise((r) => setTimeout(r, 2000));

  const before = seenAt.length;
  const writeStart = Date.now();
  const { data: inserted, error: insErr } = await writer
    .from('coupons')
    .insert({ code, type: 'AMOUNT', value: 1, max_uses: 1, is_active: false })
    .select('id')
    .single();

  if (insErr) {
    console.log(`No se pudo insertar el cupon de prueba: ${insErr.message}`);
  } else {
    // Esperar hasta 8 s a que los N canales lo vean.
    const deadline = Date.now() + 8000;
    while (seenAt.length - before < N && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 50));
    }
    const received = seenAt.length - before;
    const firstLatency = received > 0 ? Math.min(...seenAt.slice(before)) - writeStart : -1;
    const lastLatency = received > 0 ? Math.max(...seenAt.slice(before)) - writeStart : -1;
    console.log(`Propagacion del INSERT: recibido por ${received}/${N} dispositivos`);
    console.log(`  primera recepcion: ${firstLatency} ms  |  ultima: ${lastLatency} ms`);

    await writer.from('coupons').delete().eq('id', inserted.id);
    console.log('  cupon de prueba borrado.');
  }

  // Limpieza.
  for (const c of channels) c.unsubscribe();
  for (const c of clients) c.removeAllChannels();
  await authClient.auth.signOut().catch(() => {});
  console.log('\nFin de la prueba.');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});