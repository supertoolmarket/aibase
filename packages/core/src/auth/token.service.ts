import crypto from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import { getAccessTokenExpiresIn, getAccountTokenExpiresIn, getJwtSecret } from './jwt-config.js';

export function computeCredentialVersion(passwordHash: string | null | undefined): string {
  if (!passwordHash) return 'none';
  return crypto.createHash('sha256').update(passwordHash).digest('hex').slice(0, 16);
}

export interface AccountTokenPayload {
  sub: string;
  typ: 'account';
  isPlatformOperator?: boolean;
  passwordResetRequired?: boolean;
  cv: string;
}

export interface AccessTokenPayload {
  sub: string;
  typ: 'access';
  tnt: string;
  un: string;
  sid: string;
  isPlatformOperator?: boolean;
}

export interface MfaTokenPayload {
  sub: string;
  typ: 'mfa';
  cv?: string;
}

export type AnyTokenPayload = AccountTokenPayload | AccessTokenPayload | MfaTokenPayload;

/**
 * 内部私有令牌签发服务（从 Nest 容器完全收敛，严禁作为公共 Provider 导出或跨模块检索）
 */
export class TokenService {
  readonly #jwt: JwtService;

  constructor(jwt?: JwtService) {
    this.#jwt = jwt ?? new JwtService({ secret: getJwtSecret() });
  }

  signAccountToken(
    accountId: string,
    isPlatformOperator = false,
    passwordResetRequired = false,
    credentialVersion: string = 'none',
  ): string {
    const payload: AccountTokenPayload = {
      sub: accountId,
      typ: 'account',
      isPlatformOperator,
      passwordResetRequired,
      cv: credentialVersion,
    };
    return this.#jwt.sign(payload, { expiresIn: getAccountTokenExpiresIn() as any });
  }

  signAccessToken(
    accountId: string,
    tenantId: string,
    membershipId: string,
    sid: string,
    isPlatformOperator = false,
    ttlMin?: number,
  ): string {
    const payload: AccessTokenPayload = {
      sub: accountId,
      typ: 'access',
      tnt: tenantId,
      un: membershipId,
      sid,
      isPlatformOperator,
    };
    const expiresIn = ttlMin && ttlMin > 0 ? `${ttlMin}m` : getAccessTokenExpiresIn();
    return this.#jwt.sign(payload, { expiresIn: expiresIn as any });
  }

  signMfaToken(accountId: string, credentialVersion?: string): string {
    const payload: MfaTokenPayload = {
      sub: accountId,
      typ: 'mfa',
      ...(credentialVersion ? { cv: credentialVersion } : {}),
    };
    return this.#jwt.sign(payload, { expiresIn: '5m' });
  }

  verifyMfaToken(token: string): { accountId: string; cv?: string } | null {
    try {
      const payload = this.#jwt.verify<AnyTokenPayload>(token);
      return payload.typ === 'mfa' ? { accountId: payload.sub, cv: (payload as MfaTokenPayload).cv } : null;
    } catch {
      return null;
    }
  }
}
