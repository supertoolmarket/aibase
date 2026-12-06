/**
 * dict.entities.ts — 系统数据字典 Drizzle ORM 模型与核心类型定义
 */

import {
  pgTable,
  varchar,
  text,
  timestamp,
  boolean,
  integer,
  jsonb,
  uniqueIndex,
  index,
  foreignKey,
  unique,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

export const customTimestamptz = (name: string) =>
  timestamp(name, { mode: 'string', withTimezone: true });

export const adminDictTypes = pgTable(
  'admin_dict_types',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    code: varchar('code', { length: 100 }).notNull(),
    name: varchar('name', { length: 200 }).notNull(),
    i18nName: jsonb('i18n_name'),
    description: text('description'),
    isBuiltin: boolean('is_builtin').default(false).notNull(),
    isShared: boolean('is_shared').default(false).notNull(),
    sourceTypeId: text('source_type_id'),
    isEnabled: boolean('is_enabled').default(true).notNull(),
    sortOrder: integer('sort_order').default(0).notNull(),
    createdAt: customTimestamptz('created_at').default(sql`now()`).notNull(),
    updatedAt: customTimestamptz('updated_at').default(sql`now()`).notNull(),
    creator: text('creator'),
    updater: text('updater'),
  },
  (table) => [
    unique('uq_admin_dict_types_tenant_code').on(table.tenantId, table.code),
    unique('uq_admin_dict_types_id_tenant').on(table.id, table.tenantId),
    index('idx_dict_types_lookup').on(table.tenantId, table.sortOrder),
  ],
);

export const adminDictItems = pgTable(
  'admin_dict_items',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    dictTypeId: text('dict_type_id').notNull(),
    label: varchar('label', { length: 200 }).notNull(),
    i18nLabel: jsonb('i18n_label'),
    value: varchar('value', { length: 200 }).notNull(),
    color: varchar('color', { length: 50 }),
    icon: varchar('icon', { length: 100 }),
    extra: jsonb('extra'),
    isDefault: boolean('is_default').default(false).notNull(),
    isEnabled: boolean('is_enabled').default(true).notNull(),
    sortOrder: integer('sort_order').default(0).notNull(),
    createdAt: customTimestamptz('created_at').default(sql`now()`).notNull(),
    updatedAt: customTimestamptz('updated_at').default(sql`now()`).notNull(),
    creator: text('creator'),
    updater: text('updater'),
  },
  (table) => [
    foreignKey({
      columns: [table.dictTypeId, table.tenantId],
      foreignColumns: [adminDictTypes.id, adminDictTypes.tenantId],
      name: 'fk_dict_items_type_tenant',
    }).onDelete('cascade'),
    unique('uq_dict_items_type_value').on(table.dictTypeId, table.value),
    uniqueIndex('uq_admin_dict_items_default')
      .on(table.dictTypeId, table.tenantId)
      .where(sql`is_default = true`),
    index('idx_dict_items_lookup').on(table.tenantId, table.dictTypeId, table.sortOrder),
  ],
);

export interface DictType {
  id: string;
  tenant_id: string;
  code: string;
  name: string;
  i18n_name?: Record<string, string> | null;
  description?: string | null;
  is_builtin: boolean;
  is_shared: boolean;
  source_type_id?: string | null;
  is_enabled: boolean;
  sort_order: number;
  created_at: string;
  updated_at: string;
  creator?: string | null;
  updater?: string | null;
}

export interface DictItem {
  id: string;
  tenant_id: string;
  dict_type_id: string;
  label: string;
  i18n_label?: Record<string, string> | null;
  value: string;
  color?: string | null;
  icon?: string | null;
  extra?: Record<string, any> | null;
  is_default: boolean;
  is_enabled: boolean;
  sort_order: number;
  created_at: string;
  updated_at: string;
  creator?: string | null;
  updater?: string | null;
}

export interface DictTemplateMeta {
  id: string;
  code: string;
  name: string;
  i18n_name?: Record<string, string> | null;
  description?: string | null;
  item_count: number;
}

export interface DictConsumerItem {
  id: string;
  label: string;
  i18n_label?: Record<string, string> | null;
  value: string;
  color?: string | null;
  icon?: string | null;
  extra?: Record<string, any> | null;
  is_default: boolean;
  sort_order: number;
}

export interface DictConsumeResult {
  typeCode: string;
  isFallback: boolean;
  items: DictConsumerItem[];
}
