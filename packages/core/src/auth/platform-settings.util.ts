/**
 * 平台级动态配置读写 —— 统一存放在系统租户（isSystem=true 或 slug=platform）的 settings JSON。
 *
 * 字段：
 *   - loginMethods     登录方式开关（phone/email/username）
 *   - deploymentMode   部署模式（singleTenant / multiTenant）
 *   - setupCompleted   是否已完成首次安装向导
 *   - advancedSecurity 高级权限（sudo 提权需审批）
 *   - storageSecurity  存储防泄密配置
 */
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
  /** sudo 提权需其他平台运营审批（开启时要求 ≥2 名平台运营） */
  sudoApprovalRequired: boolean;
}

export const defaultAdvancedSecurity: AdvancedSecuritySettings = {
  sudoApprovalRequired: false,
};

/** 平台存储与防泄密安全设置 */
export interface StorageSecuritySettings {
  /** 单用户下载频次上限（次/分钟），默认 30，0 表示不限 */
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

/** 读取系统租户 settings 原始对象（表尚未初始化时返回 null） */
async function readRaw(db: PlatformSettingsDb): Promise<RawPlatformSettings | null> {
  try {
    const t = await findSystemTenant(db);
    return ((t?.settings as RawPlatformSettings | undefined) ?? {}) as RawPlatformSettings;
  } catch {
    return null;
  }
}

/** 读取完整平台配置（带默认值兜底；空库时 setupCompleted=false） */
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

/** 仅读取存储安全配置 */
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

/** 仅读取登录方式 */
export async function readLoginMethods(db: PlatformSettingsDb): Promise<LoginMethods> {
  const raw = await readRaw(db);
  return { ...defaultLoginMethods, ...(raw?.loginMethods ?? {}) };
}

/** 读取是否开放自助注册（默认关闭，仅显式设为 true 时开放） */
export async function readAllowRegister(db: PlatformSettingsDb): Promise<boolean> {
  const raw = await readRaw(db);
  return raw?.allowRegister === true;
}

/**
 * 合并式写入系统租户 settings（只覆盖传入字段，保留其他键）。
 */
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

/** 开启 sudo 提权审批所需的最低平台运营数 */
export const ADVANCED_SECURITY_MIN_OPERATORS = 2;

export type AdvancedSecurityGate = 'sudo-need-admins';

export type AdvancedSecurityResolution =
  | { ok: true; value: AdvancedSecuritySettings }
  | { ok: false; gate: AdvancedSecurityGate; operatorCount: number };

/**
 * 平台高级权限门控纯逻辑（便于单测）
 */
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
