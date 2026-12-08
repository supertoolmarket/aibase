import { Body, Controller, Delete, Get, Put, UseGuards } from '@nestjs/common';
import { BusinessException } from '@supertoolmarket/admin-common';
import { JwtAuthGuard } from './jwt-auth.guard.js';
import { RequirePermissions } from './require-permissions.decorator.js';
import { CurrentUser } from './current-user.decorator.js';
import type { RequestContext } from './types.js';
import { MenuLayoutService } from './menu-layout.service.js';
import { SaveTenantMenuLayoutDto } from './dto/menu-layout.dto.js';

@UseGuards(JwtAuthGuard)
@Controller('menu-layout')
export class MenuLayoutController {
  constructor(private readonly svc: MenuLayoutService) {}

  @RequirePermissions('menu:menu-layout')
  @Get()
  async get(@CurrentUser() user: RequestContext) {
    if (!user?.tenantId) {
      throw new BusinessException('FORBIDDEN', '未选择租户上下文', 403);
    }
    return this.svc.getLayoutForTenant(user.tenantId);
  }

  @RequirePermissions('op:menu-layout:edit')
  @Put()
  async save(@CurrentUser() user: RequestContext, @Body() dto: SaveTenantMenuLayoutDto) {
    if (!user?.tenantId) {
      throw new BusinessException('FORBIDDEN', '未选择租户上下文', 403);
    }
    return this.svc.saveLayout(user.tenantId, dto, user.membershipId ?? null);
  }

  @RequirePermissions('op:menu-layout:edit')
  @Delete()
  async reset(@CurrentUser() user: RequestContext) {
    if (!user?.tenantId) {
      throw new BusinessException('FORBIDDEN', '未选择租户上下文', 403);
    }
    return this.svc.resetLayout(user.tenantId);
  }
}
