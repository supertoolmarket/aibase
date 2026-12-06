import { Injectable } from '@nestjs/common';
import { BusinessException } from '@stm/admin-common';
import type { StorageAdapter, StorageBinaryRef, StorageSaveInput } from './storage.adapter.js';

/**
 * PG 驱动（默认，零外部组件）：二进制随元数据行的 data 列（bytea）存取。
 * save 仅回传 buffer 供 service 一次性插入；load 取行内 data；remove 由行删除兜底。
 */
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
