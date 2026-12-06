import { Inject, Injectable, Optional } from '@nestjs/common';
import { asc, eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { BusinessException } from '@stm/admin-common';
import { KERNEL_DRIZZLE } from '../database/kernel-tokens.js';
import * as schema from '../database/schema.js';
import { tenantMenuLayouts } from '../database/schema.js';
import { generateId, ID_PREFIXES } from '../common/utils/id.js';
import type { SaveTenantMenuLayoutDto } from './dto/menu-layout.dto.js';

export const PROTECTED_MENU_CODES = ['system', 'system_menu_layout'] as const;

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

/**
 * 租户菜单布局服务：
 * 仅存储租户对动态插件菜单树的覆盖快照（排序/分组/父级/显隐），
 * 保存采用单事务整租户 DELETE + INSERT，并强制保护 system / system_menu_layout 不可禁用。
 */
@Injectable()
export class MenuLayoutService {
  constructor(
    @Inject(KERNEL_DRIZZLE) private readonly db: NodePgDatabase<typeof schema>,
  ) {}

  async getLayoutForTenant(tenantId: string): Promise<TenantMenuLayoutSnapshot> {
    if (!tenantId) {
      return { overrides: [], disabledCodes: [] };
    }
    const rows = await this.db
      .select({
        menuCode: tenantMenuLayouts.menuCode,
        parentCode: tenantMenuLayouts.parentCode,
        groupCode: tenantMenuLayouts.groupCode,
        sortOrder: tenantMenuLayouts.sortOrder,
        disabled: tenantMenuLayouts.disabled,
      })
      .from(tenantMenuLayouts)
      .where(eq(tenantMenuLayouts.tenantId, tenantId))
      .orderBy(asc(tenantMenuLayouts.sortOrder), asc(tenantMenuLayouts.menuCode));

    const overrides: TenantMenuLayoutItem[] = rows.map((r) => ({
      menuCode: r.menuCode,
      parentCode: r.parentCode ?? null,
      groupCode: r.groupCode ?? null,
      sortOrder: r.sortOrder,
      disabled: Boolean(r.disabled),
    }));

    const disabledCodes = overrides.filter((o) => o.disabled).map((o) => o.menuCode);
    return { overrides, disabledCodes };
  }

  async saveLayout(
    tenantId: string,
    dto: SaveTenantMenuLayoutDto,
    actorMemberId?: string | null,
  ): Promise<TenantMenuLayoutSnapshot> {
    if (!tenantId) {
      throw new BusinessException('BAD_REQUEST', '缺少租户上下文', 400);
    }

    const items = Array.isArray(dto?.items) ? dto.items : [];
    const seen = new Set<string>();
    const normalized: TenantMenuLayoutItem[] = [];

    for (const item of items) {
      const menuCode = item.menuCode?.trim();
      if (!menuCode || seen.has(menuCode)) continue;
      seen.add(menuCode);

      if (
        item.disabled &&
        (PROTECTED_MENU_CODES as readonly string[]).includes(menuCode)
      ) {
        throw new BusinessException(
          'BAD_REQUEST',
          `受保护系统菜单 [${menuCode}] 禁止隐藏停用`,
          400,
        );
      }

      normalized.push({
        menuCode,
        parentCode: item.parentCode?.trim() || null,
        groupCode: item.groupCode?.trim() || null,
        sortOrder: Number.isFinite(item.sortOrder) ? Math.trunc(item.sortOrder) : 0,
        disabled: Boolean(item.disabled),
      });
    }

    await this.db.transaction(async (tx) => {
      await tx.delete(tenantMenuLayouts).where(eq(tenantMenuLayouts.tenantId, tenantId));
      if (normalized.length > 0) {
        await tx.insert(tenantMenuLayouts).values(
          normalized.map((item) => ({
            id: generateId(ID_PREFIXES.tenantMenuLayout),
            tenantId,
            menuCode: item.menuCode,
            parentCode: item.parentCode,
            groupCode: item.groupCode,
            sortOrder: item.sortOrder,
            disabled: item.disabled,
            creator: actorMemberId ?? null,
            updater: actorMemberId ?? null,
          })),
        );
      }
    });

    return this.getLayoutForTenant(tenantId);
  }

  async resetLayout(tenantId: string): Promise<{ reset: boolean } & TenantMenuLayoutSnapshot> {
    if (!tenantId) {
      throw new BusinessException('BAD_REQUEST', '缺少租户上下文', 400);
    }
    await this.db.delete(tenantMenuLayouts).where(eq(tenantMenuLayouts.tenantId, tenantId));
    return { reset: true, overrides: [], disabledCodes: [] };
  }
}
