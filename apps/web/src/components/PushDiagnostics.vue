<script setup lang="ts">
/**
 * Diagnostico de notificaciones: recorre la cadena completa y marca en que paso
 * se corta (sesion -> plataforma -> configuracion -> permiso -> token -> fila en
 * `push_tokens`). Pensado para soporte: se abre desde el menu de usuario.
 */
import { ref } from 'vue';
import BottomSheet from '@/components/ui/BottomSheet.vue';
import UiButton from '@/components/ui/Button.vue';
import { useAuthStore } from '@/stores/auth';
import { requireSupabase } from '@/lib/supabase';
import {
  enablePushNotifications,
  isNative,
  isPushConfigured,
  pushPermission,
  storedPushToken,
} from '@/lib/notifications';

const open = defineModel<boolean>({ default: false });
const auth = useAuthStore();

interface Step {
  label: string;
  ok: boolean | null;
  detail: string;
}
const steps = ref<Step[]>([]);
const running = ref(false);

function push(label: string, ok: boolean | null, detail: string): void {
  steps.value = [...steps.value, { label, ok, detail }];
}

async function run(): Promise<void> {
  running.value = true;
  steps.value = [];
  try {
    const native = isNative();
    push('Plataforma', true, native ? 'App nativa (Capacitor)' : 'Navegador / PWA');

    let authUid: string | null = null;
    try {
      const { data } = await requireSupabase().auth.getUser();
      authUid = data.user?.id ?? null;
    } catch (cause) {
      push('Sesión de Supabase', false, cause instanceof Error ? cause.message : 'sin sesión');
    }
    push(
      'Sesión de Supabase',
      Boolean(authUid),
      authUid ? `auth.uid = ${authUid}` : 'No hay sesión activa: cierra sesión y vuelve a entrar.',
    );

    const profileId = auth.profile?.id ?? null;
    push(
      'Perfil cargado (public.users)',
      Boolean(profileId),
      profileId
        ? `id = ${profileId} · rol ${auth.role ?? 'sin rol'}`
        : 'No hay fila en public.users para este usuario: sin ella no hay a quién asociar el token.',
    );
    if (authUid && profileId && authUid !== profileId) {
      push(
        'auth.uid = users.id',
        false,
        'No coinciden: la función register_push_token rechaza el registro (p_user_id ≠ auth.uid()).',
      );
    }

    push(
      'Configuración de push',
      isPushConfigured(),
      native
        ? 'Nativo: depende de google-services.json dentro de la APK.'
        : isPushConfigured()
          ? 'Variables VITE_FIREBASE_* presentes.'
          : 'Faltan variables VITE_FIREBASE_* (API_KEY, PROJECT_ID, APP_ID, VAPID_KEY) en Vercel.',
    );

    const permission = await pushPermission();
    push(
      'Permiso de notificaciones',
      permission === 'granted',
      permission === 'granted'
        ? 'Concedido'
        : permission === 'denied'
          ? 'Bloqueado: actívalo en Ajustes del teléfono / candado del navegador.'
          : permission === 'unsupported'
            ? 'No soportado en este dispositivo.'
            : 'Pendiente (nunca se aceptó).',
    );

    if (profileId && permission !== 'denied' && permission !== 'unsupported') {
      try {
        const token = await enablePushNotifications(profileId);
        push(
          'Token FCM',
          Boolean(token),
          token ? `${token.slice(0, 18)}…` : 'No se obtuvo token (permiso no concedido).',
        );
      } catch (cause) {
        push('Token FCM', false, cause instanceof Error ? cause.message : String(cause));
      }
    } else {
      push('Token FCM', null, `Guardado localmente: ${storedPushToken() ? 'sí' : 'no'}`);
    }

    // ¿Quedo la fila en la base?
    try {
      const { data, error } = await requireSupabase()
        .from('push_tokens')
        .select('platform, updated_at')
        .eq('user_id', authUid ?? profileId ?? '')
        .order('updated_at', { ascending: false });
      if (error) throw new Error(error.message);
      push(
        'Fila en push_tokens',
        (data?.length ?? 0) > 0,
        data?.length
          ? `${data.length} dispositivo(s) · último: ${data[0]!.platform}`
          : 'Ninguna fila para este usuario: el servidor no tiene a dónde enviar.',
      );
    } catch (cause) {
      push(
        'Fila en push_tokens',
        false,
        `No se pudo consultar: ${cause instanceof Error ? cause.message : String(cause)}`,
      );
    }
  } finally {
    running.value = false;
  }
}
</script>

<template>
  <BottomSheet v-model="open" title="Diagnóstico de notificaciones">
    <p class="pd__intro">Revisa paso a paso por qué este dispositivo no recibe avisos.</p>
    <ul v-if="steps.length" class="pd__list">
      <li v-for="(s, i) in steps" :key="i" class="pd__row">
        <span
          class="pd__dot"
          :class="s.ok === true ? 'pd__dot--ok' : s.ok === false ? 'pd__dot--bad' : ''"
          aria-hidden="true"
        >
          {{ s.ok === true ? '✓' : s.ok === false ? '✕' : '·' }}
        </span>
        <span class="pd__txt">
          <strong>{{ s.label }}</strong>
          <small>{{ s.detail }}</small>
        </span>
      </li>
    </ul>
    <template #footer>
      <UiButton variant="primary" size="lg" full-width :loading="running" @click="run">
        {{ steps.length ? 'Volver a revisar' : 'Ejecutar diagnóstico' }}
      </UiButton>
    </template>
  </BottomSheet>
</template>

<style scoped>
.pd__intro {
  margin: 0 0 0.75rem;
  color: var(--muted);
  font-size: 0.9rem;
}
.pd__list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 0.5rem;
}
.pd__row {
  display: flex;
  gap: 0.7rem;
  align-items: flex-start;
  padding: 0.65rem 0.75rem;
  background: var(--surface-2);
  border-radius: var(--radius-md);
}
.pd__dot {
  flex: none;
  width: 1.5rem;
  height: 1.5rem;
  border-radius: 50%;
  display: grid;
  place-items: center;
  font-size: 0.8rem;
  font-weight: 800;
  background: var(--surface-3);
  color: var(--muted);
}
.pd__dot--ok {
  background: var(--good-soft);
  color: var(--good);
}
.pd__dot--bad {
  background: var(--bad-soft);
  color: var(--bad);
}
.pd__txt {
  display: grid;
  gap: 0.1rem;
  min-width: 0;
}
.pd__txt small {
  color: var(--muted);
  font-size: 0.8rem;
  overflow-wrap: anywhere;
}
</style>
