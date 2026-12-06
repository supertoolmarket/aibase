import { Injectable, Optional } from '@nestjs/common';
import { KernelSpiRegistry } from './kernel-spi.registry.js';
import { PermissionService } from './permission.service.js';
import { DATA_SCOPE, normalizeDataScope, type DataScope } from './data-scope.js';

export interface ResolvedMemberScope {
  scope: DataScope;
  deptIds: string[];
  deptAndChildIds: string[];
  /** null 表示全租户可见；数组表示仅可见指定成员 ID 集合 */
  visibleMemberIds: string[] | null;
}

/**
 * 成员数据范围解析服务：
 * 结合 PermissionService 聚合的 dataScope 与 OrgContextSPI（可选）解析可见成员 ID 集合；
 * 无 @stm/admin-plugin-org 插件或成员无归属部门时，dept / dept_and_sub 安全回退为 self。
 */
@Injectable()
export class DataScopeService {
  constructor(
    private readonly permissionService: PermissionService,
    @Optional() private readonly spiRegistry?: KernelSpiRegistry,
  ) {}

  async resolveMemberScope(
    memberId: string,
    tenantId: string,
    precomputedScope?: DataScope | string,
  ): Promise<ResolvedMemberScope> {
    const scope = precomputedScope
      ? normalizeDataScope(precomputedScope)
      : (await this.permissionService.getMemberPermissions(memberId, tenantId)).dataScope;

    if (scope === DATA_SCOPE.all) {
      return { scope: DATA_SCOPE.all, deptIds: [], deptAndChildIds: [], visibleMemberIds: null };
    }

    if (scope === DATA_SCOPE.self || scope === DATA_SCOPE.custom) {
      return { scope, deptIds: [], deptAndChildIds: [], visibleMemberIds: [memberId] };
    }

    // dept / dept_and_sub：通过 OrgContextSPI 解析部门与成员集合
    const orgContext = this.spiRegistry?.getOrgContext();
    if (!orgContext) {
      return {
        scope: DATA_SCOPE.self,
        deptIds: [],
        deptAndChildIds: [],
        visibleMemberIds: [memberId],
      };
    }

    try {
      const hierarchy = await orgContext.loadMemberOrgHierarchy(memberId, tenantId);
      const deptIds = Array.isArray(hierarchy?.deptIds) ? hierarchy.deptIds : [];
      const deptAndChildIds = Array.isArray(hierarchy?.deptAndChildIds)
        ? hierarchy.deptAndChildIds
        : deptIds;

      if (deptIds.length === 0) {
        return {
          scope: DATA_SCOPE.self,
          deptIds: [],
          deptAndChildIds: [],
          visibleMemberIds: [memberId],
        };
      }

      const includeSubDepts = scope === DATA_SCOPE.dept_and_sub;
      const memberIds = await orgContext.resolveMemberIdsByDepts(deptIds, tenantId, {
        includeSubDepts,
      });
      const visible = Array.from(new Set([memberId, ...(Array.isArray(memberIds) ? memberIds : [])]));
      return {
        scope,
        deptIds,
        deptAndChildIds,
        visibleMemberIds: visible,
      };
    } catch {
      return {
        scope: DATA_SCOPE.self,
        deptIds: [],
        deptAndChildIds: [],
        visibleMemberIds: [memberId],
      };
    }
  }
}
