// Aplica el tema guardado antes del primer pintado (evita el parpadeo).
// Va en un archivo aparte (no inline) para poder mantener una CSP estricta
// sin `unsafe-inline`: `script-src 'self'` ya lo permite.
(function () {
  try {
    var p = localStorage.getItem('vp-theme');
    if (p !== 'light' && p !== 'dark' && p !== 'system') p = 'light';
    var t = p === 'system' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : p;
    document.documentElement.dataset.theme = t;
    document.documentElement.style.colorScheme = t;
    var m = document.querySelector('meta[name="theme-color"]');
    if (m) m.setAttribute('content', t === 'dark' ? '#0f1217' : '#f1f2f5');
  } catch (e) {}
})();
