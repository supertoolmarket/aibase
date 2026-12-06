export const STORAGE_DATABASE_POOL = 'STORAGE_DATABASE_POOL';
export const STORAGE_ADAPTER = 'STORAGE_ADAPTER';

export const STORAGE_BUCKETS = ['logo', 'avatar', 'attachment', 'export'] as const;
export type StorageBucket = (typeof STORAGE_BUCKETS)[number];

export function isValidBucket(bucket: string): bucket is StorageBucket {
  return (STORAGE_BUCKETS as readonly string[]).includes(bucket);
}

export type StorageDriver = 'pg' | 's3';

export function getStorageDriver(): StorageDriver {
  return process.env['STORAGE_DRIVER'] === 's3' ? 's3' : 'pg';
}

export function getMaxSizeBytes(): number {
  const mb = Number(process.env['STORAGE_MAX_SIZE_MB'] ?? 20);
  return (Number.isFinite(mb) && mb > 0 ? mb : 20) * 1024 * 1024;
}

export const HARD_CAP = 50 * 1024 * 1024;
