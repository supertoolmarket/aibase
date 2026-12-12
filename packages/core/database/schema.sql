-- ============================================================================
-- ============================================================================

CREATE TABLE IF NOT EXISTS "admin_accounts" (
	"id" text PRIMARY KEY NOT NULL,
	"primary_identity_id" text,
	"password_hash" text,
	"display_name" varchar(100),
	"avatar" text,
	"is_platform_operator" boolean DEFAULT false NOT NULL,
	"password_reset_required" boolean DEFAULT false NOT NULL,
	"mfa_enabled" boolean DEFAULT false NOT NULL,
	"mfa_secret" text,
	"status" varchar(20) DEFAULT 'active' NOT NULL,
	"credential_version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"updated_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"creator" text,
	"updater" text
);

CREATE TABLE IF NOT EXISTS "admin_identities" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"type" varchar(16) NOT NULL,
	"value" varchar(320) NOT NULL,
	"is_verified" boolean DEFAULT false NOT NULL,
	"is_primary" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"updated_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"creator" text,
	"updater" text
);

CREATE TABLE IF NOT EXISTS "admin_tenants" (
	"id" text PRIMARY KEY NOT NULL,
	"name" varchar(200) NOT NULL,
	"i18n_name" jsonb DEFAULT 'null'::jsonb,
	"slug" varchar(100) NOT NULL,
	"region" varchar(10) DEFAULT 'cn' NOT NULL,
	"logo" text,
	"is_system" boolean DEFAULT false NOT NULL,
	"settings" jsonb DEFAULT '{}'::jsonb,
	"status" varchar(20) DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"updated_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"creator" text,
	"updater" text
);

CREATE TABLE IF NOT EXISTS "admin_memberships" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"tenant_id" text NOT NULL,
	"username" varchar(100),
	"name" varchar(100) DEFAULT '' NOT NULL,
	"nickname" varchar(100),
	"i18n_name" jsonb DEFAULT 'null'::jsonb,
	"primary_dept_id" text,
	"status" varchar(20) DEFAULT 'active' NOT NULL,
	"verified_credential_version" integer DEFAULT 1 NOT NULL,
	"verified_policy_version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"updated_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"creator" text,
	"updater" text
);

CREATE TABLE IF NOT EXISTS "admin_sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"refresh_token_hash" text NOT NULL,
	"current_tenant_id" text,
	"current_member_id" text,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"last_active_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"revoke_reason" varchar(100),
	"revoked_by_account_id" text,
	"user_agent" text,
	"ip" varchar(64),
	"created_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"updated_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"creator" text,
	"updater" text
);

CREATE TABLE IF NOT EXISTS "admin_roles" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"code" varchar(64) NOT NULL,
	"name" varchar(100) NOT NULL,
	"i18n_name" jsonb,
	"is_super_admin" boolean DEFAULT false NOT NULL,
	"is_system" boolean DEFAULT false NOT NULL,
	"status" varchar(20) DEFAULT 'active' NOT NULL,
	"description" varchar(255),
	"created_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"updated_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"creator" text,
	"updater" text
);

CREATE TABLE IF NOT EXISTS "admin_role_permissions" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"role_id" text NOT NULL,
	"permission" varchar(128) NOT NULL,
	"created_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"updated_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"creator" text,
	"updater" text
);

CREATE TABLE IF NOT EXISTS "admin_role_assignments" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"role_id" text NOT NULL,
	"member_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"updated_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"creator" text,
	"updater" text
);

CREATE TABLE IF NOT EXISTS "admin_invitations" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"account_id" text NOT NULL,
	"membership_id" text,
	"roles" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" varchar(20) DEFAULT 'pending' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"accepted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"updated_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"creator" text,
	"updater" text
);

CREATE TABLE IF NOT EXISTS "admin_compliance_configs" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text,
	"tier" varchar(20) DEFAULT 'basic' NOT NULL,
	"overrides" jsonb,
	"tenant_self_service" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"updated_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE IF NOT EXISTS "admin_login_attempts" (
	"id" text PRIMARY KEY NOT NULL,
	"identifier_hash" text NOT NULL,
	"account_id" text,
	"ip" varchar(64),
	"success" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE IF NOT EXISTS "admin_sys_error_log" (
	"id" text PRIMARY KEY NOT NULL,
	"error_type" varchar(60) NOT NULL,
	"tenant_id" text,
	"message" text NOT NULL,
	"detail" jsonb,
	"created_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE IF NOT EXISTS "admin_sudo_sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"tenant_id" text,
	"reason" text NOT NULL,
	"status" varchar(20) DEFAULT 'active' NOT NULL,
	"activated_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"deactivated_at" timestamp with time zone,
	"actor_ip" varchar(64),
	"created_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"updated_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE IF NOT EXISTS "admin_sudo_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"member_id" text,
	"target_tenant_id" text NOT NULL,
	"reason" text NOT NULL,
	"requested_minutes" integer,
	"approval_inst_id" text,
	"proc_def_key" text DEFAULT 'approval_sudo' NOT NULL,
	"status" varchar(20) DEFAULT 'pending' NOT NULL,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"decision_comment" text,
	"sudo_session_id" text,
	"created_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"updated_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

ALTER TABLE "admin_accounts" ADD COLUMN IF NOT EXISTS "credential_version" integer DEFAULT 1 NOT NULL;
ALTER TABLE "admin_memberships" ADD COLUMN IF NOT EXISTS "verified_credential_version" integer DEFAULT 1 NOT NULL;
ALTER TABLE "admin_memberships" ADD COLUMN IF NOT EXISTS "verified_policy_version" integer DEFAULT 1 NOT NULL;
ALTER TABLE "admin_roles" ADD COLUMN IF NOT EXISTS "data_scope" varchar(20) DEFAULT 'all' NOT NULL;
ALTER TABLE "admin_roles" ADD COLUMN IF NOT EXISTS "custom_scope" jsonb;
ALTER TABLE "admin_role_permissions" ADD COLUMN IF NOT EXISTS "field_mode" varchar(20);

CREATE TABLE IF NOT EXISTS "admin_tenant_menu_layouts" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"menu_code" varchar(100) NOT NULL,
	"parent_code" varchar(100),
	"group_code" varchar(50),
	"sort_order" integer DEFAULT 0 NOT NULL,
	"disabled" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"updated_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"creator" text,
	"updater" text
);

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'identities_account_id_accounts_id_fk') THEN
    ALTER TABLE "admin_identities" ADD CONSTRAINT "identities_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "admin_accounts"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'memberships_account_id_accounts_id_fk') THEN
    ALTER TABLE "admin_memberships" ADD CONSTRAINT "memberships_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "admin_accounts"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'memberships_tenant_id_tenants_id_fk') THEN
    ALTER TABLE "admin_memberships" ADD CONSTRAINT "memberships_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "admin_tenants"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_admin_memberships_tenant_id') THEN
    ALTER TABLE "admin_memberships" ADD CONSTRAINT "uq_admin_memberships_tenant_id" UNIQUE ("tenant_id", "id");
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sessions_account_id_accounts_id_fk') THEN
    ALTER TABLE "admin_sessions" ADD CONSTRAINT "sessions_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "admin_accounts"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'roles_tenant_id_tenants_id_fk') THEN
    ALTER TABLE "admin_roles" ADD CONSTRAINT "roles_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "admin_tenants"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_admin_roles_tenant_id') THEN
    ALTER TABLE "admin_roles" ADD CONSTRAINT "uq_admin_roles_tenant_id" UNIQUE ("tenant_id", "id");
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_role_permissions_role') THEN
    ALTER TABLE "admin_role_permissions" ADD CONSTRAINT "fk_role_permissions_role" FOREIGN KEY ("tenant_id", "role_id") REFERENCES "admin_roles"("tenant_id", "id") ON DELETE cascade ON UPDATE no action;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_role_assignments_role') THEN
    ALTER TABLE "admin_role_assignments" ADD CONSTRAINT "fk_role_assignments_role" FOREIGN KEY ("tenant_id", "role_id") REFERENCES "admin_roles"("tenant_id", "id") ON DELETE cascade ON UPDATE no action;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_role_assignments_member') THEN
    ALTER TABLE "admin_role_assignments" ADD CONSTRAINT "fk_role_assignments_member" FOREIGN KEY ("tenant_id", "member_id") REFERENCES "admin_memberships"("tenant_id", "id") ON DELETE cascade ON UPDATE no action;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'invitations_account_id_accounts_id_fk') THEN
    ALTER TABLE "admin_invitations" ADD CONSTRAINT "invitations_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "admin_accounts"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'invitations_tenant_id_tenants_id_fk') THEN
    ALTER TABLE "admin_invitations" ADD CONSTRAINT "invitations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "admin_tenants"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'tenant_menu_layouts_tenant_id_tenants_id_fk') THEN
    ALTER TABLE "admin_tenant_menu_layouts" ADD CONSTRAINT "tenant_menu_layouts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "admin_tenants"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "uq_identity_type_value" ON "admin_identities" USING btree ("type","value");
CREATE INDEX IF NOT EXISTS "idx_identity_account" ON "admin_identities" USING btree ("account_id");
CREATE UNIQUE INDEX IF NOT EXISTS "uq_tenant_slug" ON "admin_tenants" USING btree ("slug");
CREATE UNIQUE INDEX IF NOT EXISTS "uq_member_account_tenant" ON "admin_memberships" USING btree ("account_id","tenant_id");
CREATE UNIQUE INDEX IF NOT EXISTS "uq_member_username_tenant" ON "admin_memberships" USING btree ("tenant_id","username");
CREATE UNIQUE INDEX IF NOT EXISTS "uq_member_tenant_id" ON "admin_memberships" USING btree ("tenant_id","id");
CREATE INDEX IF NOT EXISTS "idx_member_tenant" ON "admin_memberships" USING btree ("tenant_id");
CREATE INDEX IF NOT EXISTS "idx_sess_account" ON "admin_sessions" USING btree ("account_id");
CREATE INDEX IF NOT EXISTS "idx_sess_account_revoked" ON "admin_sessions" USING btree ("account_id","revoked_at");

CREATE UNIQUE INDEX IF NOT EXISTS "uq_role_tenant_code" ON "admin_roles" USING btree ("tenant_id","code");
CREATE UNIQUE INDEX IF NOT EXISTS "uq_role_tenant_id" ON "admin_roles" USING btree ("tenant_id","id");
CREATE INDEX IF NOT EXISTS "idx_role_tenant" ON "admin_roles" USING btree ("tenant_id");

CREATE UNIQUE INDEX IF NOT EXISTS "uq_rp_tenant_role_perm" ON "admin_role_permissions" USING btree ("tenant_id","role_id","permission");
CREATE INDEX IF NOT EXISTS "idx_rp_tenant_role" ON "admin_role_permissions" USING btree ("tenant_id","role_id");

CREATE UNIQUE INDEX IF NOT EXISTS "uq_ra_tenant_member_role" ON "admin_role_assignments" USING btree ("tenant_id","member_id","role_id");
CREATE INDEX IF NOT EXISTS "idx_ra_tenant_member" ON "admin_role_assignments" USING btree ("tenant_id","member_id");
CREATE INDEX IF NOT EXISTS "idx_ra_tenant_role" ON "admin_role_assignments" USING btree ("tenant_id","role_id");

CREATE INDEX IF NOT EXISTS "idx_inv_tenant" ON "admin_invitations" USING btree ("tenant_id");
CREATE INDEX IF NOT EXISTS "idx_inv_account" ON "admin_invitations" USING btree ("account_id");
CREATE INDEX IF NOT EXISTS "idx_inv_status" ON "admin_invitations" USING btree ("tenant_id","status");

DROP INDEX IF EXISTS "uq_compliance_platform_default";
DO $$ BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_index ix
    JOIN pg_class i ON i.oid = ix.indexrelid
    WHERE i.relname = 'uq_compliance_tenant' AND NOT ix.indnullsnotdistinct
  ) THEN
    DROP INDEX "uq_compliance_tenant";
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS "uq_compliance_tenant" ON "admin_compliance_configs" USING btree ("tenant_id") NULLS NOT DISTINCT;
CREATE INDEX IF NOT EXISTS "idx_login_attempts_hash_time" ON "admin_login_attempts" USING btree ("identifier_hash","created_at");
CREATE INDEX IF NOT EXISTS "idx_login_attempts_ip_time" ON "admin_login_attempts" USING btree ("ip","created_at");
CREATE INDEX IF NOT EXISTS "idx_syserr_type" ON "admin_sys_error_log" USING btree ("error_type","created_at");
CREATE INDEX IF NOT EXISTS "idx_sudo_account" ON "admin_sudo_sessions" USING btree ("account_id","status");
CREATE UNIQUE INDEX IF NOT EXISTS "uk_sudo_req_inst" ON "admin_sudo_requests" USING btree ("approval_inst_id");
CREATE INDEX IF NOT EXISTS "idx_sudo_req_account" ON "admin_sudo_requests" USING btree ("account_id","status");
CREATE INDEX IF NOT EXISTS "idx_sudo_req_target" ON "admin_sudo_requests" USING btree ("target_tenant_id","status");
CREATE INDEX IF NOT EXISTS "idx_sudo_req_status" ON "admin_sudo_requests" USING btree ("status","created_at");
CREATE UNIQUE INDEX IF NOT EXISTS "uq_tenant_menu_layout" ON "admin_tenant_menu_layouts" USING btree ("tenant_id","menu_code");
CREATE INDEX IF NOT EXISTS "idx_tml_tenant" ON "admin_tenant_menu_layouts" USING btree ("tenant_id");

COMMENT ON TABLE admin_accounts IS '平台账号（自然人）';
COMMENT ON COLUMN admin_accounts.id IS '主键（acct_ 前缀 base62 ID）';
COMMENT ON COLUMN admin_accounts.primary_identity_id IS '主登录标识 ID（指向 admin_identities.id）';
COMMENT ON COLUMN admin_accounts.password_hash IS '密码哈希（bcrypt）';
COMMENT ON COLUMN admin_accounts.display_name IS '显示名';
COMMENT ON COLUMN admin_accounts.avatar IS '头像 URL';
COMMENT ON COLUMN admin_accounts.is_platform_operator IS '是否平台运营（超管）';
COMMENT ON COLUMN admin_accounts.password_reset_required IS '登录后是否强制修改密码';
COMMENT ON COLUMN admin_accounts.mfa_enabled IS '是否已启用 TOTP 两步验证';
COMMENT ON COLUMN admin_accounts.mfa_secret IS 'TOTP 密钥（AES-256-GCM 加密存储，绝不明文）';
COMMENT ON COLUMN admin_accounts.status IS '账号状态：active | disabled | locked';
COMMENT ON COLUMN admin_accounts.credential_version IS '全局凭据版本号（改密/重置递增）';
COMMENT ON COLUMN admin_accounts.deleted_at IS '软删除时间（null=未删；purge 为物理删除）';
COMMENT ON COLUMN admin_accounts.created_at IS '创建时间';
COMMENT ON COLUMN admin_accounts.updated_at IS '最后更新时间';
COMMENT ON COLUMN admin_accounts.creator IS '创建人（成员 ID，可空=系统/种子）';
COMMENT ON COLUMN admin_accounts.updater IS '最后修改人（成员 ID，可空）';

COMMENT ON TABLE admin_identities IS '登录标识（手机号/邮箱），(type,value) 全局唯一';
COMMENT ON COLUMN admin_identities.id IS '主键（ident_ 前缀 base62 ID）';
COMMENT ON COLUMN admin_identities.account_id IS '所属账号 ID（外键 admin_accounts.id，级联删除）';
COMMENT ON COLUMN admin_identities.type IS '标识类型：phone | email';
COMMENT ON COLUMN admin_identities.value IS '标识值（手机号 / 邮箱）';
COMMENT ON COLUMN admin_identities.is_verified IS '是否已验证';
COMMENT ON COLUMN admin_identities.is_primary IS '是否主标识';
COMMENT ON COLUMN admin_identities.created_at IS '创建时间';
COMMENT ON COLUMN admin_identities.updated_at IS '最后更新时间';
COMMENT ON COLUMN admin_identities.creator IS '创建人（成员 ID）';
COMMENT ON COLUMN admin_identities.updater IS '最后修改人（成员 ID）';

COMMENT ON TABLE admin_tenants IS '租户（多租户隔离根节点）';
COMMENT ON COLUMN admin_tenants.id IS '主键（tnt_ 前缀 base62 ID）';
COMMENT ON COLUMN admin_tenants.name IS '租户名称';
COMMENT ON COLUMN admin_tenants.i18n_name IS '多语言名称（{"zh_cn":"..","en_us":"..","ja_jp":".."}，不含 default）';
COMMENT ON COLUMN admin_tenants.slug IS 'URL 友好标识，唯一';
COMMENT ON COLUMN admin_tenants.region IS '数据驻留区域（cn / eu / us）';
COMMENT ON COLUMN admin_tenants.logo IS '徽标 URL';
COMMENT ON COLUMN admin_tenants.is_system IS '是否为平台超级租户（平台运营所在）';
COMMENT ON COLUMN admin_tenants.settings IS '租户级设置（JSON 自由扩展）';
COMMENT ON COLUMN admin_tenants.status IS '租户状态：active | disabled';
COMMENT ON COLUMN admin_tenants.created_at IS '创建时间';
COMMENT ON COLUMN admin_tenants.updated_at IS '最后更新时间';
COMMENT ON COLUMN admin_tenants.creator IS '创建人（成员 ID）';
COMMENT ON COLUMN admin_tenants.updater IS '最后修改人（成员 ID）';

COMMENT ON TABLE admin_memberships IS '租户成员（account ↔ tenant 关联）';
COMMENT ON COLUMN admin_memberships.id IS '主键（un_ 前缀 base62 ID，unionid）';
COMMENT ON COLUMN admin_memberships.account_id IS '账号 ID（外键 admin_accounts.id，级联删除）';
COMMENT ON COLUMN admin_memberships.tenant_id IS '租户 ID（外键 admin_tenants.id，级联删除）';
COMMENT ON COLUMN admin_memberships.username IS '租户内唯一用户名';
COMMENT ON COLUMN admin_memberships.name IS '成员名称（主数据）';
COMMENT ON COLUMN admin_memberships.nickname IS '显示昵称';
COMMENT ON COLUMN admin_memberships.i18n_name IS '多语言名称（飞书格式，不含 default）';
COMMENT ON COLUMN admin_memberships.primary_dept_id IS '主部门 ID';
COMMENT ON COLUMN admin_memberships.status IS '成员状态：active | invited | disabled';
COMMENT ON COLUMN admin_memberships.verified_credential_version IS '经受租户策略核验的全局凭据版本';
COMMENT ON COLUMN admin_memberships.verified_policy_version IS '经受核验的租户安全策略版本';
COMMENT ON COLUMN admin_memberships.created_at IS '创建时间';
COMMENT ON COLUMN admin_memberships.updated_at IS '最后更新时间';
COMMENT ON COLUMN admin_memberships.creator IS '创建人（成员 ID）';
COMMENT ON COLUMN admin_memberships.updater IS '最后修改人（成员 ID）';

COMMENT ON TABLE admin_sessions IS '会话 / 刷新令牌（有状态可吊销）';
COMMENT ON COLUMN admin_sessions.id IS '主键（sess_ 前缀 base62 ID）';
COMMENT ON COLUMN admin_sessions.account_id IS '账号 ID（外键 admin_accounts.id，级联删除）';
COMMENT ON COLUMN admin_sessions.refresh_token_hash IS 'refresh token 的 SHA-256 哈希';
COMMENT ON COLUMN admin_sessions.current_tenant_id IS '当前操作的租户 ID';
COMMENT ON COLUMN admin_sessions.current_member_id IS '当前操作的成员 ID';
COMMENT ON COLUMN admin_sessions.expires_at IS '过期时间';
COMMENT ON COLUMN admin_sessions.revoked_at IS '吊销时间（null=有效）';
COMMENT ON COLUMN admin_sessions.last_active_at IS '最后活跃时间（访问/刷新时按 60s 节流更新，供“在线/最后活跃”展示与空闲超时判定）';
COMMENT ON COLUMN admin_sessions.revoke_reason IS '吊销原因（self_logout/password_change/admin_kick/switch_tenant/expired/idle_timeout/max_sessions/reuse_detected）';
COMMENT ON COLUMN admin_sessions.revoked_by_account_id IS '吊销操作者账号 ID（本人登出/系统为 null）';
COMMENT ON COLUMN admin_sessions.user_agent IS '登录浏览器 User-Agent';
COMMENT ON COLUMN admin_sessions.ip IS '登录 IP';
COMMENT ON COLUMN admin_sessions.created_at IS '创建时间';
COMMENT ON COLUMN admin_sessions.updated_at IS '最后更新时间';
COMMENT ON COLUMN admin_sessions.creator IS '创建人（成员 ID）';
COMMENT ON COLUMN admin_sessions.updater IS '最后修改人（成员 ID）';

COMMENT ON TABLE admin_roles IS '角色信息表（RBAC 基础角色定义）';
COMMENT ON COLUMN admin_roles.id IS '主键（role_ 前缀 base62 ID）';
COMMENT ON COLUMN admin_roles.tenant_id IS '租户 ID（外键 admin_tenants.id，级联删除）';
COMMENT ON COLUMN admin_roles.code IS '角色编码（租户内唯一，如 admin, manager）';
COMMENT ON COLUMN admin_roles.name IS '角色显示名称';
COMMENT ON COLUMN admin_roles.i18n_name IS '多语言名称（JSONB 格式）';
COMMENT ON COLUMN admin_roles.is_super_admin IS '是否租户超级管理员特权角色（跳过细粒度权限校验）';
COMMENT ON COLUMN admin_roles.is_system IS '是否系统内置保护角色（不可删除）';
COMMENT ON COLUMN admin_roles.status IS '启用状态：active | disabled';
COMMENT ON COLUMN admin_roles.description IS '角色描述备注';
COMMENT ON COLUMN admin_roles.data_scope IS '数据权限范围：all | dept_and_sub | dept | self | custom';
COMMENT ON COLUMN admin_roles.custom_scope IS '自定义数据范围规则（JSONB，data_scope=custom 时生效）';
COMMENT ON COLUMN admin_roles.created_at IS '创建时间';
COMMENT ON COLUMN admin_roles.updated_at IS '最后更新时间';
COMMENT ON COLUMN admin_roles.creator IS '创建人（成员 ID）';
COMMENT ON COLUMN admin_roles.updater IS '最后修改人（成员 ID）';

COMMENT ON TABLE admin_role_permissions IS '角色权限关联表（同租户映射）';
COMMENT ON COLUMN admin_role_permissions.id IS '主键（rp_ 前缀 base62 ID）';
COMMENT ON COLUMN admin_role_permissions.tenant_id IS '所属租户 ID';
COMMENT ON COLUMN admin_role_permissions.role_id IS '角色 ID（复合外键指向 admin_roles）';
COMMENT ON COLUMN admin_role_permissions.permission IS '权限编码（三段式命名空间，如 sys:user:list 或系统保留 *）';
COMMENT ON COLUMN admin_role_permissions.created_at IS '创建时间';
COMMENT ON COLUMN admin_role_permissions.updated_at IS '最后更新时间';
COMMENT ON COLUMN admin_role_permissions.creator IS '创建人（成员 ID）';
COMMENT ON COLUMN admin_role_permissions.updater IS '最后修改人（成员 ID）';

COMMENT ON TABLE admin_role_assignments IS '成员角色分配表（多对多绑定）';
COMMENT ON COLUMN admin_role_assignments.id IS '主键（ra_ 前缀 base62 ID）';
COMMENT ON COLUMN admin_role_assignments.tenant_id IS '所属租户 ID';
COMMENT ON COLUMN admin_role_assignments.role_id IS '角色 ID（复合外键指向 admin_roles）';
COMMENT ON COLUMN admin_role_assignments.member_id IS '成员 ID（复合外键指向 admin_memberships）';
COMMENT ON COLUMN admin_role_assignments.created_at IS '创建时间';
COMMENT ON COLUMN admin_role_assignments.updated_at IS '最后更新时间';
COMMENT ON COLUMN admin_role_assignments.creator IS '创建人（成员 ID）';
COMMENT ON COLUMN admin_role_assignments.updater IS '最后修改人（成员 ID）';

COMMENT ON TABLE admin_invitations IS '租户成员邀请记录表';
COMMENT ON COLUMN admin_invitations.id IS '主键（inv_ 前缀 base62 ID）';
COMMENT ON COLUMN admin_invitations.tenant_id IS '租户 ID（外键 admin_tenants.id，级联删除）';
COMMENT ON COLUMN admin_invitations.account_id IS '受邀全局账号 ID（外键 admin_accounts.id，级联删除）';
COMMENT ON COLUMN admin_invitations.membership_id IS '待激活或已激活成员 ID';
COMMENT ON COLUMN admin_invitations.roles IS '预分配角色列表（JSON 数组）';
COMMENT ON COLUMN admin_invitations.status IS '邀请状态：pending | accepted | canceled | expired';
COMMENT ON COLUMN admin_invitations.expires_at IS '邀请过期时间';
COMMENT ON COLUMN admin_invitations.accepted_at IS '接受时间';
COMMENT ON COLUMN admin_invitations.created_at IS '创建时间';
COMMENT ON COLUMN admin_invitations.updated_at IS '最后更新时间';
COMMENT ON COLUMN admin_invitations.creator IS '创建人（邀请发起人）';
COMMENT ON COLUMN admin_invitations.updater IS '最后修改人';

COMMENT ON TABLE admin_compliance_configs IS '合规配置（tenant_id 空=平台默认，新租户创建时快照继承）';
COMMENT ON COLUMN admin_compliance_configs.id IS '主键（cmpl_ 前缀 base62 ID）';
COMMENT ON COLUMN admin_compliance_configs.tenant_id IS '租户 ID（空=平台默认）';
COMMENT ON COLUMN admin_compliance_configs.tier IS '合规层级：basic | standard | strict';
COMMENT ON COLUMN admin_compliance_configs.overrides IS '按字段独立开关（JSONB：TOTP/审计/提权/保留天数等）';
COMMENT ON COLUMN admin_compliance_configs.tenant_self_service IS '是否允许各租户独立设置安全等级（仅平台默认行 tenant_id 空有效；false=各租户锁定跟随平台默认，原租户配置不删但失效）';
COMMENT ON COLUMN admin_compliance_configs.created_at IS '创建时间';
COMMENT ON COLUMN admin_compliance_configs.updated_at IS '最后更新时间';

COMMENT ON TABLE admin_login_attempts IS '登录尝试（H2 登录限速 / SOC 2 CC6.1 防暴力破解）：按 identifier_hash/IP 计数，24h 惰性清理';
COMMENT ON COLUMN admin_login_attempts.id IS '主键（lat_ 前缀 base62 ID）';
COMMENT ON COLUMN admin_login_attempts.identifier_hash IS '登录标识符 sha256 摘要（不落明文手机号/邮箱）';
COMMENT ON COLUMN admin_login_attempts.account_id IS '关联账号 ID（可空，账号不存在时为 null）';
COMMENT ON COLUMN admin_login_attempts.ip IS '来源 IP（可空）';
COMMENT ON COLUMN admin_login_attempts.success IS '是否成功（true 重置失败计数窗口）';
COMMENT ON COLUMN admin_login_attempts.created_at IS '尝试时间';

COMMENT ON TABLE admin_sys_error_log IS '系统错误日志（不入审计表，供事后复查）';
COMMENT ON COLUMN admin_sys_error_log.id IS '主键（serr_ 前缀 base62 ID）';
COMMENT ON COLUMN admin_sys_error_log.error_type IS '错误类型（如 audit_write_failure / auth_failure）';
COMMENT ON COLUMN admin_sys_error_log.tenant_id IS '关联租户 ID（可空）';
COMMENT ON COLUMN admin_sys_error_log.message IS '错误消息';
COMMENT ON COLUMN admin_sys_error_log.detail IS '结构化上下文（JSONB）';
COMMENT ON COLUMN admin_sys_error_log.created_at IS '创建时间';

COMMENT ON TABLE admin_sudo_sessions IS '超管提权（Sudo）会话';
COMMENT ON COLUMN admin_sudo_sessions.id IS '主键（sudo_ 前缀 base62 ID）';
COMMENT ON COLUMN admin_sudo_sessions.account_id IS '提权账号 ID';
COMMENT ON COLUMN admin_sudo_sessions.tenant_id IS '提权租户 ID';
COMMENT ON COLUMN admin_sudo_sessions.reason IS '提权原因（必填）';
COMMENT ON COLUMN admin_sudo_sessions.status IS '状态：active | expired | deactivated | closed';
COMMENT ON COLUMN admin_sudo_sessions.activated_at IS '提权生效时间';
COMMENT ON COLUMN admin_sudo_sessions.expires_at IS '过期时间（到期自动失效）';
COMMENT ON COLUMN admin_sudo_sessions.deactivated_at IS '手动关闭时间（null=未关闭）';
COMMENT ON COLUMN admin_sudo_sessions.actor_ip IS '提权来源 IP';
COMMENT ON COLUMN admin_sudo_sessions.created_at IS '创建时间';
COMMENT ON COLUMN admin_sudo_sessions.updated_at IS '最后更新时间';

COMMENT ON TABLE admin_sudo_requests IS '提权（Sudo）审批申请单：开启「sudo 需审批」时，提权先走 bpmn 审批流（approval_sudo）或内核双人互审，通过后才写 admin_sudo_sessions';
COMMENT ON COLUMN admin_sudo_requests.id IS '主键（sudoq_ 前缀 base62 ID）';
COMMENT ON COLUMN admin_sudo_requests.account_id IS '申请人账号 ID';
COMMENT ON COLUMN admin_sudo_requests.member_id IS '申请人在平台租户的成员 ID（消息/展示用，可空）';
COMMENT ON COLUMN admin_sudo_requests.target_tenant_id IS '被提权（目标）租户 ID';
COMMENT ON COLUMN admin_sudo_requests.reason IS '提权原因（自定义表单字段）';
COMMENT ON COLUMN admin_sudo_requests.requested_minutes IS '申请时长（分钟，空=用平台默认上限）';
COMMENT ON COLUMN admin_sudo_requests.approval_inst_id IS '引擎流程实例 ID（引用不直读引擎表）';
COMMENT ON COLUMN admin_sudo_requests.proc_def_key IS '审批流程 key（默认 approval_sudo）';
COMMENT ON COLUMN admin_sudo_requests.status IS '状态：pending 审批中 | approved 已通过待提权 | rejected 已驳回 | cancelled 已撤回 | elevated 已提权 | expired 已过期';
COMMENT ON COLUMN admin_sudo_requests.decided_by IS '审批人（账号 ID）';
COMMENT ON COLUMN admin_sudo_requests.decided_at IS '决策时间';
COMMENT ON COLUMN admin_sudo_requests.decision_comment IS '审批意见';
COMMENT ON COLUMN admin_sudo_requests.sudo_session_id IS '通过后生成的提权会话 ID（admin_sudo_sessions.id）';
COMMENT ON COLUMN admin_sudo_requests.created_at IS '创建时间';
COMMENT ON COLUMN admin_sudo_requests.updated_at IS '最后更新时间';

COMMENT ON COLUMN admin_role_permissions.field_mode IS '字段权限模式（field:* 权限点专用）：editable | readonly | hidden';

COMMENT ON TABLE admin_tenant_menu_layouts IS '租户菜单布局覆盖快照（行=该租户对动态菜单顺序/分组/显隐的覆盖）';
COMMENT ON COLUMN admin_tenant_menu_layouts.id IS '主键（tml_ 前缀 base62 ID）';
COMMENT ON COLUMN admin_tenant_menu_layouts.tenant_id IS '租户 ID（外键 admin_tenants.id，级联删除）';
COMMENT ON COLUMN admin_tenant_menu_layouts.menu_code IS '菜单编码（对应前端动态菜单树节点 code）';
COMMENT ON COLUMN admin_tenant_menu_layouts.parent_code IS '覆盖父菜单编码（空=根菜单）';
COMMENT ON COLUMN admin_tenant_menu_layouts.group_code IS '覆盖侧边栏分组 key（仅根菜单用）';
COMMENT ON COLUMN admin_tenant_menu_layouts.sort_order IS '覆盖排序序号';
COMMENT ON COLUMN admin_tenant_menu_layouts.disabled IS '租户级禁用：true 时本租户隐藏该菜单及其后代';
COMMENT ON COLUMN admin_tenant_menu_layouts.created_at IS '创建时间';
COMMENT ON COLUMN admin_tenant_menu_layouts.updated_at IS '最后更新时间';
COMMENT ON COLUMN admin_tenant_menu_layouts.creator IS '创建人（成员 ID）';
COMMENT ON COLUMN admin_tenant_menu_layouts.updater IS '最后修改人（成员 ID）';


-- ============================================================================
-- ============================================================================

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'admin2_app_user') THEN
    CREATE ROLE admin2_app_user WITH NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  ELSE
    ALTER ROLE admin2_app_user WITH NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'admin2_scheduler_worker') THEN
    CREATE ROLE admin2_scheduler_worker WITH NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  ELSE
    ALTER ROLE admin2_scheduler_worker WITH NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END $$;

GRANT USAGE ON SCHEMA public TO admin2_app_user;
GRANT USAGE ON SCHEMA public TO admin2_scheduler_worker;

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM admin2_app_user;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM admin2_app_user;
REVOKE ALL ON ALL ROUTINES IN SCHEMA public FROM admin2_app_user;

GRANT SELECT ON "admin_tenants" TO admin2_app_user;

GRANT SELECT (id, display_name, avatar, status, created_at, updated_at) ON "admin_accounts" TO admin2_app_user;
REVOKE UPDATE (display_name, avatar, updated_at) ON "admin_accounts" FROM admin2_app_user;
REVOKE UPDATE, INSERT, DELETE, TRUNCATE ON "admin_accounts" FROM admin2_app_user;

CREATE OR REPLACE VIEW "v_admin_accounts_public" AS
SELECT id, display_name, avatar, status, created_at, updated_at
FROM "admin_accounts";
COMMENT ON VIEW "v_admin_accounts_public" IS '账号公开展示只读视图（物理隔离敏感列，供业务插件安全查询）';
GRANT SELECT ON "v_admin_accounts_public" TO admin2_app_user;

GRANT SELECT ON "admin_identities" TO admin2_app_user;

GRANT SELECT ON "admin_memberships" TO admin2_app_user;

GRANT SELECT ON "admin_roles" TO admin2_app_user;
GRANT SELECT ON "admin_role_permissions" TO admin2_app_user;
GRANT SELECT ON "admin_role_assignments" TO admin2_app_user;
GRANT SELECT ON "admin_invitations" TO admin2_app_user;
GRANT SELECT ON "admin_compliance_configs" TO admin2_app_user;
GRANT SELECT, INSERT, UPDATE ON "admin_sudo_sessions" TO admin2_app_user;
GRANT SELECT, INSERT, UPDATE ON "admin_sudo_requests" TO admin2_app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON "admin_tenant_menu_layouts" TO admin2_app_user;

REVOKE ALL ON "admin_sessions" FROM admin2_app_user;

GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO admin2_app_user;

REVOKE ALL ON ALL ROUTINES IN SCHEMA public FROM PUBLIC, admin2_app_user;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON ROUTINES FROM PUBLIC, admin2_app_user;

CREATE TABLE IF NOT EXISTS "admin_internal_context_keys" (
  "key_id" VARCHAR(32) PRIMARY KEY,
  "secret" VARCHAR(64) NOT NULL
);
REVOKE ALL ON "admin_internal_context_keys" FROM PUBLIC;
REVOKE ALL ON "admin_internal_context_keys" FROM admin2_app_user;

CREATE TABLE IF NOT EXISTS "admin_internal_session_validators" (
  "plugin_name" TEXT PRIMARY KEY,
  "validator_func" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP NOT NULL
);
COMMENT ON TABLE admin_internal_session_validators IS '内核应用会话探活验证器动态注册表';
COMMENT ON COLUMN admin_internal_session_validators.plugin_name IS '插件包名或唯一标识';
COMMENT ON COLUMN admin_internal_session_validators.validator_func IS '安全限定探活函数指针 (如 schema.fn_xxx)';
COMMENT ON COLUMN admin_internal_session_validators.created_at IS '注册时间戳';
REVOKE ALL ON "admin_internal_session_validators" FROM PUBLIC;
REVOKE ALL ON "admin_internal_session_validators" FROM admin2_app_user;

CREATE OR REPLACE FUNCTION fn_admin2_is_session_active(p_session_id VARCHAR)
RETURNS BOOLEAN
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  v_active BOOLEAN := false;
  v_rec RECORD;
  v_func_reg REGPROC;
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM admin_sessions
    WHERE id = p_session_id AND revoked_at IS NULL AND expires_at > clock_timestamp()
  ) INTO v_active;
  IF v_active THEN RETURN TRUE; END IF;

  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'admin_internal_session_validators') THEN
    FOR v_rec IN SELECT validator_func FROM admin_internal_session_validators LOOP
      SELECT to_regprocedure(v_rec.validator_func || '(varchar)') INTO v_func_reg;
      IF v_func_reg IS NOT NULL THEN
        EXECUTE format('SELECT %s($1)', v_rec.validator_func) INTO v_active USING p_session_id;
        IF v_active THEN RETURN TRUE; END IF;
      END IF;
    END LOOP;
  END IF;

  RETURN FALSE;
END;
$$;

REVOKE ALL ON FUNCTION fn_admin2_is_session_active(VARCHAR) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fn_admin2_is_session_active(VARCHAR) TO admin2_app_user;

CREATE OR REPLACE FUNCTION fn_admin2_ensure_system_session(
  p_worker_id VARCHAR,
  p_tenant_id VARCHAR,
  p_expires_at_epoch BIGINT,
  p_signature VARCHAR
)
RETURNS VARCHAR
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE plpgsql
AS $$
DECLARE
  v_secret VARCHAR;
  v_expected VARCHAR;
  v_session_id VARCHAR;
  v_now BIGINT;
BEGIN
  IF p_worker_id IS NULL OR p_worker_id = '' OR p_tenant_id IS NULL OR p_tenant_id = '' THEN
    RAISE EXCEPTION 'Worker ID and Tenant ID must not be empty';
  END IF;

  v_now := EXTRACT(EPOCH FROM clock_timestamp())::BIGINT;
  IF p_expires_at_epoch IS NULL OR p_expires_at_epoch <= v_now THEN
    RAISE EXCEPTION 'System worker capability expired or invalid expiry timestamp';
  END IF;

  SELECT secret INTO v_secret FROM admin_internal_context_keys WHERE key_id = 'primary';
  IF v_secret IS NULL OR v_secret = '' THEN
    RAISE EXCEPTION 'Internal context key secret not configured';
  END IF;

  v_expected := md5('worker::' || p_worker_id || '::' || p_tenant_id || '::' || p_expires_at_epoch::text || '::' || v_secret);
  IF p_signature IS NULL OR p_signature != v_expected THEN
    RAISE EXCEPTION 'Unauthorized system worker signature';
  END IF;

  v_session_id := 'sys_worker_' || p_worker_id || '_' || p_tenant_id;

  INSERT INTO admin_accounts (id, display_name, status, created_at, updated_at)
  VALUES ('acct_system_worker', 'System Worker', 'active', clock_timestamp(), clock_timestamp())
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO admin_sessions (
    id, account_id, refresh_token_hash, current_tenant_id, current_member_id, expires_at, last_active_at, created_at, updated_at
  )
  VALUES (
    v_session_id, 'acct_system_worker', 'sys_hash', p_tenant_id, 'mem_system_worker',
    to_timestamp(p_expires_at_epoch), clock_timestamp(), clock_timestamp(), clock_timestamp()
  )
  ON CONFLICT (id) DO UPDATE SET
    last_active_at = clock_timestamp(),
    expires_at = to_timestamp(p_expires_at_epoch),
    updated_at = clock_timestamp()
  WHERE admin_sessions.account_id = 'acct_system_worker'
    AND admin_sessions.current_tenant_id = p_tenant_id;

  RETURN v_session_id;
END;
$$;

REVOKE ALL ON FUNCTION fn_admin2_ensure_system_session(VARCHAR, VARCHAR, BIGINT, VARCHAR) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fn_admin2_ensure_system_session(VARCHAR, VARCHAR, BIGINT, VARCHAR) TO admin2_app_user;

CREATE OR REPLACE FUNCTION fn_admin2_verify_job_execution(
  p_table_prefix VARCHAR,
  p_job_id VARCHAR,
  p_lock_token VARCHAR,
  p_lock_owner VARCHAR,
  p_tenant_id VARCHAR
)
RETURNS VARCHAR
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE plpgsql
AS $$
DECLARE
  v_table_name VARCHAR;
  v_db_tenant_id VARCHAR;
  v_status VARCHAR;
  v_lock_until TIMESTAMPTZ;
  v_lock_token VARCHAR;
  v_lock_owner VARCHAR;
  v_query TEXT;
BEGIN
  IF p_table_prefix IS NULL OR p_table_prefix NOT IN ('bpmn_sch_', 'admin_sch_') THEN
    RAISE EXCEPTION 'Invalid scheduler table prefix: %', p_table_prefix;
  END IF;

  IF p_job_id IS NULL OR p_job_id = '' THEN
    RAISE EXCEPTION 'Job ID must not be empty';
  END IF;

  IF p_lock_token IS NULL OR p_lock_token = '' THEN
    RAISE EXCEPTION 'Lock token must not be empty';
  END IF;

  IF p_tenant_id IS NULL OR p_tenant_id = '' THEN
    RAISE EXCEPTION 'Tenant ID must not be empty';
  END IF;

  v_table_name := quote_ident(p_table_prefix || 'job');

  v_query := 'SELECT tenant_id, status, lock_token, lock_owner, lock_until FROM ' || v_table_name || ' WHERE id = $1';
  EXECUTE v_query INTO v_db_tenant_id, v_status, v_lock_token, v_lock_owner, v_lock_until USING p_job_id;

  IF v_status IS NULL THEN
    RAISE EXCEPTION 'Job % not found in scheduler table %', p_job_id, v_table_name;
  END IF;

  IF v_status <> 'LOCKED' THEN
    RAISE EXCEPTION 'Job % is not in LOCKED status (current: %)', p_job_id, v_status;
  END IF;

  IF v_lock_token IS NULL OR v_lock_token <> p_lock_token THEN
    RAISE EXCEPTION 'Job % lock token mismatch (claim rejected)', p_job_id;
  END IF;

  IF p_lock_owner IS NOT NULL AND p_lock_owner <> '' AND v_lock_owner IS NOT NULL AND v_lock_owner <> p_lock_owner THEN
    RAISE EXCEPTION 'Job % lock owner mismatch (expected: %, actual: %)', p_job_id, p_lock_owner, v_lock_owner;
  END IF;

  IF v_lock_until IS NULL OR v_lock_until <= clock_timestamp() THEN
    RAISE EXCEPTION 'Job % lock lease has expired at % (now: %)', p_job_id, v_lock_until, clock_timestamp();
  END IF;

  IF v_db_tenant_id IS NULL OR v_db_tenant_id = '' THEN
    RAISE EXCEPTION 'Job % has no authoritative tenant_id assigned', p_job_id;
  END IF;

  IF v_db_tenant_id <> p_tenant_id THEN
    RAISE EXCEPTION 'Job % tenant mismatch (job tenant: %, requested: %)', p_job_id, v_db_tenant_id, p_tenant_id;
  END IF;

  RETURN v_db_tenant_id;
END;
$$;

REVOKE ALL ON FUNCTION fn_admin2_verify_job_execution(VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR) FROM PUBLIC;
REVOKE ALL ON FUNCTION fn_admin2_verify_job_execution(VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR) FROM admin2_app_user;
GRANT EXECUTE ON FUNCTION fn_admin2_verify_job_execution(VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR) TO admin2_scheduler_worker;

CREATE OR REPLACE FUNCTION fn_admin2_authorize_job_tx(
  p_table_prefix VARCHAR,
  p_job_id VARCHAR,
  p_lock_token VARCHAR,
  p_lock_owner VARCHAR,
  p_tenant_id VARCHAR
)
RETURNS VARCHAR
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE plpgsql
AS $$
DECLARE
  v_verified_tenant VARCHAR;
  v_secret VARCHAR;
  v_job_auth VARCHAR;
BEGIN
  IF current_setting('app.current_tenant_id', true) IS NOT NULL AND
     current_setting('app.current_tenant_id', true) <> '' AND
     current_setting('app.current_tenant_id', true) <> p_tenant_id THEN
    RAISE EXCEPTION 'Tenant mismatch: current context is %, requested %',
      current_setting('app.current_tenant_id', true), p_tenant_id;
  END IF;

  v_verified_tenant := fn_admin2_verify_job_execution(p_table_prefix, p_job_id, p_lock_token, p_lock_owner, p_tenant_id);

  SELECT secret INTO v_secret FROM admin_internal_context_keys WHERE key_id = 'primary';
  IF v_secret IS NULL THEN
    RAISE EXCEPTION 'Internal security key not initialized';
  END IF;

  v_job_auth := md5('job_auth::' || v_verified_tenant || '::' || p_table_prefix || '::' || p_job_id || '::' || txid_current()::text || '::' || v_secret);

  PERFORM set_config('app.authorized_job_id', p_job_id, true);
  PERFORM set_config('app.authorized_job_table_prefix', p_table_prefix, true);
  PERFORM set_config('app.job_tx_auth', v_job_auth, true);

  RETURN v_verified_tenant;
END;
$$;

COMMENT ON FUNCTION fn_admin2_authorize_job_tx(VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR) IS '受控调度单作业事务级执行授权函数 (SECURITY DEFINER：核验锁凭据后建立不可伪造的事务级加密签名授权)';

REVOKE ALL ON FUNCTION fn_admin2_authorize_job_tx(VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fn_admin2_authorize_job_tx(VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR) TO admin2_app_user;
GRANT EXECUTE ON FUNCTION fn_admin2_authorize_job_tx(VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR) TO admin2_scheduler_worker;

CREATE OR REPLACE FUNCTION fn_admin2_is_job_tx_authorized(
  p_table_prefix VARCHAR,
  p_job_id VARCHAR,
  p_tenant_id VARCHAR
)
RETURNS BOOLEAN
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  v_authorized_job VARCHAR;
  v_authorized_prefix VARCHAR;
  v_auth VARCHAR;
  v_secret VARCHAR;
  v_expected VARCHAR;
BEGIN
  v_authorized_job := current_setting('app.authorized_job_id', true);
  v_authorized_prefix := current_setting('app.authorized_job_table_prefix', true);
  v_auth := current_setting('app.job_tx_auth', true);

  IF v_authorized_job IS NULL OR v_authorized_job = '' OR
     v_authorized_prefix IS NULL OR v_authorized_prefix = '' OR
     v_auth IS NULL OR v_auth = '' THEN
    RETURN FALSE;
  END IF;

  IF v_authorized_job <> p_job_id OR v_authorized_prefix <> p_table_prefix THEN
    RETURN FALSE;
  END IF;

  SELECT secret INTO v_secret FROM admin_internal_context_keys WHERE key_id = 'primary';
  IF v_secret IS NULL THEN
    RETURN FALSE;
  END IF;

  v_expected := md5('job_auth::' || COALESCE(p_tenant_id, '') || '::' || p_table_prefix || '::' || p_job_id || '::' || txid_current()::text || '::' || v_secret);
  RETURN (v_auth = v_expected);
END;
$$;

COMMENT ON FUNCTION fn_admin2_is_job_tx_authorized(VARCHAR, VARCHAR, VARCHAR) IS '受控调度单作业事务级执行授权核验函数 (SECURITY DEFINER：校验当前事务是否持有对指定作业的有效执行授权)';

REVOKE ALL ON FUNCTION fn_admin2_is_job_tx_authorized(VARCHAR, VARCHAR, VARCHAR) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fn_admin2_is_job_tx_authorized(VARCHAR, VARCHAR, VARCHAR) TO admin2_app_user;
GRANT EXECUTE ON FUNCTION fn_admin2_is_job_tx_authorized(VARCHAR, VARCHAR, VARCHAR) TO admin2_scheduler_worker;

CREATE OR REPLACE FUNCTION fn_bpmn_resolve_job_tenant(p_job_id VARCHAR)
RETURNS VARCHAR
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  v_tenant VARCHAR;
BEGIN
  IF p_job_id IS NULL OR p_job_id = '' THEN
    RETURN NULL;
  END IF;

  BEGIN
    SELECT tenant_id INTO v_tenant
      FROM bpm_job_trace
     WHERE job_id = p_job_id OR previous_job_id = p_job_id OR next_job_id = p_job_id
     ORDER BY occurred_at DESC
     LIMIT 1;
    IF v_tenant IS NOT NULL AND v_tenant <> '' THEN
      RETURN v_tenant;
    END IF;
  EXCEPTION WHEN undefined_table THEN
  END;

  BEGIN
    SELECT tenant_id INTO v_tenant
      FROM bpm_ops_incident
     WHERE job_id = p_job_id
     LIMIT 1;
    IF v_tenant IS NOT NULL AND v_tenant <> '' THEN
      RETURN v_tenant;
    END IF;
  EXCEPTION WHEN undefined_table THEN
  END;

  BEGIN
    SELECT p.tenant_id INTO v_tenant
      FROM bpm_job_ref r
      JOIN bpm_hi_proc_inst p ON r.process_instance_id = p.id
     WHERE r.job_id = p_job_id
     LIMIT 1;
    IF v_tenant IS NOT NULL AND v_tenant <> '' THEN
      RETURN v_tenant;
    END IF;
  EXCEPTION WHEN undefined_table THEN
  END;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION fn_bpmn_resolve_job_tenant(VARCHAR) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fn_bpmn_resolve_job_tenant(VARCHAR) TO admin2_app_user;
GRANT EXECUTE ON FUNCTION fn_bpmn_resolve_job_tenant(VARCHAR) TO admin2_scheduler_worker;

CREATE OR REPLACE FUNCTION fn_admin2_verify_security_context(
  p_tenant_id VARCHAR,
  p_account_id VARCHAR,
  p_session_id VARCHAR,
  p_timestamp VARCHAR,
  p_token VARCHAR
)
RETURNS BOOLEAN
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  v_secret VARCHAR;
  v_expected VARCHAR;
  v_ts BIGINT;
  v_now BIGINT;
BEGIN
  IF p_token IS NULL OR p_token = '' OR p_timestamp IS NULL OR p_timestamp = '' THEN
    RETURN FALSE;
  END IF;

  IF p_session_id IS NULL OR p_session_id = '' THEN
    RETURN FALSE;
  END IF;

  BEGIN
    v_ts := p_timestamp::BIGINT;
  EXCEPTION WHEN OTHERS THEN
    RETURN FALSE;
  END;

  v_now := EXTRACT(EPOCH FROM clock_timestamp())::BIGINT;
  IF ABS(v_now - v_ts) > 60 THEN
    RETURN FALSE;
  END IF;

  IF NOT fn_admin2_is_session_active(p_session_id) THEN
    RETURN FALSE;
  END IF;

  SELECT secret INTO v_secret FROM admin_internal_context_keys WHERE key_id = 'primary';
  IF v_secret IS NULL THEN
    RETURN FALSE;
  END IF;

  v_expected := md5(COALESCE(p_tenant_id, '') || '::' || COALESCE(p_account_id, '') || '::' || p_session_id || '::' || p_timestamp || '::' || v_secret);
  RETURN (p_token = v_expected);
END;
$$;

REVOKE ALL ON FUNCTION fn_admin2_verify_security_context(VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fn_admin2_verify_security_context(VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR) TO admin2_app_user;

CREATE OR REPLACE FUNCTION fn_admin2_set_security_context(
  p_tenant_id VARCHAR,
  p_account_id VARCHAR,
  p_session_id VARCHAR,
  p_timestamp VARCHAR,
  p_token VARCHAR
)
RETURNS VOID
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
AS $$
DECLARE
  v_secret VARCHAR;
  v_tx_auth VARCHAR;
BEGIN
  IF p_session_id IS NULL OR p_session_id = '' THEN
    RAISE EXCEPTION 'UNAUTHORIZED: 租户安全上下文必须绑定有效会话';
  END IF;

  IF NOT fn_admin2_is_session_active(p_session_id) THEN
    RAISE EXCEPTION 'UNAUTHORIZED: 会话已失效或被吊销';
  END IF;

  IF NOT fn_admin2_verify_security_context(p_tenant_id, p_account_id, p_session_id, p_timestamp, p_token) THEN
    RAISE EXCEPTION 'UNAUTHORIZED: 无效或已过期的安全签名';
  END IF;

  SELECT secret INTO v_secret FROM admin_internal_context_keys WHERE key_id = 'primary';
  IF v_secret IS NULL THEN
    RAISE EXCEPTION 'INTERNAL_ERROR: 安全上下文密钥未就绪';
  END IF;

  v_tx_auth := md5(COALESCE(p_tenant_id, '') || '::' || p_account_id || '::' || p_session_id || '::' || txid_current()::text || '::' || v_secret);

  PERFORM set_config('app.current_tenant_id', COALESCE(p_tenant_id, ''), true);
  PERFORM set_config('app.current_account_id', COALESCE(p_account_id, ''), true);
  PERFORM set_config('app.current_session_id', COALESCE(p_session_id, ''), true);
  PERFORM set_config('app.tx_auth', v_tx_auth, true);
END;
$$;

REVOKE ALL ON FUNCTION fn_admin2_set_security_context(VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fn_admin2_set_security_context(VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR) TO admin2_app_user;

-- A Sudo visit is authorization to access one tenant, not membership.
CREATE OR REPLACE FUNCTION fn_admin2_has_live_tenant_sudo(p_tenant_id VARCHAR, p_account_id VARCHAR, p_session_id VARCHAR)
RETURNS BOOLEAN
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE sql
STABLE
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.admin_sessions s
      JOIN public.admin_accounts a ON a.id = s.account_id
      JOIN public.admin_tenants t ON t.id = s.current_tenant_id
      JOIN public.admin_sudo_sessions g ON g.account_id = s.account_id AND g.tenant_id = s.current_tenant_id
     WHERE s.id = p_session_id AND s.account_id = p_account_id AND s.current_tenant_id = p_tenant_id
       AND s.current_member_id IS NULL AND s.revoked_at IS NULL AND s.expires_at > clock_timestamp()
       AND a.is_platform_operator AND a.status = 'active' AND a.deleted_at IS NULL AND NOT a.password_reset_required
       AND t.status = 'active' AND NOT t.is_system AND t.slug <> 'platform'
       AND g.status = 'active' AND g.expires_at > clock_timestamp()
       AND EXISTS (SELECT 1 FROM public.admin_memberships m JOIN public.admin_tenants pt ON pt.id=m.tenant_id
                   WHERE m.account_id=a.id AND m.status='active' AND pt.status='active' AND pt.is_system AND pt.slug='platform')
  );
$$;
REVOKE ALL ON FUNCTION fn_admin2_has_live_tenant_sudo(VARCHAR, VARCHAR, VARCHAR) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fn_admin2_has_live_tenant_sudo(VARCHAR, VARCHAR, VARCHAR) TO admin2_app_user;

CREATE OR REPLACE FUNCTION fn_admin2_is_context_authorized()
RETURNS BOOLEAN
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  v_tenant VARCHAR;
  v_account VARCHAR;
  v_session VARCHAR;
  v_auth VARCHAR;
  v_secret VARCHAR;
  v_expected VARCHAR;
BEGIN
  v_tenant := current_setting('app.current_tenant_id', true);
  v_account := current_setting('app.current_account_id', true);
  v_session := current_setting('app.current_session_id', true);
  v_auth := current_setting('app.tx_auth', true);

  IF v_account IS NULL OR v_account = '' OR v_session IS NULL OR v_session = '' OR v_auth IS NULL OR v_auth = '' THEN
    RETURN FALSE;
  END IF;

  IF NOT fn_admin2_is_session_active(v_session) THEN
    RETURN FALSE;
  END IF;

  -- Memberless authenticated user sessions are usable only while the
  -- exact account/tenant grant is active. Other validated system sessions retain
  -- their existing signed-context contract.
  IF EXISTS (SELECT 1 FROM admin_sessions WHERE id=v_session AND current_member_id IS NULL) THEN
    IF NOT fn_admin2_has_live_tenant_sudo(v_tenant,v_account,v_session) THEN RETURN FALSE; END IF;
  END IF;

  SELECT secret INTO v_secret FROM admin_internal_context_keys WHERE key_id = 'primary';
  IF v_secret IS NULL THEN
    RETURN FALSE;
  END IF;

  v_expected := md5(COALESCE(v_tenant, '') || '::' || v_account || '::' || v_session || '::' || txid_current()::text || '::' || v_secret);
  RETURN (v_auth = v_expected);
END;
$$;

REVOKE ALL ON FUNCTION fn_admin2_is_context_authorized() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fn_admin2_is_context_authorized() TO admin2_app_user;

ALTER TABLE "admin_memberships" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "admin_memberships" NO FORCE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION fn_admin2_is_member_of_tenant(p_tenant_id VARCHAR, p_account_id VARCHAR)
RETURNS BOOLEAN
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql
STABLE
AS $$
BEGIN
  IF p_account_id LIKE 'sys:%' THEN
    RETURN TRUE;
  END IF;

  RETURN EXISTS (
    SELECT 1 FROM admin_memberships
    WHERE tenant_id = p_tenant_id AND account_id = p_account_id AND status = 'active'
  );
END;
$$;

REVOKE ALL ON FUNCTION fn_admin2_is_member_of_tenant(VARCHAR, VARCHAR) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fn_admin2_is_member_of_tenant(VARCHAR, VARCHAR) TO admin2_app_user;

CREATE OR REPLACE FUNCTION fn_admin2_can_access_tenant(p_tenant_id VARCHAR,p_account_id VARCHAR)
RETURNS BOOLEAN
SECURITY DEFINER
SET search_path = public, pg_temp
LANGUAGE sql
STABLE
AS $$
  SELECT fn_admin2_is_member_of_tenant(p_tenant_id,p_account_id)
     OR fn_admin2_has_live_tenant_sudo(p_tenant_id,p_account_id,current_setting('app.current_session_id',true)::varchar);
$$;
REVOKE ALL ON FUNCTION fn_admin2_can_access_tenant(VARCHAR, VARCHAR) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fn_admin2_can_access_tenant(VARCHAR, VARCHAR) TO admin2_app_user;

DROP POLICY IF EXISTS "memberships_tenant_isolation" ON "admin_memberships";
CREATE POLICY "memberships_tenant_isolation" ON "admin_memberships"
  AS RESTRICTIVE
  FOR ALL
  USING (
    fn_admin2_is_context_authorized()
    AND
    (
      (
        current_setting('app.current_account_id', true) IS NOT NULL
        AND current_setting('app.current_account_id', true) <> ''
        AND account_id = current_setting('app.current_account_id', true)
      )
      OR
      (
        current_setting('app.current_tenant_id', true) IS NOT NULL
        AND current_setting('app.current_tenant_id', true) <> ''
        AND tenant_id = current_setting('app.current_tenant_id', true)
        AND fn_admin2_can_access_tenant(
          current_setting('app.current_tenant_id', true)::varchar,
          current_setting('app.current_account_id', true)::varchar
        )
      )
    )
  );

DROP POLICY IF EXISTS "memberships_permissive_base" ON "admin_memberships";
CREATE POLICY "memberships_permissive_base" ON "admin_memberships"
  FOR ALL
  USING (true);

ALTER TABLE "admin_sessions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "admin_sessions" NO FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "sessions_tenant_isolation" ON "admin_sessions";
CREATE POLICY "sessions_tenant_isolation" ON "admin_sessions"
  AS RESTRICTIVE
  FOR ALL
  USING (
    (
      current_setting('app.current_tenant_id', true) IS NOT NULL
      AND current_setting('app.current_tenant_id', true) <> ''
      AND current_tenant_id = current_setting('app.current_tenant_id', true)
    )
    OR
    (
      current_setting('app.current_account_id', true) IS NOT NULL
      AND current_setting('app.current_account_id', true) <> ''
      AND account_id = current_setting('app.current_account_id', true)
    )
  )
  WITH CHECK (
    (
      current_setting('app.current_account_id', true) IS NOT NULL
      AND current_setting('app.current_account_id', true) <> ''
      AND account_id = current_setting('app.current_account_id', true)
    )
    AND
    (
      current_tenant_id IS NULL
      OR (
        current_setting('app.current_tenant_id', true) IS NOT NULL
        AND current_setting('app.current_tenant_id', true) <> ''
        AND current_tenant_id = current_setting('app.current_tenant_id', true)
      )
    )
  );

DROP POLICY IF EXISTS "sessions_permissive_base" ON "admin_sessions";
CREATE POLICY "sessions_permissive_base" ON "admin_sessions"
  FOR ALL
  USING (true);

ALTER TABLE "admin_roles" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "admin_roles" NO FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "roles_tenant_isolation" ON "admin_roles";
CREATE POLICY "roles_tenant_isolation" ON "admin_roles"
  AS RESTRICTIVE
  FOR ALL
  USING (
    fn_admin2_is_context_authorized()
    AND
    (
      current_setting('app.current_tenant_id', true) IS NOT NULL
      AND current_setting('app.current_tenant_id', true) <> ''
      AND tenant_id = current_setting('app.current_tenant_id', true)
      AND fn_admin2_can_access_tenant(
        current_setting('app.current_tenant_id', true)::varchar,
        current_setting('app.current_account_id', true)::varchar
      )
    )
  )
  WITH CHECK (
    fn_admin2_is_context_authorized()
    AND
    (
      current_setting('app.current_tenant_id', true) IS NOT NULL
      AND current_setting('app.current_tenant_id', true) <> ''
      AND tenant_id = current_setting('app.current_tenant_id', true)
      AND fn_admin2_can_access_tenant(
        current_setting('app.current_tenant_id', true)::varchar,
        current_setting('app.current_account_id', true)::varchar
      )
    )
  );

DROP POLICY IF EXISTS "roles_permissive_base" ON "admin_roles";
CREATE POLICY "roles_permissive_base" ON "admin_roles"
  FOR ALL
  USING (true)
  WITH CHECK (true);

ALTER TABLE "admin_role_permissions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "admin_role_permissions" NO FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "role_permissions_tenant_isolation" ON "admin_role_permissions";
CREATE POLICY "role_permissions_tenant_isolation" ON "admin_role_permissions"
  AS RESTRICTIVE
  FOR ALL
  USING (
    fn_admin2_is_context_authorized()
    AND
    (
      current_setting('app.current_tenant_id', true) IS NOT NULL
      AND current_setting('app.current_tenant_id', true) <> ''
      AND tenant_id = current_setting('app.current_tenant_id', true)
      AND fn_admin2_can_access_tenant(
        current_setting('app.current_tenant_id', true)::varchar,
        current_setting('app.current_account_id', true)::varchar
      )
    )
  )
  WITH CHECK (
    fn_admin2_is_context_authorized()
    AND
    (
      current_setting('app.current_tenant_id', true) IS NOT NULL
      AND current_setting('app.current_tenant_id', true) <> ''
      AND tenant_id = current_setting('app.current_tenant_id', true)
      AND fn_admin2_can_access_tenant(
        current_setting('app.current_tenant_id', true)::varchar,
        current_setting('app.current_account_id', true)::varchar
      )
    )
  );

DROP POLICY IF EXISTS "role_permissions_permissive_base" ON "admin_role_permissions";
CREATE POLICY "role_permissions_permissive_base" ON "admin_role_permissions"
  FOR ALL
  USING (true)
  WITH CHECK (true);

ALTER TABLE "admin_role_assignments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "admin_role_assignments" NO FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "role_assignments_tenant_isolation" ON "admin_role_assignments";
CREATE POLICY "role_assignments_tenant_isolation" ON "admin_role_assignments"
  AS RESTRICTIVE
  FOR ALL
  USING (
    fn_admin2_is_context_authorized()
    AND
    (
      current_setting('app.current_tenant_id', true) IS NOT NULL
      AND current_setting('app.current_tenant_id', true) <> ''
      AND tenant_id = current_setting('app.current_tenant_id', true)
      AND fn_admin2_can_access_tenant(
        current_setting('app.current_tenant_id', true)::varchar,
        current_setting('app.current_account_id', true)::varchar
      )
    )
  )
  WITH CHECK (
    fn_admin2_is_context_authorized()
    AND
    (
      current_setting('app.current_tenant_id', true) IS NOT NULL
      AND current_setting('app.current_tenant_id', true) <> ''
      AND tenant_id = current_setting('app.current_tenant_id', true)
      AND fn_admin2_can_access_tenant(
        current_setting('app.current_tenant_id', true)::varchar,
        current_setting('app.current_account_id', true)::varchar
      )
    )
  );

DROP POLICY IF EXISTS "role_assignments_permissive_base" ON "admin_role_assignments";
CREATE POLICY "role_assignments_permissive_base" ON "admin_role_assignments"
  FOR ALL
  USING (true)
  WITH CHECK (true);

ALTER TABLE "admin_invitations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "admin_invitations" NO FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "invitations_tenant_isolation" ON "admin_invitations";
CREATE POLICY "invitations_tenant_isolation" ON "admin_invitations"
  AS RESTRICTIVE
  FOR ALL
  USING (
    fn_admin2_is_context_authorized()
    AND
    (
      current_setting('app.current_tenant_id', true) IS NOT NULL
      AND current_setting('app.current_tenant_id', true) <> ''
      AND tenant_id = current_setting('app.current_tenant_id', true)
      AND fn_admin2_can_access_tenant(
        current_setting('app.current_tenant_id', true)::varchar,
        current_setting('app.current_account_id', true)::varchar
      )
    )
  )
  WITH CHECK (
    fn_admin2_is_context_authorized()
    AND
    (
      current_setting('app.current_tenant_id', true) IS NOT NULL
      AND current_setting('app.current_tenant_id', true) <> ''
      AND tenant_id = current_setting('app.current_tenant_id', true)
      AND fn_admin2_can_access_tenant(
        current_setting('app.current_tenant_id', true)::varchar,
        current_setting('app.current_account_id', true)::varchar
      )
    )
  );

DROP POLICY IF EXISTS "invitations_permissive_base" ON "admin_invitations";
CREATE POLICY "invitations_permissive_base" ON "admin_invitations"
  FOR ALL
  USING (true)
  WITH CHECK (true);

ALTER TABLE "admin_tenant_menu_layouts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "admin_tenant_menu_layouts" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_menu_layouts_tenant_isolation" ON "admin_tenant_menu_layouts";
CREATE POLICY "tenant_menu_layouts_tenant_isolation" ON "admin_tenant_menu_layouts"
  AS RESTRICTIVE
  FOR ALL
  USING (
    fn_admin2_is_context_authorized()
    AND
    (
      current_setting('app.current_tenant_id', true) IS NOT NULL
      AND current_setting('app.current_tenant_id', true) <> ''
      AND tenant_id = current_setting('app.current_tenant_id', true)
      AND fn_admin2_can_access_tenant(
        current_setting('app.current_tenant_id', true)::varchar,
        current_setting('app.current_account_id', true)::varchar
      )
    )
  )
  WITH CHECK (
    fn_admin2_is_context_authorized()
    AND
    (
      current_setting('app.current_tenant_id', true) IS NOT NULL
      AND current_setting('app.current_tenant_id', true) <> ''
      AND tenant_id = current_setting('app.current_tenant_id', true)
      AND fn_admin2_can_access_tenant(
        current_setting('app.current_tenant_id', true)::varchar,
        current_setting('app.current_account_id', true)::varchar
      )
    )
  );

DROP POLICY IF EXISTS "tenant_menu_layouts_permissive_base" ON "admin_tenant_menu_layouts";
CREATE POLICY "tenant_menu_layouts_permissive_base" ON "admin_tenant_menu_layouts"
  FOR ALL
  USING (true)
  WITH CHECK (true);

CREATE OR REPLACE FUNCTION fn_admin2_find_session_by_refresh_token(p_hash VARCHAR)
RETURNS SETOF admin_sessions
SECURITY DEFINER
SET search_path = public
LANGUAGE sql
AS $$
  SELECT * FROM admin_sessions WHERE refresh_token_hash = p_hash AND revoked_at IS NULL LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION fn_admin2_find_session_by_id(p_id VARCHAR, p_account_id VARCHAR)
RETURNS SETOF admin_sessions
SECURITY DEFINER
SET search_path = public
LANGUAGE sql
AS $$
  SELECT * FROM admin_sessions WHERE id = p_id AND account_id = p_account_id LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION fn_admin2_touch_session(p_id VARCHAR, p_account_id VARCHAR)
RETURNS VOID
SECURITY DEFINER
SET search_path = public
LANGUAGE sql
AS $$
  UPDATE admin_sessions SET last_active_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
  WHERE id = p_id AND account_id = p_account_id;
$$;

CREATE OR REPLACE FUNCTION fn_admin2_revoke_session(p_id VARCHAR, p_account_id VARCHAR, p_reason VARCHAR)
RETURNS VOID
SECURITY DEFINER
SET search_path = public
LANGUAGE sql
AS $$
  UPDATE admin_sessions SET revoked_at = CURRENT_TIMESTAMP, revoke_reason = p_reason, updated_at = CURRENT_TIMESTAMP
  WHERE id = p_id AND account_id = p_account_id;
$$;

CREATE OR REPLACE FUNCTION fn_admin2_find_account_id_by_username(p_username VARCHAR)
RETURNS VARCHAR
SECURITY DEFINER
SET search_path = public
LANGUAGE sql
AS $$
  SELECT account_id FROM admin_identities WHERE type = 'username' AND value = p_username LIMIT 1;
$$;

REVOKE ALL ON FUNCTION fn_admin2_find_session_by_refresh_token(VARCHAR) FROM PUBLIC, admin2_app_user;
REVOKE ALL ON FUNCTION fn_admin2_find_session_by_id(VARCHAR, VARCHAR) FROM PUBLIC, admin2_app_user;
REVOKE ALL ON FUNCTION fn_admin2_touch_session(VARCHAR, VARCHAR) FROM PUBLIC, admin2_app_user;
REVOKE ALL ON FUNCTION fn_admin2_revoke_session(VARCHAR, VARCHAR, VARCHAR) FROM PUBLIC, admin2_app_user;
REVOKE ALL ON FUNCTION fn_admin2_find_account_id_by_username(VARCHAR) FROM PUBLIC, admin2_app_user;

CREATE TABLE IF NOT EXISTS "admin_core_schema_migrations" (
  "id" varchar(128) PRIMARY KEY,
  "schema_version" integer NOT NULL,
  "checksum" varchar(64) NOT NULL,
  "description" text,
  "applied_at" timestamptz DEFAULT now() NOT NULL
);

COMMENT ON TABLE "admin_core_schema_migrations" IS 'Tracks applied AIBase core database schema migrations and baseline versions';
COMMENT ON COLUMN "admin_core_schema_migrations"."id" IS 'Stable migration identifier';
COMMENT ON COLUMN "admin_core_schema_migrations"."schema_version" IS 'Monotonic core schema version number';
COMMENT ON COLUMN "admin_core_schema_migrations"."checksum" IS 'SHA-256 checksum of the raw migration SQL';
COMMENT ON COLUMN "admin_core_schema_migrations"."description" IS 'Human-readable migration summary';
COMMENT ON COLUMN "admin_core_schema_migrations"."applied_at" IS 'Timestamp when the migration was recorded';

REVOKE ALL ON "admin_core_schema_migrations" FROM PUBLIC;
REVOKE ALL ON "admin_core_schema_migrations" FROM admin2_app_user;
