import { and, eq, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type {
  AuditSinkSPI,
  PluginSampleSeedContext,
  PluginSampleSeederSPI,
  SampleSeedTenantInfo,
} from '@supertoolmarket/admin-common';
import * as schema from '../database/schema.js';
import { generateId, ID_PREFIXES } from '../common/utils/id.js';
import { hashPassword } from '../common/utils/password.js';
import type { ComplianceService } from './compliance.service.js';
import { parseTierFromEnv } from './compliance.service.js';
import { setDeploymentModeCache, type DeploymentMode } from './deployment.config.js';
import { patchPlatformSettings, SYSTEM_TENANT_SLUG } from './platform-settings.util.js';
import { issueWorkerCapability, type TenantContextService } from '../database/tenant-context.service.js';

const {
  accounts,
  identities,
  tenants,
  memberships,
  roles,
  roleAssignments,
  rolePermissions,
} = schema;

export const DEFAULT_MEMBER_PERMS = ['workbench:view'] as const;

export interface QuickSetupCredentialItem {
  tenantSlug: string;
  tenantName: string;
  roleCode: string;
  roleLabel: string;
  displayName: string;
  username: string;
  phone: string;
  email: string;
  department?: string;
}

export interface SampleTenantDatasetResult {
  tenantId: string;
  tenantSlug: string;
  tenantName: string;
  departments: Record<string, string>;
  users: {
    adminMemberId: string;
    memberMemberId: string;
    financeMemberId: string;
  };
  memberRoleId: string;
  adminRoleId: string;
  credentials: QuickSetupCredentialItem[];
}

export interface QuickSeedOptions {
  mode: DeploymentMode;
  password: string;
  complianceTier?: 'basic' | 'standard' | 'strict';
  complianceService?: ComplianceService;
  sampleSeeders?: PluginSampleSeederSPI[];
  auditSink?: AuditSinkSPI;
  tenantContext?: TenantContextService;
  updatePasswordIfExists?: boolean;
}

export interface QuickSeedResult {
  ok: true;
  mode: DeploymentMode;
  sampleDataLoaded: true;
  tenants: SampleSeedTenantInfo[];
  credentials: QuickSetupCredentialItem[];
  seededPluginItems: string[];
  seederWarnings: string[];
}

type SeedDeptKey =
  | 'hq'
  | 'rd'
  | 'rd_product'
  | 'rd_platform'
  | 'finance'
  | 'finance_expense'
  | 'finance_treasury'
  | 'hr';

interface SamplePersonSpec {
  key: 'admin' | 'member' | 'finance';
  displayName: string;
  nickname: string;
  i18nName: Record<string, string>;
  username: string;
  phone: string;
  email: string;
  roleCode: 'admin' | 'member';
  roleLabel: string;
  deptKey: SeedDeptKey;
  deptLabel: string;
  position: string;
}

const PRIMARY_TENANT_PEOPLE: SamplePersonSpec[] = [
  {
    key: 'admin',
    displayName: '李肖',
    nickname: '研发主管',
    i18nName: { zh_cn: '李肖', en_us: 'Li Xiao', ja_jp: '李肖' },
    username: 'lixiao',
    phone: '13800000001',
    email: 'lixiao@demo.local',
    roleCode: 'admin',
    roleLabel: '租户管理员 / 部门主管',
    deptKey: 'rd',
    deptLabel: '研发部',
    position: '研发部主管',
  },
  {
    key: 'member',
    displayName: '小王',
    nickname: '研发工程师',
    i18nName: { zh_cn: '小王', en_us: 'Xiaowang', ja_jp: '王さん' },
    username: 'xiaowang',
    phone: '13800000002',
    email: 'xiaowang@demo.local',
    roleCode: 'member',
    roleLabel: '普通成员（发起人）',
    deptKey: 'rd_product',
    deptLabel: '研发部 / 产品研发组',
    position: '研发工程师',
  },
  {
    key: 'finance',
    displayName: '赵敏',
    nickname: '财务专员',
    i18nName: { zh_cn: '赵敏', en_us: 'Zhao Min', ja_jp: '趙敏' },
    username: 'zhaomin',
    phone: '13800000004',
    email: 'zhaomin@demo.local',
    roleCode: 'member',
    roleLabel: '普通成员（财务/人事复核）',
    deptKey: 'finance_expense',
    deptLabel: '财务部 / 费用核算组',
    position: '费用核算专员',
  },
];

const SECONDARY_TENANT_ADMIN: SamplePersonSpec = {
  key: 'admin',
  displayName: '张华',
  nickname: '企业管理员',
  i18nName: { zh_cn: '张华', en_us: 'Zhang Hua', ja_jp: '張華' },
  username: 'zhanghua',
  phone: '13800000003',
  email: 'zhanghua@acme.local',
  roleCode: 'admin',
  roleLabel: '对照租户管理员',
  deptKey: 'rd',
  deptLabel: '研发部',
  position: '企业负责人',
};

async function ensureTenant(
  db: NodePgDatabase<typeof schema>,
  opts: {
    slug: string;
    name: string;
    i18nName: Record<string, string>;
    isSystem: boolean;
  },
): Promise<{ id: string; slug: string; name: string }> {
  const [existing] = await db
    .select({ id: tenants.id, slug: tenants.slug, name: tenants.name, isSystem: tenants.isSystem, i18n_name: tenants.i18n_name })
    .from(tenants)
    .where(eq(tenants.slug, opts.slug))
    .limit(1);

  if (existing) {
    const patch: Record<string, unknown> = {};
    if (existing.isSystem !== opts.isSystem) patch.isSystem = opts.isSystem;
    if (!existing.i18n_name && opts.i18nName) patch.i18n_name = opts.i18nName;
    if (Object.keys(patch).length > 0) {
      await db
        .update(tenants)
        .set(patch as any)
        .where(eq(tenants.id, existing.id));
    }
    return { id: existing.id, slug: existing.slug || opts.slug, name: existing.name || opts.name };
  }

  const [created] = await db
    .insert(tenants)
    .values({
      id: generateId(ID_PREFIXES.tenant),
      slug: opts.slug,
      name: opts.name,
      i18n_name: opts.i18nName,
      isSystem: opts.isSystem,
      region: 'cn',
      status: 'active',
    })
    .returning();

  return {
    id: created?.id || generateId(ID_PREFIXES.tenant),
    slug: opts.slug,
    name: opts.name,
  };
}

async function ensureRole(
  db: NodePgDatabase<typeof schema>,
  tenantId: string,
  code: string,
  name: string,
  opts: {
    isSuperAdmin: boolean;
    dataScope: string;
    i18nName: Record<string, string>;
    description?: string;
  },
): Promise<string> {
  const [existing] = await db
    .select({ id: roles.id, isSuperAdmin: roles.isSuperAdmin, status: roles.status, i18n_name: roles.i18n_name })
    .from(roles)
    .where(and(eq(roles.tenantId, tenantId), eq(roles.code, code)))
    .limit(1);

  let roleId = existing?.id;
  if (!roleId) {
    roleId = generateId(ID_PREFIXES.role);
    await db.insert(roles).values({
      id: roleId,
      tenantId,
      code,
      name,
      description: opts.description,
      i18n_name: opts.i18nName,
      isSuperAdmin: opts.isSuperAdmin,
      isSystem: true,
      dataScope: opts.dataScope,
      status: 'active',
    });
  } else {
    const patch: Record<string, unknown> = {};
    if (opts.isSuperAdmin && (!existing.isSuperAdmin || existing.status !== 'active')) {
      patch.isSuperAdmin = true;
      patch.status = 'active';
    }
    if (!existing.i18n_name && opts.i18nName) {
      patch.i18n_name = opts.i18nName;
    }
    if (Object.keys(patch).length > 0) {
      await db
        .update(roles)
        .set(patch as any)
        .where(eq(roles.id, roleId));
    }
  }

  if (opts.isSuperAdmin) {
    await grantPermission(db, tenantId, roleId, '*');
  }

  return roleId;
}

async function grantPermission(
  db: NodePgDatabase<typeof schema>,
  tenantId: string,
  roleId: string,
  permission: string,
): Promise<void> {
  await db
    .insert(rolePermissions)
    .values({
      id: generateId(ID_PREFIXES.rolePermission),
      tenantId,
      roleId,
      permission,
    })
    .onConflictDoNothing();
}

async function assignRole(
  db: NodePgDatabase<typeof schema>,
  tenantId: string,
  roleId: string,
  memberId: string,
): Promise<void> {
  await db
    .insert(roleAssignments)
    .values({
      id: generateId(ID_PREFIXES.roleAssignment),
      tenantId,
      roleId,
      memberId,
    })
    .onConflictDoNothing();
}

async function ensureUserWithIdentities(
  db: NodePgDatabase<typeof schema>,
  opts: {
    displayName: string;
    passwordHash: string;
    isPlatformOperator: boolean;
    phone?: string;
    username?: string;
    email?: string;
    updatePasswordIfExists?: boolean;
  },
): Promise<{ accountId: string; skippedConflict: boolean }> {
  const candidates: Array<{ type: 'phone' | 'username' | 'email'; value: string }> = [];
  if (opts.phone) candidates.push({ type: 'phone', value: opts.phone });
  if (opts.username) candidates.push({ type: 'username', value: opts.username });
  if (opts.email) candidates.push({ type: 'email', value: opts.email });

  let matchedAccountId: string | undefined;
  let primaryIdentityId: string | undefined;

  for (const item of candidates) {
    const [row] = await db
      .select({ id: identities.id, accountId: identities.accountId })
      .from(identities)
      .where(and(eq(identities.type, item.type), eq(identities.value, item.value)))
      .limit(1);
    if (row?.accountId) {
      if (!matchedAccountId) {
        matchedAccountId = row.accountId;
        primaryIdentityId = row.id;
      } else if (matchedAccountId !== row.accountId) {
        // Different identity already bound to another account; preserve existing owner safely.
        return { accountId: matchedAccountId, skippedConflict: true };
      }
    }
  }

  let accountId = matchedAccountId;
  if (!accountId) {
    accountId = generateId(ID_PREFIXES.account);
    await db.insert(accounts).values({
      id: accountId,
      displayName: opts.displayName,
      passwordHash: opts.passwordHash,
      isPlatformOperator: opts.isPlatformOperator,
      status: 'active',
    });
  } else if (opts.updatePasswordIfExists) {
    await db
      .update(accounts)
      .set({
        passwordHash: opts.passwordHash,
        isPlatformOperator: opts.isPlatformOperator ? true : undefined,
      })
      .where(eq(accounts.id, accountId));
  }

  for (let i = 0; i < candidates.length; i++) {
    const item = candidates[i];
    const [existing] = await db
      .select({ id: identities.id, accountId: identities.accountId })
      .from(identities)
      .where(and(eq(identities.type, item.type), eq(identities.value, item.value)))
      .limit(1);
    if (!existing) {
      const identId = generateId(ID_PREFIXES.identity);
      const isPrimary = !primaryIdentityId && i === 0;
      await db.insert(identities).values({
        id: identId,
        accountId,
        type: item.type,
        value: item.value,
        isVerified: true,
        isPrimary,
      });
      if (isPrimary) {
        primaryIdentityId = identId;
      }
    }
  }

  if (primaryIdentityId) {
    await db
      .update(accounts)
      .set({ primaryIdentityId })
      .where(eq(accounts.id, accountId));
  }

  return { accountId, skippedConflict: false };
}

async function ensureMembership(
  db: NodePgDatabase<typeof schema>,
  opts: {
    accountId: string;
    tenantId: string;
    username: string;
    name: string;
    nickname: string;
    i18nName: Record<string, string>;
  },
): Promise<string> {
  const [existing] = await db
    .select({ id: memberships.id, i18n_name: memberships.i18n_name })
    .from(memberships)
    .where(and(eq(memberships.tenantId, opts.tenantId), eq(memberships.accountId, opts.accountId)))
    .limit(1);
  if (existing?.id) {
    if (!existing.i18n_name && opts.i18nName) {
      await db
        .update(memberships)
        .set({ i18n_name: opts.i18nName })
        .where(eq(memberships.id, existing.id));
    }
    return existing.id;
  }

  const memberId = generateId(ID_PREFIXES.membership);
  await db.insert(memberships).values({
    id: memberId,
    accountId: opts.accountId,
    tenantId: opts.tenantId,
    username: opts.username,
    name: opts.name,
    nickname: opts.nickname,
    i18n_name: opts.i18nName,
    status: 'active',
  });
  return memberId;
}

async function hasOrgDepartmentTables(db: NodePgDatabase<typeof schema>): Promise<boolean> {
  if (typeof (db as any).execute !== 'function') return false;
  try {
    const res = await db.execute<{ dept_tbl: string | null; md_tbl: string | null }>(sql`
      SELECT
        to_regclass('admin_departments')::text AS dept_tbl,
        to_regclass('admin_member_departments')::text AS md_tbl
    `);
    const row = res?.rows?.[0];
    return Boolean(row?.dept_tbl && row?.md_tbl);
  } catch {
    return false;
  }
}

async function ensureDepartment(
  db: NodePgDatabase<typeof schema>,
  opts: {
    tenantId: string;
    code: string;
    name: string;
    i18nName: Record<string, string>;
    parentId: string | null;
    parentPath: string;
    sortOrder: number;
  },
): Promise<{ id: string; path: string }> {
  const existing = await db.execute<{ id: string; path: string }>(sql`
    SELECT id, path
    FROM admin_departments
    WHERE tenant_id = ${opts.tenantId} AND code = ${opts.code}
    LIMIT 1
  `);
  if (existing?.rows?.[0]?.id) {
    return {
      id: existing.rows[0].id,
      path: existing.rows[0].path,
    };
  }

  const deptId = generateId('dept');
  const deptPath = `${opts.parentPath}${deptId}/`;
  await db.execute(sql`
    INSERT INTO admin_departments (
      id, tenant_id, parent_id, name, code, i18n_name, path, sort_order, is_active
    )
    VALUES (
      ${deptId},
      ${opts.tenantId},
      ${opts.parentId},
      ${opts.name},
      ${opts.code},
      ${JSON.stringify(opts.i18nName)}::jsonb,
      ${deptPath},
      ${opts.sortOrder},
      true
    )
    ON CONFLICT DO NOTHING
  `);

  const reloaded = await db.execute<{ id: string; path: string }>(sql`
    SELECT id, path
    FROM admin_departments
    WHERE tenant_id = ${opts.tenantId} AND code = ${opts.code}
    LIMIT 1
  `);
  return {
    id: reloaded?.rows?.[0]?.id || deptId,
    path: reloaded?.rows?.[0]?.path || deptPath,
  };
}

async function seedTenantDepartments(
  db: NodePgDatabase<typeof schema>,
  tenantId: string,
  deptHeads: Partial<Record<'rd' | 'finance', string>>,
  memberBindings: Array<{ memberId: string; deptKey: SeedDeptKey; position: string }>,
): Promise<Record<string, string>> {
  if (!(await hasOrgDepartmentTables(db))) {
    return {};
  }

  // Top-level departments run independently in parallel under the company tenant
  const hq = await ensureDepartment(db, {
    tenantId,
    code: 'hq',
    name: '总经办',
    i18nName: { zh_cn: '总经办', en_us: 'Executive Office', ja_jp: '経営企画室' },
    parentId: null,
    parentPath: '/',
    sortOrder: 10,
  });

  const rd = await ensureDepartment(db, {
    tenantId,
    code: 'rd',
    name: '研发部',
    i18nName: { zh_cn: '研发部', en_us: 'R&D Department', ja_jp: '研究開発部' },
    parentId: null,
    parentPath: '/',
    sortOrder: 20,
  });

  const rdProduct = await ensureDepartment(db, {
    tenantId,
    code: 'rd_product',
    name: '产品研发组',
    i18nName: { zh_cn: '产品研发组', en_us: 'Product R&D Team', ja_jp: 'プロダクト開発グループ' },
    parentId: rd.id,
    parentPath: rd.path,
    sortOrder: 21,
  });

  const rdPlatform = await ensureDepartment(db, {
    tenantId,
    code: 'rd_platform',
    name: '平台架构组',
    i18nName: { zh_cn: '平台架构组', en_us: 'Platform Architecture Team', ja_jp: 'プラットフォーム基盤グループ' },
    parentId: rd.id,
    parentPath: rd.path,
    sortOrder: 22,
  });

  const finance = await ensureDepartment(db, {
    tenantId,
    code: 'finance',
    name: '财务部',
    i18nName: { zh_cn: '财务部', en_us: 'Finance Department', ja_jp: '財務部' },
    parentId: null,
    parentPath: '/',
    sortOrder: 30,
  });

  const financeExpense = await ensureDepartment(db, {
    tenantId,
    code: 'finance_expense',
    name: '费用核算组',
    i18nName: { zh_cn: '费用核算组', en_us: 'Expense Accounting Team', ja_jp: '経費精算グループ' },
    parentId: finance.id,
    parentPath: finance.path,
    sortOrder: 31,
  });

  const financeTreasury = await ensureDepartment(db, {
    tenantId,
    code: 'finance_treasury',
    name: '资金结算组',
    i18nName: { zh_cn: '资金结算组', en_us: 'Treasury & Settlement Team', ja_jp: '資金決済グループ' },
    parentId: finance.id,
    parentPath: finance.path,
    sortOrder: 32,
  });

  const hr = await ensureDepartment(db, {
    tenantId,
    code: 'hr',
    name: '人事部',
    i18nName: { zh_cn: '人事部', en_us: 'HR Department', ja_jp: '人事部' },
    parentId: null,
    parentPath: '/',
    sortOrder: 40,
  });

  const deptMap: Record<string, string> = {
    hq: hq.id,
    rd: rd.id,
    rd_product: rdProduct.id,
    rd_platform: rdPlatform.id,
    finance: finance.id,
    finance_expense: financeExpense.id,
    finance_treasury: financeTreasury.id,
    hr: hr.id,
  };

  if (deptHeads.rd) {
    await db.execute(sql`
      UPDATE admin_departments
      SET head_member_id = ${deptHeads.rd}
      WHERE tenant_id = ${tenantId} AND id = ${rd.id} AND head_member_id IS NULL
    `);
  }
  if (deptHeads.finance) {
    await db.execute(sql`
      UPDATE admin_departments
      SET head_member_id = ${deptHeads.finance}
      WHERE tenant_id = ${tenantId} AND id = ${finance.id} AND head_member_id IS NULL
    `);
  }

  for (const binding of memberBindings) {
    const deptId = deptMap[binding.deptKey];
    if (!deptId || !binding.memberId) continue;

    await db.execute(sql`
      INSERT INTO admin_member_departments (
        member_id, dept_id, tenant_id, is_primary, position, sort_order
      )
      VALUES (
        ${binding.memberId}, ${deptId}, ${tenantId}, true, ${binding.position}, 0
      )
      ON CONFLICT DO NOTHING
    `);

    await db
      .update(memberships)
      .set({ primaryDeptId: deptId })
      .where(and(eq(memberships.tenantId, tenantId), eq(memberships.id, binding.memberId)));
  }

  return deptMap;
}

async function seedTenantUserGroups(
  db: NodePgDatabase<typeof schema>,
  tenantId: string,
  memberIds: Record<string, string>,
): Promise<void> {
  const reg = await db.execute<{ ug: string | null; mg: string | null }>(sql`
    SELECT
      to_regclass('admin_user_groups')::text AS ug,
      to_regclass('admin_member_groups')::text AS mg
  `);
  if (!reg?.rows?.[0]?.ug) return;

  const groups: Array<{
    code: string;
    name: string;
    description: string;
    i18nName: Record<string, string>;
    memberKeys: Array<'admin' | 'member' | 'finance'>;
  }> = [
    {
      code: 'exec_committee',
      name: '经营决策组',
      description: 'Core leadership and cross-department decision group',
      i18nName: { zh_cn: '经营决策组', en_us: 'Executive Committee', ja_jp: '経営会議' },
      memberKeys: ['admin'],
    },
    {
      code: 'rd_core',
      name: '核心研发组',
      description: 'Product architecture and engineering delivery group',
      i18nName: { zh_cn: '核心研发组', en_us: 'Core R&D Group', ja_jp: 'コア開発グループ' },
      memberKeys: ['admin', 'member'],
    },
    {
      code: 'finance_review',
      name: '财务合规复核组',
      description: 'Finance expense audit and compliance sign-off group',
      i18nName: { zh_cn: '财务合规复核组', en_us: 'Finance & Compliance Review', ja_jp: '財務コンプライアンス審査' },
      memberKeys: ['admin', 'finance'],
    },
  ];

  for (const grp of groups) {
    const existing = await db.execute<{ id: string }>(sql`
      SELECT id FROM admin_user_groups
      WHERE tenant_id = ${tenantId} AND code = ${grp.code}
      LIMIT 1
    `);
    let groupId = existing?.rows?.[0]?.id;
    if (!groupId) {
      groupId = generateId('grp');
      await db.execute(sql`
        INSERT INTO admin_user_groups (
          id, tenant_id, code, name, description, i18n_name, is_active
        )
        VALUES (
          ${groupId},
          ${tenantId},
          ${grp.code},
          ${grp.name},
          ${grp.description},
          ${JSON.stringify(grp.i18nName)}::jsonb,
          true
        )
        ON CONFLICT DO NOTHING
      `);
      const reloaded = await db.execute<{ id: string }>(sql`
        SELECT id FROM admin_user_groups
        WHERE tenant_id = ${tenantId} AND code = ${grp.code}
        LIMIT 1
      `);
      groupId = reloaded?.rows?.[0]?.id || groupId;
    }

    if (reg.rows[0]?.mg && groupId) {
      for (const mk of grp.memberKeys) {
        const memberId = memberIds[mk];
        if (!memberId) continue;
        await db.execute(sql`
          INSERT INTO admin_member_groups (tenant_id, group_id, member_id)
          VALUES (${tenantId}, ${groupId}, ${memberId})
          ON CONFLICT DO NOTHING
        `);
      }
    }
  }
}

/**
 * Seeds a standard business tenant dataset:
 * - Roles (`admin`, `member`)
 * - 3 sample personas (`lixiao`, `xiaowang`, `zhaomin`) with phone + username + email identities (or secondary tenant admin)
 * - Independent top-level departments (`hq`, `rd`, `finance`, `hr`) plus R&D and Finance functional sub-teams when org tables exist
 */
export async function seedBizTenantSampleDataset(
  db: NodePgDatabase<typeof schema>,
  opts: {
    tenantId: string;
    tenantSlug: string;
    tenantName: string;
    password: string;
    preset?: 'primary' | 'secondary';
    updatePasswordIfExists?: boolean;
  },
): Promise<SampleTenantDatasetResult> {
  const passwordHash = await hashPassword(opts.password);
  const preset = opts.preset ?? 'primary';

  const adminRoleId = await ensureRole(db, opts.tenantId, 'admin', '管理员', {
    isSuperAdmin: true,
    dataScope: 'all',
    i18nName: { zh_cn: '管理员', en_us: 'Admin', ja_jp: '管理者' },
    description: 'Tenant built-in super administrator with full permissions',
  });

  const memberRoleId = await ensureRole(db, opts.tenantId, 'member', '普通成员', {
    isSuperAdmin: false,
    dataScope: 'all',
    i18nName: { zh_cn: '普通成员', en_us: 'Member', ja_jp: 'メンバー' },
    description: 'Standard workspace member',
  });
  for (const perm of DEFAULT_MEMBER_PERMS) {
    await grantPermission(db, opts.tenantId, memberRoleId, perm);
  }

  const specs = preset === 'secondary' ? [SECONDARY_TENANT_ADMIN] : PRIMARY_TENANT_PEOPLE;
  const memberIds: Partial<Record<'admin' | 'member' | 'finance', string>> = {};
  const credentials: QuickSetupCredentialItem[] = [];
  const deptBindings: Array<{ memberId: string; deptKey: SeedDeptKey; position: string }> = [];

  for (const person of specs) {
    const { accountId } = await ensureUserWithIdentities(db, {
      displayName: person.displayName,
      passwordHash,
      isPlatformOperator: false,
      phone: person.phone,
      username: person.username,
      email: person.email,
      updatePasswordIfExists: opts.updatePasswordIfExists,
    });

    const memberId = await ensureMembership(db, {
      accountId,
      tenantId: opts.tenantId,
      username: person.username,
      name: person.displayName,
      nickname: person.nickname,
      i18nName: person.i18nName,
    });

    const targetRoleId = person.roleCode === 'admin' ? adminRoleId : memberRoleId;
    await assignRole(db, opts.tenantId, targetRoleId, memberId);

    memberIds[person.key] = memberId;
    deptBindings.push({ memberId, deptKey: person.deptKey, position: person.position });
    credentials.push({
      tenantSlug: opts.tenantSlug,
      tenantName: opts.tenantName,
      roleCode: person.roleCode,
      roleLabel: person.roleLabel,
      displayName: person.displayName,
      username: person.username,
      phone: person.phone,
      email: person.email,
      department: person.deptLabel,
    });
  }

  const departments = await seedTenantDepartments(
    db,
    opts.tenantId,
    {
      rd: memberIds.admin,
      finance: memberIds.finance,
    },
    deptBindings,
  );

  await seedTenantUserGroups(db, opts.tenantId, memberIds);

  const primaryAdminMemberId = memberIds.admin || '';
  return {
    tenantId: opts.tenantId,
    tenantSlug: opts.tenantSlug,
    tenantName: opts.tenantName,
    departments,
    users: {
      adminMemberId: primaryAdminMemberId,
      memberMemberId: memberIds.member || primaryAdminMemberId,
      financeMemberId: memberIds.finance || primaryAdminMemberId,
    },
    memberRoleId,
    adminRoleId,
    credentials,
  };
}

/**
 * Dispatches registered plugin sample seeders safely after core entities are committed.
 */
export async function runPluginSampleSeeders(
  sampleSeeders: PluginSampleSeederSPI[] | undefined,
  ctx: Omit<PluginSampleSeedContext, 'runInTenantSystemClient' | 'grantRolePermissions'> & {
    db?: NodePgDatabase<typeof schema>;
    tenantContext?: TenantContextService;
  },
): Promise<{ seededPluginItems: string[]; seederWarnings: string[] }> {
  const seededPluginItems: string[] = [];
  const seederWarnings: string[] = [];

  if (!sampleSeeders || sampleSeeders.length === 0 || ctx.tenants.length === 0) {
    return { seededPluginItems, seederWarnings };
  }

  const enrichedCtx: PluginSampleSeedContext = {
    mode: ctx.mode,
    tenants: ctx.tenants,
    runInTenantSystemClient: ctx.tenantContext
      ? async <T>(tenantId: string, fn: (client: unknown) => Promise<T>): Promise<T> => {
          const workerCapability = issueWorkerCapability('setup_sample_seeder', tenantId, {
            ttlMs: 300_000,
          });
          return ctx.tenantContext!.runAsSystem(tenantId, fn, { workerCapability });
        }
      : undefined,
    grantRolePermissions: ctx.db
      ? async (tenantId: string, roleId: string, permissions: string[]): Promise<void> => {
          for (const permission of permissions) {
            await grantPermission(ctx.db!, tenantId, roleId, permission);
          }
        }
      : undefined,
  };

  for (const seeder of sampleSeeders) {
    try {
      const res = await seeder.seedSampleData(enrichedCtx);
      if (res?.seededItems?.length) {
        seededPluginItems.push(...res.seededItems);
      }
    } catch (err) {
      seederWarnings.push(`[${seeder.key}] ${(err as Error)?.message || String(err)}`);
    }
  }

  return { seededPluginItems, seederWarnings };
}

/**
 * Unified one-click experience seed shared by both Setup Wizard (`POST /setup/quick`) and CLI (`seed.ts`).
 * Keep `$cache` optional for compatibility with consumers still on drizzle-orm 0.39.x.
 */
export async function seedQuickExperience(
  db:
    | NodePgDatabase<typeof schema>
    | ({ transaction: (...args: any[]) => Promise<any> } & Record<string, any>),
  options: QuickSeedOptions,
): Promise<QuickSeedResult> {
  const typedDb = db as NodePgDatabase<typeof schema>;
  if (options.mode !== 'singleTenant' && options.mode !== 'multiTenant') {
    throw new Error(`Invalid seed mode: ${String(options.mode)}`);
  }
  const password = options.password ?? '';
  if (password.length < 8 || !/^(?=.*[A-Za-z])(?=.*\d).+$/.test(password)) {
    throw new Error('Seed password must be at least 8 characters and include both letters and numbers');
  }

  const tier = parseTierFromEnv(options.complianceTier || 'basic');
  const passwordHash = await hashPassword(password);
  const updatePasswordIfExists = options.updatePasswordIfExists ?? true;

  const txResult = await typedDb.transaction(async (tx) => {
    const platformTenant = await ensureTenant(tx, {
      slug: SYSTEM_TENANT_SLUG,
      name: '平台',
      i18nName: { zh_cn: '平台', en_us: 'Platform', ja_jp: 'プラットフォーム' },
      isSystem: true,
    });

    const tenantInfos: SampleSeedTenantInfo[] = [];
    const credentials: QuickSetupCredentialItem[] = [];
    let platformAdminAccountId: string | undefined;

    if (options.mode === 'multiTenant') {
      const { accountId: opAccountId } = await ensureUserWithIdentities(tx, {
        displayName: '平台运营',
        passwordHash,
        isPlatformOperator: true,
        phone: '10000000000',
        username: 'admin',
        email: 'admin@platform.local',
        updatePasswordIfExists,
      });
      platformAdminAccountId = opAccountId;

      const opRoleId = await ensureRole(tx, platformTenant.id, 'platform_operator', '平台运营', {
        isSuperAdmin: true,
        dataScope: 'all',
        i18nName: {
          zh_cn: '平台运营',
          en_us: 'Platform Operator',
          ja_jp: 'プラットフォーム運用',
        },
        description: 'System built-in platform operator role with full access',
      });

      const opMemberId = await ensureMembership(tx, {
        accountId: opAccountId,
        tenantId: platformTenant.id,
        username: 'admin',
        name: '平台运营',
        nickname: '超管',
        i18nName: { zh_cn: '平台运营', en_us: 'Platform Ops', ja_jp: 'プラットフォーム運用' },
      });
      await assignRole(tx, platformTenant.id, opRoleId, opMemberId);

      credentials.push({
        tenantSlug: SYSTEM_TENANT_SLUG,
        tenantName: platformTenant.name,
        roleCode: 'platform_operator',
        roleLabel: '平台超级运营',
        displayName: '平台运营',
        username: 'admin',
        phone: '10000000000',
        email: 'admin@platform.local',
      });

      const demoTenant = await ensureTenant(tx, {
        slug: 'demo',
        name: '博云霁演示租户',
        i18nName: {
          zh_cn: '博云霁演示租户',
          en_us: 'Boyunji Demo Tenant',
          ja_jp: '博雲霽デモテナント',
        },
        isSystem: false,
      });
      const demoData = await seedBizTenantSampleDataset(tx, {
        tenantId: demoTenant.id,
        tenantSlug: demoTenant.slug,
        tenantName: demoTenant.name,
        password: options.password,
        preset: 'primary',
        updatePasswordIfExists,
      });
      tenantInfos.push({
        id: demoData.tenantId,
        slug: demoData.tenantSlug,
        name: demoData.tenantName,
        isPrimaryDemo: true,
        departments: demoData.departments,
        users: demoData.users,
        memberRoleId: demoData.memberRoleId,
        adminRoleId: demoData.adminRoleId,
      });
      credentials.push(...demoData.credentials);

      const acmeTenant = await ensureTenant(tx, {
        slug: 'acme',
        name: '博云霁创新租户',
        i18nName: {
          zh_cn: '博云霁创新租户',
          en_us: 'Boyunji Innovation Tenant',
          ja_jp: '博雲霽イノベーションテナント',
        },
        isSystem: false,
      });
      const acmeData = await seedBizTenantSampleDataset(tx, {
        tenantId: acmeTenant.id,
        tenantSlug: acmeTenant.slug,
        tenantName: acmeTenant.name,
        password: options.password,
        preset: 'secondary',
        updatePasswordIfExists,
      });
      tenantInfos.push({
        id: acmeData.tenantId,
        slug: acmeData.tenantSlug,
        name: acmeData.tenantName,
        isPrimaryDemo: false,
        departments: acmeData.departments,
        users: acmeData.users,
        memberRoleId: acmeData.memberRoleId,
        adminRoleId: acmeData.adminRoleId,
      });
      credentials.push(...acmeData.credentials);
    } else {
      const defaultTenant = await ensureTenant(tx, {
        slug: 'default',
        name: '我的企业',
        i18nName: { zh_cn: '我的企业', en_us: 'My Organization', ja_jp: 'マイ企業' },
        isSystem: false,
      });
      const defaultData = await seedBizTenantSampleDataset(tx, {
        tenantId: defaultTenant.id,
        tenantSlug: defaultTenant.slug,
        tenantName: defaultTenant.name,
        password: options.password,
        preset: 'primary',
        updatePasswordIfExists,
      });
      tenantInfos.push({
        id: defaultData.tenantId,
        slug: defaultData.tenantSlug,
        name: defaultData.tenantName,
        isPrimaryDemo: true,
        departments: defaultData.departments,
        users: defaultData.users,
        memberRoleId: defaultData.memberRoleId,
        adminRoleId: defaultData.adminRoleId,
      });
      credentials.push(...defaultData.credentials);
    }

    await patchPlatformSettings(tx, {
      loginMethods: { phone: true, email: true, username: true },
      deploymentMode: options.mode,
      setupCompleted: true,
    });

    return {
      platformTenantId: platformTenant.id,
      platformAdminAccountId,
      tenantInfos,
      credentials,
    };
  });

  setDeploymentModeCache(options.mode);

  if (options.complianceService) {
    try {
      if (options.mode === 'multiTenant') {
        await options.complianceService.setPlatformConfig(tier);
      }
      for (const t of txResult.tenantInfos) {
        await options.complianceService.setTenantConfig(t.id, tier);
      }
    } catch {
      // Non-fatal fallback to deployment compliance defaults
    }
  }

  if (options.auditSink) {
    try {
      await options.auditSink.logOperation({
        action: 'QUICK_SETUP_COMPLETED',
        targetType: 'platform',
        targetId: txResult.platformAdminAccountId || txResult.tenantInfos[0]?.id || 'quick_setup',
        status: 'SUCCESS',
        details: {
          mode: options.mode,
          tenants: txResult.tenantInfos.map((t) => t.slug),
        },
        ctx: {
          tenantId: txResult.platformTenantId,
          actorId: txResult.platformAdminAccountId || txResult.tenantInfos[0]?.users.adminMemberId || 'system',
          actorAccount: txResult.platformAdminAccountId || 'system',
        },
      });
    } catch {
      // Audit failures must not block setup completion
    }
  }

  const { seededPluginItems, seederWarnings } = await runPluginSampleSeeders(options.sampleSeeders, {
    mode: options.mode,
    tenants: txResult.tenantInfos,
    db: typedDb,
    tenantContext: options.tenantContext,
  });

  return {
    ok: true,
    mode: options.mode,
    sampleDataLoaded: true,
    tenants: txResult.tenantInfos,
    credentials: txResult.credentials,
    seededPluginItems,
    seederWarnings,
  };
}
