import { Inject, Injectable, Logger, Optional, type OnModuleInit } from '@nestjs/common';
import { eq, isNull } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import {
  ComplianceTier,
  COMPLIANCE_PRESETS,
  type ComplianceConfig,
  type ComplianceOverrides,
} from '@supertoolmarket/admin-common';
import { KERNEL_DRIZZLE } from '../database/kernel-tokens.js';
import * as schema from '../database/schema.js';
import { complianceConfigs } from '../database/schema.js';
import { generateId, ID_PREFIXES } from '../common/utils/id.js';
import { readStorageSecurity } from './platform-settings.util.js';

export function parseTierFromEnv(raw?: string): ComplianceTier {
  const v = (raw ?? '').toLowerCase();
  if (v === ComplianceTier.STANDARD) return ComplianceTier.STANDARD;
  if (v === ComplianceTier.STRICT) return ComplianceTier.STRICT;
  return ComplianceTier.BASIC;
}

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

export interface ComplianceEntry {
  tier: ComplianceTier;
  overrides?: ComplianceOverrides;
}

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

const PLATFORM_KEY = '__platform__';

@Injectable()
export class ComplianceService implements OnModuleInit {
  private readonly logger = new Logger(ComplianceService.name);
  private readonly defaultTier: ComplianceTier;
  private selfService = true;
  private readonly cache = new Map<string, ComplianceEntry>();

  constructor(
    @Optional() @Inject(KERNEL_DRIZZLE) private readonly db?: NodePgDatabase<typeof schema>,
  ) {
    this.defaultTier = parseTierFromEnv(process.env.COMPLIANCE_TIER);
  }

  async onModuleInit(): Promise<void> {
    await this.reload();
  }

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

  tenantSelfService(): boolean {
    return this.selfService;
  }

  private platformEntry(): ComplianceEntry {
    return this.cache.get(PLATFORM_KEY) ?? { tier: this.defaultTier };
  }

  private resolveEntry(tenantId?: string | null): ComplianceEntry {
    const tenantEntry =
      tenantId && this.cache.has(tenantId) ? this.cache.get(tenantId)! : undefined;
    return pickEffectiveEntry({
      selfService: this.selfService,
      tenantEntry,
      platformEntry: this.platformEntry(),
    }).entry;
  }

  getTier(tenantId?: string): ComplianceTier {
    return this.resolveEntry(tenantId).tier;
  }

  getConfig(tenantId?: string): ComplianceConfig {
    const entry = this.resolveEntry(tenantId);
    return resolveComplianceConfig(entry.tier, entry.overrides);
  }

  getPlatformEntry(): ComplianceEntry {
    return this.platformEntry();
  }

  getTenantEntry(tenantId: string): ComplianceEntry & { inherited: boolean; locked?: boolean } {
    const tenantEntry = this.cache.has(tenantId) ? this.cache.get(tenantId)! : undefined;
    const r = pickEffectiveEntry({
      selfService: this.selfService,
      tenantEntry,
      platformEntry: this.platformEntry(),
    });
    return { ...r.entry, inherited: r.inherited, locked: r.locked };
  }

  requiresElevation(_tenantId?: string): boolean {
    return this.getConfig().superAdmin.elevationRequired;
  }

  permanentSuperAdminAllowed(_tenantId?: string): boolean {
    return this.getConfig(_tenantId).superAdmin.permanentRoleAllowed;
  }

  auditEnabled(tenantId?: string): boolean {
    return this.getConfig(tenantId).audit.enabled;
  }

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

  async snapshotDefaultForTenant(tenantId: string): Promise<void> {
    if (!this.db) return;
    if (this.cache.has(tenantId)) return;
    const def = this.getPlatformEntry();
    await this.setTenantConfig(tenantId, def.tier, def.overrides);
  }

  async getStorageDownloadRateLimit(): Promise<number> {
    if (!this.db) return 30;
    const sec = await readStorageSecurity(this.db);
    return sec.downloadRateLimit;
  }
}
