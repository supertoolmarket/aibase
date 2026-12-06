export const ORG_CONTEXT_SPI = Symbol.for('@stm/admin:ORG_CONTEXT_SPI');
export const NOOP_SPI_BRAND = Symbol.for('@stm/admin:NOOP_SPI');

export function isNoopSpi(provider: unknown): boolean {
  return Boolean(provider && typeof provider === 'object' && (provider as any)[NOOP_SPI_BRAND] === true);
}

export interface MemberOrgHierarchy {
  /** 直属部门 ID 列表 */
  deptIds: string[];
  /** 直属部门及其所有子孙部门 ID（数据权限范围过滤用） */
  deptAndChildIds: string[];
  /** 直属部门及其所有祖先部门 ID（继承上级部门角色用） */
  deptAndAncestorIds: string[];
  /** 成员所属岗位/用户组 ID 列表 */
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
  /** 可选：复用外层受控物理事务连接，避免嵌套借用连接池引发死锁 */
  tx?: any;
}

export interface OrgContextSPI {
  /** 1. 成员查组织：加载指定成员在当前租户下的完整组织层级上下文 */
  loadMemberOrgHierarchy(memberId: string, tenantId: string): Promise<MemberOrgHierarchy>;

  /** 2. 组织查成员：根据部门 ID 列表解析全部归属成员 ID（包含部门子树成员） */
  resolveMemberIdsByDepts(deptIds: string[], tenantId: string, options?: { includeSubDepts?: boolean; tx?: any }): Promise<string[]>;

  /** 3. 组织查成员：根据用户组/岗位 ID 列表解析全部归属成员 ID */
  resolveMemberIdsByGroups(groupIds: string[], tenantId: string, options?: OrgContextQueryOptions): Promise<string[]>;

  /** 4. 角色维度逆向展开成员：直授 + 启用用户组 + 完整启用路径部门及其子树成员 */
  resolveRoleMembers(roleRef: string, tenantId: string, options?: OrgContextQueryOptions): Promise<string[]>;

  /** 5. 部门维度逆向展开成员：单层或递归子树 */
  resolveDeptMembers(deptIds: string[], tenantId: string, options?: { includeSubtree?: boolean; tx?: any }): Promise<string[]>;

  /** 6. 用户组维度逆向展开成员 */
  resolveGroupMembers(groupId: string, tenantId: string, options?: OrgContextQueryOptions): Promise<string[]>;

  /** 7. 部门主管逆向寻址：当前部门主管或逐级向上递归寻址 */
  resolveLeaderMember(deptId: string, tenantId: string, options?: { recursiveUp?: boolean; tx?: any }): Promise<string | null>;

  /** 8. 发起人所在部门及其主管/负责人查询（支持 primary 主部门 / all 全部兼岗部门） */
  resolveStarterDeptHeads(
    starterMemberId: string,
    tenantId: string,
    options?: { scope?: 'all' | 'primary'; tx?: any },
  ): Promise<StarterDeptHeadsResult>;

  /** 9. 判定指定成员是否归属于目标部门集合（含主部门与兼任部门） */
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

