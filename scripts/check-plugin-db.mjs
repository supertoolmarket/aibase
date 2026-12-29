#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

export const CORE_RUNTIME_FUNCTIONS = new Set([
  'fn_admin2_is_context_authorized',
  'fn_admin2_is_session_active',
  'fn_admin2_verify_security_context',
  'fn_admin2_set_security_context',
  'fn_admin2_ensure_system_session',
  'fn_admin2_is_member_of_tenant',
  'fn_admin2_authorize_job_tx',
  'fn_admin2_is_job_tx_authorized',
  'fn_admin2_verify_job_execution',
]);

export const FORBIDDEN_ACCOUNT_COLUMNS = [
  'deleted_at',
  'password_hash',
  'mfa_secret',
  'mfa_enabled',
  'primary_identity_id',
  'is_platform_operator',
  'password_reset_required',
  'credential_version',
];

export function stripSqlCommentsAndLiterals(sql) {
  let out = '';
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];
    if (ch === '-' && next === '-') {
      i += 2;
      while (i < sql.length && sql[i] !== '\n') i++;
      out += ' ';
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      let depth = 1;
      while (i < sql.length && depth > 0) {
        if (sql[i] === '/' && sql[i + 1] === '*') {
          depth++;
          i += 2;
        } else if (sql[i] === '*' && sql[i + 1] === '/') {
          depth--;
          i += 2;
        } else {
          i++;
        }
      }
      out += ' ';
      continue;
    }
    if (ch === '\'') {
      i++;
      while (i < sql.length) {
        if (sql[i] === '\'' && sql[i + 1] === '\'') i += 2;
        else if (sql[i] === '\'') {
          i++;
          break;
        } else i++;
      }
      out += ' ';
      continue;
    }
    if (ch === '$') {
      const m = /^\$([a-zA-Z_][a-zA-Z0-9_]*)?\$/.exec(sql.slice(i));
      if (m) {
        const tag = m[0];
        const end = sql.indexOf(tag, i + tag.length);
        i = end >= 0 ? end + tag.length : sql.length;
        out += ' ';
        continue;
      }
    }
    out += ch;
    i++;
  }
  return out;
}

export function walkFiles(dir, exts) {
  const result = [];
  if (!fs.existsSync(dir)) return result;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      result.push(...walkFiles(full, exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      result.push(full);
    }
  }
  return result;
}

export function extractFunctionGrantNames(pluginDir) {
  const granted = new Set();
  const files = walkFiles(path.join(pluginDir, 'src'), ['.ts']);
  for (const f of files) {
    const content = fs.readFileSync(f, 'utf8');
    const blockRe = /(?:FUNCTION_GRANTS|functionGrants)\s*(?:[:=]|(?::[^=]+)?=)\s*\{([\s\S]*?)\}/g;
    let bm;
    while ((bm = blockRe.exec(content)) !== null) {
      const body = bm[1];
      const keyRe = /['"`]([a-zA-Z_][a-zA-Z0-9_]*)(?:\([^'"`]*\))?['"`]\s*:/g;
      let km;
      while ((km = keyRe.exec(body)) !== null) {
        granted.add(km[1].toLowerCase());
      }
    }
  }
  return granted;
}

export function checkPlugin(pluginDir, rootDir = repoRoot) {
  const relPlugin = path.relative(rootDir, pluginDir);
  const errors = [];
  const serverDir = path.join(pluginDir, 'src', 'server');
  const grantedFnNames = extractFunctionGrantNames(pluginDir);

  const schemaFiles = walkFiles(serverDir, ['.sql', '.schema.ts']);
  const declaredNonTriggerFns = new Map(); // fnName -> file

  for (const sf of schemaFiles) {
    const raw = fs.readFileSync(sf, 'utf8');
    const relFile = path.relative(rootDir, sf);

    const topLevel = stripSqlCommentsAndLiterals(raw);
    const tableRe = /\bCREATE\s+(?:(?:GLOBAL|LOCAL)\s+)?(?:TEMP(?:ORARY)?\s+)?(?:UNLOGGED\s+)?TABLE\s+(?!IF\s+NOT\s+EXISTS\b)(?:["\w]+\.)?["']?([a-zA-Z_][a-zA-Z0-9_]*)["']?/gi;
    let m;
    while ((m = tableRe.exec(topLevel)) !== null) {
      if (/\bTEMP(?:ORARY)?\b/i.test(m[0])) continue;
      errors.push(`[Non-idempotent DDL] ${relFile}: CREATE TABLE "${m[1]}" is missing IF NOT EXISTS`);
    }
    const indexRe = /\bCREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?!IF\s+NOT\s+EXISTS\b)(?:["\w]+\.)?["']?([a-zA-Z_][a-zA-Z0-9_]*)["']?/gi;
    while ((m = indexRe.exec(topLevel)) !== null) {
      errors.push(`[Non-idempotent DDL] ${relFile}: CREATE INDEX "${m[1]}" is missing IF NOT EXISTS`);
    }

    const noComments = raw.replace(/--[^\n]*/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ');
    const fnRe = /\bCREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:["\w]+\.)?["']?([a-zA-Z_][a-zA-Z0-9_]*)["']?\s*\([^)]*\)\s*RETURNS\s+([a-zA-Z_]+)/gi;
    while ((m = fnRe.exec(noComments)) !== null) {
      const fnName = m[1].toLowerCase();
      const retType = m[2].toLowerCase();
      if (retType === 'trigger') continue;
      declaredNonTriggerFns.set(fnName, relFile);
    }
  }

  for (const [fnName, relFile] of declaredNonTriggerFns.entries()) {
    if (!grantedFnNames.has(fnName)) {
      errors.push(`[Undeclared function grant] ${relFile}: function "${fnName}" is not registered in plugin functionGrants`);
    }
  }

  const tsFiles = walkFiles(serverDir, ['.ts']).filter((f) => !f.endsWith('.schema.ts'));
  for (const tf of tsFiles) {
    const content = fs.readFileSync(tf, 'utf8');
    const relFile = path.relative(rootDir, tf);

    const callRe = /\b((?:admin_)?fn_[a-zA-Z0-9_]+)\s*\(/g;
    let cm;
    while ((cm = callRe.exec(content)) !== null) {
      const fnName = cm[1].toLowerCase();
      if (!grantedFnNames.has(fnName) && !CORE_RUNTIME_FUNCTIONS.has(fnName)) {
        errors.push(`[Unauthorized function call] ${relFile}: "${fnName}()" is neither declared in plugin functionGrants nor in the core public allowlist`);
      }
    }

    if (content.includes('admin_accounts')) {
      for (const col of FORBIDDEN_ACCOUNT_COLUMNS) {
        const colRe = new RegExp(`\\b(?:a|acc|admin_accounts)\\.${col}\\b`, 'i');
        if (colRe.test(content)) {
          errors.push(`[Restricted column access] ${relFile}: accessed unauthorized admin_accounts column "${col}" (use v_admin_accounts_public view or MemberQueryService instead)`);
        }
      }
    }
  }

  return { relPlugin, errors };
}

export function runCli(argv = process.argv.slice(2), rootDir = repoRoot) {
  const targets =
    argv.length > 0
      ? argv.map((a) => path.resolve(process.cwd(), a))
      : fs
          .readdirSync(path.join(rootDir, 'admin2', 'plugins'), { withFileTypes: true })
          .filter((d) => d.isDirectory())
          .map((d) => path.join(rootDir, 'admin2', 'plugins', d.name));

  let totalErrors = 0;
  for (const dir of targets) {
    const { relPlugin, errors } = checkPlugin(dir, rootDir);
    if (errors.length === 0) {
      console.log(`✓ ${relPlugin}: DB idempotency, function grants, and column boundaries passed`);
    } else {
      console.error(`✗ ${relPlugin}: found ${errors.length} DB permission/idempotency issue(s):`);
      for (const e of errors) {
        console.error(`    - ${e}`);
      }
      totalErrors += errors.length;
    }
  }

  return totalErrors;
}

export function checkAndRunPluginDbCli(entryArg = process.argv[1], argv = process.argv.slice(2)) {
  if (entryArg && (entryArg.endsWith('scripts/check-plugin-db.mjs') || entryArg === fileURLToPath(import.meta.url))) {
    const totalErrors = runCli(argv);
    if (totalErrors > 0) {
      process.exit(1);
    }
  }
}

checkAndRunPluginDbCli();
