/**
 * Publica (upsert) un registro en `app_releases` desde CI.
 *
 * Uso:
 *   SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... \
 *   node scripts/publish-release.mjs \
 *     --platform web --version 1.0.123 --notes "Cambios" [--mandatory] \
 *     [--download-url https://... --size 12345 --min 1.0.100]
 *
 * La web y la app leen esta tabla para detectar actualizaciones.
 */

const args = process.argv.slice(2);

function arg(name, fallback = undefined) {
  const i = args.indexOf(`--${name}`);
  if (i === -1) return fallback;
  const value = args[i + 1];
  return value && !value.startsWith('--') ? value : true;
}

const platform = String(arg('platform', 'web'));
const version = String(arg('version', '')).trim();
const notes = arg('notes', null);
const mandatory = Boolean(arg('mandatory', false));
const downloadUrl = arg('download-url', null);
const size = Number(arg('size', 0)) || 0;
const minSupported = arg('min', null);

if (!version) {
  console.error('Falta --version');
  process.exit(1);
}

const url = (process.env.SUPABASE_URL ?? '').replace(/\/$/, '');
const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';

if (!url || !key) {
  console.error('Faltan SUPABASE_URL o SUPABASE_SERVICE_ROLE_KEY');
  process.exit(1);
}

const body = {
  platform,
  version,
  build_number: Number(process.env.GITHUB_RUN_NUMBER ?? 1),
  min_supported_version: minSupported || null,
  mandatory,
  download_url: downloadUrl || null,
  size_bytes: size,
  release_notes: notes || null,
  active: true,
  published_at: new Date().toISOString(),
};

const endpoint = `${url}/rest/v1/app_releases?on_conflict=platform,version`;
const response = await fetch(endpoint, {
  method: 'POST',
  headers: {
    apikey: key,
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/json',
    Prefer: 'resolution=merge-duplicates,return=minimal',
  },
  body: JSON.stringify(body),
});

if (!response.ok) {
  console.error(`Fallo al publicar ${platform} ${version}:`, response.status, await response.text());
  process.exit(1);
}

console.log(`Publicado ${platform} ${version}`);
