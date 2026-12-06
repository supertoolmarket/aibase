import { Controller, Get, Inject, Optional, UseGuards } from '@nestjs/common';
import { and, eq, isNull } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { ComplianceTier } from '@stm/admin-common';
import { KERNEL_DRIZZLE } from '../database/kernel-tokens.js';
import * as schema from '../database/schema.js';
import { ComplianceService } from './compliance.service.js';
import { JwtAuthGuard } from './jwt-auth.guard.js';
import { CurrentUser } from './current-user.decorator.js';
import type { RequestContext } from './types.js';

/**
 * 合规层级查询端点。
 */
@UseGuards(JwtAuthGuard)
@Controller('compliance')
export class ComplianceController {
  constructor(
    private readonly compliance: ComplianceService,
    @Optional() @Inject(KERNEL_DRIZZLE) private readonly db?: NodePgDatabase<typeof schema>,
  ) {}

  @Get('status')
  async status(@CurrentUser() user: RequestContext) {
    const cfg = this.compliance.getConfig(user?.tenantId ?? undefined);

    // 统计平台运营（超管）数量
    let operatorCount = 0;
    if (this.db) {
      try {
        const rows = await this.db
          .select({ id: schema.accounts.id })
          .from(schema.accounts)
          .where(
            and(
              eq(schema.accounts.isPlatformOperator, true),
              eq(schema.accounts.status, 'active'),
              isNull(schema.accounts.deletedAt),
            ),
          );
        operatorCount = rows.length;
      } catch {
        // ignore
      }
    }

    const isSoc2OrStrict = cfg.tier !== ComplianceTier.BASIC || cfg.superAdmin.elevationRequired;
    const singleOperatorWarning = isSoc2OrStrict && operatorCount <= 1;

    return {
      tier: cfg.tier,
      config: cfg,
      operatorCount,
      singleOperatorWarning,
    };
  }
}
