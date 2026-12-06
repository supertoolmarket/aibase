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

export function normalizeDataScope(raw?: string | null): DataScope {
  if (!raw) return DATA_SCOPE.self;
  if (raw === 'dept_child') return DATA_SCOPE.dept_and_sub;
  if (raw in DATA_SCOPE_RANK) return raw as DataScope;
  return DATA_SCOPE.self;
}

export interface MemberContext {
  memberId: string;
  tenantId: string;
  deptIds: string[];
  deptAndChildIds: string[];
}

export function mergeDataScopes(scopes: Array<DataScope | string>): DataScope {
  if (scopes.length === 0) return DATA_SCOPE.self;
  return scopes
    .map((s) => normalizeDataScope(s))
    .reduce((widest, s) => (DATA_SCOPE_RANK[s] > DATA_SCOPE_RANK[widest] ? s : widest));
}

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
