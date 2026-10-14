/**
 * Tablas apilables en movil.
 *
 * Las tablas anchas no se leen en 390px (columnas cortadas, scroll lateral).
 * En vez de reescribir cada tabla, este modulo marca las `.table-wrap table`
 * con la clase `stack` y copia el texto de cada <th> en `data-label` de las
 * celdas: el CSS de `main.css` las dibuja como tarjetas en pantallas
 * pequenas y como tabla normal en grandes. Una tabla se excluye con
 * `data-no-stack`.
 */

function label(table: HTMLTableElement): void {
  const heads = [...table.querySelectorAll('thead th')].map((th) => (th.textContent ?? '').trim());
  if (heads.length === 0) return;
  table.classList.add('stack');
  for (const row of table.querySelectorAll('tbody tr')) {
    [...row.children].forEach((cell, i) => {
      const text = heads[i];
      if (text && cell instanceof HTMLElement && cell.dataset.label !== text) cell.dataset.label = text;
    });
  }
}

function scan(root: ParentNode): void {
  for (const table of root.querySelectorAll<HTMLTableElement>('.table-wrap table:not([data-no-stack])')) {
    label(table);
  }
}

/** Observa el documento y etiqueta las tablas nuevas o actualizadas. */
export function startStackTables(): () => void {
  let queued = false;
  const run = (): void => {
    queued = false;
    scan(document);
  };
  const observer = new MutationObserver(() => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(run);
  });
  observer.observe(document.body, { childList: true, subtree: true });
  run();
  return () => observer.disconnect();
}
