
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

  return 'admin2_dev_jwt_secret_high_entropy_key_64_bytes_must_override_in_production_!';
}

export function getAccessTokenExpiresIn(): string {
  return process.env.ACCESS_TOKEN_EXPIRES_IN || '15m';
}

export function getAccountTokenExpiresIn(): string {
  return process.env.ACCOUNT_TOKEN_EXPIRES_IN || '15m';
}

export function getSessionIdleTimeoutMs(): number {
  const configured = process.env.SESSION_IDLE_TIMEOUT_SECONDS;
  if (configured) {
    const sec = parseInt(configured, 10);
    if (!isNaN(sec) && sec > 0) return sec * 1000;
  }
  return 2 * 60 * 60 * 1000; // 2 hours
}

export function getSessionTtlMs(): number {
  const configured = process.env.SESSION_TTL_SECONDS;
  if (configured) {
    const sec = parseInt(configured, 10);
    if (!isNaN(sec) && sec > 0) return sec * 1000;
  }
  return 7 * 24 * 60 * 60 * 1000; // 7 days
}
