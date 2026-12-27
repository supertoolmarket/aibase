import { Injectable, Optional } from '@nestjs/common';

export interface ProviderCacheEntryMeta {
  tenantId?: string;
  providerId: string;
  fingerprintKey: string;
}

interface InternalCacheEntry<T> {
  tenantId: string;
  providerId: string;
  value: T;
  expiresAt: number;
}

export interface ProviderCacheStats {
  size: number;
  maxEntries: number;
  hits: number;
  misses: number;
  evictions: number;
}

@Injectable()
export class ProviderCacheManager {
  private readonly cache = new Map<string, InternalCacheEntry<any>>();
  private readonly maxEntries: number;
  private readonly ttlMs: number;
  private hits = 0;
  private misses = 0;
  private evictions = 0;

  constructor(@Optional() options?: { maxEntries?: number; ttlMs?: number }) {
    this.maxEntries = Math.max(1, options?.maxEntries ?? 128);
    this.ttlMs = Math.max(1000, options?.ttlMs ?? 30 * 60 * 1000);
  }

  public getOrCreate<T>(meta: ProviderCacheEntryMeta, factory: () => T): T {
    const now = Date.now();
    const existing = this.cache.get(meta.fingerprintKey);
    if (existing) {
      if (existing.expiresAt > now) {
        // 刷新 LRU 顺序（删除后重新插入末尾）
        this.cache.delete(meta.fingerprintKey);
        this.cache.set(meta.fingerprintKey, existing);
        this.hits += 1;
        return existing.value as T;
      }
      this.cache.delete(meta.fingerprintKey);
      this.evictions += 1;
    }

    this.misses += 1;
    const created = factory();

    if (this.cache.size >= this.maxEntries) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey !== undefined) {
        this.cache.delete(oldestKey);
        this.evictions += 1;
      }
    }

    this.cache.set(meta.fingerprintKey, {
      tenantId: meta.tenantId || '',
      providerId: meta.providerId,
      value: created,
      expiresAt: now + this.ttlMs,
    });

    return created;
  }

  public invalidateProvider(tenantId: string, providerId?: string): number {
    let removed = 0;
    const targetTenant = tenantId || '';
    for (const [key, entry] of this.cache.entries()) {
      if (entry.tenantId !== targetTenant) continue;
      if (providerId && entry.providerId !== providerId) continue;
      this.cache.delete(key);
      removed += 1;
      this.evictions += 1;
    }
    return removed;
  }

  public clearAll(): void {
    this.evictions += this.cache.size;
    this.cache.clear();
  }

  public getStats(): ProviderCacheStats {
    return {
      size: this.cache.size,
      maxEntries: this.maxEntries,
      hits: this.hits,
      misses: this.misses,
      evictions: this.evictions,
    };
  }
}
