import { StorageNotConfiguredException } from '../exceptions/business.exception.js';
import { NOOP_SPI_BRAND } from './org-context.spi.js';

export { StorageNotConfiguredException };

export const STORAGE_PROVIDER_SPI = Symbol.for('@stm/admin:STORAGE_PROVIDER_SPI');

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
  /** 上传文件至存储底座 */
  upload(file: { buffer: Buffer; originalname: string; mimetype: string }, ctx: StorageUploadContext): Promise<StoredFileRecord>;
  /** 下载文件二进制内容与元数据 */
  download(id: string, ctx: { tenantId: string }): Promise<StorageFileDownloadResult>;
  /** 获取文件可访问的临时签名 URL */
  getSignedUrl(id: string, ctx: { tenantId: string; expiresInSec?: number }): Promise<string>;
  /** 获取文件元数据 */
  getMetadata(id: string, ctx: { tenantId: string }): Promise<StoredFileRecord | null>;
  /** 校验附件授权凭据是否合法（租户隔离、创建人校验、防重复绑定） */
  verifyCredential(id: string, ctx: { tenantId: string; userId?: string; purpose?: string; batchId?: string; requestId?: string }): Promise<CredentialVerifyResult>;
  /** 将附件与目标业务单据进行持久化绑定（防止孤儿文件） */
  bindAttachments(ids: string[], target: { targetType: string; targetId: string }, ctx: { tenantId: string; tx?: any }): Promise<void>;
}

/** 默认严格阻断实现：未装配 StoragePlugin 时，调用任何存储方法均统一抛出业务阻断异常 */
export class NoopStorageProvider implements StorageProviderSPI {
  readonly [NOOP_SPI_BRAND] = true;
  async upload(): Promise<never> { throw new StorageNotConfiguredException(); }
  async download(): Promise<never> { throw new StorageNotConfiguredException(); }
  async getSignedUrl(): Promise<never> { throw new StorageNotConfiguredException(); }
  async getMetadata(): Promise<never> { throw new StorageNotConfiguredException(); }
  async verifyCredential(): Promise<never> { throw new StorageNotConfiguredException(); }
  async bindAttachments(): Promise<never> { throw new StorageNotConfiguredException(); }
}

