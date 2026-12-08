import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Body,
  Param,
  UseGuards,
} from '@nestjs/common';
import { BusinessException } from '@supertoolmarket/admin-common';
import { CurrentUser } from './current-user.decorator.js';
import { RequirePermissions } from './require-permissions.decorator.js';
import { JwtAuthGuard } from './jwt-auth.guard.js';
import { PermissionGuard } from './permission.guard.js';
import { RolesService } from './roles.service.js';
import type { RequestContext } from './types.js';
import {
  CreateRoleDto,
  UpdateRoleDto,
  SetRolePermissionsDto,
  AssignMemberRolesDto,
} from './dto/role.dto.js';

@Controller()
@UseGuards(JwtAuthGuard, PermissionGuard)
export class RolesController {
  constructor(private readonly rolesService: RolesService) {}

  @Get('roles')
  @RequirePermissions('sys:role:list')
  async listRoles(@CurrentUser() user: RequestContext) {
    if (!user?.tenantId) {
      throw new BusinessException('FORBIDDEN', '未进入租户');
    }
    return this.rolesService.listRoles(user.tenantId, user);
  }

  @Get('roles/permissions/tree')
  @RequirePermissions('sys:role:list')
  async getPermissionsTree() {
    return this.rolesService.getPermissionsTree();
  }

  @Get('roles/:id')
  @RequirePermissions('sys:role:list')
  async getRole(@CurrentUser() user: RequestContext, @Param('id') id: string) {
    if (!user?.tenantId) {
      throw new BusinessException('FORBIDDEN', '未进入租户');
    }
    return this.rolesService.getRole(user.tenantId, id, user);
  }

  @Post('roles')
  @RequirePermissions('sys:role:create')
  async createRole(@CurrentUser() user: RequestContext, @Body() dto: CreateRoleDto) {
    if (!user?.tenantId) {
      throw new BusinessException('FORBIDDEN', '未进入租户');
    }
    return this.rolesService.createRole(user.tenantId, dto, user);
  }

  @Put('roles/:id')
  @RequirePermissions('sys:role:update')
  async updateRole(
    @CurrentUser() user: RequestContext,
    @Param('id') id: string,
    @Body() dto: UpdateRoleDto,
  ) {
    if (!user?.tenantId) {
      throw new BusinessException('FORBIDDEN', '未进入租户');
    }
    return this.rolesService.updateRole(user.tenantId, id, dto, user);
  }

  @Delete('roles/:id')
  @RequirePermissions('sys:role:delete')
  async deleteRole(@CurrentUser() user: RequestContext, @Param('id') id: string) {
    if (!user?.tenantId) {
      throw new BusinessException('FORBIDDEN', '未进入租户');
    }
    return this.rolesService.deleteRole(user.tenantId, id, user);
  }

  @Post('roles/:id/permissions')
  @RequirePermissions('sys:role:permission:update')
  async setRolePermissions(
    @CurrentUser() user: RequestContext,
    @Param('id') id: string,
    @Body() dto: SetRolePermissionsDto,
  ) {
    if (!user?.tenantId) {
      throw new BusinessException('FORBIDDEN', '未进入租户');
    }
    return this.rolesService.setRolePermissions(
      user.tenantId,
      id,
      dto.permissions,
      user,
      dto.fieldModes,
    );
  }

  @Post('members/:id/roles')
  @RequirePermissions('sys:role:assign')
  async assignMemberRoles(
    @CurrentUser() user: RequestContext,
    @Param('id') memberId: string,
    @Body() dto: AssignMemberRolesDto,
  ) {
    if (!user?.tenantId) {
      throw new BusinessException('FORBIDDEN', '未进入租户');
    }
    return this.rolesService.assignMemberRoles(user.tenantId, memberId, dto.roleIds, user);
  }
}
