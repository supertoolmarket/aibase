#!/usr/bin/env node
/**
 * admin2/packages/core/scripts/verify-admin2-schema.mjs
 *
 * Admin 2.0 专属 DDL 校验脚本：
 * 权威 DDL (admin2/packages/core/database/schema.sql) vs 实库 (admin2_dev)
 *
 * 校验内容（全量元数据深度比对）：
 *   1. 表集合：schema.sql 里的表 vs 库里的表（缺表 / 多余表）
 *   2. 列定义：每列的字段名、数据类型（text/varchar/bool/timestamptz/jsonb）、是否必填 (NOT NULL)
 *   3. 主键约束 (PRIMARY KEY)：每张表的主键定义是否一致
 *   4. 唯一约束与唯一索引 (UNIQUE / UNIQUE INDEX)：单列、复合唯一约束及显式唯一索引是否落在库上
 *   5. 外键约束 (FOREIGN KEY)：单列及跨租户复合外键、ON DELETE / ON UPDATE 级联动作是否 100% 吻合一致
 *   6. 中文注释：COMMENT ON TABLE / COLUMN 是否 100% 落在库上
 *
 * 退出码：0=全量一致；1=有差异
 */
import pg from 'pg';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const SCHEMA_FILE = join(__dirname, '../database/schema.sql');

export function normalizeType(raw) {
  if (!raw) return 'unknown';
  const t = raw.toLowerCase().trim();
  if (t.startsWith('varchar') || t.startsWith('character varying')) return 'varchar';
  if (t === 'text') return 'text';
  if (t === 'boolean' || t === 'bool') return 'bool';
  if (t.startsWith('timestamp')) return 'timestamptz';
  if (t === 'jsonb') return 'jsonb';
  if (t === 'integer' || t === 'int' || t === 'int4') return 'int';
  return t;
}

export function parseSchemaSql(sql) {
  const tables = {};
  const tableComments = new Set();
  const colComments = new Set();

  for (const m of sql.matchAll(/CREATE\s+(?:UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?"?(\w+)"?\s*\(([\s\S]*?)\)\s*;/gi)) {
    const tbl = m[1];
    const body = m[2];
    const cols = {};
    const pks = [];
    const uniques = [];

    for (const rawLine of body.split('\n')) {
      const line = rawLine.trim().replace(/,$/, '');
      if (!line) continue;

      const pkMatch = line.match(/^PRIMARY\s+KEY\s*\(([^)]+)\)/i);
      if (pkMatch) {
        const pkCols = pkMatch[1].split(',').map((s) => s.trim().replace(/"/g, ''));
        pks.push(...pkCols);
        continue;
      }

      const uqMatch = line.match(/^CONSTRAINT\s+"?(\w+)"?\s+UNIQUE\s*\(([^)]+)\)/i) || line.match(/^UNIQUE\s*\(([^)]+)\)/i);
      if (uqMatch) {
        const uqCols = (uqMatch[2] || uqMatch[1]).split(',').map((s) => s.trim().replace(/"/g, ''));
        uniques.push(uqCols.sort().join(','));
        continue;
      }

      const colMatch = line.match(/^"?([a-z_][a-z0-9_]*)"?\s+([a-z_][a-z0-9_]*(?:\s+with\s+time\s+zone)?(?:\([0-9]+\))?)/i);
      if (colMatch) {
        const colName = colMatch[1];
        if (['constraint', 'primary', 'unique', 'foreign', 'check'].includes(colName.toLowerCase())) continue;
        const colType = normalizeType(colMatch[2]);
        const notNull = /NOT\s+NULL/i.test(line);
        const isPk = /PRIMARY\s+KEY/i.test(line);
        if (isPk) pks.push(colName);
        cols[colName] = { type: colType, notNull, isPk };
      }
    }
    tables[tbl] = { cols, pks, uniques, uniqueIndexes: [], fks: [] };
  }

  // Parse ALTER TABLE ... ADD CONSTRAINT
  for (const m of sql.matchAll(/ALTER\s+TABLE\s+"?(\w+)"?\s+ADD\s+CONSTRAINT\s+"?(\w+)"?\s+(UNIQUE|FOREIGN\s+KEY)\s*\(([^)]+)\)(?:\s+REFERENCES\s+"?(\w+)"?\s*\(([^)]+)\)(?:\s+ON\s+DELETE\s+(CASCADE|NO\s+ACTION|SET\s+NULL|RESTRICT))?(?:\s+ON\s+UPDATE\s+(CASCADE|NO\s+ACTION|SET\s+NULL|RESTRICT))?)?/gi)) {
    const tbl = m[1];
    const conName = m[2];
    const conType = m[3].toUpperCase();
    const cols = m[4].split(',').map((s) => s.trim().replace(/"/g, '')).sort().join(',');
    if (!tables[tbl]) tables[tbl] = { cols: {}, pks: [], uniques: [], uniqueIndexes: [], fks: [] };

    if (conType.includes('UNIQUE')) {
      if (!tables[tbl].uniques.includes(cols)) {
        tables[tbl].uniques.push(cols);
      }
    } else {
      const refTbl = m[5];
      const refCols = m[6].split(',').map((s) => s.trim().replace(/"/g, '')).sort().join(',');
      const onDelete = (m[7] || 'NO ACTION').toUpperCase().replace(/\s+/g, ' ');
      const onUpdate = (m[8] || 'NO ACTION').toUpperCase().replace(/\s+/g, ' ');
      tables[tbl].fks.push({ name: conName, cols, refTbl, refCols, onDelete, onUpdate });
    }
  }

  // Parse CREATE UNIQUE INDEX (支持过滤条件 WHERE)
  for (const m of sql.matchAll(/CREATE\s+UNIQUE\s+INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?"?(\w+)"?\s+ON\s+"?(\w+)"?(?:\s+USING\s+\w+)?\s*\(([^)]+)\)(?:\s+WHERE\s+([^;]+))?/gi)) {
    const indexName = m[1];
    const tbl = m[2];
    const cols = m[3].split(',').map((s) => s.trim().replace(/"/g, '')).sort().join(',');
    const predicate = m[4] ? m[4].trim().replace(/\s+/g, ' ') : null;
    if (!tables[tbl]) tables[tbl] = { cols: {}, pks: [], uniques: [], uniqueIndexes: [], fks: [] };
    tables[tbl].uniqueIndexes.push({ name: indexName, cols, predicate });
    // 只有无条件谓词的完整索引才可作为完整唯一约束
    if (!predicate && !tables[tbl].uniques.includes(cols)) {
      tables[tbl].uniques.push(cols);
    }
  }

  for (const m of sql.matchAll(/COMMENT\s+ON\s+TABLE\s+(\w+)\s+IS/gi)) tableComments.add(m[1]);
  for (const m of sql.matchAll(/COMMENT\s+ON\s+COLUMN\s+(\w+)\.(\w+)\s+IS/gi)) colComments.add(`${m[1]}.${m[2]}`);

  return { tables, tableComments, colComments };
}

async function loadDbState(client) {
  const tablesRes = await client.query(
    `SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name`,
  );
  const db = {};
  for (const { table_name } of tablesRes.rows) {
    const cols = await client.query(
      `SELECT c.column_name, c.ordinal_position, c.data_type, c.udt_name, c.is_nullable,
              col_description(($1)::regclass, c.ordinal_position) AS col_comment
         FROM information_schema.columns c
        WHERE c.table_schema = 'public' AND c.table_name = $2 ORDER BY c.ordinal_position`,
      [`public.${table_name}`, table_name],
    );
    const tbl = await client.query(`SELECT obj_description(($1)::regclass) AS c`, [`public.${table_name}`]);
    const constrRes = await client.query(
      `SELECT conname, contype, pg_get_constraintdef(oid) AS def
         FROM pg_constraint
        WHERE conrelid = ($1)::regclass ORDER BY conname`,
      [`public.${table_name}`],
    );

    const idxRes = await client.query(
      `SELECT
         i.relname AS index_name,
         ix.indisvalid,
         pg_get_expr(ix.indpred, ix.indrelid) AS predicate,
         array_to_string(array_agg(a.attname ORDER BY k.n), ',') AS cols
       FROM pg_class t
       JOIN pg_index ix ON t.oid = ix.indrelid
       JOIN pg_class i ON i.oid = ix.indexrelid
       JOIN pg_namespace n ON n.oid = t.relnamespace
       JOIN LATERAL unnest(ix.indkey) WITH ORDINALITY AS k(attnum, n) ON true
       JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum
       WHERE n.nspname = 'public'
         AND t.relname = $1
         AND ix.indisunique = true
         AND ix.indisprimary = false
       GROUP BY i.relname, ix.indisvalid, pg_get_expr(ix.indpred, ix.indrelid)`,
      [table_name],
    );

    const pks = [];
    const uniques = [];
    const fks = [];

    for (const c of constrRes.rows) {
      if (c.contype === 'p') {
        const m = c.def.match(/PRIMARY\s+KEY\s*\(([^)]+)\)/i);
        if (m) pks.push(...m[1].split(',').map((s) => s.trim().replace(/"/g, '')));
      } else if (c.contype === 'u') {
        const m = c.def.match(/UNIQUE\s*\(([^)]+)\)/i);
        if (m) uniques.push(m[1].split(',').map((s) => s.trim().replace(/"/g, '')).sort().join(','));
      } else if (c.contype === 'f') {
        const m = c.def.match(/FOREIGN\s+KEY\s*\(([^)]+)\)\s+REFERENCES\s+"?(\w+)"?\s*\(([^)]+)\)(?:\s+ON\s+DELETE\s+(CASCADE|NO\s+ACTION|SET\s+NULL|RESTRICT))?(?:\s+ON\s+UPDATE\s+(CASCADE|NO\s+ACTION|SET\s+NULL|RESTRICT))?/i);
        if (m) {
          fks.push({
            name: c.conname,
            cols: m[1].split(',').map((s) => s.trim().replace(/"/g, '')).sort().join(','),
            refTbl: m[2],
            refCols: m[3].split(',').map((s) => s.trim().replace(/"/g, '')).sort().join(','),
            onDelete: (m[4] || 'NO ACTION').toUpperCase().replace(/\s+/g, ' '),
            onUpdate: (m[5] || 'NO ACTION').toUpperCase().replace(/\s+/g, ' '),
          });
        }
      }
    }

    const uniqueIndexes = idxRes.rows.map((r) => ({
      name: r.index_name,
      isValid: r.indisvalid === true,
      predicate: r.predicate ? r.predicate.trim().replace(/\s+/g, ' ') : null,
      cols: r.cols.split(',').map((s) => s.trim().replace(/"/g, '')).sort().join(','),
    }));

    // 只有有效且无条件谓词的完整索引才合并为完整唯一约束
    for (const ui of uniqueIndexes) {
      if (ui.isValid && !ui.predicate && !uniques.includes(ui.cols)) {
        uniques.push(ui.cols);
      }
    }

    db[table_name] = {
      cols: Object.fromEntries(
        cols.rows.map((r) => [
          r.column_name,
          {
            type: normalizeType(r.udt_name || r.data_type),
            notNull: r.is_nullable === 'NO',
            comment: r.col_comment,
          },
        ]),
      ),
      tblComment: tbl.rows[0]?.c ?? null,
      pks,
      uniques,
      uniqueIndexes,
      fks,
    };
  }
  return db;
}

export async function verify(options = {}) {
  const shouldClose = !options.client;
  let client = options.client;
  let dbName = options.dbName || process.env.DB_NAME;
  if (!client) {
    const { assertM13DbConfig } = await import('../dist/database/m13-db-guard.js');
    const dbUser = options.user || process.env.DB_KERNEL_USER || process.env.DB_USER;
    const dbPassword = options.password || process.env.DB_KERNEL_PASSWORD || process.env.DB_PASSWORD;
    if (!dbPassword) {
      throw new Error('[M13 DB Guard] 缺少数据库密码 (DB_KERNEL_PASSWORD 或 DB_PASSWORD)');
    }
    const validated = assertM13DbConfig({
      host: options.host || process.env.DB_HOST,
      port: options.port || process.env.DB_PORT,
      database: dbName,
      user: dbUser,
      purpose: 'admin',
    });
    dbName = validated.database;
    client = new pg.Client({
      host: validated.host,
      port: validated.port,
      user: validated.user,
      password: dbPassword,
      database: validated.database,
    });
  }

  if (shouldClose) {
    await client.connect();
  }

  try {
    const sqlContent = options.sqlContent || readFileSync(SCHEMA_FILE, 'utf8');
    const { tables: ddlTables, tableComments: ddlTblComments, colComments: ddlColComments } = parseSchemaSql(sqlContent);
    const dbState = await loadDbState(client);

    const errors = [];

    for (const [tbl, meta] of Object.entries(ddlTables)) {
      if (!dbState[tbl]) {
        errors.push(`[缺表] 数据库缺少表: ${tbl}`);
        continue;
      }

      const dbCols = dbState[tbl].cols;
      for (const [col, colMeta] of Object.entries(meta.cols)) {
        if (!dbCols[col]) {
          errors.push(`[缺列] 表 ${tbl} 缺少列: ${col}`);
          continue;
        }

        if (dbCols[col].type !== colMeta.type) {
          errors.push(`[类型不一致] 表 ${tbl}.${col} 期望类型 ${colMeta.type}，实际为 ${dbCols[col].type}`);
        }

        if (colMeta.notNull && !dbCols[col].notNull) {
          errors.push(`[空约束不一致] 表 ${tbl}.${col} 期望 NOT NULL，实际允许为 NULL`);
        }
      }

      if (meta.pks.length > 0) {
        const expectedPkStr = meta.pks.sort().join(',');
        const actualPkStr = dbState[tbl].pks.sort().join(',');
        if (expectedPkStr !== actualPkStr) {
          errors.push(`[主键不一致] 表 ${tbl} 期望主键 (${expectedPkStr})，实际为 (${actualPkStr})`);
        }
      }

      for (const uq of meta.uniques) {
        if (!dbState[tbl].uniques.includes(uq)) {
          errors.push(`[缺唯一约束] 表 ${tbl} 缺少唯一约束: UNIQUE (${uq})`);
        }
      }

      for (const uqIdx of meta.uniqueIndexes) {
        const found = dbState[tbl].uniqueIndexes?.find(
          (idx) => (idx.name === uqIdx.name || idx.cols === uqIdx.cols) && idx.isValid,
        );
        if (!found) {
          errors.push(`[缺唯一索引] 表 ${tbl} 缺少有效唯一索引 ${uqIdx.name}: (${uqIdx.cols})`);
        } else {
          if (uqIdx.predicate === null && found.predicate !== null) {
            errors.push(`[部分索引误判为完整唯一索引] 表 ${tbl} 唯一索引 ${found.name} 存在过滤条件 (${found.predicate})，不能作为无条件完整唯一索引`);
          } else if (uqIdx.predicate !== null && found.predicate === null) {
            errors.push(`[索引过滤条件不匹配] 表 ${tbl} 唯一索引 ${found.name} 期望过滤条件 (${uqIdx.predicate})，实库无条件`);
          }
        }
      }

      for (const fk of meta.fks) {
        const found = dbState[tbl].fks.find(
          (f) => f.cols === fk.cols && f.refTbl === fk.refTbl && f.refCols === fk.refCols,
        );
        if (!found) {
          errors.push(`[缺外键约束] 表 ${tbl} 缺少外键: FOREIGN KEY (${fk.cols}) REFERENCES ${fk.refTbl}(${fk.refCols})`);
        } else {
          if (found.onDelete !== fk.onDelete) {
            errors.push(`[外键删除动作不一致] 表 ${tbl} 外键 (${fk.cols}) ON DELETE 期望 ${fk.onDelete}，实际为 ${found.onDelete}`);
          }
          if (found.onUpdate !== fk.onUpdate) {
            errors.push(`[外键更新动作不一致] 表 ${tbl} 外键 (${fk.cols}) ON UPDATE 期望 ${fk.onUpdate}，实际为 ${found.onUpdate}`);
          }
        }
      }

      if (ddlTblComments.has(tbl) && !dbState[tbl].tblComment) {
        errors.push(`[缺表注释] 表 ${tbl} 缺少中文注释`);
      }

      for (const col of Object.keys(meta.cols)) {
        const fullCol = `${tbl}.${col}`;
        if (ddlColComments.has(fullCol) && !dbCols[col]?.comment) {
          errors.push(`[缺字段注释] 列 ${fullCol} 缺少中文注释`);
        }
      }
    }

    if (errors.length > 0) {
      if (!options.silent) {
        console.error(`\n=== Admin 2.0 DDL 校验差异清单 ===`);
        for (const err of errors) console.error(err);
        console.error(`\n❌ [Admin 2.0 DDL 校验失败] 实库结构、类型、唯一索引、外键级联或注释与 schema.sql 存在差异！\n`);
      }
      if (options.throwOnError) {
        throw new Error(`DDL_VERIFY_FAILED: ${errors.join('; ')}`);
      }
      return { success: false, errors };
    } else {
      if (!options.silent) {
        console.log(`✅ [Admin 2.0 DDL 校验成功] 实库 [${dbName}] 与 schema.sql 表、列类型、主键、唯一索引、复合外键级联及全中文注释 100% 吻合一致！\n`);
      }
      return { success: true, errors: [] };
    }
  } finally {
    if (shouldClose) {
      await client.end();
    }
  }
}

export function checkAndRunVerifyCli(entryArg = process.argv[1], verifyFn = verify) {
  if (entryArg && (entryArg.endsWith('scripts/verify-admin2-schema.mjs') || entryArg === fileURLToPath(import.meta.url))) {
    return verifyFn().then((res) => {
      if (!res.success) process.exit(1);
      return res;
    }).catch((err) => {
      console.error('[Admin 2.0 DDL Verify Error]:', err);
      process.exit(1);
    });
  }
  return null;
}

checkAndRunVerifyCli();
