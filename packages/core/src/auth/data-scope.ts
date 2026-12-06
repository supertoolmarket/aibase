/**
 * 数据范围（行级权限）纯逻辑（从 Admin 1.0 搬迁并统一枚举命名）。
 * 优先级（宽 → 窄）：all (4) > dept_and_sub (3) > dept (2) > custom (1) > self (0)。
 */
export const DATA_SCOPE = {
  all: 'all',
  dept_and_sub: 'dept_and_sub',
  dept: 'dept',
  custom: 'custom',
  self: 'self',
} as const;

export type DataScope = (typeof DATA_SCOPE)[keyof typeof DATA_SCOPE];

export const DATA_SCOPE_RANK: Record<DataScope, number> = {
  all: 4,
  dept_and_sub: 3,
  dept: 2,
  custom: 1,
  self: 0,
};

/** 兼容历史别名 dept_child → dept_and_sub */
export function normalizeDataScope(raw?: string | null): DataScope {
  if (!raw) return DATA_SCOPE.self;
  if (raw === 'dept_child') return DATA_SCOPE.dept_and_sub;
  if (raw in DATA_SCOPE_RANK) return raw as DataScope;
  return DATA_SCOPE.self;
}

/** 当前成员上下文（变量插值来源） */
export interface MemberContext {
  memberId: string;
  tenantId: string;
  deptIds: string[];
  deptAndChildIds: string[];
}

/** 多角色数据范围合并：取最宽（all > dept_and_sub > dept > custom > self） */
export function mergeDataScopes(scopes: Array<DataScope | string>): DataScope {
  if (scopes.length === 0) return DATA_SCOPE.self;
  return scopes
    .map((s) => normalizeDataScope(s))
    .reduce((widest, s) => (DATA_SCOPE_RANK[s] > DATA_SCOPE_RANK[widest] ? s : widest));
}

/** 变量插值：把 `$member.*` 占位替换为上下文实际值（支持嵌套对象/数组） */
export function interpolate(
  input: Record<string, unknown>,
  ctx: MemberContext,
): Record<string, unknown> {
  const vars: Record<string, unknown> = {
    '$member.id': ctx.memberId,
    '$member.tenantId': ctx.tenantId,
    '$member.deptIds': ctx.deptIds,
    '$member.deptAndChildIds': ctx.deptAndChildIds,
  };
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string' && v.startsWith('$member.')) {
      return v in vars ? vars[v] : v;
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) out[k] = walk(val);
      return out;
    }
    return v;
  };
  return walk(input) as Record<string, unknown>;
}

/** 把数据范围解析为条件对象（不含租户过滤，租户过滤在更外层强制附加） */
export function resolveDataScope(
  scope: DataScope | string,
  ctx: MemberContext,
  custom?: Record<string, unknown> | null,
): Record<string, unknown> {
  const normalized = normalizeDataScope(scope);
  switch (normalized) {
    case DATA_SCOPE.all:
      return {};
    case DATA_SCOPE.dept_and_sub:
      return { deptId: { $in: ctx.deptAndChildIds } };
    case DATA_SCOPE.dept:
      return { deptId: { $in: ctx.deptIds } };
    case DATA_SCOPE.custom:
      return interpolate(custom ?? {}, ctx);
    case DATA_SCOPE.self:
    default:
      return { ownerId: ctx.memberId };
  }
}
