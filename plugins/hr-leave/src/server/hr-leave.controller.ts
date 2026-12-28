import {
  Controller,
  Get,
  Inject,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  CurrentUser,
  JwtAuthGuard,
  PermissionGuard,
  RequirePermissions,
  getCurrentSecurityContext,
  type RequestContext,
} from '@supertoolmarket/admin-core';
import { HR_LEAVE_PERMISSIONS } from '../permissions.js';
import { HrLeaveService } from './hr-leave.service.js';

function canViewAllLeaves(user?: RequestContext): boolean {
  const sec = getCurrentSecurityContext();
  const perms = new Set<string>(Array.isArray(user?.permissions) ? user.permissions : []);
  if (perms.has('*') || perms.has(HR_LEAVE_PERMISSIONS.LEDGER_VIEW_ALL)) {
    return true;
  }
  const roles = (user as any)?.roles;
  if (Array.isArray(roles) && roles.some((r: any) => Boolean(r?.isSuperAdmin))) {
    return true;
  }
  return Boolean(sec?.isPlatformOperator);
}

@Controller('hr-leave')
@UseGuards(JwtAuthGuard, PermissionGuard)
export class HrLeaveController {
  constructor(
    @Inject(HrLeaveService)
    private readonly leaveService: HrLeaveService,
  ) {}

  @Get('records')
  @RequirePermissions(HR_LEAVE_PERMISSIONS.LEDGER_VIEW)
  async listRecords(
    @CurrentUser() user: RequestContext,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('keyword') keyword?: string,
    @Query('leaveType') leaveType?: string,
    @Query('status') status?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('mineOnly') mineOnly?: string,
  ) {
    return this.leaveService.listRecords({
      tenantId: user.tenantId || '',
      actorMemberId: (user as any).membershipId || user.accountId,
      canViewAll: canViewAllLeaves(user),
      page: page ? Number(page) : 1,
      pageSize: pageSize ? Number(pageSize) : 20,
      keyword,
      leaveType,
      status,
      startDate,
      endDate,
      mineOnly: mineOnly === 'true' || mineOnly === '1',
    });
  }

  @Get('records/:id/document')
  @RequirePermissions(HR_LEAVE_PERMISSIONS.LEDGER_VIEW)
  async getRecordDocument(
    @CurrentUser() user: RequestContext,
    @Param('id') id: string,
  ) {
    return this.leaveService.getRecordDocument({
      tenantId: user.tenantId || '',
      recordId: id,
      actorMemberId: (user as any).membershipId || user.accountId,
      canViewAll: canViewAllLeaves(user),
    });
  }

  @Post('sync')
  @RequirePermissions(HR_LEAVE_PERMISSIONS.LEDGER_VIEW)
  async syncRecords(@CurrentUser() user: RequestContext) {
    return this.leaveService.syncTenantLeaveInstances(user.tenantId || '');
  }
}
