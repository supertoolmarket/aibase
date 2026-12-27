import { Injectable, Logger, Optional, type OnModuleInit } from '@nestjs/common';
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { BusinessException, ErrorCode } from '@supertoolmarket/ai-agent-core';

const VAULT_CIPHERTEXT_PREFIX = 'v1';
const VAULT_SALT = 'stm-ai-provider-vault-salt-v1';
const VAULT_INFO = 'aes-256-gcm-provider-key';
const DEV_FALLBACK_MASTER_SEED = 'dabi-bpm6-dev-ai-provider-vault-master-seed-do-not-use-in-prod';

export function maskApiKeyPreview(apiKey: string): string {
  const trimmed = (apiKey || '').trim();
  if (!trimmed) return '****';
  if (trimmed.length >= 10) {
    return `${trimmed.slice(0, 4)}****${trimmed.slice(-4)}`;
  }
  if (trimmed.length > 4) {
    return `${trimmed.slice(0, 2)}****${trimmed.slice(-2)}`;
  }
  return '****';
}

@Injectable()
export class AesGcmCredentialVault implements OnModuleInit {
  private readonly logger = new Logger(AesGcmCredentialVault.name);
  private readonly masterKey: Buffer;
  public readonly keyVersion = VAULT_CIPHERTEXT_PREFIX;

  constructor(@Optional() customMasterKey?: string) {
    const rawSeed =
      customMasterKey ||
      process.env.AI_PROVIDER_MASTER_KEY ||
      process.env.ADMIN2_CONTEXT_HMAC_SECRET;

    if (!rawSeed) {
      if (process.env.NODE_ENV === 'production') {
        throw new Error(
          '[AesGcmCredentialVault] AI_PROVIDER_MASTER_KEY is required in production environment',
        );
      }
      this.logger.warn(
        '[AesGcmCredentialVault] AI_PROVIDER_MASTER_KEY not set; using deterministic dev fallback seed',
      );
    }

    const material = Buffer.from(rawSeed || DEV_FALLBACK_MASTER_SEED, 'utf8');
    this.masterKey = Buffer.from(
      hkdfSync('sha256', material, Buffer.from(VAULT_SALT, 'utf8'), Buffer.from(VAULT_INFO, 'utf8'), 32),
    );
  }

  onModuleInit(): void {
    this.runHealthCheck();
  }

  public runHealthCheck(): void {
    const probe = `vault-probe-${randomBytes(8).toString('hex')}`;
    const { ciphertext } = this.encrypt(probe);
    const decrypted = this.decrypt(ciphertext);
    if (decrypted !== probe) {
      throw new Error('[AesGcmCredentialVault] Startup encryption round-trip health check failed');
    }
  }

  public encrypt(plaintext: string): {
    ciphertext: string;
    masked: string;
    keyVersion: string;
  } {
    if (!plaintext || typeof plaintext !== 'string' || !plaintext.trim()) {
      throw new BusinessException(
        ErrorCode.MODEL_AUTH_FAILED,
        'API Key 明文不能为空',
      );
    }

    const clean = plaintext.trim();
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.masterKey, iv);
    const encrypted = Buffer.concat([cipher.update(clean, 'utf8'), cipher.final()]);
    const authTag = cipher.getAuthTag();

    const envelope = [
      VAULT_CIPHERTEXT_PREFIX,
      iv.toString('base64url'),
      authTag.toString('base64url'),
      encrypted.toString('base64url'),
    ].join(':');

    return {
      ciphertext: envelope,
      masked: maskApiKeyPreview(clean),
      keyVersion: this.keyVersion,
    };
  }

  public decrypt(ciphertext: string): string {
    if (!ciphertext || typeof ciphertext !== 'string') {
      throw new BusinessException(
        ErrorCode.MODEL_AUTH_FAILED,
        '供应商凭据密文缺失或格式非法',
      );
    }

    const parts = ciphertext.split(':');
    if (parts.length !== 4 || parts[0] !== VAULT_CIPHERTEXT_PREFIX) {
      throw new BusinessException(
        ErrorCode.MODEL_AUTH_FAILED,
        '不支持的凭据密文信封格式或密钥版本',
      );
    }

    try {
      const iv = Buffer.from(parts[1], 'base64url');
      const authTag = Buffer.from(parts[2], 'base64url');
      const payload = Buffer.from(parts[3], 'base64url');

      if (iv.length !== 12 || authTag.length !== 16) {
        throw new Error('Invalid IV or AuthTag length');
      }

      const decipher = createDecipheriv('aes-256-gcm', this.masterKey, iv);
      decipher.setAuthTag(authTag);
      const decrypted = Buffer.concat([decipher.update(payload), decipher.final()]);
      return decrypted.toString('utf8');
    } catch (err: any) {
      throw new BusinessException(
        ErrorCode.MODEL_AUTH_FAILED,
        `供应商凭据解密校验失败（可能密钥已轮换或密文损坏）: ${err.message}`,
      );
    }
  }
}
