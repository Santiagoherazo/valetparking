/**
 * Autenticacion contra Supabase Auth.
 *
 * - Modo live: sesion real + perfil de dominio leido de `public.users` (rol y
 *   sede vienen de ahi, no del cliente).
 * - Modo demo: se inyecta un perfil ADMIN sintetico para que la demo
 *   desplegada siga funcionando sin backend.
 */

import { computed, ref, shallowRef } from 'vue';
import { defineStore } from 'pinia';
import type { Session } from '@supabase/supabase-js';
import type { RoleCode, UserStatus } from '@valetparking/shared';
import { describeError, isLiveMode, requireSupabase } from '@/lib/supabase';

export interface AuthProfile {
  id: string;
  role: RoleCode;
  branchId: string | null;
  name: string;
  lastName: string;
  email: string;
  phone: string | null;
  status: UserStatus;
  documentType: string | null;
  documentNumber: string | null;
}

/** Roles que pueden operar la plataforma (no solo consultar su cuenta). */
export const STAFF_ROLES: readonly RoleCode[] = ['ADMIN', 'VALET', 'BANCO', 'KEY'];

const DEMO_PROFILE: AuthProfile = {
  id: 'demo-admin',
  role: 'ADMIN',
  branchId: null,
  name: 'Operador',
  lastName: 'Demo',
  email: 'demo@valetparking.local',
  phone: null,
  status: 'ACTIVE',
  documentType: null,
  documentNumber: null,
};

interface UsersRow {
  id: string;
  branch_id: string | null;
  name: string;
  last_name: string;
  email: string;
  phone: string | null;
  status: UserStatus;
  document_type: string | null;
  document_number: string | null;
  roles: { code: RoleCode } | null;
}

export const useAuthStore = defineStore('auth', () => {
  const session = shallowRef<Session | null>(null);
  const profile = shallowRef<AuthProfile | null>(null);
  const ready = ref(!isLiveMode);
  const loading = ref(false);
  const error = ref<string | null>(null);

  /** En demo no hay login; en live hay que tener sesion. */
  const requiresAuth = isLiveMode;
  const isAuthenticated = computed(() => (requiresAuth ? session.value !== null : true));

  const role = computed<RoleCode | null>(() => profile.value?.role ?? (isLiveMode ? null : 'ADMIN'));
  const isStaff = computed(() => (role.value ? STAFF_ROLES.includes(role.value) : false));

  function can(roles: readonly RoleCode[]): boolean {
    return role.value !== null && roles.includes(role.value);
  }

  async function loadProfile(): Promise<void> {
    const uid = session.value?.user.id;
    if (!uid) {
      profile.value = null;
      return;
    }
    const { data, error: fetchError } = await requireSupabase()
      .from('users')
      .select(
        'id, branch_id, name, last_name, email, phone, status, document_type, document_number, roles!users_role_id_fkey(code)',
      )
      .eq('id', uid)
      .maybeSingle();

    if (fetchError) {
      error.value = describeError(fetchError);
      profile.value = null;
      return;
    }
    const row = data as UsersRow | null;
    if (!row) {
      profile.value = null;
      return;
    }
    profile.value = {
      id: row.id,
      role: row.roles?.code ?? 'CUSTOMER',
      branchId: row.branch_id,
      name: row.name,
      lastName: row.last_name,
      email: row.email,
      phone: row.phone,
      status: row.status,
      documentType: row.document_type,
      documentNumber: row.document_number,
    };
  }

  let initPromise: Promise<void> | null = null;

  /** Inicializa la sesion y se suscribe a cambios de Auth. Idempotente. */
  function init(): Promise<void> {
    if (initPromise) return initPromise;
    initPromise = (async () => {
      if (!isLiveMode) {
        profile.value = DEMO_PROFILE;
        ready.value = true;
        return;
      }
      const client = requireSupabase();
      const { data } = await client.auth.getSession();
      session.value = data.session ?? null;
      if (session.value) await loadProfile();
      client.auth.onAuthStateChange((_event, next) => {
        session.value = next;
        void (next ? loadProfile() : Promise.resolve((profile.value = null)));
      });
      ready.value = true;
    })();
    return initPromise;
  }

  /**
   * Inicia sesion con documento de identidad o correo.
   *
   * El staff entra con su numero de documento; internamente se mapea a un
   * correo sintetico `<documento>@valetparking.local`. Si la entrada ya
   * contiene `@` se trata como correo (cuentas heredadas).
   */
  async function signIn(identifier: string, password: string): Promise<boolean> {
    error.value = null;
    loading.value = true;
    try {
      const id = identifier.trim();
      const email = id.includes('@') ? id : `${id}@valetparking.local`;
      const { error: signInError } = await requireSupabase().auth.signInWithPassword({
        email,
        password,
      });
      if (signInError) {
        error.value = describeError(signInError);
        return false;
      }
      const { data } = await requireSupabase().auth.getSession();
      session.value = data.session ?? null;
      await loadProfile();
      return true;
    } finally {
      loading.value = false;
    }
  }

  /**
   * Borra la sesion persistida por Supabase en el almacenamiento local.
   *
   * En el WebView de Android el logout global depende de la red y puede quedar
   * esperando; ademas la sesion sobrevive en `localStorage` si el cliente no
   * logra quitarla, y la app vuelve a entrar sola al recargar.
   */
  function clearPersistedSession(): void {
    try {
      const keys: string[] = [];
      for (let i = 0; i < window.localStorage.length; i += 1) {
        const key = window.localStorage.key(i);
        if (key) keys.push(key);
      }
      for (const key of keys) {
        if (key.includes('-auth-token')) window.localStorage.removeItem(key);
      }
    } catch {
      /* almacenamiento no disponible: el estado en memoria ya se limpia */
    }
  }

  async function signOut(): Promise<void> {
    if (isLiveMode) {
      try {
        // Revoca el refresh token en el servidor, pero sin bloquear el cierre de
        // sesion si la red del WebView no responde.
        await Promise.race([
          requireSupabase().auth.signOut({ scope: 'global' }),
          new Promise((resolve) => setTimeout(resolve, 2500)),
        ]);
      } catch {
        /* la limpieza local de abajo es la que garantiza el cierre de sesion */
      }
      clearPersistedSession();
    }
    session.value = null;
    profile.value = isLiveMode ? null : DEMO_PROFILE;
  }

  const displayName = computed(() => {
    const p = profile.value;
    if (!p) return '';
    return `${p.name} ${p.lastName}`.trim();
  });

  return {
    session,
    profile,
    ready,
    loading,
    error,
    requiresAuth,
    isAuthenticated,
    role,
    isStaff,
    displayName,
    can,
    init,
    signIn,
    signOut,
    loadProfile,
  };
});
