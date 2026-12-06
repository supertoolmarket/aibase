/**
 * JWT 与认证密钥统一安全配置 (SSOT)
 * 遵循 OWASP A02 加密规范：生产与预发布环境强制要求高强度密钥，严禁弱口令或源码固定密钥。
 */

export function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET;
  const isProd = process.env.NODE_ENV === 'production' || process.env.NODE_ENV === 'staging';

  if (isProd) {
    if (!secret || secret.trim().length < 32) {
      throw new Error(
        'FATAL [Security Compliance]: JWT_SECRET must be explicitly configured with at least 32 characters in production/staging environments.',
      );
    }
    return secret.trim();
  }

  if (secret) {
    if (secret.trim().length < 16) {
      throw new Error('FATAL: Configured JWT_SECRET is too short (min 16 chars required).');
    }
    return secret.trim();
  }

  // 仅供本地开发与单测隔离态兜底使用的 64 字节高熵开发密钥
  return 'admin2_dev_jwt_secret_high_entropy_key_64_bytes_must_override_in_production_!';
}

/** 短期访问令牌有效期（方案规定收敛到短期，如 15m） */
export function getAccessTokenExpiresIn(): string {
  return process.env.ACCESS_TOKEN_EXPIRES_IN || '15m';
}

/** 账号临时令牌有效期（选租户/改密阶段） */
export function getAccountTokenExpiresIn(): string {
  return process.env.ACCOUNT_TOKEN_EXPIRES_IN || '15m';
}

/** 会话空闲超时（毫秒，默认 2 小时） */
export function getSessionIdleTimeoutMs(): number {
  const configured = process.env.SESSION_IDLE_TIMEOUT_SECONDS;
  if (configured) {
    const sec = parseInt(configured, 10);
    if (!isNaN(sec) && sec > 0) return sec * 1000;
  }
  return 2 * 60 * 60 * 1000; // 2 hours
}

/** 会话绝对生命周期（毫秒，默认 7 天） */
export function getSessionTtlMs(): number {
  const configured = process.env.SESSION_TTL_SECONDS;
  if (configured) {
    const sec = parseInt(configured, 10);
    if (!isNaN(sec) && sec > 0) return sec * 1000;
  }
  return 7 * 24 * 60 * 60 * 1000; // 7 days
}
