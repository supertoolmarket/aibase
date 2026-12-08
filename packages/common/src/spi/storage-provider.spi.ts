import { StorageNotConfiguredException } from '../exceptions/business.exception.js';
import { NOOP_SPI_BRAND } from './org-context.spi.js';

export { StorageNotConfiguredException };

export const STORAGE_PROVIDER_SPI = Symbol.for('@supertoolmarket/admin:STORAGE_PROVIDER_SPI');

export interface StorageUploadContext {
  tenantId: string;
  userId?: string;
  bucket?: string;
  purpose?: string;
  meta?: Record<string, any>;
  tx?: any;
}

export interface StoredFileRecord {
  id: string;
  tenantId: string;
  bucket: string;
  filename: string;
  contentType: string;
  size: number;
  url?: string;
  creator?: string;
  meta?: Record<string, any>;
  createdAt: Date;
}

export interface StorageFileDownloadResult {
  buffer: Buffer;
  filename: string;
  contentType: string;
  size: number;
}

export interface CredentialVerifyResult {
  valid: boolean;
  reason?: string;
  record?: StoredFileRecord;
}

export interface StorageProviderSPI {
  upload(file: { buffer: Buffer; originalname: string; mimetype: string }, ctx: StorageUploadContext): Promise<StoredFileRecord>;
  download(id: string, ctx: { tenantId: string }): Promise<StorageFileDownloadResult>;
  getSignedUrl(id: string, ctx: { tenantId: string; expiresInSec?: number }): Promise<string>;
  getMetadata(id: string, ctx: { tenantId: string }): Promise<StoredFileRecord | null>;
  verifyCredential(id: string, ctx: { tenantId: string; userId?: string; purpose?: string; batchId?: string; requestId?: string }): Promise<CredentialVerifyResult>;
  bindAttachments(ids: string[], target: { targetType: string; targetId: string }, ctx: { tenantId: string; tx?: any }): Promise<void>;
}

export class NoopStorageProvider implements StorageProviderSPI {
  readonly [NOOP_SPI_BRAND] = true;
  async upload(): Promise<never> { throw new StorageNotConfiguredException(); }
  async download(): Promise<never> { throw new StorageNotConfiguredException(); }
  async getSignedUrl(): Promise<never> { throw new StorageNotConfiguredException(); }
  async getMetadata(): Promise<never> { throw new StorageNotConfiguredException(); }
  async verifyCredential(): Promise<never> { throw new StorageNotConfiguredException(); }
  async bindAttachments(): Promise<never> { throw new StorageNotConfiguredException(); }
}

