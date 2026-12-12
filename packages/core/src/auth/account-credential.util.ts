import { randomInt } from 'crypto';
import { and, eq, isNull, ne } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import {
  BusinessException,
  NoopAuditSink,
  validateLoginIdentifier,
  type AuditSinkSPI,
} from '@supertoolmarket/admin-common';
import * as schema from '../database/schema.js';
import { accounts, identities, sessions } from '../database/schema.js';
import { generateId, ID_PREFIXES } from '../common/utils/id.js';
import { hashPassword } from '../common/utils/password.js';
import { assertValidUsername } from './dto/auth.dto.js';
import type { SessionService } from './session.service.js';

const UPPER_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const LOWER_CHARS = 'abcdefghijkmnopqrstuvwxyz';
const DIGIT_CHARS = '23456789';
const ALL_CHARS = UPPER_CHARS + LOWER_CHARS + DIGIT_CHARS;

/**
 * Generates a strong temporary password guaranteed to contain uppercase, lowercase, and digits.
 */
export function generateTemporaryPassword(length = 12): string {
  const safeLen = Math.max(8, length);
  const chars: string[] = [
    UPPER_CHARS[randomInt(UPPER_CHARS.length)],
    LOWER_CHARS[randomInt(LOWER_CHARS.length)],
    DIGIT_CHARS[randomInt(DIGIT_CHARS.length)],
  ];
  while (chars.length < safeLen) {
    chars.push(ALL_CHARS[randomInt(ALL_CHARS.length)]);
  }
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = randomInt(i + 1);
    const tmp = chars[i];
    chars[i] = chars[j];
    chars[j] = tmp;
  }
  return chars.join('');
}

export interface ResetAccountPasswordOptions {
  db: NodePgDatabase<typeof schema>;
  accountId: string;
  actorAccountId?: string;
  tenantId?: string;
  sessions?: SessionService;
  auditSink?: AuditSinkSPI;
  clearThrottle?: (accountId: string) => void | Promise<void>;
}

export interface ResetAccountPasswordResult {
  accountId: string;
  temporaryPassword: string;
  passwordResetRequired: true;
  revokedSessionCount: number;
}

/**
 * Resets an account password to a one-time temporary password, enforces password change on next
 * login, revokes all active sessions, and emits an audit record without storing plaintext secrets.
 */
export async function resetAccountPasswordWithRevocation(
  opts: ResetAccountPasswordOptions,
): Promise<ResetAccountPasswordResult> {
  const temporaryPassword = generateTemporaryPassword(12);
  const passwordHash = await hashPassword(temporaryPassword);
  const nowIso = new Date().toISOString();

  const revokedSessionIds = await opts.db.transaction(async (tx) => {
    const [updated] = await tx
      .update(accounts)
      .set({
        passwordHash,
        passwordResetRequired: true,
        updatedAt: nowIso,
      })
      .where(and(eq(accounts.id, opts.accountId), isNull(accounts.deletedAt)))
      .returning({ id: accounts.id });

    if (!updated) {
      throw new BusinessException('NOT_FOUND', `账号不存在或已删除: ${opts.accountId}`, 404);
    }

    const revoked = await tx
      .update(sessions)
      .set({ revokedAt: nowIso })
      .where(and(eq(sessions.accountId, opts.accountId), isNull(sessions.revokedAt)))
      .returning({ id: sessions.id });

    return revoked.map((row) => row.id);
  });

  if (opts.clearThrottle) {
    await opts.clearThrottle(opts.accountId);
  }

  if (opts.sessions && revokedSessionIds.length > 0) {
    await opts.sessions.publishKickedEvents(opts.accountId, revokedSessionIds);
  }

  const sink = opts.auditSink || new NoopAuditSink();
  await sink.logOperation({
    action: 'UPDATE',
    targetType: 'account',
    targetId: opts.accountId,
    details: {
      event: 'password_reset_by_admin',
      revokedSessionCount: revokedSessionIds.length,
    },
    status: 'SUCCESS',
    ctx: {
      actorAccount: opts.actorAccountId,
      tenantId: opts.tenantId,
    },
  });

  return {
    accountId: opts.accountId,
    temporaryPassword,
    passwordResetRequired: true,
    revokedSessionCount: revokedSessionIds.length,
  };
}

export interface UpsertAccountIdentifiersInput {
  username?: string | null;
  phone?: string | null;
  email?: string | null;
}

/**
 * Atomically updates or clears username, phone, and email login identifiers for an account
 * while enforcing format validation, global uniqueness, and retention of at least one identifier.
 */
export async function upsertAccountIdentifiers(
  db: NodePgDatabase<typeof schema>,
  accountId: string,
  updates: UpsertAccountIdentifiersInput,
): Promise<{ username: string | null; phone: string | null; email: string | null }> {
  const entries: Array<{ type: 'username' | 'phone' | 'email'; value: string | null }> = [];
  if (updates.username !== undefined) {
    const rawUsername = updates.username === null ? '' : updates.username.trim();
    if (rawUsername) {
      entries.push({ type: 'username', value: assertValidUsername(rawUsername) });
    } else {
      entries.push({ type: 'username', value: null });
    }
  }
  if (updates.phone !== undefined) {
    const rawPhone = updates.phone === null ? '' : updates.phone.trim();
    if (rawPhone) {
      const parsed = validateLoginIdentifier(rawPhone, {
        phone: true,
        email: false,
        username: false,
      });
      if (!parsed.ok) {
        throw new BusinessException('BAD_REQUEST', parsed.message || '手机号格式不正确', 400);
      }
      if (parsed.type !== 'phone') {
        throw new BusinessException('BAD_REQUEST', '手机号格式不正确', 400);
      }
      entries.push({ type: 'phone', value: parsed.value });
    } else {
      entries.push({ type: 'phone', value: null });
    }
  }
  if (updates.email !== undefined) {
    const rawEmail = updates.email === null ? '' : updates.email.trim().toLowerCase();
    if (rawEmail) {
      const parsed = validateLoginIdentifier(rawEmail, {
        phone: false,
        email: true,
        username: false,
      });
      if (!parsed.ok) {
        throw new BusinessException('BAD_REQUEST', parsed.message || '邮箱格式不正确', 400);
      }
      if (parsed.type !== 'email') {
        throw new BusinessException('BAD_REQUEST', '邮箱格式不正确', 400);
      }
      entries.push({ type: 'email', value: parsed.value });
    } else {
      entries.push({ type: 'email', value: null });
    }
  }

  return db.transaction(async (tx) => {
    const existingAll = await tx
      .select()
      .from(identities)
      .where(eq(identities.accountId, accountId));

    const simulatedTypes = new Set(existingAll.map((row) => `${row.type}:${row.value}`));
    for (const entry of entries) {
      for (const row of existingAll) {
        if (row.type === entry.type) {
          simulatedTypes.delete(`${row.type}:${row.value}`);
        }
      }
      if (entry.value) {
        simulatedTypes.add(`${entry.type}:${entry.value}`);
      }
    }
    if (simulatedTypes.size === 0) {
      throw new BusinessException('BAD_REQUEST', '账号至少需保留一种登录标识（用户名/手机号/邮箱）', 400);
    }

    for (const entry of entries) {
      if (entry.value) {
        const [conflict] = await tx
          .select({ id: identities.id, accountId: identities.accountId })
          .from(identities)
          .where(
            and(
              eq(identities.type, entry.type),
              eq(identities.value, entry.value),
              ne(identities.accountId, accountId),
            ),
          )
          .limit(1);

        if (conflict) {
          const label = entry.type === 'username' ? '用户名' : entry.type === 'phone' ? '手机号' : '邮箱';
          throw new BusinessException('CONFLICT', `${label} '${entry.value}' 已被其他账号绑定`, 409);
        }

        const existingOfType = existingAll.find((row) => row.type === entry.type);
        if (existingOfType) {
          await tx
            .update(identities)
            .set({ value: entry.value, isVerified: true })
            .where(eq(identities.id, existingOfType.id));
        } else {
          await tx.insert(identities).values({
            id: generateId(ID_PREFIXES.identity),
            accountId,
            type: entry.type,
            value: entry.value,
            isVerified: true,
            isPrimary: existingAll.length === 0,
          });
        }
      } else {
        await tx
          .delete(identities)
          .where(and(eq(identities.accountId, accountId), eq(identities.type, entry.type)));
      }
    }

    const finalRows = await tx
      .select({ type: identities.type, value: identities.value })
      .from(identities)
      .where(eq(identities.accountId, accountId));

    return {
      username: finalRows.find((r) => r.type === 'username')?.value ?? null,
      phone: finalRows.find((r) => r.type === 'phone')?.value ?? null,
      email: finalRows.find((r) => r.type === 'email')?.value ?? null,
    };
  });
}
