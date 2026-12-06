import assert from 'node:assert/strict';
import { quoteIdent } from '../../dist/utils/sql.js';

export async function runSqlUnitTests() {
  console.log('[M0-UT] Running SQL Util Unit Tests...');

  // 1. Normal identifier
  assert.equal(quoteIdent('users'), '"users"');
  assert.equal(quoteIdent('admin_accounts'), '"admin_accounts"');

  // 2. Identifier with uppercase and special chars
  assert.equal(quoteIdent('MyTable'), '"MyTable"');
  assert.equal(quoteIdent('user-data'), '"user-data"');

  // 3. Identifier with quotes to escape
  assert.equal(quoteIdent('weird"table'), '"weird""table"');
  assert.equal(quoteIdent('a"""b'), '"a""""""b"');

  // 4. Non-string error throwing
  assert.throws(
    () => quoteIdent(null),
    (err) => err instanceof TypeError && err.message.includes('Expected string for identifier'),
  );
  assert.throws(
    () => quoteIdent(123),
    (err) => err instanceof TypeError && err.message.includes('Expected string for identifier'),
  );
  assert.throws(
    () => quoteIdent({}),
    (err) => err instanceof TypeError,
  );

  console.log('    ✓ SQL util unit tests passed');
}
