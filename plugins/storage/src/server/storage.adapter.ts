import type { StorageDriver } from './storage.constants.js';

export interface StorageBinaryRef {
  id: string;
  tenantId: string;
  bucket: string;
  objectKey: string;
  contentType: string | null;
  /** PG 驱动下的行内二进制（download 查询时带出） */
  data?: Buffer | null;
}

export interface StorageSaveInput {
  id: string;
  tenantId: string;
  bucket: string;
  objectKey: string;
  contentType: string | null;
  buffer: Buffer;
}

export interface StorageAdapter {
  readonly driver: StorageDriver;
  /** 写入二进制，返回要落到行 data 列的值（PG=buffer，S3=null） */
  save(input: StorageSaveInput): Promise<{ data: Buffer | null }>;
  /** 读取二进制（PG 取 ref.data；S3 按 key 拉取） */
  load(ref: StorageBinaryRef): Promise<Buffer>;
  /** 删除二进制（PG 由行删除兜底，无操作；S3 删对象） */
  remove(ref: StorageBinaryRef): Promise<void>;
  /** 预签名 URL（仅 S3；PG 返回 null） */
  presign(ref: StorageBinaryRef, op: 'get' | 'put', expiresInSec?: number): Promise<string | null>;
}
