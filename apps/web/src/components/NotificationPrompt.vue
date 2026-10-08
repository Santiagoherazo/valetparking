<script setup lang="ts">
/**
 * Invita a activar las notificaciones push del personal autenticado.
 *
 * Aparece cuando el navegador o la app nativa soportan push y el permiso
 * todavía no se concedió (`default`). Si el permiso ya estaba concedido, el
 * dispositivo se registra solo, en segundo plano, sin mostrar el banner.
 */

import { computed, onMounted, ref, watch } from 'vue';
import { useAuthStore } from '@/stores/auth';
import {
  enablePushNotifications,
  isNative,
  isPushConfigured,
  notificationsSupported,
  pushPermission,
  storedPushToken,
  type PushPermission,
} from '@/lib/notifications';

const DISMISS_KEY = 'cp-push-dismissed';

const auth = useAuthStore();
const permission = ref<PushPermission>('unsupported');
const dismissed = ref(false);
const busy = ref(false);
const error = ref<string | null>(null);
const registrado = ref(Boolean(storedPushToken()));

const eligible = computed(
  () =>
    auth.requiresAuth &&
    auth.role !== 'CUSTOMER' &&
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
    if (permission.value === 'denied' || permission.value === 'unsupported') return;
    registrando = true;
    busy.value = true;
    error.value = null;
    try {
      await enablePushNotifications(userId);
      registrado.value = Boolean(storedPushToken());
    } catch (cause) {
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

onMounted(() => {
  try {
    dismissed.value = localStorage.getItem(DISMISS_KEY) === '1';
  } catch {
    /* almacenamiento no disponible */
  }
  void sincronizar(auth.profile?.id);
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
    localStorage.setItem(DISMISS_KEY, '1');
  } catch {
    /* sin persistencia: se volvera a ofrecer */
  }
}
</script>

<template>
  <div v-if="showBanner" class="push">
    <div class="push__text">
      <strong>Activa las notificaciones</strong>
      <span>Recibe avisos de retiros, entregas y novedades en tiempo real.</span>
      <span v-if="error" class="push__error">{{ error }}</span>
    </div>
    <div class="push__actions">
      <button type="button" class="btn btn--tiny btn--primary" :disabled="busy" @click="enable">
        {{ busy ? 'Activando...' : error ? 'Reintentar' : 'Activar' }}
      </button>
      <button type="button" class="btn btn--tiny" @click="dismiss">Ahora no</button>
    </div>
  </div>
</template>

<style scoped>
.push {
  position: fixed;
  left: 50%;
  bottom: 1rem;
  transform: translateX(-50%);
  z-index: 900;
  display: flex;
  align-items: center;
  gap: 1rem;
  background: var(--surface-3);
  border: 1px solid var(--border-strong);
  border-radius: 10px;
  padding: 0.6rem 0.8rem;
  box-shadow: 0 12px 30px rgba(0, 0, 0, 0.4);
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
</style>
