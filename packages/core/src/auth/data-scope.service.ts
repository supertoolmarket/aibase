import { Injectable, Optional } from '@nestjs/common';
import { KernelSpiRegistry } from './kernel-spi.registry.js';
import { PermissionService } from './permission.service.js';
import { DATA_SCOPE, normalizeDataScope, type DataScope } from './data-scope.js';

export interface ResolvedMemberScope {
  scope: DataScope;
  deptIds: string[];
  deptAndChildIds: string[];
  visibleMemberIds: string[] | null;
}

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
