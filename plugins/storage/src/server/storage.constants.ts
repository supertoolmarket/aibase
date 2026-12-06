export const STORAGE_DATABASE_POOL = 'STORAGE_DATABASE_POOL';
export const STORAGE_ADAPTER = 'STORAGE_ADAPTER';

/** bucket 白名单（命名空间）。防任意 key 注入 */
export const STORAGE_BUCKETS = ['logo', 'avatar', 'attachment', 'export'] as const;
export type StorageBucket = (typeof STORAGE_BUCKETS)[number];

export function isValidBucket(bucket: string): bucket is StorageBucket {
  return (STORAGE_BUCKETS as readonly string[]).includes(bucket);
}

/** 存储驱动类型 */
export type StorageDriver = 'pg' | 's3';

export function getStorageDriver(): StorageDriver {
  return process.env['STORAGE_DRIVER'] === 's3' ? 's3' : 'pg';
}

/** 单对象大小上限（字节），默认 20MB，可由 STORAGE_MAX_SIZE_MB 覆盖 */
export function getMaxSizeBytes(): number {
  const mb = Number(process.env['STORAGE_MAX_SIZE_MB'] ?? 20);
  return (Number.isFinite(mb) && mb > 0 ? mb : 20) * 1024 * 1024;
}

/** 单文件硬上限 50MB */
export const HARD_CAP = 50 * 1024 * 1024;
