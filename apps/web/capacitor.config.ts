import type { CapacitorConfig } from '@capacitor/cli';

/**
 * Capacitor (shell nativo Android/iOS).
 *
 * Misma estrategia que el proyecto Outloop: la app nativa carga la version
 * desplegada en Vercel mediante `server.url`, de modo que web y movil comparten
 * el mismo despliegue. `webDir` queda como respaldo offline.
 *
 * Para compilar:  npm run build:android -w @valetparking/web
 */
const config: CapacitorConfig = {
  appId: 'com.valetparking.app',
  appName: 'ValetParking',
  webDir: 'dist',
  server: {
    url: 'https://valetparking-plum.vercel.app',
    cleartext: false,
    // Permite abrir/descargar desde Supabase dentro del WebView (Storage).
    allowNavigation: ['*.supabase.co'],
  },
  plugins: {
    // iOS: mostrar la notificacion tambien con la app abierta.
    PushNotifications: {
      presentationOptions: ['badge', 'sound', 'alert'],
    },
    SplashScreen: {
      launchShowDuration: 1500,
      backgroundColor: '#0b0d12',
      showSpinner: false,
    },
  },
  android: {
    allowMixedContent: false,
    backgroundColor: '#0b0d12',
  },
  ios: {
    contentInset: 'always',
    backgroundColor: '#0b0d12',
  },
};

export default config;
