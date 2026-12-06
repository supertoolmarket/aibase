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
} from '@stm/admin-core';
import { AuditService } from './audit.service.js';

@Controller('audit')
@UseGuards(JwtAuthGuard, PermissionGuard)
export class AuditController {
  constructor(private readonly auditService: AuditService) {}

  /**
   * 分页查询审计日志
   */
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

  /**
   * 获取工作台合规审计概览（今日事件总数、今日异常数、最近 5 条动态）
   */
  @Get('summary')
  @RequirePermissions('audit:log:view')
  async getSummary(@CurrentUser() user: any) {
    return this.auditService.getSummary(user?.tenantId || '');
  }

  /**
   * 查看指定审计日志详情
   */
  @Get('logs/:id')
  @RequirePermissions('audit:log:view')
  async getLogDetail(@CurrentUser() user: any, @Param('id') id: string) {
    return this.auditService.getById(user?.tenantId || '', id);
  }

  /**
   * 导出审计日志 CSV 报表（同时兼容 Query 与 POST Body 筛选参数）
   */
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

  /**
   * 全生命周期防篡改哈希链在线自检
   */
  @Post('chain/verify')
  @RequirePermissions('audit:log:view')
  async verifyChain(@CurrentUser() user: any) {
    return this.auditService.verifyChain(user?.tenantId || '');
  }

  /**
   * 获取当前租户生效的保留规则
   */
  @Get('retention/rules')
  @RequirePermissions('audit:retention:manage')
  async getRetentionRules(@CurrentUser() user: any) {
    return this.auditService.getRetentionRule(user?.tenantId || '');
  }

  /**
   * 更新当前租户私有保留规则
   */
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
