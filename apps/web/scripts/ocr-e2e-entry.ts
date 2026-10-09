// Punto de entrada del e2e de OCR (no productivo): lee dist/test-plate.png con
// readPlateFromPhoto (la misma lib que usa la app) y publica el resultado.
import { readPlateFromPhoto } from '../src/lib/plate-ocr';

const report = (label: string): void => {
  console.info('E2E', label);
  const p = document.createElement('p');
  p.id = 'ocr-result';
  p.textContent = label;
  document.body.appendChild(p);
  document.title = label;
  (window as unknown as { __ocrDone?: boolean }).__ocrDone = true;
  fetch(`report?r=${encodeURIComponent(label)}`).catch(() => undefined);
};

console.info('E2E module loaded, bootstrapping');
window.addEventListener('error', (event) => report(`PAGE_ERROR: ${event.message}`));

const bootstrap = async (): Promise<void> => {
  try {
    console.info('E2E fetch test-plate.png');
    const res = await fetch('test-plate.png');
    if (!res.ok) throw new Error(`fetch test-plate.png ${res.status}`);
    const blob = await res.blob();
    console.info('E2E foto obtenida, OCR...');
    const file = new File([blob], 'test-plate.png', { type: 'image/png' });
    const hit = await readPlateFromPhoto(file);
    console.info('E2E OCR 1 ok', JSON.stringify(hit));
    const big = await readPlateFromPhoto(file); // re-usa el worker caliente
    console.info('E2E OCR 2 ok', JSON.stringify(big));
    report(`RESULT:${hit ? `${hit.plate}@${Math.round(hit.confidence)}` : 'none'}|again:${big ? big.plate : 'none'}`);
  } catch (cause) {
    console.error('E2E error', cause);
    report(`ERROR:${cause instanceof Error ? cause.message : String(cause)}`);
  }
};

void bootstrap();