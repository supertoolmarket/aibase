import pg from 'pg';
import { BusinessException, type PluginExtensionStore } from '@supertoolmarket/admin-common';
import { PluginSchemaInstaller } from './plugin-schema-installer.js';

export class SecurityViolationException extends BusinessException {
  constructor(code: string = 'FORBIDDEN_ENTITY_TABLE', message: string = '禁止越权操作微内核或其他插件数据表') {
    super(code, message, 403);
    this.name = 'SecurityViolationException';
  }
}

export interface ExtensionStoreContext {
  pluginName: string;
  tenantId: string;
  entityId: string;
  client: pg.PoolClient | pg.Pool;
  targetSchema?: string;
  entityKeyColumn?: string;
  allowedTables?: Set<string> | ReadonlySet<string>;
}

const STORE_CLIENT_MAP = new WeakMap<object, pg.PoolClient | pg.Pool>();

export function getInternalStoreClient(store: object): pg.PoolClient | pg.Pool | undefined {
  if (!store || typeof store !== 'object') return undefined;
  return STORE_CLIENT_MAP.get(store);
}

export class PluginExtensionStoreImpl implements PluginExtensionStore {
  readonly #pluginName: string;
  readonly #tenantId: string;
  readonly #entityId: string;
  readonly #client: pg.PoolClient | pg.Pool;
  readonly #targetSchema: string;
  readonly #entityKeyColumn: string;
  readonly #allowedTables: ReadonlySet<string>;

  constructor(ctx: ExtensionStoreContext) {
    this.#pluginName = ctx.pluginName;
    this.#tenantId = ctx.tenantId;
    this.#entityId = ctx.entityId;
    this.#client = ctx.client;
    const targetSchema = ctx.targetSchema || 'public';
    this.#targetSchema = targetSchema;
    this.#entityKeyColumn = ctx.entityKeyColumn || 'member_id';

    const rawAllowed = ctx.allowedTables || PluginSchemaInstaller.getPluginTables(ctx.pluginName);
    const normalizedAllowed = new Set<string>();
    for (const t of rawAllowed) {
      normalizedAllowed.add(t.includes('.') ? t : `${targetSchema}.${t}`);
    }
    this.#allowedTables = normalizedAllowed;

    STORE_CLIENT_MAP.set(this, ctx.client);

    Object.freeze(this);
  }

  #validateTable(table: string): { schema: string; table: string } {
    const rawSchema = table.includes('.') ? table.split('.')[0] : this.#targetSchema;
    const rawTable = table.includes('.') ? table.split('.')[1] : table;
    const cleanSchema = rawSchema.replace(/["']/g, '');
    const cleanTable = rawTable.replace(/["']/g, '');

    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanSchema) || !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanTable)) {
      throw new SecurityViolationException('INVALID_TABLE_IDENTIFIER', `非法数据库表标识符: "${table}"`);
    }

    const CORE_TABLES = [
      'accounts',
      'identities',
      'memberships',
      'roles',
      'role_assignments',
      'role_permissions',
      'tenants',
      'invitations',
      'sessions',
      'admin_accounts',
      'admin_identities',
      'admin_memberships',
      'admin_roles',
      'admin_role_assignments',
      'admin_role_permissions',
      'admin_tenants',
      'admin_invitations',
      'admin_sessions',
    ];
    if (CORE_TABLES.includes(cleanTable)) {
      throw new SecurityViolationException('FORBIDDEN_ENTITY_TABLE', `禁止越权操作微内核核心表: "${cleanTable}"`);
    }

    const qualified = `${cleanSchema}.${cleanTable}`;
    if (!this.#allowedTables.has(qualified)) {
      throw new SecurityViolationException('FORBIDDEN_ENTITY_TABLE', `插件 "${this.#pluginName}" 无权操作数据表: "${qualified}"`);
    }

    return { schema: cleanSchema, table: cleanTable };
  }

  public async insert(table: string, record: Record<string, any>): Promise<void> {
    const { schema, table: tableName } = this.#validateTable(table);

    const safeRecord = {
      ...record,
      tenant_id: this.#tenantId,
      [this.#entityKeyColumn]: this.#entityId,
    };

    const keys = Object.keys(safeRecord);
    for (const k of keys) {
      if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(k)) {
        throw new SecurityViolationException('INVALID_COLUMN_IDENTIFIER', `非法数据库字段标识符: "${k}"`);
      }
    }
    const cols = keys.map((k) => `"${k}"`).join(', ');
    const placeholders = keys.map((_, i) => `$${i + 1}`).join(', ');
    const values = keys.map((k) => safeRecord[k]);

    const sql = `INSERT INTO "${schema}"."${tableName}" (${cols}) VALUES (${placeholders});`;
    await this.#client.query(sql, values);
  }

  public async update(
    table: string,
    criteria: { entityId?: string; [key: string]: any },
    record: Record<string, any>,
  ): Promise<void> {
    const { schema, table: tableName } = this.#validateTable(table);

    const { tenant_id: _t, [this.#entityKeyColumn]: _e, id: _id, ...safePatch } = record;

    const keys = Object.keys(safePatch);
    if (keys.length === 0) return;

    for (const k of keys) {
      if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(k)) {
        throw new SecurityViolationException('INVALID_COLUMN_IDENTIFIER', `非法数据库字段标识符: "${k}"`);
      }
    }

    const setClauses = keys.map((k, i) => `"${k}" = $${i + 1}`).join(', ');
    const values = keys.map((k) => safePatch[k]);

    values.push(this.#tenantId);
    values.push(this.#entityId);

    const tenantParamIdx = values.length - 1;
    const entityParamIdx = values.length;

    const sql = `UPDATE "${schema}"."${tableName}"
                 SET ${setClauses}
                 WHERE "tenant_id" = $${tenantParamIdx} AND "${this.#entityKeyColumn}" = $${entityParamIdx};`;

    await this.#client.query(sql, values);
  }

  public async delete(
    table: string,
    criteria?: { entityId?: string; [key: string]: any },
  ): Promise<void> {
    const { schema, table: tableName } = this.#validateTable(table);

    const sql = `DELETE FROM "${schema}"."${tableName}"
                 WHERE "tenant_id" = $1 AND "${this.#entityKeyColumn}" = $2;`;

    await this.#client.query(sql, [this.#tenantId, this.#entityId]);
  }

  public async findOne<T = Record<string, any>>(
    table: string,
    criteria?: { entityId?: string; [key: string]: any },
  ): Promise<T | null> {
    const { schema, table: tableName } = this.#validateTable(table);

    const sql = `SELECT * FROM "${schema}"."${tableName}"
                 WHERE "tenant_id" = $1 AND "${this.#entityKeyColumn}" = $2
                 LIMIT 1;`;

    const res = await this.#client.query(sql, [this.#tenantId, this.#entityId]);
    return (res.rows?.[0] as T) || null;
  }

  public async findMany<T = Record<string, any>>(
    table: string,
    criteria?: Record<string, any>,
    options?: { orderBy?: string },
  ): Promise<T[]> {
    const { schema, table: tableName } = this.#validateTable(table);
    const isEntityScoped = criteria?.entityScoped !== false;

    let sql = `SELECT * FROM "${schema}"."${tableName}" WHERE "tenant_id" = $1`;
    const params: any[] = [this.#tenantId];

    if (isEntityScoped) {
      sql += ` AND "${this.#entityKeyColumn}" = $2`;
      params.push(this.#entityId);
    }

    if (criteria) {
      let pIdx = params.length + 1;
      for (const [k, v] of Object.entries(criteria)) {
        if (k === 'tenant_id' || k === 'entityScoped' || (isEntityScoped && k === this.#entityKeyColumn)) {
          continue;
        }
        if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(k)) {
          throw new SecurityViolationException('INVALID_COLUMN_IDENTIFIER', `非法数据库字段标识符: "${k}"`);
        }
        if (Array.isArray(v)) {
          sql += ` AND "${k}" = ANY($${pIdx++}::text[])`;
          params.push(v);
        } else {
          sql += ` AND "${k}" = $${pIdx++}`;
          params.push(v);
        }
      }
    }

    if (options?.orderBy) {
      const trimmed = options.orderBy.trim();
      const match = trimmed.match(/^([a-zA-Z_][a-zA-Z0-9_]*)(?:\s+(ASC|DESC))?$/i);
      if (!match) {
        throw new SecurityViolationException('INVALID_COLUMN_IDENTIFIER', `非法排序标识符: "${options.orderBy}"`);
      }
      const col = match[1];
      const dir = (match[2] || 'ASC').toUpperCase();
      sql += ` ORDER BY "${col}" ${dir}`;
    }

    const res = await this.#client.query(sql, params);
    return (res.rows as T[]) || [];
  }
}
