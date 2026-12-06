import React, { useState, useEffect } from 'react';
import { Badge, apiGet, useTranslation } from '@stm/admin-ui';

interface BatchAffiliationData {
  primaryDeptName?: string;
  affiliations: Array<{ deptId: string; deptName: string; isPrimary: boolean; position?: string }>;
}

// 模块级批量请求调度中心（带作用域代数屏障与 30s 有界 TTL，防止脏缓存长期滞留）
interface CacheEntry {
  data: BatchAffiliationData;
  expireAt: number;
}

const CACHE_TTL_MS = 30 * 1000;
let pendingMemberIds = new Set<string>();
let batchPromise: Promise<Record<string, BatchAffiliationData>> | null = null;
const globalAffiliationCache = new Map<string, CacheEntry>();
let cacheGeneration = 0;
const cacheListeners = new Set<(memberId?: string) => void>();

export function invalidateMemberDeptCache(memberId?: string) {
  cacheGeneration++;
  if (memberId) {
    globalAffiliationCache.delete(memberId);
  } else {
    globalAffiliationCache.clear();
  }
  cacheListeners.forEach((fn) => fn(memberId));
  window.dispatchEvent(new CustomEvent('admin:org:invalidate', { detail: { memberId } }));
}

export function getCachedAffiliation(memberId: string): BatchAffiliationData | undefined {
  const entry = globalAffiliationCache.get(memberId);
  if (!entry) return undefined;
  if (Date.now() > entry.expireAt) {
    globalAffiliationCache.delete(memberId);
    return undefined;
  }
  return entry.data;
}

export function setCachedAffiliation(memberId: string, data: BatchAffiliationData, expireAt = Date.now() + CACHE_TTL_MS) {
  globalAffiliationCache.set(memberId, { data, expireAt });
}

async function fetchBatch(ids: string[], genAtStart: number): Promise<Record<string, BatchAffiliationData>> {
  try {
    const res = await apiGet<Record<string, BatchAffiliationData>>(
      `/org/members/affiliations-batch?memberIds=${ids.join(',')}`,
    );
    if (res) {
      // 代数一致性检查：若在请求期间发生过缓存失效或租户切换，不再回填过期响应，且严格丢弃过期结果不得交付消费者
      if (cacheGeneration === genAtStart) {
        const expireAt = Date.now() + CACHE_TTL_MS;
        for (const [k, v] of Object.entries(res)) {
          globalAffiliationCache.set(k, { data: v, expireAt });
        }
        return res;
      }
      return {};
    }
  } catch {
    // ignore
  }
  return {};
}

function scheduleFetch(memberId: string): Promise<BatchAffiliationData | undefined> {
  const cached = getCachedAffiliation(memberId);
  if (cached) {
    return Promise.resolve(cached);
  }

  pendingMemberIds.add(memberId);

  if (!batchPromise) {
    const genAtStart = cacheGeneration;
    batchPromise = new Promise<Record<string, BatchAffiliationData>>((resolve) => {
      setTimeout(async () => {
        const toFetch = Array.from(pendingMemberIds);
        pendingMemberIds.clear();
        batchPromise = null;
        const result = await fetchBatch(toFetch, genAtStart);
        resolve(result);
      }, 10);
    });
  }

  return batchPromise.then((res) => res[memberId] || getCachedAffiliation(memberId));
}

export function MemberDeptColumn({ row }: { row: { id: string } }) {
  const { t } = useTranslation('ui');
  const memberId = row?.id;
  const [data, setData] = useState<BatchAffiliationData | undefined>(() =>
    memberId ? getCachedAffiliation(memberId) : undefined,
  );

  useEffect(() => {
    if (!memberId) return;
    let isMounted = true;
    let currentFetchGen = cacheGeneration;

    const loadData = () => {
      const fetchGen = ++currentFetchGen;
      scheduleFetch(memberId).then((res) => {
        // 请求代数校验：只有当请求代数仍与当前代数一致且组件处于挂载态时才执行更新
        if (isMounted && fetchGen === currentFetchGen && res) {
          setData(res);
        }
      });
    };

    loadData();

    const handleInvalidate = (invalidatedMemberId?: string) => {
      if (!invalidatedMemberId || invalidatedMemberId === memberId) {
        // 使此前在途的所有请求代数彻底作废
        currentFetchGen++;
        setData(undefined);
        loadData();
      }
    };

    cacheListeners.add(handleInvalidate);

    const handleCustomEvent = (e: any) => {
      handleInvalidate(e?.detail?.memberId);
    };

    window.addEventListener('admin:org:invalidate', handleCustomEvent);

    return () => {
      isMounted = false;
      cacheListeners.delete(handleInvalidate);
      window.removeEventListener('admin:org:invalidate', handleCustomEvent);
    };
  }, [memberId]);

  if (!data || !data.primaryDeptName) {
    const affiliations = data?.affiliations || [];
    if (affiliations.length > 0) {
      return <span className="text-xs text-muted-foreground whitespace-nowrap">{affiliations[0].deptName}</span>;
    }
    return <span className="text-xs text-muted-foreground whitespace-nowrap">-</span>;
  }

  const extraCount = Math.max(0, (data.affiliations?.length || 0) - 1);

  return (
    <div className="flex items-center gap-1.5 text-xs whitespace-nowrap">
      <span className="font-medium text-foreground whitespace-nowrap">{data.primaryDeptName}</span>
      {extraCount > 0 && (
        <Badge variant="secondary" className="text-[10px] px-1 py-0 h-4 bg-muted text-muted-foreground shrink-0 whitespace-nowrap">
          {t('ui:org.memberDeptColumn.extraCount', '+{{count}}兼', { count: extraCount })}
        </Badge>
      )}
    </div>
  );
}
