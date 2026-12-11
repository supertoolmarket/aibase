import { create } from 'zustand';
import {
  apiGet,
  apiPost,
  setAccessToken,
  clearAccessToken,
  getAccessToken,
  runSessionTransition,
  subscribeSessionScopeInvalidation,
} from '../http/client.js';
import {
  ExtensionRegistry,
  defaultExtensionRegistry,
} from '../framework/extensions/ExtensionRegistry.js';

let boundExtensionRegistry: ExtensionRegistry = defaultExtensionRegistry;

subscribeSessionScopeInvalidation((reason) => {
  if (reason === 'external-tab') {
    boundExtensionRegistry.invalidateDynamicScope();
  }
});

export function bindExtensionRegistry(registry: ExtensionRegistry): void {
  boundExtensionRegistry = registry;
}

export function getBoundExtensionRegistry(): ExtensionRegistry {
  return boundExtensionRegistry;
}

export interface AccountBrief {
  id: string;
  displayName: string | null;
  avatar: string | null;
}

export interface TenantBrief {
  tenantId: string;
  name: string;
  i18n_name: Record<string, string> | null;
  slug: string;
  logo: string | null;
  region: string;
}

export interface RoleBrief {
  id: string;
  code: string;
  name: string;
  isSuperAdmin?: boolean;
}

export interface MemberBrief {
  id: string;
  name?: string | null;
  i18n_name?: Record<string, string> | null;
  nickname: string | null;
  status: string;
  primaryDeptId?: string | null;
  username?: string | null;
}

export interface TenantMenuLayoutItem {
  menuCode: string;
  parentCode: string | null;
  groupCode: string | null;
  sortOrder: number;
  disabled: boolean;
}

export interface TenantMenuLayoutSnapshot {
  overrides: TenantMenuLayoutItem[];
  disabledCodes: string[];
}

export type FieldMode = 'editable' | 'readonly' | 'hidden';

const EMPTY_MENU_LAYOUT: TenantMenuLayoutSnapshot = { overrides: [], disabledCodes: [] };

export type AuthStage = 'unauthenticated' | 'need_password_reset' | 'select_tenant' | 'authenticated';

export type LoginOutcome =
  | { mfaRequired: true; mfaToken: string }
  | { mfaRequired: false; tenants: TenantBrief[]; needReset: boolean; account: AccountBrief };

export interface AuthState {
  sessionId: string | null;
  account: AccountBrief | null;
  tenants: TenantBrief[];
  currentTenant: { id: string; name: string; slug?: string; isSystem?: boolean; logo?: string | null; brandTitle?: string | null; region?: string; i18n_name?: Record<string, string> | null } | null;
  member: MemberBrief | null;
  roles: RoleBrief[];
  tenantIsSuperAdmin: boolean;
  sudoActive: boolean;
  sudoExpiresAt: string | null;
  sudoTarget: TenantBrief | null;
  resolveSudoTarget: (approved: boolean) => void;
  permissions: string[];
  dataScope: string;
  fieldModes: Record<string, FieldMode>;
  menuLayout: TenantMenuLayoutSnapshot;
  ready: boolean;
  passwordResetRequired: boolean;
  authStage: AuthStage;
  isPlatformOperator: boolean;
  loginMethods: { phone: boolean; email: boolean; username: boolean };
  allowRegister: boolean;
  deploymentMode: 'singleTenant' | 'multiTenant';
  platformBranding: { logo: string | null; brandTitle: string | null } | null;

  isSwitchingTenant: boolean;
  tenantSwitchError: string | null;
  targetTenantId: string | null;
  showSelectTenantDialog: boolean;
  upgradeRequired: boolean;
  upgradeTargetTenantId: string | null;
  setUpgradeRequired: (required: boolean, targetTenantId?: string | null) => void;
  cancelCredentialUpgrade(): Promise<void>;
  refreshPermissions(): Promise<void>;
  refreshMenuLayout(): Promise<void>;
  reloadContext(): Promise<void>;

  // Actions
  login(identifier: string, password: string): Promise<LoginOutcome>;
  register(identifier: string, password: string, displayName?: string): Promise<TenantBrief[]>;
  verifyLoginMfa(mfaToken: string, code: string): Promise<{ tenants: TenantBrief[]; needReset: boolean }>;
  selectTenant(tenantId: string): Promise<void>;
  switchTenant(tenantId: string): Promise<void>;
  retrySwitchTenant(): Promise<void>;
  clearTenantSwitchError(): void;
  setShowSelectTenantDialog(open: boolean): void;
  logout(): Promise<void>;
  bootstrap(): Promise<void>;
  refreshPlatformSettings(): Promise<void>;
  changePassword(newPassword: string): Promise<void>;
  fetchTenants(): Promise<TenantBrief[]>;
  hasPermission(codes?: string | string[], options?: { mode?: 'all' | 'any' }): boolean;
}

let pendingSudo: { resolve: (approved: boolean) => void; accountId: string | undefined; sessionId: string | null } | null = null;
export async function ensureTenantSudo(tenantId: string): Promise<boolean> {
  const state = useAuthStore.getState();
  const target = state.tenants.find(t => t.tenantId === tenantId);
  if (!state.isPlatformOperator || !target || target.slug === 'platform') return true;
  const response = await apiGet<{active:boolean}>(`/auth/sudo/targets/${encodeURIComponent(tenantId)}/status`);
  const now = useAuthStore.getState();
  if (now.account?.id !== state.account?.id || now.sessionId !== state.sessionId) return false;
  if (response?.active) return true;
  if (pendingSudo) pendingSudo.resolve(false);
  return new Promise<boolean>(resolve => {
    pendingSudo = {resolve, accountId: state.account?.id, sessionId: state.sessionId};
    useAuthStore.setState({sudoTarget:target});
  });
}

function generateSessionId(): string {
  return 'sess_' + Date.now() + '_' + Math.random().toString(36).slice(2, 9);
}

export const useAuthStore = create<AuthState>((set, get) => ({
  sessionId: null,
  account: null,
  tenants: [],
  currentTenant: null,
  member: null,
  roles: [],
  tenantIsSuperAdmin: false,
  sudoActive: false,
  sudoExpiresAt: null,
  sudoTarget: null,
  resolveSudoTarget(approved) {
    const pending = pendingSudo;
    pendingSudo = null;
    set({sudoTarget:null});
    pending?.resolve(approved && pending.accountId === get().account?.id && pending.sessionId === get().sessionId);
  },
  permissions: [],
  dataScope: 'self',
  fieldModes: {},
  menuLayout: EMPTY_MENU_LAYOUT,
  ready: false,
  passwordResetRequired: false,
  authStage: 'unauthenticated',
  isPlatformOperator: false,
  loginMethods: { phone: true, email: true, username: true },
  allowRegister: false,
  deploymentMode: 'multiTenant',
  platformBranding: null,

  isSwitchingTenant: false,
  tenantSwitchError: null,
  targetTenantId: null,
  showSelectTenantDialog: false,
  upgradeRequired: false,
  upgradeTargetTenantId: null,

  setUpgradeRequired(required, targetTenantId = null) {
    set({ upgradeRequired: required, upgradeTargetTenantId: targetTenantId });
  },

  async cancelCredentialUpgrade() {
    const { currentTenant, sessionId, upgradeRequired } = get();
    if (!upgradeRequired) {
      return;
    }

    const capturedSessionId = sessionId;
    const capturedTenantId = currentTenant?.id ?? null;
    const capturedGeneration = boundExtensionRegistry.getScopeGeneration();

    if (currentTenant && sessionId) {
      try {
        const me = await apiGet<any>('/auth/me');
        const latest = get();
        if (
          latest.upgradeRequired &&
          latest.sessionId === capturedSessionId &&
          latest.currentTenant?.id === capturedTenantId &&
          boundExtensionRegistry.getScopeGeneration() === capturedGeneration
        ) {
          if (me && me.tenant && me.tenant.id === currentTenant.id) {
            boundExtensionRegistry.setScope(sessionId, currentTenant.id);
            set({
              roles: me.roles ?? [],
              tenantIsSuperAdmin: Boolean(me?.tenantIsSuperAdmin),
              sudoActive: Boolean(me?.sudoActive),
              sudoExpiresAt: me?.sudoExpiresAt ?? null,
              permissions: me.permissions ?? [],
              member: me.platformMaintenance ? null : (me.member ?? get().member),
              upgradeRequired: false,
              upgradeTargetTenantId: null,
              isSwitchingTenant: false,
              tenantSwitchError: null,
              targetTenantId: null,
              authStage: 'authenticated',
            });
            return;
          }
        } else {
          return;
        }
      } catch {
        // me 获取失败说明原租户会话已失效，继续向下清退
      }
    }

    const latest = get();
    if (!latest.upgradeRequired) {
      return;
    }

    boundExtensionRegistry.setScope(null, null);
    set({
      upgradeRequired: false,
      upgradeTargetTenantId: null,
      isSwitchingTenant: false,
      tenantSwitchError: null,
      targetTenantId: null,
      roles: [],
      tenantIsSuperAdmin: false,
      sudoActive: false,
      sudoExpiresAt: null,
      permissions: [],
      currentTenant: null,
      member: null,
      authStage: 'select_tenant',
      showSelectTenantDialog: true,
    });
  },

  async refreshPermissions() {
    await get().refreshPlatformSettings();
    const { sessionId, currentTenant, authStage } = get();
    if (authStage !== 'authenticated' || !sessionId || !currentTenant) {
      return;
    }
    const capturedSessionId = sessionId;
    const capturedTenantId = currentTenant.id;
    const capturedGeneration = boundExtensionRegistry.getScopeGeneration();

    try {
      const me = await apiGet<any>('/auth/me');
      const latest = get();
      if (
        latest.authStage === 'authenticated' &&
        latest.sessionId === capturedSessionId &&
        latest.currentTenant?.id === capturedTenantId &&
        boundExtensionRegistry.getScopeGeneration() === capturedGeneration
      ) {
        set({
          roles: me?.roles ?? [],
          tenantIsSuperAdmin: Boolean(me?.tenantIsSuperAdmin),
          sudoActive: Boolean(me?.sudoActive),
          sudoExpiresAt: me?.sudoExpiresAt ?? null,
          permissions: me?.permissions ?? [],
          dataScope: me?.dataScope ?? 'self',
          fieldModes: me?.fieldModes ?? {},
          menuLayout: me?.menuLayout ?? EMPTY_MENU_LAYOUT,
        });
      }
    } catch {
      const latest=get();
      if(latest.currentTenant?.id===capturedTenantId && latest.sessionId===capturedSessionId && latest.isPlatformOperator && !latest.member) {
        set({sudoActive:false,sudoExpiresAt:null,roles:[],permissions:[],fieldModes:{},menuLayout:EMPTY_MENU_LAYOUT});
      }
    }
  },

  async refreshMenuLayout() {
    try {
      const layout = await apiGet<TenantMenuLayoutSnapshot>('/menu-layout');
      if (layout) {
        set({ menuLayout: layout });
      }
    } catch {
      // Ignored
    }
  },

  hasPermission(codes, options = { mode: 'any' }) {
    if (!codes || (Array.isArray(codes) && codes.length === 0)) {
      return true;
    }
    const { permissions } = get();
    if (permissions.includes('*')) {
      return true;
    }
    const targetCodes = Array.isArray(codes) ? codes : [codes];
    const mode = options?.mode || 'any';
    if (mode === 'all') {
      return targetCodes.every((c) => permissions.includes(c));
    }
    return targetCodes.some((c) => permissions.includes(c));
  },

  async fetchTenants() {
    const tenants = await apiGet<TenantBrief[]>('/auth/tenants').catch(() => [] as TenantBrief[]);
    set({ tenants });
    return tenants;
  },

  async login(identifier: string, password: string): Promise<LoginOutcome> {
    const r = await apiPost<any>('/auth/login', { identifier, password });
    if (r.mfaRequired) {
      return { mfaRequired: true, mfaToken: r.mfaToken };
    }

    setAccessToken(r.accountToken);
    const needReset = !!r.passwordResetRequired;
    const authStage: AuthStage = needReset ? 'need_password_reset' : 'select_tenant';
    const newSessionId = generateSessionId();
    boundExtensionRegistry.setScope(newSessionId, null);

    set({
      sessionId: newSessionId,
      account: r.account,
      tenants: r.tenants ?? [],
      isPlatformOperator: !!r.isPlatformOperator,
      passwordResetRequired: needReset,
      authStage,
    });

    return {
      mfaRequired: false,
      tenants: r.tenants ?? [],
      needReset,
      account: r.account,
    };
  },

  async register(identifier: string, password: string, displayName?: string): Promise<TenantBrief[]> {
    const r = await apiPost<any>('/auth/register', {
      identifier: identifier.trim(),
      password,
      ...(displayName?.trim() ? { displayName: displayName.trim() } : {}),
    });
    if (r?.accountToken) {
      setAccessToken(r.accountToken);
    }
    const tenantsList: TenantBrief[] = r?.tenants ?? [];
    const newSessionId = generateSessionId();
    boundExtensionRegistry.setScope(newSessionId, null);
    set({
      sessionId: newSessionId,
      account: r?.account ?? null,
      tenants: tenantsList,
      isPlatformOperator: false,
      passwordResetRequired: false,
      authStage: 'select_tenant',
    });
    return tenantsList;
  },

  async verifyLoginMfa(mfaToken: string, code: string) {
    const r = await apiPost<any>('/auth/login/mfa', { mfaToken, code });
    setAccessToken(r.accountToken);
    const needReset = !!r.passwordResetRequired;
    const authStage: AuthStage = needReset ? 'need_password_reset' : 'select_tenant';
    const newSessionId = generateSessionId();
    boundExtensionRegistry.setScope(newSessionId, null);

    set({
      sessionId: newSessionId,
      account: r.account,
      tenants: r.tenants ?? [],
      isPlatformOperator: !!r.isPlatformOperator,
      passwordResetRequired: needReset,
      authStage,
    });
    return { tenants: r.tenants, needReset };
  },

  async selectTenant(tenantId: string) {
    if (!await ensureTenantSudo(tenantId)) throw new Error('已取消跨租户授权');
    try {
      const r = await apiPost<any>('/auth/select-tenant', { tenantId });
      setAccessToken(r.accessToken);
      const sid = get().sessionId || generateSessionId();

      boundExtensionRegistry.setScope(sid, r.tenant?.id || tenantId);

      set({
        sessionId: sid,
        currentTenant: r.tenant,
        member: r.member,
        roles: r.roles ?? [],
        tenantIsSuperAdmin: Boolean(r.tenantIsSuperAdmin),
        sudoActive: Boolean(r?.sudoActive),
        sudoExpiresAt: r?.sudoExpiresAt ?? null,
        permissions: r.permissions ?? [],
        dataScope: r.dataScope ?? 'self',
        fieldModes: r.fieldModes ?? {},
        menuLayout: r.menuLayout ?? EMPTY_MENU_LAYOUT,
        isPlatformOperator: !!(
          r.isPlatformOperator ??
          (Array.isArray(r.roles) && r.roles.some((role: any) => role.code === 'platform_operator'))
        ),
        authStage: 'authenticated',
        showSelectTenantDialog: false,
        tenantSwitchError: null,
        upgradeRequired: false,
        upgradeTargetTenantId: null,
      });
    } catch (err: any) {
      const isUpgrade =
        err?.response?.data?.subCode === 'CREDENTIAL_UPGRADE_REQUIRED' ||
        err?.subCode === 'CREDENTIAL_UPGRADE_REQUIRED' ||
        err?.code === 'CREDENTIAL_UPGRADE_REQUIRED';
      if (isUpgrade) {
        set({
          upgradeRequired: true,
          upgradeTargetTenantId: tenantId,
        });
      }
      throw err;
    }
  },

  async switchTenant(tenantId: string) {
    const { currentTenant, tenantSwitchError, upgradeRequired, roles } = get();
    if (!tenantSwitchError && !upgradeRequired && roles.length > 0 && currentTenant && currentTenant.id === tenantId) {
      return;
    }

    if (!await ensureTenantSudo(tenantId)) throw new Error('已取消跨租户授权');
    boundExtensionRegistry.invalidateDynamicScope();

    set({
      isSwitchingTenant: true,
      tenantSwitchError: null,
      targetTenantId: tenantId,
      roles: [],
      tenantIsSuperAdmin: false,
      sudoActive: false,
      sudoExpiresAt: null,
      permissions: [],
      authStage: 'select_tenant',
    });

    try {
      const r = await runSessionTransition('switch-tenant', () =>
        apiPost<any>('/auth/switch-tenant', { tenantId, confirmed: true }),
      );
      setAccessToken(r.accessToken);
      const sid = get().sessionId || generateSessionId();

      boundExtensionRegistry.setScope(sid, r.tenant?.id || tenantId);

      set({
        sessionId: sid,
        currentTenant: r.tenant,
        member: r.member,
        roles: r.roles ?? [],
        tenantIsSuperAdmin: Boolean(r.tenantIsSuperAdmin),
        sudoActive: Boolean(r?.sudoActive),
        sudoExpiresAt: r?.sudoExpiresAt ?? null,
        permissions: r.permissions ?? [],
        dataScope: r.dataScope ?? 'self',
        fieldModes: r.fieldModes ?? {},
        menuLayout: r.menuLayout ?? EMPTY_MENU_LAYOUT,
        isPlatformOperator: !!(
          r.isPlatformOperator ??
          (Array.isArray(r.roles) && r.roles.some((role: any) => role.code === 'platform_operator'))
        ),
        isSwitchingTenant: false,
        tenantSwitchError: null,
        targetTenantId: null,
        authStage: 'authenticated',
        upgradeRequired: false,
        upgradeTargetTenantId: null,
      });
    } catch (err: any) {
      const isUpgrade =
        err?.response?.data?.subCode === 'CREDENTIAL_UPGRADE_REQUIRED' ||
        err?.subCode === 'CREDENTIAL_UPGRADE_REQUIRED' ||
        err?.code === 'CREDENTIAL_UPGRADE_REQUIRED';
      if (isUpgrade) {
        set({
          upgradeRequired: true,
          upgradeTargetTenantId: tenantId,
          isSwitchingTenant: false,
          tenantSwitchError: null,
          authStage: currentTenant ? 'authenticated' : 'select_tenant',
        });
        throw err;
      }

      const is401 = err?.response?.status === 401 || err?.status === 401;
      if (is401) {
        clearAccessToken();
        boundExtensionRegistry.setScope(null, null);
        set({
          sessionId: null,
          account: null,
          currentTenant: null,
          member: null,
          roles: [],
          tenantIsSuperAdmin: false,
          sudoActive: false,
          sudoExpiresAt: null,
          permissions: [],
          tenants: [],
          isPlatformOperator: false,
          isSwitchingTenant: false,
          tenantSwitchError: null,
          targetTenantId: null,
          authStage: 'unauthenticated',
        });
      } else {
        set({
          isSwitchingTenant: false,
          tenantSwitchError: err?.response?.data?.message || err?.message || '切换租户失败，请重试',
          authStage: 'authenticated',
        });
      }
      throw err;
    }
  },

  async retrySwitchTenant() {
    const target = get().targetTenantId;
    if (target) {
      await get().switchTenant(target);
    }
  },

  clearTenantSwitchError() {
    set({ tenantSwitchError: null });
  },

  setShowSelectTenantDialog(open: boolean) {
    set({ showSelectTenantDialog: open });
  },

  async logout() {
    get().resolveSudoTarget(false);
    // Immediately clear token, auth store, and extension scope before revoking on the server
    // so mounted shell/plugin widgets unmount synchronously and never fire 401 bursts.
    clearAccessToken();
    set({
      sessionId: null,
      account: null,
      currentTenant: null,
      member: null,
      roles: [],
      tenantIsSuperAdmin: false,
      sudoActive: false,
      sudoExpiresAt: null,
      permissions: [],
      tenants: [],
      authStage: 'unauthenticated',
      isPlatformOperator: false,
      passwordResetRequired: false,
      isSwitchingTenant: false,
      tenantSwitchError: null,
      targetTenantId: null,
      showSelectTenantDialog: false,
      ready: true,
    });
    boundExtensionRegistry.setScope(null, null);
    try {
      await runSessionTransition('logout', () => apiPost('/auth/logout'));
    } catch {
      // Ignore logout API errors; client state is already cleared
    }
  },

  async reloadContext() {
    await get().bootstrap();
  },

  async refreshPlatformSettings() {
    const tenantSlug =
      typeof window !== 'undefined'
        ? new URLSearchParams(window.location.search).get('tenant')?.trim() || ''
        : '';
    const endpoint = tenantSlug
      ? `/platform-settings?tenant=${encodeURIComponent(tenantSlug)}`
      : '/platform-settings';

    const platformSettings = await apiGet<{
      loginMethods?: { phone: boolean; email: boolean; username: boolean };
      allowRegister?: boolean;
      deploymentMode?: 'singleTenant' | 'multiTenant';
      branding?: { logo: string | null; brandTitle: string | null };
    }>(endpoint).catch(() => null);

    if (platformSettings) {
      set({
        ...(platformSettings.loginMethods ? { loginMethods: platformSettings.loginMethods } : {}),
        ...(typeof platformSettings.allowRegister === 'boolean'
          ? { allowRegister: platformSettings.allowRegister }
          : {}),
        ...(platformSettings.deploymentMode ? { deploymentMode: platformSettings.deploymentMode } : {}),
        ...(platformSettings.branding ? { platformBranding: platformSettings.branding } : {}),
      });
    }
  },

  async bootstrap() {
    await get().refreshPlatformSettings();

    const token = getAccessToken();
    if (!token) {
      boundExtensionRegistry.setScope(null, null);
      set({
        sessionId: null,
        ready: true,
        account: null,
        currentTenant: null,
        member: null,
        roles: [],
        tenantIsSuperAdmin: false,
        sudoActive: false,
        sudoExpiresAt: null,
        permissions: [],
        authStage: 'unauthenticated',
        isPlatformOperator: false,
        isSwitchingTenant: false,
        tenantSwitchError: null,
      });
      return;
    }

    try {
      const me = await apiGet<any>('/auth/me');
      const needReset = !!me.passwordResetRequired;
      const authStage: AuthStage = needReset
        ? 'need_password_reset'
        : me.tenant
          ? 'authenticated'
          : 'select_tenant';

      const sid = generateSessionId();
      if (authStage === 'authenticated' && me.tenant?.id) {
        boundExtensionRegistry.setScope(sid, me.tenant.id);
      } else {
        boundExtensionRegistry.setScope(sid, null);
      }

      set({
        sessionId: sid,
        account: me.account,
        currentTenant: me.tenant ?? null,
        member: me.member ?? null,
        roles: me.roles ?? [],
        tenantIsSuperAdmin: Boolean(me?.tenantIsSuperAdmin),
        sudoActive: Boolean(me?.sudoActive),
        sudoExpiresAt: me?.sudoExpiresAt ?? null,
        permissions: me.permissions ?? [],
        dataScope: me.dataScope ?? 'self',
        fieldModes: me.fieldModes ?? {},
        menuLayout: me.menuLayout ?? EMPTY_MENU_LAYOUT,
        tenants: me.tenants ?? [],
        passwordResetRequired: needReset,
        isPlatformOperator: !!me.isPlatformOperator,
        authStage,
        ready: true,
        isSwitchingTenant: false,
        tenantSwitchError: null,
      });
    } catch {
      clearAccessToken();
      boundExtensionRegistry.setScope(null, null);
      set({
        sessionId: null,
        ready: true,
        account: null,
        currentTenant: null,
        member: null,
        roles: [],
        tenantIsSuperAdmin: false,
        sudoActive: false,
        sudoExpiresAt: null,
        permissions: [],
        authStage: 'unauthenticated',
        isPlatformOperator: false,
        isSwitchingTenant: false,
        tenantSwitchError: null,
      });
    }
  },

  async changePassword(newPassword: string) {
    const res = await apiPost<{
      ok: boolean;
      tokenType?: 'access' | 'account' | null;
      accessToken?: string | null;
      accountToken?: string | null;
      token?: string | null;
    }>('/auth/change-password', { newPassword });

    const newToken = res?.accessToken || res?.accountToken;
    if (newToken) {
      setAccessToken(newToken);
    }
    set({
      passwordResetRequired: false,
      authStage: get().currentTenant ? 'authenticated' : 'select_tenant',
    });
  },
}));
