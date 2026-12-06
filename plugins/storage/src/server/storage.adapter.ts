import type { StorageDriver } from './storage.constants.js';

export interface StorageBinaryRef {
  id: string;
  tenantId: string;
  bucket: string;
  objectKey: string;
  contentType: string | null;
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
  save(input: StorageSaveInput): Promise<{ data: Buffer | null }>;
  load(ref: StorageBinaryRef): Promise<Buffer>;
  remove(ref: StorageBinaryRef): Promise<void>;
  presign(ref: StorageBinaryRef, op: 'get' | 'put', expiresInSec?: number): Promise<string | null>;
}
