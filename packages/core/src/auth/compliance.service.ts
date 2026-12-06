import { Inject, Injectable, Logger, Optional, type OnModuleInit } from '@nestjs/common';
import { eq, isNull } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import {
  ComplianceTier,
  COMPLIANCE_PRESETS,
  type ComplianceConfig,
  type ComplianceOverrides,
} from '@stm/admin-common';
import { KERNEL_DRIZZLE } from '../database/kernel-tokens.js';
import * as schema from '../database/schema.js';
import { complianceConfigs } from '../database/schema.js';
import { generateId, ID_PREFIXES } from '../common/utils/id.js';
import { readStorageSecurity } from './platform-settings.util.js';

/** 解析部署级默认层级：env COMPLIANCE_TIER，非法值回退 basic */
export function parseTierFromEnv(raw?: string): ComplianceTier {
  const v = (raw ?? '').toLowerCase();
  if (v === ComplianceTier.STANDARD) return ComplianceTier.STANDARD;
  if (v === ComplianceTier.STRICT) return ComplianceTier.STRICT;
  return ComplianceTier.BASIC;
}

/** 合并预置 + 覆盖，返回不可变的最终配置（纯函数，便于单测） */
export function resolveComplianceConfig(
  tier: ComplianceTier,
  overrides?: ComplianceOverrides,
): ComplianceConfig {
  const preset = COMPLIANCE_PRESETS[tier];
  if (!overrides) return preset;
  return {
    tier: preset.tier,
    superAdmin: { ...preset.superAdmin, ...overrides.superAdmin },
    crossTenant: { ...preset.crossTenant, ...overrides.crossTenant },
    audit: { ...preset.audit, ...overrides.audit },
    data: { ...preset.data, ...overrides.data },
    session: { ...preset.session, ...overrides.session },
  };
}

/** 存储的原始条目（层级 + 独立开关差异） */
export interface ComplianceEntry {
  tier: ComplianceTier;
  overrides?: ComplianceOverrides;
}

/**
 * 纯函数：按「是否允许租户独立」选取生效条目（便于单测）。
 * - selfService=false（平台锁定）：一律平台默认，租户自有配置失效（不删），标记 inherited+locked
 * - selfService=true 且租户有配置：用租户配置（inherited=false）
 * - selfService=true 且租户无配置：继承平台默认（inherited=true）
 */
export function pickEffectiveEntry(opts: {
  selfService: boolean;
  tenantEntry?: ComplianceEntry;
  platformEntry: ComplianceEntry;
}): { entry: ComplianceEntry; inherited: boolean; locked: boolean } {
  if (!opts.selfService) {
    return { entry: opts.platformEntry, inherited: true, locked: true };
  }
  if (opts.tenantEntry) {
    return { entry: opts.tenantEntry, inherited: false, locked: false };
  }
  return { entry: opts.platformEntry, inherited: true, locked: false };
}

/** 平台默认在缓存中的键（tenant_id 为 NULL） */
const PLATFORM_KEY = '__platform__';

/**
 * 合规服务：解析当前生效的合规配置（支持各租户不同层级 + 独立开关）。
 *
 * 分层解析：租户级配置 > 平台默认 > 部署级 env（COMPLIANCE_TIER）。
 * getConfig 保持同步（供 Guard/拦截器零成本调用）：配置在启动时载入内存缓存，
 * 写入后即时刷新缓存。
 */
@Injectable()
export class ComplianceService implements OnModuleInit {
  private readonly logger = new Logger(ComplianceService.name);
  private readonly defaultTier: ComplianceTier;
  /** 是否允许各租户独立设置安全等级（false=全部锁定跟随平台默认；由平台默认行 tenant_self_service 决定） */
  private selfService = true;
  /** 内存缓存：tenantId → 条目；平台默认用 PLATFORM_KEY */
  private readonly cache = new Map<string, ComplianceEntry>();

  constructor(
    @Optional() @Inject(KERNEL_DRIZZLE) private readonly db?: NodePgDatabase<typeof schema>,
  ) {
    this.defaultTier = parseTierFromEnv(process.env.COMPLIANCE_TIER);
  }

  async onModuleInit(): Promise<void> {
    await this.reload();
  }

  /** 从 DB 全量载入缓存（幂等，可在写入后调用刷新） */
  async reload(): Promise<void> {
    if (!this.db) return;
    try {
      const rows = await this.db.select().from(complianceConfigs);
      this.cache.clear();
      this.selfService = true;
      for (const r of rows) {
        const key = r.tenantId ?? PLATFORM_KEY;
        if (key === PLATFORM_KEY) this.selfService = r.tenantSelfService !== false;
        this.cache.set(key, {
          tier: parseTierFromEnv(r.tier),
          overrides: r.overrides ?? undefined,
        });
      }
    } catch (err) {
      this.logger.warn(`合规配置载入失败，回退部署级默认：${String(err)}`);
    }
  }

  /** 是否允许各租户独立设置安全等级（false=各租户锁定跟随平台默认） */
  tenantSelfService(): boolean {
    return this.selfService;
  }

  /** 平台默认条目（tenant_id 空），无则 env 默认 */
  private platformEntry(): ComplianceEntry {
    return this.cache.get(PLATFORM_KEY) ?? { tier: this.defaultTier };
  }

  /** 解析某租户生效的条目：租户锁定跟随平台 → 一律平台默认；否则 租户 > 平台默认 > env 默认 */
  private resolveEntry(tenantId?: string | null): ComplianceEntry {
    const tenantEntry =
      tenantId && this.cache.has(tenantId) ? this.cache.get(tenantId)! : undefined;
    return pickEffectiveEntry({
      selfService: this.selfService,
      tenantEntry,
      platformEntry: this.platformEntry(),
    }).entry;
  }

  /** 平台默认层级（无租户上下文的运维任务用）；传 tenantId 时取该租户生效层级 */
  getTier(tenantId?: string): ComplianceTier {
    return this.resolveEntry(tenantId).tier;
  }

  /** 获取生效配置（支持租户级差异 + 独立开关） */
  getConfig(tenantId?: string): ComplianceConfig {
    const entry = this.resolveEntry(tenantId);
    return resolveComplianceConfig(entry.tier, entry.overrides);
  }

  /** 平台默认原始条目（供编辑回显；无记录则用 env 默认） */
  getPlatformEntry(): ComplianceEntry {
    return this.platformEntry();
  }

  /** 租户原始条目：锁定跟随平台时一律返回平台默认并标记 inherited/locked；否则租户无记录则继承平台 */
  getTenantEntry(tenantId: string): ComplianceEntry & { inherited: boolean; locked?: boolean } {
    const tenantEntry = this.cache.has(tenantId) ? this.cache.get(tenantId)! : undefined;
    const r = pickEffectiveEntry({
      selfService: this.selfService,
      tenantEntry,
      platformEntry: this.platformEntry(),
    });
    return { ...r.entry, inherited: r.inherited, locked: r.locked };
  }

  /** 超管是否需要提权后才能执行特权操作（平台专属治理项，不随租户覆盖） */
  requiresElevation(_tenantId?: string): boolean {
    return this.getConfig().superAdmin.elevationRequired;
  }

  /** 是否允许永久超管角色（Strict 下为 false） */
  permanentSuperAdminAllowed(_tenantId?: string): boolean {
    return this.getConfig(_tenantId).superAdmin.permanentRoleAllowed;
  }

  /** 是否启用审计日志（关闭后跳过写入） */
  auditEnabled(tenantId?: string): boolean {
    return this.getConfig(tenantId).audit.enabled;
  }

  // ===================== 写入（平台运营配置） =====================

  /** 写平台默认层级 + 开关（tenant_id = NULL 行）；tenantSelfService 覆盖可保留/更改租户独立开关 */
  async setPlatformConfig(
    tier: ComplianceTier,
    overrides?: ComplianceOverrides,
    tenantSelfService?: boolean,
  ): Promise<void> {
    if (!this.db) throw new Error('数据库未就绪');
    const [existing] = await this.db
      .select({ id: complianceConfigs.id })
      .from(complianceConfigs)
      .where(isNull(complianceConfigs.tenantId))
      .limit(1);
    const now = new Date().toISOString();
    const selfService = tenantSelfService ?? this.selfService;
    if (existing) {
      await this.db
        .update(complianceConfigs)
        .set({ tier, overrides: overrides ?? null, tenantSelfService: selfService, updatedAt: now })
        .where(eq(complianceConfigs.id, existing.id));
    } else {
      await this.db.insert(complianceConfigs).values({
        id: generateId(ID_PREFIXES.complianceConfig),
        tenantId: null,
        tier,
        overrides: overrides ?? null,
        tenantSelfService: selfService,
      });
    }
    this.cache.set(PLATFORM_KEY, { tier, overrides });
    this.selfService = selfService;
  }

  /** 写某租户层级 + 开关 */
  async setTenantConfig(
    tenantId: string,
    tier: ComplianceTier,
    overrides?: ComplianceOverrides,
  ): Promise<void> {
    if (!this.db) throw new Error('数据库未就绪');
    const [existing] = await this.db
      .select({ id: complianceConfigs.id })
      .from(complianceConfigs)
      .where(eq(complianceConfigs.tenantId, tenantId))
      .limit(1);
    const now = new Date().toISOString();
    if (existing) {
      await this.db
        .update(complianceConfigs)
        .set({ tier, overrides: overrides ?? null, updatedAt: now })
        .where(eq(complianceConfigs.id, existing.id));
    } else {
      await this.db.insert(complianceConfigs).values({
        id: generateId(ID_PREFIXES.complianceConfig),
        tenantId,
        tier,
        overrides: overrides ?? null,
      });
    }
    this.cache.set(tenantId, { tier, overrides });
  }

  /** 新租户按平台默认快照初始化合规配置（幂等，仅在无记录时写入） */
  async snapshotDefaultForTenant(tenantId: string): Promise<void> {
    if (!this.db) return;
    if (this.cache.has(tenantId)) return;
    const def = this.getPlatformEntry();
    await this.setTenantConfig(tenantId, def.tier, def.overrides);
  }

  /** 读取平台存储防泄密下载频次上限（次/分钟，0 表示不限），供 storage 插件消费 */
  async getStorageDownloadRateLimit(): Promise<number> {
    if (!this.db) return 30;
    const sec = await readStorageSecurity(this.db);
    return sec.downloadRateLimit;
  }
}
