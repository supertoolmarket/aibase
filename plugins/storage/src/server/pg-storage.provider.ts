import { Injectable } from '@nestjs/common';
import { BusinessException } from '@supertoolmarket/admin-common';
import type { StorageAdapter, StorageBinaryRef, StorageSaveInput } from './storage.adapter.js';

@Injectable()
export class PgStorageAdapter implements StorageAdapter {
  readonly driver = 'pg' as const;

  async save(input: StorageSaveInput): Promise<{ data: Buffer | null }> {
    return { data: input.buffer };
  }

  async load(ref: StorageBinaryRef): Promise<Buffer> {
    if (!ref.data) {
      throw new BusinessException('NOT_FOUND', '对象内容不存在', 404);
    }
    return ref.data;
  }

  async remove(): Promise<void> {
    // 行删除即删除 data 列，无需额外操作
  }

  async presign(): Promise<string | null> {
    return null;
  }
}
