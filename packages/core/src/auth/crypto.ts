/**
 * 对称加密工具（AES-256-GCM），用于安全加密存储 MFA/TOTP 密钥。
 * 遵循 OWASP A02 加密规范：密钥绝不明文落库，密文包含随机 IV 与认证标签防篡改。
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto';
import { getJwtSecret } from './jwt-config.js';

const ALGO = 'aes-256-gcm';
const PREFIX = 'gcm1';
const IV_LEN = 12;

function deriveKey(): Buffer {
  const secret = process.env.MFA_ENC_KEY || getJwtSecret();
  return createHash('sha256').update(secret).digest();
}

/** 加密明文 → `gcm1:ivB64:tagB64:ctB64` */
export function encryptSecret(plain: string): string {
  const iv = randomBytes(IV_LEN);
  const cipher = createCipheriv(ALGO, deriveKey(), iv);
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PREFIX}:${iv.toString('base64')}:${tag.toString('base64')}:${ct.toString('base64')}`;
}

/** 解密 `gcm1:...`；格式非法或认证失败抛错 */
export function decryptSecret(enc: string): string {
  const parts = enc.split(':');
  if (parts.length !== 4 || parts[0] !== PREFIX) {
    throw new Error('密文格式非法或非 gcm1 格式');
  }
  const [, ivB64, tagB64, ctB64] = parts;
  const decipher = createDecipheriv(ALGO, deriveKey(), Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  const pt = Buffer.concat([
    decipher.update(Buffer.from(ctB64, 'base64')),
    decipher.final(),
  ]);
  return pt.toString('utf8');
}
