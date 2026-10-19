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
import { logAuditEvent } from '@/core/operations';
import { isNetworkFailure, markOffline, markOnline } from '@/lib/offline/connectivity';
import { kvDel, kvGet, kvSet } from '@/lib/offline/db';

const PROFILE_CACHE_KEY = 'auth.profile';
/** Rol activo recordado entre recargas (para no volver siempre al primario). */
const ACTIVE_ROLE_KEY = 'auth.activeRole';

export interface AuthProfile {
  id: string;
  /** Rol primario (espacio de trabajo por defecto). */
  role: RoleCode | null;
  /** Todos los roles habilitados: primario + adicionales. */
  roles: RoleCode[];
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
export const STAFF_ROLES: readonly RoleCode[] = ['ADMIN', 'DEVELOPER', 'VALET', 'BANCO', 'KEY'];

/**
 * Roles que crean órdenes y por tanto necesitan la numeración diaria
 * (`orders.create`). VALET/KEY no la usan: reservar el cork con ellos solo
 * genera un 403 en `reserve_order_numbers` al arrancar.
 */
export const ORDER_CREATING_ROLES: readonly RoleCode[] = ['ADMIN', 'DEVELOPER', 'BANCO'];

/**
 * Tope para la revocacion del refresh token en el servidor.
 *
 * Es una operacion best-effort: si la red no responde, el cierre de sesion se
 * completa igual con la limpieza local.
 */
const REVOKE_TIMEOUT_MS = 2500;

/** Lee el rol activo recordado (tolerante a almacenamiento no disponible). */
function readActiveRole(): RoleCode | null {
  try {
    return (window.localStorage.getItem(ACTIVE_ROLE_KEY) as RoleCode | null) ?? null;
  } catch {
    return null;
  }
}

function writeActiveRole(code: RoleCode | null): void {
  try {
    if (code) window.localStorage.setItem(ACTIVE_ROLE_KEY, code);
    else window.localStorage.removeItem(ACTIVE_ROLE_KEY);
  } catch {
    /* almacenamiento no disponible: el estado en memoria ya cambia */
  }
}

const DEMO_PROFILE: AuthProfile = {
  id: 'demo-admin',
  role: 'ADMIN',
  roles: ['ADMIN'],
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
  /** `true` mientras el cierre de sesion esta en curso (evita toques dobles). */
  const closingSession = ref(false);

  /** En demo no hay login; en live hay que tener sesion. */
  const requiresAuth = isLiveMode;
  const isAuthenticated = computed(() => (requiresAuth ? session.value !== null : true));

  /** Rol activo elegido por el usuario; el rol primario es el valor por defecto. */
  const activeRole = ref<RoleCode | null>(readActiveRole());

  /** Todos los roles habilitados del usuario (primario + adicionales). */
  const roles = computed<RoleCode[]>(() => profile.value?.roles ?? (isLiveMode ? [] : ['ADMIN']));

  const role = computed<RoleCode | null>(() => {
    const list = roles.value;
    const active = activeRole.value;
    if (active && list.includes(active)) return active;
    return profile.value?.role ?? (isLiveMode ? null : 'ADMIN');
  });

  const isStaff = computed(() => roles.value.some((code) => STAFF_ROLES.includes(code)));

  /** `true` si el rol activo puede crear órdenes (reserva de numeración). */
  const canCreateOrders = computed(
    () => role.value !== null && ORDER_CREATING_ROLES.includes(role.value),
  );

  function can(roles_: readonly RoleCode[]): boolean {
    return role.value !== null && roles_.includes(role.value);
  }

  /** Cambia el rol activo (espacio de trabajo) sin cerrar sesion. */
  function switchRole(code: RoleCode): void {
    if (!roles.value.includes(code)) return;
    activeRole.value = code;
    writeActiveRole(code);
  }

  async function loadProfile(): Promise<void> {
    const uid = session.value?.user.id;
    if (!uid) {
      profile.value = null;
      return;
    }
    const [profileRes, rolesRes] = await Promise.all([
      requireSupabase()
        .from('users')
        .select(
          'id, branch_id, name, last_name, email, phone, status, document_type, document_number, roles!users_role_id_fkey(code)',
        )
        .eq('id', uid)
        .maybeSingle(),
      requireSupabase().rpc('my_roles'),
    ]);
    const { data, error: fetchError } = profileRes;

    if (fetchError) {
      // Sin red el perfil se hidrata del cache local: el rol y la sede salen de
      // ahi, no del cliente. Asi un arranque en frio sin conexion deja entrar al
      // operador (la sesion viaja en el refresh token de Supabase).
      if (isNetworkFailure(fetchError)) {
        markOffline();
        const cached = await kvGet<AuthProfile & { cachedFor?: string }>(PROFILE_CACHE_KEY);
        if (cached && cached.id === uid) {
          profile.value = cached;
          return;
        }
      }
      error.value = describeError(fetchError);
      profile.value = null;
      // Sin rastro en la bitacora no se pudo explicar por que las sesiones
      // "desaparecian": el fallo de carga no es un cierre de sesion y hay que
      // poder distinguirlo de uno real.
      void logAuditEvent({
        action: 'auth.profile_error',
        kind: 'process',
        status: 'error',
        module: 'auth',
        message: error.value,
        detail: { source: 'users', code: fetchError.code ?? null, uid },
      });
      return;
    }
    if (rolesRes.error) {
      // `my_roles` es la fuente de los roles: si falla, el perfil puede quedar
      // sin ninguno aunque la cuenta este bien, y eso antes se leia como una
      // cuenta sin funciones asignadas.
      void logAuditEvent({
        action: 'auth.profile_roles_error',
        kind: 'process',
        status: 'error',
        module: 'auth',
        message: describeError(rolesRes.error),
        detail: { source: 'my_roles', code: rolesRes.error.code ?? null, uid },
      });
    }
    const row = data as UsersRow | null;
    if (!row) {
      profile.value = null;
      void logAuditEvent({
        action: 'auth.profile_missing',
        kind: 'process',
        status: 'error',
        module: 'auth',
        message: 'La sesion activa no tiene fila en users',
        detail: { uid },
      });
      return;
    }
    const primary = row.roles?.code ?? null;
    const fetched = ((rolesRes.data as string[] | null) ?? []) as RoleCode[];
    const roleList = (fetched.length > 0 ? fetched : primary ? [primary] : []).filter(
      (code, index, all) => all.indexOf(code) === index,
    );
    profile.value = {
      id: row.id,
      role: primary,
      roles: roleList,
      branchId: row.branch_id,
      name: row.name,
      lastName: row.last_name,
      email: row.email,
      phone: row.phone,
      status: row.status,
      documentType: row.document_type,
      documentNumber: row.document_number,
    };
    markOnline();
    void kvSet(PROFILE_CACHE_KEY, profile.value);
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

      // Solo el staff activo opera la plataforma: un perfil sin rol operativo,
      // sin fila en `users` o con la cuenta deshabilitada no debe quedar con
      // sesion iniciada (aunque Supabase Auth haya aceptado la contraseña).
      const p = profile.value;
      if (!session.value || !p) {
        await signOut();
        error.value = 'No pudimos cargar tu perfil. Intenta de nuevo.';
        return false;
      }
      if (!p.roles.some((code) => STAFF_ROLES.includes(code))) {
        await signOut();
        error.value = 'Tu cuenta no tiene funciones asignadas en la plataforma.';
        return false;
      }
      if (p.status !== 'ACTIVE') {
        await signOut();
        error.value = 'Tu cuenta está deshabilitada. Contacta al administrador.';
        return false;
      }

      // Tras `signOut()` el ticker de refresco queda detenido; hay que
      // reactivarlo o la sesion nueva no se renueva sola.
      await requireSupabase().auth.startAutoRefresh();
      await logAuditEvent({ action: 'auth.login', module: 'auth', kind: 'user_action', detail: { role: role.value } }).catch(() => undefined);
      return true;
    } finally {
      loading.value = false;
    }
  }

  /**
   * Borra la sesion persistida por Supabase en el almacenamiento local.
   *
   * Se ejecuta siempre, incluso si la revocacion en el servidor no respondio:
   * es lo que garantiza que una recarga posterior no re-inicie la sesion.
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

  /**
   * Limpia el fragmento de la URL.
   *
   * El cliente se crea con `detectSessionInUrl` y `flowType: 'implicit'`, asi
   * que un `#access_token=...` residual en la URL volveria a iniciar sesion en
   * la siguiente carga.
   */
  function clearUrlFragment(): void {
    try {
      if (!window.location.hash) return;
      window.history.replaceState(
        null,
        '',
        `${window.location.pathname}${window.location.search}`,
      );
    } catch {
      /* historico no disponible: el fragmento se ignora */
    }
  }

  /**
   * Cierra la sesion.
   *
   * El estado en memoria se limpia de inmediato; el almacenamiento y la
   * revocacion en el servidor se resuelven despues a proposito: el cliente de
   * Supabase lee la sesion del storage al principio de `signOut()`, asi que
   * borrarlo antes haria que se salte la revocacion del refresh token.
   *
   * La revocacion es best-effort y esta acotada en el tiempo: dentro del WebView
   * de Android, sobre datos moviles, esa llamada se puede quedar esperando
   * indefinidamente y el usuario veria un boton que no responde. Por eso el
   * estado local no espera a la red: la pantalla reacciona de inmediato.
   */
  async function signOut(): Promise<void> {
    const hadSession = !!session.value;
    if (closingSession.value) return;
    closingSession.value = true;
    try {
      if (isLiveMode) {
        const client = requireSupabase();
        // Sin esto, el ticker de refresco puede reescribir el token en
        // `localStorage` mientras la revocacion sigue en vuelo. Se espera a
        // que pare antes de revocar para que la orden de limpieza sea clara.
      await client.auth.stopAutoRefresh().catch(() => undefined);
      if (hadSession) {
        await logAuditEvent({ action: 'auth.logout', module: 'auth', kind: 'user_action' }).catch(() => undefined);
      }
      const revoke = client.auth.signOut({ scope: 'global' }).catch(() => undefined);
        void Promise.race([
          revoke,
          new Promise((resolve) => setTimeout(resolve, REVOKE_TIMEOUT_MS)),
        ]).then(() => {
          // `signOut()` ya limpia el storage al cerrarse; esta segunda pasada
          // cubre el caso en que la red no respondio y solo opera el tope.
          clearPersistedSession();
          clearUrlFragment();
        });
      } else {
        clearUrlFragment();
      }

      session.value = null;
      profile.value = isLiveMode ? null : DEMO_PROFILE;
      // Limpiar el rol activo: si queda, quien entre despues en el mismo equipo
      // hereda el espacio de trabajo del usuario anterior.
      activeRole.value = null;
      writeActiveRole(null);
      error.value = null;
      loading.value = false;
      void kvDel(PROFILE_CACHE_KEY);
    } finally {
      closingSession.value = false;
    }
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
    closingSession,
    requiresAuth,
    isAuthenticated,
    role,
    roles,
    activeRole,
    isStaff,
    canCreateOrders,
    displayName,
    can,
    switchRole,
    init,
    signIn,
    signOut,
    loadProfile,
  };
});
