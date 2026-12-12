import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
} from '@nestjs/common';
import { BusinessException } from '@supertoolmarket/admin-common';
import { CurrentUser } from './current-user.decorator.js';
import { RequirePermissions } from './require-permissions.decorator.js';
import { JwtAuthGuard } from './jwt-auth.guard.js';
import { PermissionGuard } from './permission.guard.js';
import { MembersService } from './members.service.js';
import type { RequestContext } from './types.js';
import {
  CreateMemberDto,
  UpdateMemberStatusDto,
  UpdateMemberDto,
  CheckPhoneDto,
} from './dto/member.dto.js';

@Controller()
@UseGuards(JwtAuthGuard, PermissionGuard)
export class MembersController {
  constructor(private readonly membersService: MembersService) {}

  @Get('members')
  @RequirePermissions('sys:member:list')
  async listMembers(
    @CurrentUser() user: RequestContext,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('keyword') keyword?: string,
    @Query('status') status?: string,
    @Query('roleId') roleId?: string,
  ) {
    if (!user?.tenantId) {
      throw new BusinessException('FORBIDDEN', '未进入租户');
    }
    return this.membersService.listMembers(
      user.tenantId,
      {
        page: page ? parseInt(page, 10) : 1,
        pageSize: pageSize ? parseInt(pageSize, 10) : 10,
        keyword,
        status,
        roleId,
      },
      user,
    );
  }

  @Post('members/check-phone')
  @RequirePermissions('sys:member:create')
  async checkPhone(@Body() dto: CheckPhoneDto) {
    return this.membersService.checkPhone(dto.phone);
  }

  @Get('members/:id')
  @RequirePermissions('sys:member:list')
  async getMember(@CurrentUser() user: RequestContext, @Param('id') id: string) {
    if (!user?.tenantId) {
      throw new BusinessException('FORBIDDEN', '未进入租户');
    }
    return this.membersService.getMember(user.tenantId, id, user);
  }

  @Post('members')
  @RequirePermissions('sys:member:create')
  async createMember(@CurrentUser() user: RequestContext, @Body() dto: CreateMemberDto) {
    if (!user?.tenantId) {
      throw new BusinessException('FORBIDDEN', '未进入租户');
    }
    return this.membersService.createMember(user.tenantId, dto, user);
  }

  @Put('members/:id')
  @RequirePermissions('sys:member:update')
  async updateMember(
    @CurrentUser() user: RequestContext,
    @Param('id') id: string,
    @Body() dto: UpdateMemberDto,
  ) {
    if (!user?.tenantId) {
      throw new BusinessException('FORBIDDEN', '未进入租户');
    }
    return this.membersService.updateMember(user.tenantId, id, dto, user);
  }

  @Put('members/:id/status')
  @RequirePermissions('sys:member:update')
  async updateMemberStatus(
    @CurrentUser() user: RequestContext,
    @Param('id') id: string,
    @Body() dto: UpdateMemberStatusDto,
  ) {
    if (!user?.tenantId) {
      throw new BusinessException('FORBIDDEN', '未进入租户');
    }
    return this.membersService.updateMemberStatus(user.tenantId, id, dto.status, user);
  }

  @Delete('members/:id')
  @RequirePermissions('sys:member:delete')
  async deleteMember(@CurrentUser() user: RequestContext, @Param('id') id: string) {
    if (!user?.tenantId) {
      throw new BusinessException('FORBIDDEN', '未进入租户');
    }
    return this.membersService.deleteMember(user.tenantId, id, user);
  }

  @Post('members/:id/reset-password')
  @RequirePermissions('sys:member:update')
  async resetMemberPassword(@CurrentUser() user: RequestContext, @Param('id') id: string) {
    if (!user?.tenantId) {
      throw new BusinessException('FORBIDDEN', '未进入租户');
    }
    return this.membersService.resetMemberPassword(user.tenantId, id, user);
  }

  @Get('invitations/pending')
  async listPendingInvitations() {
    return this.membersService.listPendingInvitations();
  }

  @Put('tenants/:tenantId/invitations/:invId/accept')
  async acceptInvitation(
    @Param('tenantId') tenantId: string,
    @Param('invId') invId: string,
  ) {
    return this.membersService.acceptInvitation(tenantId, invId);
  }

  @Put('tenants/:tenantId/invitations/:invId/cancel')
  @RequirePermissions('sys:member:delete')
  async cancelInvitation(
    @CurrentUser() user: RequestContext,
    @Param('tenantId') tenantId: string,
    @Param('invId') invId: string,
  ) {
    return this.membersService.cancelInvitation(tenantId, invId, user);
  }
}
