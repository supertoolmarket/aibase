import {
  pgTable,
  text,
  varchar,
  integer,
  boolean,
  jsonb,
  timestamp,
  uniqueIndex,
  index,
  primaryKey,
  foreignKey,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

const systemFields = {
  createdAt: timestamp('created_at', { withTimezone: true })
    .default(sql`CURRENT_TIMESTAMP`)
    .notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .default(sql`CURRENT_TIMESTAMP`)
    .notNull(),
  creator: text('creator'),
  updater: text('updater'),
};

/** 部门树形拓扑表 */
export const departments = pgTable(
  'admin_departments',
  {
    id: text('id').primaryKey().notNull(),
    tenantId: text('tenant_id').notNull(),
    parentId: text('parent_id'),
    name: varchar('name', { length: 200 }).notNull(),
    code: varchar('code', { length: 100 }).notNull(),
    i18nName: jsonb('i18n_name').$type<Record<string, string> | null>().default(null),
    path: varchar('path', { length: 1000 }).notNull(),
    headMemberId: text('head_member_id'),
    sortOrder: integer('sort_order').default(0).notNull(),
    isActive: boolean('is_active').default(true).notNull(),
    ...systemFields,
  },
  (t) => [
    uniqueIndex('uq_dept_tenant_id').on(t.tenantId, t.id),
    uniqueIndex('uq_dept_tenant_code').on(t.tenantId, t.code),
    index('idx_dept_tenant').on(t.tenantId),
    index('idx_dept_path').on(t.path),
    index('idx_dept_active').on(t.tenantId, t.isActive),
  ],
);

/** 成员部门兼岗任职表 */
export const memberDepartments = pgTable(
  'admin_member_departments',
  {
    memberId: text('member_id').notNull(),
    deptId: text('dept_id').notNull(),
    tenantId: text('tenant_id').notNull(),
    isPrimary: boolean('is_primary').default(false).notNull(),
    position: varchar('position', { length: 100 }),
    sortOrder: integer('sort_order').default(0).notNull(),
    ...systemFields,
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.memberId, t.deptId], name: 'member_departments_pk' }),
    index('idx_member_dept_member').on(t.tenantId, t.memberId),
    index('idx_member_dept_dept').on(t.tenantId, t.deptId),
  ],
);

/** 跨部门扁平用户组 */
export const userGroups = pgTable(
  'admin_user_groups',
  {
    id: text('id').primaryKey().notNull(),
    tenantId: text('tenant_id').notNull(),
    code: varchar('code', { length: 100 }).notNull(),
    name: varchar('name', { length: 200 }).notNull(),
    i18nName: jsonb('i18n_name').$type<Record<string, string> | null>().default(null),
    description: text('description'),
    isActive: boolean('is_active').default(true).notNull(),
    ...systemFields,
  },
  (t) => [
    uniqueIndex('uq_ug_tenant_id').on(t.tenantId, t.id),
    uniqueIndex('uq_ug_tenant_code').on(t.tenantId, t.code),
    index('idx_ug_tenant').on(t.tenantId),
    index('idx_ug_active').on(t.tenantId, t.isActive),
  ],
);

/** 成员用户组关联表 */
export const memberGroups = pgTable(
  'admin_member_groups',
  {
    memberId: text('member_id').notNull(),
    groupId: text('group_id').notNull(),
    tenantId: text('tenant_id').notNull(),
    ...systemFields,
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.memberId, t.groupId], name: 'member_groups_pk' }),
    index('idx_member_groups_group').on(t.tenantId, t.groupId),
  ],
);

/** 部门角色关联表 */
export const departmentRoles = pgTable(
  'admin_department_roles',
  {
    tenantId: text('tenant_id').notNull(),
    deptId: text('dept_id').notNull(),
    roleId: text('role_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.deptId, t.roleId], name: 'department_roles_pk' }),
    index('idx_dept_roles_role').on(t.tenantId, t.roleId),
  ],
);

/** 用户组角色关联表 */
export const userGroupRoles = pgTable(
  'admin_user_group_roles',
  {
    tenantId: text('tenant_id').notNull(),
    groupId: text('group_id').notNull(),
    roleId: text('role_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .default(sql`CURRENT_TIMESTAMP`)
      .notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.groupId, t.roleId], name: 'user_group_roles_pk' }),
    index('idx_ug_roles_role').on(t.tenantId, t.roleId),
  ],
);

export type DepartmentRow = typeof departments.$inferSelect;
export type InsertDepartmentRow = typeof departments.$inferInsert;

export type MemberDepartmentRow = typeof memberDepartments.$inferSelect;
export type InsertMemberDepartmentRow = typeof memberDepartments.$inferInsert;

export type UserGroupRow = typeof userGroups.$inferSelect;
export type InsertUserGroupRow = typeof userGroups.$inferInsert;

export type MemberGroupRow = typeof memberGroups.$inferSelect;
export type DepartmentRoleRow = typeof departmentRoles.$inferSelect;
export type UserGroupRoleRow = typeof userGroupRoles.$inferSelect;

export const ORG_SCHEMA_SQL = `
-- ==============================================================================
-- M3-03 组织架构与部门人员插件私有 DDL (admin2/plugins/org/src/server/schema.sql)
-- 包含 6 张私有表、同租户复合外键、部分唯一索引与字段注释
-- ==============================================================================

-- 1. 部门树形拓扑表
CREATE TABLE IF NOT EXISTS "admin_departments" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "parent_id" text,
  "name" varchar(200) NOT NULL,
  "code" varchar(100) NOT NULL,
  "i18n_name" jsonb DEFAULT 'null'::jsonb,
  "path" varchar(1000) NOT NULL,
  "head_member_id" text,
  "sort_order" integer DEFAULT 0 NOT NULL,
  "is_active" boolean DEFAULT true NOT NULL,
  "created_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updated_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "creator" text,
  "updater" text,
  CONSTRAINT "uq_dept_tenant_id" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "uq_dept_tenant_code" UNIQUE ("tenant_id", "code"),
  CONSTRAINT "fk_dept_parent" FOREIGN KEY ("tenant_id", "parent_id") 
    REFERENCES "admin_departments"("tenant_id", "id") ON DELETE RESTRICT,
  CONSTRAINT "fk_dept_head" FOREIGN KEY ("tenant_id", "head_member_id") 
    REFERENCES "admin_memberships"("tenant_id", "id") ON DELETE SET NULL (head_member_id)
);

CREATE INDEX IF NOT EXISTS "idx_dept_tenant" ON "admin_departments" ("tenant_id");
CREATE INDEX IF NOT EXISTS "idx_dept_path" ON "admin_departments" ("path");
CREATE INDEX IF NOT EXISTS "idx_dept_active" ON "admin_departments" ("tenant_id", "is_active");

-- 部门主管清理触发器（保证主管成员删除时仅清空 head_member_id，严格保持 tenant_id 完整）
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'admin_memberships') THEN
    CREATE OR REPLACE FUNCTION trg_fn_dept_head_cleanup() RETURNS trigger AS $trg$
    BEGIN
      UPDATE "admin_departments" SET "head_member_id" = NULL 
       WHERE "head_member_id" = OLD."id" AND "tenant_id" = OLD."tenant_id";
      RETURN OLD;
    END;
    $trg$ LANGUAGE plpgsql;

    DROP TRIGGER IF EXISTS "trg_dept_head_cleanup" ON "admin_memberships";
    CREATE TRIGGER "trg_dept_head_cleanup" 
      BEFORE DELETE ON "admin_memberships" 
      FOR EACH ROW EXECUTE FUNCTION trg_fn_dept_head_cleanup();
  END IF;
END $$;

-- 2. 成员部门多对多任职与兼岗表
CREATE TABLE IF NOT EXISTS "admin_member_departments" (
  "member_id" text NOT NULL,
  "dept_id" text NOT NULL,
  "tenant_id" text NOT NULL,
  "is_primary" boolean DEFAULT false NOT NULL,
  "position" varchar(100),
  "sort_order" integer DEFAULT 0 NOT NULL,
  "created_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updated_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "creator" text,
  "updater" text,
  CONSTRAINT "member_departments_pk" PRIMARY KEY ("tenant_id", "member_id", "dept_id"),
  CONSTRAINT "fk_md_member" FOREIGN KEY ("tenant_id", "member_id") 
    REFERENCES "admin_memberships"("tenant_id", "id") ON DELETE CASCADE,
  CONSTRAINT "fk_md_dept" FOREIGN KEY ("tenant_id", "dept_id") 
    REFERENCES "admin_departments"("tenant_id", "id") ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS "idx_member_dept_member" ON "admin_member_departments" ("tenant_id", "member_id");
CREATE INDEX IF NOT EXISTS "idx_member_dept_dept" ON "admin_member_departments" ("tenant_id", "dept_id");
-- 单成员主部门物理部分唯一索引
CREATE UNIQUE INDEX IF NOT EXISTS "uq_member_primary_dept" 
  ON "admin_member_departments" ("tenant_id", "member_id") 
  WHERE "is_primary" = true;

-- 3. 跨部门扁平用户组
CREATE TABLE IF NOT EXISTS "admin_user_groups" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "code" varchar(100) NOT NULL,
  "name" varchar(200) NOT NULL,
  "i18n_name" jsonb DEFAULT 'null'::jsonb,
  "description" text,
  "is_active" boolean DEFAULT true NOT NULL,
  "created_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updated_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "creator" text,
  "updater" text,
  CONSTRAINT "uq_ug_tenant_id" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "uq_ug_tenant_code" UNIQUE ("tenant_id", "code")
);

CREATE INDEX IF NOT EXISTS "idx_ug_tenant" ON "admin_user_groups" ("tenant_id");
CREATE INDEX IF NOT EXISTS "idx_ug_active" ON "admin_user_groups" ("tenant_id", "is_active");

-- 4. 成员与用户组关联
CREATE TABLE IF NOT EXISTS "admin_member_groups" (
  "member_id" text NOT NULL,
  "group_id" text NOT NULL,
  "tenant_id" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updated_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "creator" text,
  "updater" text,
  CONSTRAINT "member_groups_pk" PRIMARY KEY ("tenant_id", "member_id", "group_id"),
  CONSTRAINT "fk_mg_member" FOREIGN KEY ("tenant_id", "member_id") 
    REFERENCES "admin_memberships"("tenant_id", "id") ON DELETE CASCADE,
  CONSTRAINT "fk_mg_group" FOREIGN KEY ("tenant_id", "group_id") 
    REFERENCES "admin_user_groups"("tenant_id", "id") ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS "idx_member_groups_group" ON "admin_member_groups" ("tenant_id", "group_id");

-- 5. 部门角色绑定表
CREATE TABLE IF NOT EXISTS "admin_department_roles" (
  "tenant_id" text NOT NULL,
  "dept_id" text NOT NULL,
  "role_id" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  CONSTRAINT "department_roles_pk" PRIMARY KEY ("tenant_id", "dept_id", "role_id"),
  CONSTRAINT "fk_dr_dept" FOREIGN KEY ("tenant_id", "dept_id") 
    REFERENCES "admin_departments"("tenant_id", "id") ON DELETE CASCADE,
  CONSTRAINT "fk_dr_role" FOREIGN KEY ("tenant_id", "role_id") 
    REFERENCES "admin_roles"("tenant_id", "id") ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS "idx_dept_roles_role" ON "admin_department_roles" ("tenant_id", "role_id");

-- 6. 用户组角色绑定表
CREATE TABLE IF NOT EXISTS "admin_user_group_roles" (
  "tenant_id" text NOT NULL,
  "group_id" text NOT NULL,
  "role_id" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  CONSTRAINT "user_group_roles_pk" PRIMARY KEY ("tenant_id", "group_id", "role_id"),
  CONSTRAINT "fk_ugr_group" FOREIGN KEY ("tenant_id", "group_id") 
    REFERENCES "admin_user_groups"("tenant_id", "id") ON DELETE CASCADE,
  CONSTRAINT "fk_ugr_role" FOREIGN KEY ("tenant_id", "role_id") 
    REFERENCES "admin_roles"("tenant_id", "id") ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS "idx_ug_roles_role" ON "admin_user_group_roles" ("tenant_id", "role_id");

-- 中文注释
COMMENT ON TABLE "admin_departments" IS '组织架构部门（树形物化路径）';
COMMENT ON COLUMN "admin_departments"."id" IS '部门ID（dept_前缀）';
COMMENT ON COLUMN "admin_departments"."tenant_id" IS '租户ID';
COMMENT ON COLUMN "admin_departments"."parent_id" IS '父部门ID（空表示根节点）';
COMMENT ON COLUMN "admin_departments"."name" IS '部门名称';
COMMENT ON COLUMN "admin_departments"."code" IS '部门编码（租户内唯一）';
COMMENT ON COLUMN "admin_departments"."path" IS '物化路径（如 /root_id/child_id/）';
COMMENT ON COLUMN "admin_departments"."head_member_id" IS '部门主管（成员ID）';
COMMENT ON COLUMN "admin_departments"."sort_order" IS '同级排序序号';
COMMENT ON COLUMN "admin_departments"."is_active" IS '是否启用';

COMMENT ON TABLE "admin_member_departments" IS '成员部门任职与兼岗（单主部门物理约束）';
COMMENT ON COLUMN "admin_member_departments"."member_id" IS '成员ID';
COMMENT ON COLUMN "admin_member_departments"."dept_id" IS '部门ID';
COMMENT ON COLUMN "admin_member_departments"."is_primary" IS '是否主部门';
COMMENT ON COLUMN "admin_member_departments"."position" IS '职务/职级';

COMMENT ON TABLE "admin_user_groups" IS '跨部门扁平用户组';
COMMENT ON COLUMN "admin_user_groups"."id" IS '用户组ID（grp_前缀）';
COMMENT ON COLUMN "admin_user_groups"."code" IS '组编码（租户内唯一）';
COMMENT ON COLUMN "admin_user_groups"."name" IS '用户组名称';

COMMENT ON TABLE "admin_member_groups" IS '成员用户组关联';
COMMENT ON TABLE "admin_department_roles" IS '部门继承角色分配';
COMMENT ON TABLE "admin_user_group_roles" IS '用户组角色分配';
`;
