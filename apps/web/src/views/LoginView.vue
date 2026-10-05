<script setup lang="ts">
/**
 * Inicio de sesion (modo live).
 */
import { ref, computed } from 'vue';
import { useRouter } from 'vue-router';
import { useAuthStore } from '@/stores/auth';
import UiButton from '@/components/ui/Button.vue';
import logo from '@/assets/logo-cars-parking.png';
import { isAndroid, isNativePlatform, type ReleaseInfo, fetchLatestRelease } from '@/lib/updates';
import Icon from '@/components/Icon.vue';

const APK_DISMISS_KEY = 'cp-apk-login-dismissed';
const android = isAndroid();
const nativeApp = isNativePlatform();
const showApkInstall = computed(() => android && !nativeApp);
const apkRelease = ref<ReleaseInfo | null>(null);
const apkDismissed = ref(false);

async function loadApk() {
  if (!(android && !nativeApp)) return;
  try {
    const r = await fetchLatestRelease('android');
    if (r && r.downloadUrl) {
      apkRelease.value = r;
      try { apkDismissed.value = localStorage.getItem(APK_DISMISS_KEY) === r.version; } catch {}
    }
  } catch {}
}

function downloadApk() {
  if (apkRelease.value && apkRelease.value.downloadUrl) window.location.href = apkRelease.value.downloadUrl;
}

function dismissApk() {
  apkDismissed.value = true;
  if (apkRelease.value) {
    try { localStorage.setItem(APK_DISMISS_KEY, apkRelease.value.version); } catch {}
  }
}

loadApk();
const auth = useAuthStore();
const router = useRouter();
const identifier = ref('');
const password = ref('');
const showPassword = ref(false);
async function submit(){ const ok = await auth.signIn(identifier.value, password.value); if(ok) await router.push('/'); }
</script>
<template><div class="auth"><div class="auth__layout"><section class="auth__brand-panel"><img class="auth__mark" :src="logo" alt="Cars Parking" /><h1 class="auth__name">ValetParking</h1><p class="auth__sub">Inicia sesion para operar</p></section><div v-if="showApkInstall && !apkDismissed && apkRelease" class="banner" style="margin-bottom:1rem;background:var(--surface-2);border:1px solid var(--border);padding:.8rem;border-radius:var(--radius-md);display:flex;justify-content:space-between;align-items:center;gap:.8rem;"><div><strong>Descarga la app</strong><div style="font-size:.85rem;color:var(--muted)">Cars Parking v{{ apkRelease.version }}</div></div><div style="display:flex;gap:.5rem;"><button type="button" class="btn btn--primary" @click="downloadApk">Descargar</button><button type="button" class="btn" @click="dismissApk">Continuar en navegador</button></div></div><form class="auth__form" @submit.prevent="submit"><div class="auth__header"><h2 class="auth__title">Acceso</h2><p class="auth__hint">Gestion de valet y parqueadero</p></div><label class="field"><span class="field__label">Documento o correo</span><div class="field__control"><span class="field__icon" aria-hidden="true"><Icon name="id" :size="16" /></span><input v-model="identifier" type="text" class="field__input field__input--with-icon" required autocomplete="username" placeholder="Ej. 222" /></div></label><label class="field"><span class="field__label">Contrasena</span><div class="field__control"><span class="field__icon" aria-hidden="true"><Icon name="lock" :size="16" /></span><input v-model="password" :type="showPassword ? 'text' : 'password'" class="field__input field__input--with-icon field__input--with-action" required autocomplete="current-password" /><button type="button" class="field__action" :aria-label="showPassword ? 'Ocultar contrasena' : 'Mostrar contrasena'" @click="showPassword = !showPassword"><Icon :name="showPassword ? 'eye-off' : 'eye'" :size="16" /></button></div></label><p v-if="auth.error" class="banner banner--error">{{ auth.error }}</p><UiButton type="submit" variant="primary" size="lg" full-width :loading="auth.loading" :disabled="auth.loading">{{ auth.loading ? 'Entrando...' : 'Entrar' }}</UiButton></form></div></div></template>





