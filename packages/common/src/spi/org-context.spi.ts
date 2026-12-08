export const ORG_CONTEXT_SPI = Symbol.for('@supertoolmarket/admin:ORG_CONTEXT_SPI');
export const NOOP_SPI_BRAND = Symbol.for('@supertoolmarket/admin:NOOP_SPI');

export function isNoopSpi(provider: unknown): boolean {
  return Boolean(provider && typeof provider === 'object' && (provider as any)[NOOP_SPI_BRAND] === true);
}

export interface MemberOrgHierarchy {
  deptIds: string[];
  deptAndChildIds: string[];
  deptAndAncestorIds: string[];
  groupIds: string[];
}

export interface StarterDeptHeadsResult {
  deptIds: string[];
  deptRows: Array<{ id: string; name: string; head: string | null }>;
  headMemberIds: string[];
  headToDepts: Map<string, string[]>;
  warnings: string[];
}

export interface OrgContextQueryOptions {
  tx?: any;
}

export interface OrgContextSPI {
  loadMemberOrgHierarchy(memberId: string, tenantId: string): Promise<MemberOrgHierarchy>;

  resolveMemberIdsByDepts(deptIds: string[], tenantId: string, options?: { includeSubDepts?: boolean; tx?: any }): Promise<string[]>;

  resolveMemberIdsByGroups(groupIds: string[], tenantId: string, options?: OrgContextQueryOptions): Promise<string[]>;

  resolveRoleMembers(roleRef: string, tenantId: string, options?: OrgContextQueryOptions): Promise<string[]>;

  resolveDeptMembers(deptIds: string[], tenantId: string, options?: { includeSubtree?: boolean; tx?: any }): Promise<string[]>;

  resolveGroupMembers(groupId: string, tenantId: string, options?: OrgContextQueryOptions): Promise<string[]>;

  resolveLeaderMember(deptId: string, tenantId: string, options?: { recursiveUp?: boolean; tx?: any }): Promise<string | null>;

  resolveStarterDeptHeads(
    starterMemberId: string,
    tenantId: string,
    options?: { scope?: 'all' | 'primary'; tx?: any },
  ): Promise<StarterDeptHeadsResult>;

  isMemberInDept(
    memberId: string,
    deptIds: string[],
    tenantId: string,
    options?: OrgContextQueryOptions,
  ): Promise<boolean>;
}

export class NoopOrgMembershipProvider implements OrgContextSPI {
  readonly [NOOP_SPI_BRAND] = true;
  async loadMemberOrgHierarchy(): Promise<MemberOrgHierarchy> {
    return { deptIds: [], deptAndChildIds: [], deptAndAncestorIds: [], groupIds: [] };
  }
  async resolveMemberIdsByDepts(): Promise<string[]> {
    return [];
  }
  async resolveMemberIdsByGroups(): Promise<string[]> {
    return [];
  }
  async resolveRoleMembers(): Promise<string[]> {
    return [];
  }
  async resolveDeptMembers(): Promise<string[]> {
    return [];
  }
  async resolveGroupMembers(): Promise<string[]> {
    return [];
  }
  async resolveLeaderMember(): Promise<string | null> {
    return null;
  }
  async resolveStarterDeptHeads(): Promise<StarterDeptHeadsResult> {
    return { deptIds: [], deptRows: [], headMemberIds: [], headToDepts: new Map(), warnings: [] };
  }
  async isMemberInDept(): Promise<boolean> {
    return false;
  }
}

