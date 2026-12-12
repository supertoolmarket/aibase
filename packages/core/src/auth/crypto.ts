import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto';
import { getJwtSecret } from './jwt-config.js';

const ALGO = 'aes-256-gcm';
const PREFIX = 'gcm1';
const IV_LEN = 12;

function deriveKey(): Buffer {
  const secret = process.env.MFA_ENC_KEY || getJwtSecret();
  return createHash('sha256').update(secret).digest();
}

export function encryptSecret(plain: string): string {
  const iv = randomBytes(IV_LEN);
  const cipher = createCipheriv(ALGO, deriveKey(), iv);
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PREFIX}:${iv.toString('base64')}:${tag.toString('base64')}:${ct.toString('base64')}`;
}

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

const BACKUP_PREFIX = 'bkp1';

function deriveBackupKey(): Buffer {
  const secret =
    process.env.BACKUP_CRED_KEY?.trim() ||
    process.env.AI_PROVIDER_MASTER_KEY?.trim() ||
    getJwtSecret();
  return createHash('sha256').update(`aibase:backup-cred:v1:${secret}`).digest();
}

/** Encrypt instance backup credentials with a purpose-separated AES-256-GCM key. */
export function encryptBackupSecret(plain: string): string {
  const iv = randomBytes(IV_LEN);
  const cipher = createCipheriv(ALGO, deriveBackupKey(), iv);
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${BACKUP_PREFIX}:${iv.toString('base64')}:${tag.toString('base64')}:${ct.toString('base64')}`;
}

/** Decrypt instance backup credentials encrypted with encryptBackupSecret. */
export function decryptBackupSecret(enc: string): string {
  const parts = enc.split(':');
  if (parts.length !== 4 || parts[0] !== BACKUP_PREFIX) {
    throw new Error('Invalid backup credential ciphertext format');
  }
  const [, ivB64, tagB64, ctB64] = parts;
  const decipher = createDecipheriv(ALGO, deriveBackupKey(), Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  const pt = Buffer.concat([
    decipher.update(Buffer.from(ctB64, 'base64')),
    decipher.final(),
  ]);
  return pt.toString('utf8');
}
