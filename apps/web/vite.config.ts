import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import { VitePWA } from 'vite-plugin-pwa';
import { fileURLToPath, URL } from 'node:url';

export default defineConfig({
  plugins: [
    vue(),
    // PWA + service worker. El service worker precachea el shell y recibe las
    // notificaciones push del navegador (FCM). La app nativa NO lo registra
    // (ver main.ts): ahi el push va por Capacitor.
    VitePWA({
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.ts',
      registerType: 'autoUpdate',
      injectRegister: false,
      includeAssets: ['favicon-32.png', 'apple-touch-icon.png'],
      manifest: {
        name: 'ValetParking — Operacion Valet',
        short_name: 'ValetParking',
        description: 'Operacion y tableros de Parking & Valet.',
        lang: 'es',
        theme_color: '#e1251b',
        background_color: '#ffffff',
        display: 'standalone',
        orientation: 'portrait',
        start_url: '/',
        scope: '/',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          {
            src: 'icon-maskable-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      injectManifest: {
        // `html` va fuera del precache: el shell siempre se trae de red para
        // que un deploy nuevo se vea de inmediato. Precachear `index.html`
        // dejaba un shell viejo (con hashes de JS antiguos) servido desde
        // cache, y la interfaz del VALET "no cargaba" hasta un hard-refresh.
        globPatterns: ['**/*.{js,css,woff2,png,svg,ico}'],
        // Los nucleos de Tesseract (tres variantes de ~3.9 MB que se eligen en
        // runtime segun SIMD) no van al precache: sumaban ~11.7 MB inutiles.
        // El `worker.min.js` (111 KB) si se precachea.
        globIgnores: ['**/tessdata/tesseract-core*'],
        maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
      },
    }),
  ],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      // Consume el paquete compartido desde su fuente, igual que validate:data.
      // Asi el build no depende del dist (CommonJS) y Rollup puede analizar los
      // re-exports estaticamente.
      '@valetparking/shared': fileURLToPath(
        new URL('../../packages/shared/src/index.ts', import.meta.url),
      ),
    },
  },
  server: {
    host: true,
    port: 5173,
    strictPort: false,
  },
  preview: {
    host: true,
    port: 4173,
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    chunkSizeWarningLimit: 1200,
    rollupOptions: {
      output: {
        manualChunks: {
          echarts: ['echarts'],
        },
      },
    },
  },
});
