import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { eq } from 'drizzle-orm';
// @ts-ignore otplib types re-export through subdependency under pnpm preserveSymlinks
import { authenticator } from 'otplib';
import * as QRCode from 'qrcode';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import {
  AUDIT_SINK_SPI,
  type AuditSinkSPI,
  BusinessException,
  NoopAuditSink,
} from '@supertoolmarket/admin-common';
import { KERNEL_DRIZZLE } from '../database/kernel-tokens.js';
import * as schema from '../database/schema.js';
import { accounts } from '../database/schema.js';
import { encryptSecret, decryptSecret } from './crypto.js';

const MFA_ISSUER = process.env.MFA_ISSUER || 'AdminTemplate';

@Injectable()
export class MfaService {
  private readonly logger = new Logger(MfaService.name);
  private readonly auditSink: AuditSinkSPI;

  constructor(
    @Inject(KERNEL_DRIZZLE) private readonly db: NodePgDatabase<typeof schema>,
    @Optional() @Inject(AUDIT_SINK_SPI) audit?: AuditSinkSPI,
  ) {
    this.auditSink = audit || new NoopAuditSink();
    authenticator.options = { window: 1 };
  }

  private async getAccount(accountId: string) {
    const [acc] = await this.db.select().from(accounts).where(eq(accounts.id, accountId)).limit(1);
    if (!acc) throw new BusinessException('BAD_REQUEST', '账号不存在', 400);
    return acc;
  }

  async status(accountId: string): Promise<{ enabled: boolean }> {
    const acc = await this.getAccount(accountId);
    return { enabled: acc.mfaEnabled };
  }

  async setup(
    accountId: string,
    accountLabel: string,
  ): Promise<{ secret: string; otpauthUri: string; qrDataUrl: string }> {
    const acc = await this.getAccount(accountId);
    if (acc.mfaEnabled) {
      throw new BusinessException('BAD_REQUEST', 'MFA 已启用，如需重置请先关闭', 400);
    }

    const secret = authenticator.generateSecret();
    const otpauthUri = authenticator.keyuri(accountLabel || accountId, MFA_ISSUER, secret);
    const qrDataUrl = await QRCode.toDataURL(otpauthUri);

    await this.db
      .update(accounts)
      .set({
        mfaSecret: encryptSecret(secret),
        mfaEnabled: false,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(accounts.id, accountId));

    return { secret, otpauthUri, qrDataUrl };
  }

  private verifyAgainstStored(secretEnc: string | null, code: string): boolean {
    if (!secretEnc) return false;
    let secret: string;
    try {
      secret = decryptSecret(secretEnc);
    } catch {
      return false;
    }
    const token = (code || '').replace(/\s/g, '');
    return authenticator.verify({ token, secret });
  }

  async enable(accountId: string, code: string): Promise<{ enabled: true }> {
    const acc = await this.getAccount(accountId);
    if (acc.mfaEnabled) return { enabled: true };
    if (!this.verifyAgainstStored(acc.mfaSecret, code)) {
      throw new BusinessException('BAD_REQUEST', '验证码不正确，请重试', 400);
    }
    await this.db
      .update(accounts)
      .set({ mfaEnabled: true, updatedAt: new Date().toISOString() })
      .where(eq(accounts.id, accountId));
    await this.auditSink.logOperation({
      action: 'MFA_ENABLE',
      targetType: 'account',
      targetId: accountId,
      status: 'SUCCESS',
      ctx: { actorAccount: accountId },
    });
    this.logger.log(`MFA enabled: account=${accountId}`);
    return { enabled: true };
  }

  async disable(accountId: string, code: string): Promise<{ enabled: false }> {
    const acc = await this.getAccount(accountId);
    if (!acc.mfaEnabled) return { enabled: false };
    if (!this.verifyAgainstStored(acc.mfaSecret, code)) {
      throw new BusinessException('BAD_REQUEST', '验证码不正确，无法关闭 MFA', 400);
    }
    await this.db
      .update(accounts)
      .set({ mfaEnabled: false, mfaSecret: null, updatedAt: new Date().toISOString() })
      .where(eq(accounts.id, accountId));
    await this.auditSink.logOperation({
      action: 'MFA_DISABLE',
      targetType: 'account',
      targetId: accountId,
      status: 'SUCCESS',
      ctx: { actorAccount: accountId },
    });
    this.logger.log(`MFA disabled: account=${accountId}`);
    return { enabled: false };
  }

  async verifyLoginCode(accountId: string, code: string): Promise<boolean> {
    const acc = await this.getAccount(accountId);
    if (!acc.mfaEnabled) return true;
    const ok = this.verifyAgainstStored(acc.mfaSecret, code);
    await this.auditSink.logOperation({
      action: 'MFA_CHALLENGE',
      targetType: 'account',
      targetId: accountId,
      status: ok ? 'SUCCESS' : 'FAILURE',
      ctx: { actorAccount: accountId },
    });
    return ok;
  }
}
