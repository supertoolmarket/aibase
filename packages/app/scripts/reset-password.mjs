import { randomInt } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { hashPassword } from '@supertoolmarket/admin-core';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(__dirname, '..');

function loadEnvIfPresent() {
  const envPath = path.join(appRoot, '.env');
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, 'utf8');
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) process.env[key] = val;
  }
}

function parseArgs(argv) {
  let identifier = '';
  let password = '';
  let grantOperator = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--identifier' && argv[i + 1]) {
      identifier = argv[++i].trim();
    } else if (arg === '--password' && argv[i + 1]) {
      password = argv[++i];
    } else if (arg === '--grant-operator') {
      grantOperator = true;
    }
  }
  return { identifier, password, grantOperator };
}

function generateTempPassword(length = 12) {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const all = upper + lower + digits;
  const chars = [
    upper[randomInt(upper.length)],
    lower[randomInt(lower.length)],
    digits[randomInt(digits.length)],
  ];
  while (chars.length < length) {
    chars.push(all[randomInt(all.length)]);
  }
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

async function main() {
  loadEnvIfPresent();
  const { identifier, password, grantOperator } = parseArgs(process.argv.slice(2));
  if (!identifier) {
    console.error('Usage: node scripts/reset-password.mjs --identifier <username|phone|email> [--password <newPassword>] [--grant-operator]');
    process.exit(1);
  }

  const nextPassword = password || generateTempPassword(12);
  if (nextPassword.length < 8) {
    console.error('Error: password must be at least 8 characters long.');
    process.exit(1);
  }

  const connectionString =
    process.env.DATABASE_URL ||
    `postgresql://${process.env.DB_USER || 'postgres'}:${encodeURIComponent(process.env.DB_PASSWORD || 'postgres')}@${process.env.DB_HOST || '127.0.0.1'}:${process.env.DB_PORT || '5432'}/${process.env.DB_NAME || 'admin2_dev'}`;

  const pool = new pg.Pool({ connectionString });
  try {
    const { rows } = await pool.query(
      `SELECT a.id, a.display_name, a.is_platform_operator
       FROM admin_identities i
       INNER JOIN admin_accounts a ON a.id = i.account_id
       WHERE i.value = $1 AND a.deleted_at IS NULL
       LIMIT 1`,
      [identifier],
    );
    if (rows.length === 0) {
      console.error(`Account not found for identifier: ${identifier}`);
      process.exit(1);
    }

    const account = rows[0];
    const passwordHash = await hashPassword(nextPassword);
    const nowIso = new Date().toISOString();

    await pool.query('BEGIN');
    await pool.query(
      `UPDATE admin_accounts
       SET password_hash = $1,
           password_reset_required = true,
           status = 'active',
           is_platform_operator = CASE WHEN $2 THEN true ELSE is_platform_operator END,
           updated_at = $3
       WHERE id = $4`,
      [passwordHash, grantOperator, nowIso, account.id],
    );
    const revoked = await pool.query(
      `UPDATE admin_sessions SET revoked_at = $1 WHERE account_id = $2 AND revoked_at IS NULL`,
      [nowIso, account.id],
    );
    await pool.query('COMMIT');

    console.log(`Password reset succeeded for account ${account.id} (${account.display_name || identifier}).`);
    console.log(`Revoked active sessions: ${revoked.rowCount || 0}`);
    if (grantOperator) {
      console.log('Platform operator flag ensured: true');
    }
    if (!password) {
      console.log(`Temporary password (change on next login): ${nextPassword}`);
    }
  } catch (err) {
    try { await pool.query('ROLLBACK'); } catch {}
    console.error('Reset password failed:', err?.message || err);
    process.exit(1);
  } finally {
    await pool.end();
  }
}

main();
