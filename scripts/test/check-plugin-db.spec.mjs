import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  stripSqlCommentsAndLiterals,
  walkFiles,
  extractFunctionGrantNames,
  checkPlugin,
  runCli,
  checkAndRunPluginDbCli,
  CORE_RUNTIME_FUNCTIONS,
  FORBIDDEN_ACCOUNT_COLUMNS,
} from '../check-plugin-db.mjs';

console.log('=== [SCRIPTS UNIT SUITE] check-plugin-db.mjs ===');

// 1. stripSqlCommentsAndLiterals
{
  // Test comments and strings
  const sql1 = `
    -- line comment
    SELECT 1; -- comment at end of line without newline
    /* single block */
    /* outer /* nested */ comment */
    SELECT 'hello ''world''' AS str;
    SELECT $$ dollar quote $$;
    SELECT $tag$ tagged dollar quote $tag$;
    SELECT $unclosed unclosed dollar
    SELECT $1, $2;
  `;
  const stripped1 = stripSqlCommentsAndLiterals(sql1);
  assert.ok(!stripped1.includes('line comment'));
  assert.ok(!stripped1.includes('single block'));
  assert.ok(!stripped1.includes('nested'));
  assert.ok(!stripped1.includes('dollar quote'));
  assert.ok(stripped1.includes('SELECT'));

  // Test unclosed single quote string to EOF
  const strippedUnclosedStr = stripSqlCommentsAndLiterals("SELECT 'unclosed string at end");
  assert.equal(strippedUnclosedStr.trim(), "SELECT");

  // Test unclosed dollar quote tag to EOF
  const strippedUnclosedTag = stripSqlCommentsAndLiterals("SELECT $tag$unclosed dollar tag without close");
  assert.equal(strippedUnclosedTag.trim(), "SELECT");
}

// 2. walkFiles
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'walk-test-'));
  try {
    const emptyResult = walkFiles(path.join(tmp, 'nonexistent'), ['.ts']);
    assert.deepEqual(emptyResult, []);

    fs.mkdirSync(path.join(tmp, 'node_modules'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'node_modules', 'a.ts'), 'x');
    fs.mkdirSync(path.join(tmp, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'dist', 'b.ts'), 'x');
    fs.mkdirSync(path.join(tmp, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'sub', 'c.ts'), 'x');
    fs.writeFileSync(path.join(tmp, 'sub', 'd.sql'), 'x');
    fs.writeFileSync(path.join(tmp, 'sub', 'e.txt'), 'x');

    const res = walkFiles(tmp, ['.ts', '.sql']);
    assert.equal(res.length, 2);
    assert.ok(res.some(f => f.endsWith('c.ts')));
    assert.ok(res.some(f => f.endsWith('d.sql')));
    assert.ok(!res.some(f => f.includes('node_modules')));
    assert.ok(!res.some(f => f.includes('dist')));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// 3. extractFunctionGrantNames
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'extract-test-'));
  try {
    fs.mkdirSync(path.join(tmp, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, 'src', 'grants.ts'),
      `
      export const MY_FUNCTION_GRANTS = {
        'fn_one(int, text)': ['admin2_app_user'],
        "fn_two()": ['admin2_app_user'],
        \`fn_three\`: ['admin2_app_user'],
      };
      export const plugin = {
        functionGrants: {
          'fn_four(uuid)': ['admin2_app_user']
        }
      };
      `
    );
    const set = extractFunctionGrantNames(tmp);
    assert.ok(set.has('fn_one'));
    assert.ok(set.has('fn_two'));
    assert.ok(set.has('fn_three'));
    assert.ok(set.has('fn_four'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// 4. checkPlugin (Clean fixture & Error fixture)
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-test-'));
  try {
    const serverDir = path.join(tmp, 'src', 'server');
    fs.mkdirSync(serverDir, { recursive: true });

    // Clean schema & grants
    fs.writeFileSync(
      path.join(serverDir, 'schema.sql'),
      `
      -- Safe DDL
      CREATE TABLE IF NOT EXISTS sample_tbl (id text PRIMARY KEY);
      CREATE UNIQUE INDEX IF NOT EXISTS sample_idx ON sample_tbl (id);
      CREATE GLOBAL TEMP TABLE temp_tbl (id text);
      CREATE TEMPORARY TABLE temp_tbl2 (id text);
      CREATE OR REPLACE FUNCTION fn_sample_calc(a int) RETURNS int AS $$ BEGIN RETURN a; END; $$;
      CREATE OR REPLACE FUNCTION fn_audit_trigger() RETURNS trigger AS $$ BEGIN RETURN NEW; END; $$;
      `
    );
    fs.writeFileSync(
      path.join(tmp, 'src', 'constants.ts'),
      `export const SAMPLE_FUNCTION_GRANTS = { 'fn_sample_calc(int)': ['admin2_app_user'] };`
    );
    fs.writeFileSync(
      path.join(serverDir, 'service.ts'),
      `
      export class Service {
        run() {
          const x = fn_sample_calc(1);
          const y = fn_admin2_is_session_active();
          return x + y;
        }
      }
      `
    );
    fs.writeFileSync(
      path.join(serverDir, 'models.schema.ts'),
      `// .schema.ts is excluded from TS call checks`
    );

    const cleanRes = checkPlugin(tmp, path.dirname(tmp));
    assert.equal(cleanRes.errors.length, 0);

    // Test default rootDir parameter
    const defaultRootRes = checkPlugin(tmp);
    assert.equal(defaultRootRes.errors.length, 0);

    // Now introduce errors: non-idempotent table, non-idempotent index, ungranted function, ungranted call, forbidden column
    fs.writeFileSync(
      path.join(serverDir, 'bad_schema.sql'),
      `
      CREATE TABLE bad_tbl (id text);
      CREATE INDEX bad_idx ON bad_tbl (id);
      CREATE FUNCTION fn_ungranted() RETURNS text AS $$ BEGIN RETURN 'bad'; END; $$;
      `
    );
    fs.writeFileSync(
      path.join(serverDir, 'bad_service.ts'),
      `
      export class BadService {
        test() {
          fn_unknown_call();
          admin_fn_unauthorized();
          const sql = "SELECT a.password_hash, acc.mfa_secret FROM admin_accounts a";
        }
      }
      `
    );

    const badRes = checkPlugin(tmp, path.dirname(tmp));
    assert.ok(badRes.errors.length >= 6);
    assert.ok(badRes.errors.some(e => e.includes('CREATE TABLE "bad_tbl" 缺少 IF NOT EXISTS')));
    assert.ok(badRes.errors.some(e => e.includes('CREATE INDEX "bad_idx" 缺少 IF NOT EXISTS')));
    assert.ok(badRes.errors.some(e => e.includes('函数 "fn_ungranted" 未在插件 functionGrants 中登记')));
    assert.ok(badRes.errors.some(e => e.includes('fn_unknown_call')));
    assert.ok(badRes.errors.some(e => e.includes('admin_fn_unauthorized')));
    assert.ok(badRes.errors.some(e => e.includes('password_hash')));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// 5. runCli & checkAndRunPluginDbCli
{
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-test-'));
  try {
    const pluginsDir = path.join(tmpRoot, 'admin2', 'plugins');
    const goodPlugin = path.join(pluginsDir, 'good');
    fs.mkdirSync(path.join(goodPlugin, 'src', 'server'), { recursive: true });
    fs.writeFileSync(
      path.join(goodPlugin, 'src', 'server', 'init.sql'),
      'CREATE TABLE IF NOT EXISTS good_tbl (id text);'
    );

    // Test with explicit argv (good)
    const errCount1 = runCli([goodPlugin], tmpRoot);
    assert.equal(errCount1, 0);

    // Test with empty argv (finds good)
    const errCount2 = runCli([], tmpRoot);
    assert.equal(errCount2, 0);

    // Test with bad plugin
    const badPlugin = path.join(pluginsDir, 'bad');
    fs.mkdirSync(path.join(badPlugin, 'src', 'server'), { recursive: true });
    fs.writeFileSync(
      path.join(badPlugin, 'src', 'server', 'init.sql'),
      'CREATE TABLE bad_tbl (id text);'
    );
    const errCount3 = runCli([badPlugin], tmpRoot);
    assert.ok(errCount3 > 0);

    // Test default runCli params (both argv and rootDir)
    const errCountDefault = runCli();
    assert.equal(typeof errCountDefault, 'number');

    // checkAndRunPluginDbCli non-matching entryArg
    checkAndRunPluginDbCli('other-script.mjs', []);
    checkAndRunPluginDbCli(null);

    // checkAndRunPluginDbCli with matching entryArg and errors vs no errors
    const origExit = process.exit;
    let capturedCode = null;
    process.exit = (code) => { capturedCode = code; };
    try {
      capturedCode = null;
      checkAndRunPluginDbCli('scripts/check-plugin-db.mjs', [badPlugin]);
      assert.equal(capturedCode, 1);

      capturedCode = null;
      checkAndRunPluginDbCli('scripts/check-plugin-db.mjs', [goodPlugin]);
      assert.equal(capturedCode, null);
    } finally {
      process.exit = origExit;
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

console.log('✓ check-plugin-db.spec.mjs 100% passed');
