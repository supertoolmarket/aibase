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
} from '@stm/admin-common';
import { KERNEL_DRIZZLE } from '../database/kernel-tokens.js';
import * as schema from '../database/schema.js';
import { accounts } from '../database/schema.js';
import { encryptSecret, decryptSecret } from './crypto.js';

/** TOTP 签发方（展示在验证器 App 里的名称） */
const MFA_ISSUER = process.env.MFA_ISSUER || 'AdminTemplate';

/**
 * MFA / TOTP 两步验证服务。
 * 每账号自助启用：setup（生成密钥）→ enable（验证首个验证码后开启）→ 登录二次校验。
 * 密钥经 AES-256-GCM 加密后存 accounts.mfaSecret，绝不明文落库。
 */
@Injectable()
export class MfaService {
  private readonly logger = new Logger(MfaService.name);
  private readonly auditSink: AuditSinkSPI;

  constructor(
    @Inject(KERNEL_DRIZZLE) private readonly db: NodePgDatabase<typeof schema>,
    @Optional() @Inject(AUDIT_SINK_SPI) audit?: AuditSinkSPI,
  ) {
    this.auditSink = audit || new NoopAuditSink();
    // 容忍 ±1 个时间步长（30s）的时钟漂移
    authenticator.options = { window: 1 };
  }

  private async getAccount(accountId: string) {
    const [acc] = await this.db.select().from(accounts).where(eq(accounts.id, accountId)).limit(1);
    if (!acc) throw new BusinessException('BAD_REQUEST', '账号不存在', 400);
    return acc;
  }

  /** 当前 MFA 状态 */
  async status(accountId: string): Promise<{ enabled: boolean }> {
    const acc = await this.getAccount(accountId);
    return { enabled: acc.mfaEnabled };
  }

  /**
   * 生成新的 TOTP 密钥并返回绑定信息（尚未启用）。
   * 密钥加密暂存到 mfaSecret，enable 校验通过后再置 mfaEnabled=true。
   */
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

  /** 校验验证码是否匹配账号当前（加密存储的）密钥 */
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

  /** 验证 setup 时的首个验证码，开启 MFA */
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

  /** 关闭 MFA（需当前有效验证码，防止会话被盗后被关闭） */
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

  /** 登录二次校验：账号是否通过 TOTP（供登录流程调用） */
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
