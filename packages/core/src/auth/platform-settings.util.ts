import { eq, or } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import * as schema from '../database/schema.js';
import type { DeploymentMode } from './deployment.config.js';

const { tenants } = schema;

export const SYSTEM_TENANT_SLUG = 'platform';

export interface LoginMethods {
  phone: boolean;
  email: boolean;
  username: boolean;
}

export const defaultLoginMethods: LoginMethods = { phone: true, email: true, username: true };
export const defaultAllowRegister = false;

export interface AdvancedSecuritySettings {
  sudoApprovalRequired: boolean;
}

export const defaultAdvancedSecurity: AdvancedSecuritySettings = {
  sudoApprovalRequired: false,
};

export interface StorageSecuritySettings {
  downloadRateLimit: number;
}

export const defaultStorageSecurity: StorageSecuritySettings = {
  downloadRateLimit: 30,
};

export interface PlatformSettings {
  loginMethods: LoginMethods;
  allowRegister: boolean;
  deploymentMode: DeploymentMode;
  setupCompleted: boolean;
  advancedSecurity: AdvancedSecuritySettings;
  storageSecurity: StorageSecuritySettings;
}

interface RawPlatformSettings {
  loginMethods?: Partial<LoginMethods>;
  allowRegister?: boolean;
  deploymentMode?: DeploymentMode;
  setupCompleted?: boolean;
  advancedSecurity?: Partial<AdvancedSecuritySettings>;
  storageSecurity?: Partial<StorageSecuritySettings>;
}

export type PlatformSettingsDb = Pick<NodePgDatabase<typeof schema>, 'select' | 'update'>;

export async function findSystemTenant(db: PlatformSettingsDb) {
  const rows = await db
    .select()
    .from(tenants)
    .where(or(eq(tenants.slug, SYSTEM_TENANT_SLUG), eq(tenants.isSystem, true)))
    .limit(5);
  return rows.find((r) => r.slug === SYSTEM_TENANT_SLUG) ?? rows[0] ?? null;
}

async function readRaw(db: PlatformSettingsDb): Promise<RawPlatformSettings | null> {
  try {
    const t = await findSystemTenant(db);
    return ((t?.settings as RawPlatformSettings | undefined) ?? {}) as RawPlatformSettings;
  } catch {
    return null;
  }
}

export async function readPlatformSettings(db: PlatformSettingsDb): Promise<PlatformSettings> {
  const raw = await readRaw(db);
  if (!raw) {
    return {
      loginMethods: { ...defaultLoginMethods },
      allowRegister: defaultAllowRegister,
      deploymentMode: 'multiTenant',
      setupCompleted: false,
      advancedSecurity: { ...defaultAdvancedSecurity },
      storageSecurity: { ...defaultStorageSecurity },
    };
  }
  return {
    loginMethods: { ...defaultLoginMethods, ...raw.loginMethods },
    allowRegister: raw.allowRegister === true,
    deploymentMode: raw.deploymentMode === 'singleTenant' ? 'singleTenant' : 'multiTenant',
    setupCompleted: raw.setupCompleted === true,
    advancedSecurity: { ...defaultAdvancedSecurity, ...raw.advancedSecurity },
    storageSecurity: {
      ...defaultStorageSecurity,
      ...raw.storageSecurity,
      downloadRateLimit:
        raw.storageSecurity?.downloadRateLimit !== undefined
          ? Number(raw.storageSecurity.downloadRateLimit)
          : defaultStorageSecurity.downloadRateLimit,
    },
  };
}

export async function readStorageSecurity(db: PlatformSettingsDb): Promise<StorageSecuritySettings> {
  const raw = await readRaw(db);
  if (!raw || !raw.storageSecurity) return { ...defaultStorageSecurity };
  return {
    ...defaultStorageSecurity,
    ...raw.storageSecurity,
    downloadRateLimit:
      raw.storageSecurity.downloadRateLimit !== undefined
        ? Number(raw.storageSecurity.downloadRateLimit)
        : defaultStorageSecurity.downloadRateLimit,
  };
}

export async function readLoginMethods(db: PlatformSettingsDb): Promise<LoginMethods> {
  const raw = await readRaw(db);
  return { ...defaultLoginMethods, ...(raw?.loginMethods ?? {}) };
}

export async function readAllowRegister(db: PlatformSettingsDb): Promise<boolean> {
  const raw = await readRaw(db);
  return raw?.allowRegister === true;
}

export async function patchPlatformSettings(
  db: PlatformSettingsDb,
  patch: Partial<PlatformSettings>,
): Promise<void> {
  const sys = await findSystemTenant(db);
  if (!sys) return;
  const current = (sys.settings ?? {}) as Record<string, unknown>;
  await db
    .update(tenants)
    .set({ settings: { ...current, ...patch }, updatedAt: new Date().toISOString() })
    .where(eq(tenants.id, sys.id));
}

export const ADVANCED_SECURITY_MIN_OPERATORS = 2;

export type AdvancedSecurityGate = 'sudo-need-admins';

export type AdvancedSecurityResolution =
  | { ok: true; value: AdvancedSecuritySettings }
  | { ok: false; gate: AdvancedSecurityGate; operatorCount: number };

export function resolveAdvancedSecurity(
  patch: { sudoApprovalRequired?: boolean },
  current: AdvancedSecuritySettings,
  operatorCount: number,
): AdvancedSecurityResolution {
  const value: AdvancedSecuritySettings = {
    sudoApprovalRequired: patch.sudoApprovalRequired ?? current.sudoApprovalRequired,
  };
  if (value.sudoApprovalRequired && operatorCount < ADVANCED_SECURITY_MIN_OPERATORS) {
    return { ok: false, gate: 'sudo-need-admins', operatorCount };
  }
  return { ok: true, value };
}
