<script setup lang="ts">
/**
 * Invita a activar las notificaciones push del personal autenticado.
 *
 * Aparece cuando el navegador o la app nativa soportan push y el permiso
 * todavía no se concedió (`default`). Si el permiso ya estaba concedido, el
 * dispositivo se registra solo, en segundo plano, sin mostrar el banner.
 */

import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { useAuthStore } from '@/stores/auth';
import { cameraPermission, requestLaunchPermissions } from '@/lib/native-permissions';
import type { CameraPermission } from '@/lib/native-permissions';
import {
  enablePushNotifications,
  isNative,
  isPushConfigured,
  notificationsSupported,
  PUSH_OPEN_EVENT,
  PUSH_RECEIVED_EVENT,
  pushPermission,
  storedPushToken,
  type PushEventDetail,
  type PushPermission,
} from '@/lib/notifications';
import { App } from '@capacitor/app';

const DISMISS_KEY = 'cp-push-dismissed';
/** En la app nativa "Ahora no" solo silencia el aviso un dia: si el telefono sigue sin registrar, vuelve a ofrecerse. */
const DISMISS_NATIVE_KEY = 'cp-push-dismissed-at';
const DISMISS_NATIVE_MS = 24 * 60 * 60 * 1000;

const auth = useAuthStore();
const router = useRouter();
const camera = ref<CameraPermission>('default');
const toast = ref<PushEventDetail | null>(null);
let toastTimer: ReturnType<typeof setTimeout> | undefined;
const permission = ref<PushPermission>('unsupported');
const dismissed = ref(false);
const busy = ref(false);
const error = ref<string | null>(null);
const registrado = ref(Boolean(storedPushToken()));

const eligible = computed(
  () =>
    auth.requiresAuth &&
    auth.role !== null &&
    isPushConfigured() &&
    notificationsSupported(),
);
/**
 * En el navegador el banner solo tiene sentido con el permiso sin decidir.
 * En la app nativa se muestra hasta que el dispositivo quede registrado y con
 * las notificaciones del sistema concedidas: si el telefono las tiene
 * bloqueadas, hay que avisarlo (el registro de FCM funciona igual y seria un
 * falso "ya quedo").
 */
const showBanner = computed(() => {
  if (!eligible.value || dismissed.value) return false;
  if (error.value !== null) return true;
  if (isNative()) return !(registrado.value && permission.value === 'granted');
  return permission.value === 'default';
});

/** Camara bloqueada en el telefono: el escaner de placas no puede abrirse. */
const cameraBlocked = computed(
  () => isNative() && auth.requiresAuth && camera.value === 'denied' && !dismissed.value,
);

let registrando = false;

/**
 * Sincroniza el push con la sesion: si ya se concedio el permiso, registra el
 * dispositivo. En la app nativa el alta se dispara sola al entrar (permiso del
 * sistema + registro de FCM) para que los avisos lleguen sin depender de un
 * banner. `userId` puede faltar al montar porque la sesion y el perfil se
 * restauran de forma asincrona.
 */
async function sincronizar(userId?: string): Promise<void> {
  if (!eligible.value || registrando) return;
  permission.value = await pushPermission();
  if (!userId) return;

  // Nativo: se activa solo al abrir la sesion. Pendiente (nunca se pidio) pide
  // el permiso del telefono; concedido registra directo. Bloqueado/sin soporte
  // no se puede hacer nada aqui: el banner avisa como destrabarlo.
  if (isNative()) {
    console.warn('[NotifPrompt] nativo, perm=', permission.value, 'userId=', userId);
    if (permission.value === 'denied' || permission.value === 'unsupported') return;
    registrando = true;
    busy.value = true;
    error.value = null;
    try {
      console.warn('[NotifPrompt] llamando enablePushNotifications...');
      await enablePushNotifications(userId);
      console.warn('[NotifPrompt] enablePushNotifications OK, token=', storedPushToken());
      registrado.value = Boolean(storedPushToken());
    } catch (cause) {
      console.error('[NotifPrompt] error', cause);
      error.value = cause instanceof Error ? cause.message : null;
    } finally {
      registrando = false;
      busy.value = false;
      permission.value = await pushPermission();
    }
    return;
  }

  // Web: solo si el permiso ya estaba concedido. Sin gesto del usuario el
  // navegador no muestra el aviso de permisos, asi que aqui manda el boton.
  if (permission.value !== 'granted') return;
  registrando = true;
  try {
    await enablePushNotifications(userId);
    registrado.value = Boolean(storedPushToken());
  } catch {
    /* una falla de red no debe interrumpir */
  } finally {
    registrando = false;
  }
}

function onPushReceived(event: Event): void {
  toast.value = (event as CustomEvent<PushEventDetail>).detail;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toast.value = null), 6000);
}

function openToast(): void {
  const target = toast.value?.url ?? '/';
  toast.value = null;
  void router.push(target).catch(() => undefined);
}

async function openAppSettings(): Promise<void> {
  if (!isNative()) return;
  try {
    await (App as any).openAppSettings();
  } catch (cause) {
    console.warn('[push] no se pudieron abrir los ajustes', cause);
  }
}

function onPushOpen(event: Event): void {
  const detail = (event as CustomEvent<PushEventDetail>).detail;
  void router.push(detail?.url ?? '/').catch(() => undefined);
}

onMounted(async () => {
  try {
    if (isNative()) {
      const at = Number(localStorage.getItem(DISMISS_NATIVE_KEY) ?? 0);
      dismissed.value = at > 0 && Date.now() - at < DISMISS_NATIVE_MS;
    } else {
      dismissed.value = localStorage.getItem(DISMISS_KEY) === '1';
    }
  } catch {
    /* almacenamiento no disponible */
  }
  window.addEventListener(PUSH_RECEIVED_EVENT, onPushReceived);
  window.addEventListener(PUSH_OPEN_EVENT, onPushOpen);

  // App nativa: al entrar se piden los permisos del sistema (notificaciones y
  // camara), de a uno y una sola vez por instalacion. No espera a la sesion: el
  // dialogo aparece nada mas abrir la app, como en una app nativa.
  if (isNative()) {
    try {
      const result = await requestLaunchPermissions();
      camera.value = result.camera === 'default' ? await cameraPermission() : result.camera;
    } catch (cause) {
      console.warn('[permisos] no se pudieron pedir al abrir', cause);
    }
  }
  console.warn('[NotifPrompt] onMounted userId=', auth.profile?.id, 'perm=', permission.value);
  void sincronizar(auth.profile?.id);
});

onBeforeUnmount(() => {
  window.removeEventListener(PUSH_RECEIVED_EVENT, onPushReceived);
  window.removeEventListener(PUSH_OPEN_EVENT, onPushOpen);
  clearTimeout(toastTimer);
});

// Sin este watch el registro automatico solo corria en el montaje, cuando el
// perfil todavia no llego: con el permiso ya concedido (caso de quien activo
// las notificaciones antes) el dispositivo nunca se registraba.
watch(
  () => auth.profile?.id,
  (userId) => {
    if (userId) void sincronizar(userId);
  },
);

async function enable(): Promise<void> {
  // En Android, si el permiso fue denegado permanentemente, el sistema no vuelve
  // a mostrar el dialogo: hay que abrir Ajustes para activarlo.
  if (isNative() && permission.value === 'denied') {
    await openAppSettings();
    permission.value = await pushPermission();
    return;
  }

  const userId = auth.profile?.id;
  if (!userId) {
    error.value = 'No se pudo identificar el usuario. Sal de la sesión y vuelve a entrar.';
    return;
  }
  busy.value = true;
  error.value = null;
  try {
    // Si el navegador tarda en mostrar su aviso de permisos (o no lo muestra),
    // el boton no se queda girando sin mas: se corta y se explica.
    const token = await Promise.race([
      enablePushNotifications(userId),
      new Promise<null>((_, rechazar) =>
        setTimeout(
          () =>
            rechazar(
              new Error(
                isNative()
                  ? 'La app tardó demasiado en responder. Ciérrala y vuelve a intentarlo.'
                  : 'El navegador no respondió. Revisa si mostró un aviso de permisos junto a la barra de direcciones.',
              ),
            ),
          20000,
        ),
      ),
    ]);
    permission.value = await pushPermission();
    if (permission.value === 'granted') {
      if (token) {
        registrado.value = true;
        dismiss();
      } else {
        error.value = 'Se concedió el permiso pero no se pudo registrar el dispositivo.';
      }
    } else if (permission.value === 'denied') {
      error.value = isNative()
        ? 'Notificaciones bloqueadas: actívalas en los ajustes del teléfono para esta app.'
        : 'Permiso bloqueado: actívalo en el candado de la barra de direcciones y vuelve a intentarlo.';
    } else if (permission.value === 'unsupported') {
      error.value = 'Esta versión de la app no soporta notificaciones.';
    } else {
      error.value = 'No se concedió el permiso de notificaciones.';
    }
  } catch (cause) {
    error.value =
      cause instanceof Error ? cause.message : 'No se pudieron activar las notificaciones.';
  } finally {
    busy.value = false;
  }
}

function dismiss(): void {
  dismissed.value = true;
  try {
    if (isNative()) localStorage.setItem(DISMISS_NATIVE_KEY, String(Date.now()));
    else localStorage.setItem(DISMISS_KEY, '1');
  } catch {
    /* sin persistencia: se volvera a ofrecer */
  }
}
</script>

<template>
  <button
    v-if="toast"
    type="button"
    class="push-toast"
    role="status"
    aria-live="polite"
    @click="openToast"
  >
    <strong>{{ toast.title }}</strong>
    <span v-if="toast.body">{{ toast.body }}</span>
  </button>

  <div v-if="cameraBlocked && !showBanner" class="push">
    <div class="push__text">
      <strong>La cámara está bloqueada</strong>
      <span>
        Para escanear placas, actívala en Ajustes del teléfono &gt; Apps &gt; ValetParking &gt;
        Permisos.
      </span>
    </div>
    <div class="push__actions">
      <button type="button" class="btn btn--tiny" @click="dismiss">Entendido</button>
    </div>
  </div>

  <div v-if="showBanner" class="push">
    <div class="push__text">
      <strong>Activa las notificaciones</strong>
      <span>Recibe avisos de retiros, entregas y novedades en tiempo real.</span>
      <span v-if="error" class="push__error">{{ error }}</span>
    </div>
    <div class="push__actions">
    <button type="button" class="btn btn--tiny btn--primary" :disabled="busy" @click="enable">
      {{ busy ? 'Activando...' : error ? 'Reintentar' : (isNative() && permission === 'denied') ? 'Abrir ajustes' : 'Activar' }}
    </button>
      <button type="button" class="btn btn--tiny" @click="dismiss">Ahora no</button>
    </div>
  </div>
</template>

<style scoped>
.push {
  position: fixed;
  left: 50%;
  bottom: calc(1rem + var(--safe-bottom, 0px) + var(--bottom-nav-h, 0px));
  transform: translateX(-50%);
  z-index: 900;
  display: flex;
  align-items: center;
  gap: 1rem;
  background: var(--surface-3);
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-md);
  padding: 0.6rem 0.8rem;
  box-shadow: var(--shadow-pop);
  max-width: min(560px, calc(100% - 2rem));
}

.push__text {
  display: flex;
  flex-direction: column;
  font-size: 0.78rem;
}

.push__text span {
  color: var(--muted);
  font-size: 0.7rem;
}

.push__error {
  color: var(--bad);
}

.push__actions {
  display: flex;
  gap: 0.4rem;
  margin-left: auto;
}

/* Aviso interno: con la app abierta Android no muestra la notificacion del sistema. */
.push-toast {
  position: fixed;
  top: calc(0.75rem + var(--safe-top, 0px));
  left: 50%;
  transform: translateX(-50%);
  z-index: 950;
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  width: min(420px, calc(100% - 1.5rem));
  text-align: left;
  font-family: inherit;
  font-size: 0.85rem;
  color: var(--text);
  background: var(--surface);
  border: 1px solid var(--border-strong);
  border-left: 4px solid var(--accent, #d8231a);
  border-radius: var(--radius-md);
  padding: 0.7rem 0.9rem;
  box-shadow: var(--shadow-pop);
  cursor: pointer;
}

.push-toast span {
  color: var(--text-2);
  font-size: 0.8rem;
}
</style>
