import {
  pgTable,
  varchar,
  text,
  timestamp,
  boolean,
  integer,
  jsonb,
  index,
  uniqueIndex,
  unique,
  foreignKey,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import type { ComplianceOverrides } from '@stm/admin-common';
import { ID_PREFIXES, generateId, type IdEntity } from '../common/utils/id.js';

export const customTimestamptz = (name: string) =>
  timestamp(name, { mode: 'string', withTimezone: true });

export const systemFields = {
  createdAt: customTimestamptz('created_at')
    .default(sql`CURRENT_TIMESTAMP`)
    .notNull(),
  updatedAt: customTimestamptz('updated_at')
    .default(sql`CURRENT_TIMESTAMP`)
    .notNull(),
  creator: text('creator'),
  updater: text('updater'),
};

function idPk(entity: IdEntity) {
  return text('id')
    .primaryKey()
    .$defaultFn(() => generateId(ID_PREFIXES[entity]));
}

/** 平台账号（自然人） */
export const accounts = pgTable('admin_accounts', {
  id: idPk('account'),
  primaryIdentityId: text('primary_identity_id'),
  passwordHash: text('password_hash'),
  displayName: varchar('display_name', { length: 100 }),
  avatar: text('avatar'),
  isPlatformOperator: boolean('is_platform_operator').default(false).notNull(),
  passwordResetRequired: boolean('password_reset_required').default(false).notNull(),
  mfaEnabled: boolean('mfa_enabled').default(false).notNull(),
  mfaSecret: text('mfa_secret'),
  status: varchar('status', { length: 20 }).default('active').notNull(),
  credentialVersion: integer('credential_version').default(1).notNull(),
  deletedAt: customTimestamptz('deleted_at'),
  ...systemFields,
});

/** 登录标识（手机号/邮箱） */
export const identities = pgTable(
  'admin_identities',
  {
    id: idPk('identity'),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    type: varchar('type', { length: 16 }).notNull(),
    value: varchar('value', { length: 320 }).notNull(),
    isVerified: boolean('is_verified').default(false).notNull(),
    isPrimary: boolean('is_primary').default(false).notNull(),
    ...systemFields,
  },
  (t) => [
    uniqueIndex('uq_identity_type_value').on(t.type, t.value),
    index('idx_identity_account').on(t.accountId),
  ],
);

/** 租户 */
export const tenants = pgTable(
  'admin_tenants',
  {
    id: idPk('tenant'),
    name: varchar('name', { length: 200 }).notNull(),
    i18n_name: jsonb('i18n_name').$type<Record<string, string> | null>().default(null),
    slug: varchar('slug', { length: 100 }).notNull(),
    region: varchar('region', { length: 10 }).default('cn').notNull(),
    logo: text('logo'),
    isSystem: boolean('is_system').default(false).notNull(),
    settings: jsonb('settings').$type<Record<string, unknown>>().default({}),
    status: varchar('status', { length: 20 }).default('active').notNull(),
    ...systemFields,
  },
  (t) => [
    uniqueIndex('uq_tenant_slug').on(t.slug),
  ],
);

/** 租户成员（account ↔ tenant 关联） */
export const memberships = pgTable(
  'admin_memberships',
  {
    id: idPk('membership'),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    username: varchar('username', { length: 100 }),
    name: varchar('name', { length: 100 }).default('').notNull(),
    nickname: varchar('nickname', { length: 100 }),
    i18n_name: jsonb('i18n_name').$type<Record<string, string> | null>().default(null),
    primaryDeptId: text('primary_dept_id'),
    status: varchar('status', { length: 20 }).default('active').notNull(),
    verifiedCredentialVersion: integer('verified_credential_version').default(1).notNull(),
    verifiedPolicyVersion: integer('verified_policy_version').default(1).notNull(),
    ...systemFields,
  },
  (t) => [
    uniqueIndex('uq_member_account_tenant').on(t.accountId, t.tenantId),
    uniqueIndex('uq_member_username_tenant').on(t.tenantId, t.username),
    uniqueIndex('uq_member_tenant_id').on(t.tenantId, t.id),
    index('idx_member_tenant').on(t.tenantId),
  ],
);

/** 会话 / 刷新令牌 */
export const sessions = pgTable(
  'admin_sessions',
  {
    id: idPk('session'),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    refreshTokenHash: text('refresh_token_hash').notNull(),
    currentTenantId: text('current_tenant_id'),
    currentMemberId: text('current_member_id'),
    expiresAt: customTimestamptz('expires_at').notNull(),
    revokedAt: customTimestamptz('revoked_at'),
    lastActiveAt: customTimestamptz('last_active_at').default(sql`CURRENT_TIMESTAMP`).notNull(),
    revokeReason: varchar('revoke_reason', { length: 100 }),
    revokedByAccountId: text('revoked_by_account_id'),
    userAgent: text('user_agent'),
    ip: varchar('ip', { length: 64 }),
    ...systemFields,
  },
  (t) => [
    index('idx_sess_account').on(t.accountId),
    index('idx_sess_account_revoked').on(t.accountId, t.revokedAt),
  ],
);

/** 角色信息表 */
export const roles = pgTable(
  'admin_roles',
  {
    id: idPk('role'),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    code: varchar('code', { length: 64 }).notNull(),
    name: varchar('name', { length: 100 }).notNull(),
    i18n_name: jsonb('i18n_name').$type<Record<string, string> | null>().default(null),
    isSuperAdmin: boolean('is_super_admin').default(false).notNull(),
    isSystem: boolean('is_system').default(false).notNull(),
    status: varchar('status', { length: 20 }).default('active').notNull(),
    description: varchar('description', { length: 255 }),
    dataScope: varchar('data_scope', { length: 20 }).default('all').notNull(),
    customScope: jsonb('custom_scope').$type<Record<string, unknown> | null>().default(null),
    ...systemFields,
  },
  (t) => [
    uniqueIndex('uq_role_tenant_code').on(t.tenantId, t.code),
    uniqueIndex('uq_role_tenant_id').on(t.tenantId, t.id),
    index('idx_role_tenant').on(t.tenantId),
  ],
);

/** 角色权限关联表 */
export const rolePermissions = pgTable(
  'admin_role_permissions',
  {
    id: idPk('rolePermission'),
    tenantId: text('tenant_id').notNull(),
    roleId: text('role_id').notNull(),
    permission: varchar('permission', { length: 128 }).notNull(),
    fieldMode: varchar('field_mode', { length: 20 }),
    ...systemFields,
  },
  (t) => [
    foreignKey({
      columns: [t.tenantId, t.roleId],
      foreignColumns: [roles.tenantId, roles.id],
      name: 'fk_role_permissions_role',
    }).onDelete('cascade'),
    uniqueIndex('uq_rp_tenant_role_perm').on(t.tenantId, t.roleId, t.permission),
    index('idx_rp_tenant_role').on(t.tenantId, t.roleId),
  ],
);

/** 成员角色分配表 */
export const roleAssignments = pgTable(
  'admin_role_assignments',
  {
    id: idPk('roleAssignment'),
    tenantId: text('tenant_id').notNull(),
    roleId: text('role_id').notNull(),
    memberId: text('member_id').notNull(),
    ...systemFields,
  },
  (t) => [
    foreignKey({
      columns: [t.tenantId, t.roleId],
      foreignColumns: [roles.tenantId, roles.id],
      name: 'fk_role_assignments_role',
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.tenantId, t.memberId],
      foreignColumns: [memberships.tenantId, memberships.id],
      name: 'fk_role_assignments_member',
    }).onDelete('cascade'),
    uniqueIndex('uq_ra_tenant_member_role').on(t.tenantId, t.memberId, t.roleId),
    index('idx_ra_tenant_member').on(t.tenantId, t.memberId),
    index('idx_ra_tenant_role').on(t.tenantId, t.roleId),
  ],
);

/** 租户邀请表 */
export const invitations = pgTable(
  'admin_invitations',
  {
    id: idPk('invitation'),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    membershipId: text('membership_id'),
    roles: jsonb('roles').$type<string[]>().default([]).notNull(),
    status: varchar('status', { length: 20 }).default('pending').notNull(),
    expiresAt: customTimestamptz('expires_at').notNull(),
    acceptedAt: customTimestamptz('accepted_at'),
    ...systemFields,
  },
  (t) => [
    index('idx_inv_tenant').on(t.tenantId),
    index('idx_inv_account').on(t.accountId),
    index('idx_inv_status').on(t.tenantId, t.status),
  ],
);

export type AccountRow = typeof accounts.$inferSelect;
export type IdentityRow = typeof identities.$inferSelect;
export type TenantRow = typeof tenants.$inferSelect;
export type MembershipRow = typeof memberships.$inferSelect;
export type SessionRow = typeof sessions.$inferSelect;
export type RoleRow = typeof roles.$inferSelect;
export type RolePermissionRow = typeof rolePermissions.$inferSelect;
export type RoleAssignmentRow = typeof roleAssignments.$inferSelect;
export type InvitationRow = typeof invitations.$inferSelect;

/**
 * 合规层级与独立开关配置表。
 * tenant_id 空 = 平台默认（新租户创建时快照继承，无自定义时也回落于此）；
 * tier 为批量预置层级；overrides 为按字段的独立开关（TOTP/审计/提权/保留天数等）。
 */
export const complianceConfigs = pgTable(
  'admin_compliance_configs',
  {
    id: idPk('complianceConfig'),
    tenantId: text('tenant_id'),
    tier: varchar('tier', { length: 20 }).default('basic').notNull(),
    overrides: jsonb('overrides').$type<ComplianceOverrides>(),
    /** 是否允许各租户独立设置安全等级（仅平台默认行有效；false=各租户锁定跟随平台，原租户配置不删但失效） */
    tenantSelfService: boolean('tenant_self_service').default(true).notNull(),
    createdAt: customTimestamptz('created_at').default(sql`CURRENT_TIMESTAMP`).notNull(),
    updatedAt: customTimestamptz('updated_at').default(sql`CURRENT_TIMESTAMP`).notNull(),
  },
  (t) => [unique('uq_compliance_tenant').on(t.tenantId).nullsNotDistinct()],
);

/**
 * 系统错误日志——不入审计表但需事后复查的系统事件（审计写入失败、认证异常等）。
 */
export const sysErrorLog = pgTable(
  'admin_sys_error_log',
  {
    id: idPk('sysErrorLog'),
    errorType: varchar('error_type', { length: 60 }).notNull(),
    tenantId: text('tenant_id'),
    message: text('message').notNull(),
    detail: jsonb('detail').$type<Record<string, unknown>>(),
    createdAt: customTimestamptz('created_at').default(sql`CURRENT_TIMESTAMP`).notNull(),
  },
  (t) => [index('idx_syserr_type').on(t.errorType, t.createdAt)],
);

/**
 * 登录尝试（H2 登录限速 / SOC 2 CC6.1 防暴力破解）。
 * identifier 只存 sha256 摘要（identifier_hash），不落明文；超过 24h 惰性清理。
 */
export const loginAttempts = pgTable(
  'admin_login_attempts',
  {
    id: idPk('loginAttempt'),
    identifierHash: text('identifier_hash').notNull(),
    accountId: text('account_id'),
    ip: varchar('ip', { length: 64 }),
    success: boolean('success').default(false).notNull(),
    createdAt: customTimestamptz('created_at').default(sql`CURRENT_TIMESTAMP`).notNull(),
  },
  (t) => [
    index('idx_login_attempts_hash_time').on(t.identifierHash, t.createdAt),
    index('idx_login_attempts_ip_time').on(t.ip, t.createdAt),
  ],
);

export type ComplianceConfigRow = typeof complianceConfigs.$inferSelect;
export type SysErrorLogRow = typeof sysErrorLog.$inferSelect;
export type LoginAttemptRow = typeof loginAttempts.$inferSelect;

/**
 * 超管提权（Sudo）会话（限定租户上下文的临时特权提升）。
 */
export const sudoSessions = pgTable(
  'admin_sudo_sessions',
  {
    id: idPk('sudoSession'),
    accountId: text('account_id').notNull(),
    tenantId: text('tenant_id'),
    reason: text('reason').notNull(),
    status: varchar('status', { length: 20 }).default('active').notNull(),
    activatedAt: customTimestamptz('activated_at').default(sql`CURRENT_TIMESTAMP`).notNull(),
    expiresAt: customTimestamptz('expires_at').notNull(),
    deactivatedAt: customTimestamptz('deactivated_at'),
    actorIp: varchar('actor_ip', { length: 64 }),
    createdAt: customTimestamptz('created_at').default(sql`CURRENT_TIMESTAMP`).notNull(),
    updatedAt: customTimestamptz('updated_at').default(sql`CURRENT_TIMESTAMP`).notNull(),
  },
  (t) => [index('idx_sudo_account').on(t.accountId, t.status)],
);

/**
 * 提权（Sudo）审批申请单：开启「sudo 需审批」时，提权先走 bpmn 审批流（approval_sudo）或内核双人互审，
 * 通过后才写 admin_sudo_sessions。
 */
export const sudoRequests = pgTable(
  'admin_sudo_requests',
  {
    id: idPk('sudoRequest'),
    accountId: text('account_id').notNull(),
    memberId: text('member_id'),
    targetTenantId: text('target_tenant_id').notNull(),
    reason: text('reason').notNull(),
    requestedMinutes: integer('requested_minutes'),
    approvalInstId: text('approval_inst_id'),
    procDefKey: text('proc_def_key').default('approval_sudo').notNull(),
    status: varchar('status', { length: 20 }).default('pending').notNull(),
    decidedBy: text('decided_by'),
    decidedAt: customTimestamptz('decided_at'),
    decisionComment: text('decision_comment'),
    sudoSessionId: text('sudo_session_id'),
    createdAt: customTimestamptz('created_at').default(sql`CURRENT_TIMESTAMP`).notNull(),
    updatedAt: customTimestamptz('updated_at').default(sql`CURRENT_TIMESTAMP`).notNull(),
  },
  (t) => [
    uniqueIndex('uk_sudo_req_inst').on(t.approvalInstId),
    index('idx_sudo_req_account').on(t.accountId, t.status),
    index('idx_sudo_req_target').on(t.targetTenantId, t.status),
    index('idx_sudo_req_status').on(t.status, t.createdAt),
  ],
);

export type SudoSessionRow = typeof sudoSessions.$inferSelect;
export type SudoRequestRow = typeof sudoRequests.$inferSelect;

/**
 * 租户菜单布局覆盖快照表（对应动态插件菜单树的租户级排序/分组/显隐覆盖）。
 */
export const tenantMenuLayouts = pgTable(
  'admin_tenant_menu_layouts',
  {
    id: idPk('tenantMenuLayout'),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    menuCode: varchar('menu_code', { length: 100 }).notNull(),
    parentCode: varchar('parent_code', { length: 100 }),
    groupCode: varchar('group_code', { length: 50 }),
    sortOrder: integer('sort_order').default(0).notNull(),
    disabled: boolean('disabled').default(false).notNull(),
    ...systemFields,
  },
  (t) => [
    uniqueIndex('uq_tenant_menu_layout').on(t.tenantId, t.menuCode),
    index('idx_tml_tenant').on(t.tenantId),
  ],
);

export type TenantMenuLayoutRow = typeof tenantMenuLayouts.$inferSelect;
