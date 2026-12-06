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
import {
  RequirePermissions,
  CurrentUser,
  JwtAuthGuard,
  PermissionGuard,
  type RequestContext,
} from '@stm/admin-core';
import { BusinessException } from '@stm/admin-common';
import {
  DepartmentService,
  UserGroupService,
  type CreateDepartmentDto,
  type UpdateDepartmentDto,
  type CreateUserGroupDto,
  type UpdateUserGroupDto,
} from './org.service.js';
import {
  MemberExtensionListener,
  type MemberOrgAffiliationPayload,
} from './member-extension.listener.js';

@Controller('org')
@UseGuards(JwtAuthGuard, PermissionGuard)
export class OrgController {
  constructor(
    private readonly deptService: DepartmentService,
    private readonly groupService: UserGroupService,
    private readonly memberExtListener: MemberExtensionListener,
  ) {}

  private getOperator(user: RequestContext) {
    if (!user?.tenantId) {
      throw new BusinessException('FORBIDDEN', '未进入租户上下文', 403);
    }
    return {
      operatorMemberId: user.membershipId,
      permissions: user.permissions || [],
      isSuperAdmin: Boolean(user.isSuperAdmin),
    };
  }

  // ==================== 部门拓扑管理 ====================

  @Get('departments')
  @RequirePermissions('org:department:view')
  async listDepartments(
    @CurrentUser() user: RequestContext,
    @Query('isActive') isActive?: string,
  ) {
    const op = this.getOperator(user);
    const activeFilter = isActive === undefined ? undefined : isActive === 'true';
    return await this.deptService.list(user.tenantId!, { isActive: activeFilter });
  }

  @Get('departments/options')
  @RequirePermissions('org:department:view')
  async listDepartmentOptions(
    @CurrentUser() user: RequestContext,
    @Query('search') search?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('ids') ids?: string,
  ) {
    const op = this.getOperator(user);
    const idList = ids ? ids.split(',').filter(Boolean) : undefined;
    return await this.deptService.listOptions(user.tenantId!, {
      search,
      page: page ? parseInt(page, 10) : undefined,
      pageSize: pageSize ? parseInt(pageSize, 10) : undefined,
      ids: idList,
    });
  }

  @Get('departments/:id')
  @RequirePermissions('org:department:view')
  async getDepartment(
    @CurrentUser() user: RequestContext,
    @Param('id') id: string,
  ) {
    const op = this.getOperator(user);
    return await this.deptService.getById(user.tenantId!, id);
  }

  @Post('departments')
  @RequirePermissions('org:department:manage')
  async createDepartment(
    @CurrentUser() user: RequestContext,
    @Body() dto: CreateDepartmentDto,
  ) {
    const op = this.getOperator(user);
    return await this.deptService.create(user.tenantId!, dto, op);
  }

  @Put('departments/:id')
  @RequirePermissions('org:department:manage')
  async updateDepartment(
    @CurrentUser() user: RequestContext,
    @Param('id') id: string,
    @Body() dto: UpdateDepartmentDto,
  ) {
    const op = this.getOperator(user);
    return await this.deptService.update(user.tenantId!, id, dto, op);
  }

  @Put('departments/:id/move')
  @RequirePermissions('org:department:manage')
  async moveDepartment(
    @CurrentUser() user: RequestContext,
    @Param('id') id: string,
    @Body('newParentId') newParentId?: string | null,
    @Body('sortOrder') sortOrder?: number,
  ) {
    const op = this.getOperator(user);
    return await this.deptService.move(user.tenantId!, id, newParentId ?? null, sortOrder, op);
  }

  @Delete('departments/:id')
  @RequirePermissions('org:department:manage')
  async removeDepartment(
    @CurrentUser() user: RequestContext,
    @Param('id') id: string,
  ) {
    const op = this.getOperator(user);
    return await this.deptService.delete(user.tenantId!, id, op);
  }

  // ==================== 部门成员与角色 ====================

  @Get('departments/:id/members')
  @RequirePermissions('org:department:view')
  async listDepartmentMembers(
    @CurrentUser() user: RequestContext,
    @Param('id') deptId: string,
    @Query('onlyCurrent') onlyCurrent?: string,
  ) {
    const includeSubtree = onlyCurrent !== 'true' && onlyCurrent !== '1';
    return await this.deptService.getMembers(user.tenantId!, deptId, { includeSubtree });
  }

  @Post('departments/:id/members')
  @RequirePermissions('org:department:manage')
  async addDepartmentMember(
    @CurrentUser() user: RequestContext,
    @Param('id') deptId: string,
    @Body('memberId') memberId: string,
    @Body('position') position?: string,
    @Body('isPrimary') isPrimary?: boolean,
  ) {
    const op = this.getOperator(user);
    return await this.deptService.addMember(user.tenantId!, deptId, memberId, position, isPrimary, op);
  }

  @Delete('departments/:id/members/:memberId')
  @RequirePermissions('org:department:manage')
  async removeDepartmentMember(
    @CurrentUser() user: RequestContext,
    @Param('id') deptId: string,
    @Param('memberId') memberId: string,
  ) {
    const op = this.getOperator(user);
    return await this.deptService.removeMember(user.tenantId!, deptId, memberId);
  }

  @Get('departments/:id/roles')
  @RequirePermissions('org:department:view')
  async getDepartmentRoles(
    @CurrentUser() user: RequestContext,
    @Param('id') deptId: string,
    @Query('onlyCurrent') onlyCurrent?: string,
  ) {
    const includeSubtree = onlyCurrent !== 'true' && onlyCurrent !== '1';
    return await this.deptService.getRoles(user.tenantId!, deptId, { includeSubtree });
  }

  @Put('departments/:id/roles')
  @RequirePermissions(['org:department:manage', 'sys:role:assign'], { mode: 'all' })
  async setDepartmentRoles(
    @CurrentUser() user: RequestContext,
    @Param('id') deptId: string,
    @Body('roleIds') roleIds: string[],
  ) {
    const op = this.getOperator(user);
    return await this.deptService.setRoles(user.tenantId!, deptId, roleIds || [], op);
  }

  // ==================== 用户组管理 ====================

  @Get('groups')
  @RequirePermissions('org:group:view')
  async listGroups(
    @CurrentUser() user: RequestContext,
    @Query('keyword') keyword?: string,
  ) {
    const op = this.getOperator(user);
    return await this.groupService.list(user.tenantId!, { keyword });
  }

  @Get('groups/:id')
  @RequirePermissions('org:group:view')
  async getGroup(
    @CurrentUser() user: RequestContext,
    @Param('id') id: string,
  ) {
    const op = this.getOperator(user);
    return await this.groupService.getById(user.tenantId!, id);
  }

  @Post('groups')
  @RequirePermissions('org:group:manage')
  async createGroup(
    @CurrentUser() user: RequestContext,
    @Body() dto: CreateUserGroupDto,
  ) {
    const op = this.getOperator(user);
    return await this.groupService.create(user.tenantId!, dto, op);
  }

  @Put('groups/:id')
  @RequirePermissions('org:group:manage')
  async updateGroup(
    @CurrentUser() user: RequestContext,
    @Param('id') id: string,
    @Body() dto: UpdateUserGroupDto,
  ) {
    const op = this.getOperator(user);
    return await this.groupService.update(user.tenantId!, id, dto, op);
  }

  @Delete('groups/:id')
  @RequirePermissions('org:group:manage')
  async removeGroup(
    @CurrentUser() user: RequestContext,
    @Param('id') id: string,
  ) {
    const op = this.getOperator(user);
    return await this.groupService.delete(user.tenantId!, id);
  }

  @Get('groups/:id/members')
  @RequirePermissions('org:group:view')
  async listGroupMembers(
    @CurrentUser() user: RequestContext,
    @Param('id') groupId: string,
  ) {
    const op = this.getOperator(user);
    return await this.groupService.getMembers(user.tenantId!, groupId);
  }

  @Post('groups/:id/members')
  @RequirePermissions('org:group:manage')
  async addGroupMember(
    @CurrentUser() user: RequestContext,
    @Param('id') groupId: string,
    @Body('memberId') memberId: string,
  ) {
    const op = this.getOperator(user);
    return await this.groupService.addMember(user.tenantId!, groupId, memberId, op);
  }

  @Delete('groups/:id/members/:memberId')
  @RequirePermissions('org:group:manage')
  async removeGroupMember(
    @CurrentUser() user: RequestContext,
    @Param('id') groupId: string,
    @Param('memberId') memberId: string,
  ) {
    const op = this.getOperator(user);
    return await this.groupService.removeMember(user.tenantId!, groupId, memberId);
  }

  @Get('groups/:id/roles')
  @RequirePermissions('org:group:view')
  async getGroupRoles(
    @CurrentUser() user: RequestContext,
    @Param('id') groupId: string,
  ) {
    const op = this.getOperator(user);
    return await this.groupService.getRoles(user.tenantId!, groupId);
  }

  @Put('groups/:id/roles')
  @RequirePermissions(['org:group:manage', 'sys:role:assign'], { mode: 'all' })
  async setGroupRoles(
    @CurrentUser() user: RequestContext,
    @Param('id') groupId: string,
    @Body('roleIds') roleIds: string[],
  ) {
    const op = this.getOperator(user);
    return await this.groupService.setRoles(user.tenantId!, groupId, roleIds || [], op);
  }

  // ==================== 成员任职与扩展支持 ====================

  @Get('members/:memberId/affiliations')
  @RequirePermissions('org:department:view')
  async getMemberAffiliations(
    @CurrentUser() user: RequestContext,
    @Param('memberId') memberId: string,
  ) {
    const op = this.getOperator(user);
    return await this.memberExtListener.getMemberAffiliations(user.tenantId!, memberId);
  }

  @Get('members/affiliations-batch')
  @RequirePermissions(['org:department:view', 'sys:member:list'], { mode: 'any' })
  async getMemberAffiliationsBatch(
    @CurrentUser() user: RequestContext,
    @Query('memberIds') memberIdsStr?: string,
  ) {
    const op = this.getOperator(user);
    const memberIds = (memberIdsStr || '').split(',').filter(Boolean);
    return await this.memberExtListener.getAffiliationsBatch(user.tenantId!, memberIds);
  }

  @Put('members/:memberId/primary-dept')
  @RequirePermissions('org:department:manage')
  async switchPrimaryDept(
    @CurrentUser() user: RequestContext,
    @Param('memberId') memberId: string,
    @Body('primaryDeptId') primaryDeptId: string,
  ) {
    const op = this.getOperator(user);
    await this.memberExtListener.setPrimaryDept(user.tenantId!, memberId, primaryDeptId);
    return { success: true };
  }

  @Put('members/:memberId/affiliations')
  @RequirePermissions('org:department:manage')
  async saveMemberAffiliations(
    @CurrentUser() user: RequestContext,
    @Param('memberId') memberId: string,
    @Body() payload: MemberOrgAffiliationPayload,
  ) {
    const op = this.getOperator(user);
    await this.memberExtListener.withClient(user.tenantId!, async (client) => {
      // 1. 严格统一锁规约：先获取租户组织树共享咨询锁
      await client.query(
        `SELECT pg_advisory_xact_lock_shared(hashtext('org_dept_tree_' || $1))`,
        [user.tenantId!],
      );

      // 2. 收集涉及的目标部门及其全部祖先节点，按字典序升序加行排他锁
      const targetDeptIds: string[] = [];
      if (payload.primaryDeptId) targetDeptIds.push(payload.primaryDeptId);
      if (Array.isArray(payload.affiliations)) {
        for (const aff of payload.affiliations) {
          if (aff.deptId && !targetDeptIds.includes(aff.deptId)) {
            targetDeptIds.push(aff.deptId);
          }
        }
      }
      if (targetDeptIds.length > 0) {
        const deptRows = await client.query(
          `SELECT id, path FROM admin_departments WHERE tenant_id = $1 AND id = ANY($2::text[])`,
          [user.tenantId!, targetDeptIds],
        );
        const allDeptIdsToLock = new Set<string>(targetDeptIds);
        for (const r of deptRows.rows) {
          allDeptIdsToLock.add(r.id);
          if (r.path) {
            r.path.split('/').filter(Boolean).forEach((seg: string) => allDeptIdsToLock.add(seg));
          }
        }
        const sortedDeptIds = Array.from(allDeptIdsToLock).sort();
        await client.query(
          `SELECT id FROM admin_departments WHERE tenant_id = $1 AND id = ANY($2::text[]) ORDER BY id ASC FOR UPDATE`,
          [user.tenantId!, sortedDeptIds],
        );
      }

      // 3. 校验目标成员存在性
      const memberLock = await client.query(
        `SELECT id FROM admin_memberships WHERE tenant_id = $1 AND id = $2`,
        [user.tenantId!, memberId],
      );
      if (memberLock.rows.length === 0) {
        throw new BusinessException('NOT_FOUND', '成员不存在', 404);
      }

      await this.memberExtListener.saveMemberAffiliations(
        client,
        user.tenantId!,
        memberId,
        payload,
        op.permissions,
        op.isSuperAdmin,
      );
    });
    return { success: true };
  }
}
