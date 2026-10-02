/**
 * Autenticacion contra Supabase Auth.
 *
 * - Modo live: sesion real + perfil de dominio leido de `public.users` (rol y
 *   sede vienen de ahi, no del cliente).
 * - Modo demo: se inyecta un perfil SUPER_ADMIN sintetico para que la demo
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

export interface SignUpPayload {
  email: string;
  password: string;
  name: string;
  lastName?: string;
  documentType?: string;
  documentNumber?: string;
  phone?: string;
}

/** Roles que pueden operar la plataforma (no solo consultar su cuenta). */
export const STAFF_ROLES: readonly RoleCode[] = [
  'VALET',
  'DRIVER',
  'CASHIER',
  'SUPERVISOR',
  'SUPER_ADMIN',
];

const DEMO_PROFILE: AuthProfile = {
  id: 'demo-admin',
  role: 'SUPER_ADMIN',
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

  const role = computed<RoleCode | null>(() => profile.value?.role ?? (isLiveMode ? null : 'SUPER_ADMIN'));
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
        'id, branch_id, name, last_name, email, phone, status, document_type, document_number, roles(code)',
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
      role: row.roles?.code ?? 'CLIENT',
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

  async function signIn(email: string, password: string): Promise<boolean> {
    error.value = null;
    loading.value = true;
    try {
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

  async function signUp(payload: SignUpPayload): Promise<{ needsConfirmation: boolean }> {
    error.value = null;
    loading.value = true;
    try {
      const { data, error: signUpError } = await requireSupabase().auth.signUp({
        email: payload.email,
        password: payload.password,
        options: {
          data: {
            name: payload.name,
            last_name: payload.lastName ?? '',
            document_type: payload.documentType ?? '',
            document_number: payload.documentNumber ?? '',
            phone: payload.phone ?? '',
          },
        },
      });
      if (signUpError) {
        error.value = describeError(signUpError);
        return { needsConfirmation: false };
      }
      if (!data.session) return { needsConfirmation: true };
      session.value = data.session;
      await loadProfile();
      return { needsConfirmation: false };
    } finally {
      loading.value = false;
    }
  }

  async function signOut(): Promise<void> {
    if (isLiveMode) {
      await requireSupabase().auth.signOut();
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
    signUp,
    signOut,
    loadProfile,
  };
});
