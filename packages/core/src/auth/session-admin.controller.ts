import { Body, Controller, Delete, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { BusinessException } from '@stm/admin-common';
import { SessionAdminService } from './session-admin.service.js';
import { ListSessionsDto, RevokeSessionDto } from './dto/session.dto.js';
import { JwtAuthGuard } from './jwt-auth.guard.js';
import { PermissionGuard } from './permission.guard.js';
import { RequirePermissions } from './require-permissions.decorator.js';
import { CurrentUser } from './current-user.decorator.js';
import type { RequestContext } from './types.js';

/**
 * 会话管理（查看 / 强制踢出 / 我的设备）。
 * 查看：op:session:view | sys:tenant:manage；踢出：op:session:kick | sys:tenant:manage；我的设备：登录即可。
 */
@UseGuards(JwtAuthGuard, PermissionGuard)
@Controller('sessions')
export class SessionAdminController {
  constructor(private readonly svc: SessionAdminService) {}

  @RequirePermissions(['op:session:view', 'sys:tenant:manage'], { mode: 'any' })
  @Get()
  list(@CurrentUser() u: RequestContext, @Query() q: ListSessionsDto) {
    return this.svc.list(u, q);
  }

  @Get('mine')
  mine(@CurrentUser() u: RequestContext) {
    if (u.passwordResetRequired) {
      throw new BusinessException('FORBIDDEN', '首次登录必须修改初始密码后才能查看设备会话', 403);
    }
    return this.svc.listMine(u);
  }

  @Post('mine/:id/revoke')
  revokeMine(
    @CurrentUser() u: RequestContext,
    @Param('id') id: string,
    @Body() dto: RevokeSessionDto,
  ) {
    if (u.passwordResetRequired) {
      throw new BusinessException('FORBIDDEN', '首次登录必须修改初始密码后才能吊销设备会话', 403);
    }
    return this.svc.revokeMine(u, id, dto?.reason);
  }

  @RequirePermissions(['op:session:kick', 'sys:tenant:manage'], { mode: 'any' })
  @Post(':id/revoke')
  revoke(
    @CurrentUser() u: RequestContext,
    @Param('id') id: string,
    @Body() dto: RevokeSessionDto,
  ) {
    return this.svc.kick(u, id, dto.reason);
  }

  @RequirePermissions(['op:session:kick', 'sys:tenant:manage'], { mode: 'any' })
  @Delete(':id')
  remove(@CurrentUser() u: RequestContext, @Param('id') id: string) {
    return this.svc.kick(u, id);
  }
}
