import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Put,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import {
  CurrentUser,
  JwtAuthGuard,
  PermissionGuard,
  RequirePermissions,
} from '@supertoolmarket/admin-core';
import { AuditService } from './audit.service.js';

@Controller('audit')
@UseGuards(JwtAuthGuard, PermissionGuard)
export class AuditController {
  constructor(private readonly auditService: AuditService) {}

  @Get('logs')
  @RequirePermissions('audit:log:view')
  async listLogs(
    @CurrentUser() user: any,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('auditType') auditType?: string,
    @Query('result') result?: string,
    @Query('actorKeyword') actorKeyword?: string,
    @Query('action') action?: string,
    @Query('targetTable') targetTable?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.auditService.list({
      tenantId: user?.tenantId || '',
      page: page ? Number(page) : 1,
      pageSize: pageSize ? Number(pageSize) : 20,
      auditType,
      result,
      actorKeyword,
      action,
      targetTable,
      from,
      to,
    });
  }

  @Get('summary')
  @RequirePermissions('audit:log:view')
  async getSummary(@CurrentUser() user: any) {
    return this.auditService.getSummary(user?.tenantId || '');
  }

  @Get('logs/:id')
  @RequirePermissions('audit:log:view')
  async getLogDetail(@CurrentUser() user: any, @Param('id') id: string) {
    return this.auditService.getById(user?.tenantId || '', id);
  }

  @Post('logs/export')
  @RequirePermissions('audit:log:export')
  async exportLogs(
    @CurrentUser() user: any,
    @Res() res: Response,
    @Query() query: any,
    @Body() body: any,
  ) {
    const from = query?.from || body?.from;
    const to = query?.to || body?.to;
    const auditType = query?.auditType || body?.auditType;
    const result = query?.result || body?.result;
    const actorKeyword = query?.actorKeyword || body?.actorKeyword;
    const action = query?.action || body?.action;

    const csv = await this.auditService.exportCsv({
      tenantId: user?.tenantId || '',
      from,
      to,
      auditType,
      result,
      actorKeyword,
      action,
    });

    const filename = `audit-logs-${new Date().toISOString().slice(0, 10)}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return res.status(200).send(csv);
  }

  @Post('chain/verify')
  @RequirePermissions('audit:log:view')
  async verifyChain(@CurrentUser() user: any) {
    return this.auditService.verifyChain(user?.tenantId || '');
  }

  @Get('retention/rules')
  @RequirePermissions('audit:retention:manage')
  async getRetentionRules(@CurrentUser() user: any) {
    return this.auditService.getRetentionRule(user?.tenantId || '');
  }

  @Put('retention/rules')
  @RequirePermissions('audit:retention:manage')
  async updateRetentionRules(
    @CurrentUser() user: any,
    @Body('retentionDays') retentionDays: number,
    @Body('archiveAction') archiveAction?: 'delete' | 'archive',
  ) {
    return this.auditService.updateRetentionRule(
      user?.tenantId || '',
      retentionDays,
      archiveAction || 'delete',
    );
  }
}
