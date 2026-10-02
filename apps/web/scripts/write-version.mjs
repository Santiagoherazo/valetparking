/**
 * Escribe `src/version.ts` con la version del build.
 *
 * Version explicita via APP_VERSION o derivada del reloj. La usa el gate de
 * actualizaciones para comparar contra `app_releases`.
 */

import { execSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

let commit = '';
let commitTime = '';
try {
  commit = execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] })
    .toString()
    .trim();
  commitTime = execSync('git log -1 --format=%ct', { stdio: ['ignore', 'pipe', 'ignore'] })
    .toString()
    .trim();
} catch {
  commit = '';
  commitTime = '';
}

// La version se ancla a la hora del commit: el mismo commit produce la misma
// version en Vercel y en el CI, que es lo que permite comparar contra
// `app_releases` sin falsos positivos.
const version =
  (process.env.APP_VERSION ?? '').trim() ||
  (commitTime ? `1.0.${commitTime}` : `1.0.${Math.floor(Date.now() / 1000)}`);

const body = `// Generado por scripts/write-version.mjs. No editar a mano.
export const APP_VERSION = '${version}';
export const APP_COMMIT = '${commit}';
export const APP_BUILT_AT = '${new Date().toISOString()}';
`;

writeFileSync(resolve(here, '../src/version.ts'), body);
console.log(`[version] ${version}${commit ? ` (${commit})` : ''}`);
