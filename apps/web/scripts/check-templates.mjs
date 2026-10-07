/**
 * Verifica que todos los SFC de `src/` parseen y compilen su template.
 *
 * Motivo: `vue-tsc` NO reporta templates mal cerrados (p.ej. `<EmptyState>`
 * sin `/>` ni tag de cierre) y ese error solo aparecia en `vite build`, ya
 * dentro del paso lento. Este script falla en segundos y se ejecuta antes
 * del typecheck y del build.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse, compileTemplate, compileScript } from 'vue/compiler-sfc';

const root = fileURLToPath(new URL('../src', import.meta.url));

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (entry.endsWith('.vue')) out.push(full);
  }
  return out;
}

const files = walk(root);
const failures = [];

for (const file of files) {
  const source = readFileSync(file, 'utf8');
  const filename = relative(process.cwd(), file);

  const { descriptor, errors } = parse(source, { filename, sourceMap: false });
  const problems = [...errors];

  if (descriptor.template) {
    const result = compileTemplate({
      source: descriptor.template.content,
      filename,
      id: filename,
      scoped: descriptor.styles.some((s) => s.scoped),
      compilerOptions: { bindingMetadata: descriptor.scriptSetup?.bindings },
    });
    problems.push(...result.errors);
  }

  if (descriptor.scriptSetup) {
    try {
      compileScript(descriptor, { id: filename, inlineTemplate: false });
    } catch (error) {
      problems.push(error);
    }
  }

  const seen = new Set();
  for (const problem of problems) {
    const message = typeof problem === 'string' ? problem : problem.message ?? String(problem);
    const loc =
      typeof problem === 'object' && problem.loc
        ? ` (${problem.loc.start.line}:${problem.loc.start.column})`
        : '';
    const line = `${filename}${loc}: ${message}`;
    if (seen.has(line)) continue;
    seen.add(line);
    failures.push(line);
  }
}

if (failures.length > 0) {
  console.error(`Templates con errores: ${failures.length}`);
  for (const failure of failures) console.error(`  ${failure}`);
  process.exit(1);
}

console.log(`[templates] ${files.length} SFC verificados, sin errores.`);
