/**
 * useDict.ts — 字典数据消费 Hook
 * 接入宿主真实租户订阅 (useAuthStore)、语言环境与会话代数屏障，
 * 复用宿主 apiClient 享受自动预刷新与 401 续签重试保护。
 */

import { useState, useEffect, useRef, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuthStore, apiGet, i18n as hostI18n } from '@stm/admin-ui';
import type { DictConsumerItem, DictConsumeResult } from '../../server/dict.entities.js';

export interface UseDictOptions {
  tenantId?: string;
  locale?: string;
  autoSelectDefault?: boolean;
  i18n?: typeof hostI18n;
}

export interface UseDictResult {
  items: DictConsumerItem[];
  loading: boolean;
  isFallback: boolean;
  defaultItem: DictConsumerItem | null;
  getLabel: (value: string) => string;
  getItem: (value: string) => DictConsumerItem | undefined;
  refresh: () => Promise<void>;
}

// 内存租户隔离缓存：[tenantId, typeCode, locale] -> items
const clientDictCache = new Map<string, { result: DictConsumeResult; timestamp: number }>();

export function clearClientDictCache(typeCode?: string): void {
  if (typeCode) {
    for (const k of clientDictCache.keys()) {
      if (k.includes(`:${typeCode}:`)) {
        clientDictCache.delete(k);
      }
    }
  } else {
    clientDictCache.clear();
  }
}

export function useDict(typeCode: string, options: UseDictOptions = {}): UseDictResult {
  // 1. 订阅宿主真实状态机：租户、会话 ID 与状态变动
  const authTenantId = useAuthStore((s) => s.currentTenant?.id) || '';
  const sessionId = useAuthStore((s) => s.sessionId) || '';
  const effectiveTenantId = options.tenantId || authTenantId;

  // 2. 响应式订阅宿主 i18n 语言变更，确保多语言切换时组件自动重渲染
  const targetI18n = options.i18n || hostI18n;
  const { i18n: translationI18n } = useTranslation(undefined, { i18n: targetI18n as any });
  const currentI18nLanguage = translationI18n?.language || '';

  const storedLang = localStorage.getItem('lang');
  const effectiveLocale = options.locale || currentI18nLanguage || storedLang || 'zh-CN';

  const [items, setItems] = useState<DictConsumerItem[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [isFallback, setIsFallback] = useState<boolean>(false);
  const requestIdRef = useRef<number>(0);

  const fetchDict = useCallback(
    async (signal?: AbortSignal, isMountedCheck: () => boolean = () => true) => {
      const currentRequestId = ++requestIdRef.current;
      const cacheKey = `${effectiveTenantId}:${typeCode}:${effectiveLocale}`;

      const cached = clientDictCache.get(cacheKey);
      if (cached && Date.now() - cached.timestamp < 3 * 60 * 1000) {
        setItems(cached.result.items);
        setIsFallback(cached.result.isFallback);
        setLoading(false);
        return;
      }

      setLoading(true);
      try {
        // 复用宿主 apiClient 发送请求，透传 AbortSignal 享受 401 自动续签与网络取消
        const result = await apiGet<DictConsumeResult>(
          `/dict/consume/${encodeURIComponent(typeCode)}`,
          undefined,
          { signal },
        );

        // 迟到响应防护：若当前请求 ID 已过期（如用户切换了租户、会话或组件已卸载），丢弃本次结果
        if (currentRequestId === requestIdRef.current && isMountedCheck()) {
          const rawItems = Array.isArray(result?.items)
            ? result.items
            : Array.isArray(result)
              ? (result as DictConsumerItem[])
              : [];
          const consumeRes: DictConsumeResult = {
            typeCode,
            isFallback: Boolean(result?.isFallback),
            items: rawItems,
          };
          clientDictCache.set(cacheKey, { result: consumeRes, timestamp: Date.now() });
          setItems(rawItems);
          setIsFallback(consumeRes.isFallback);
        }
      } catch (err: any) {
        if (err?.name === 'CanceledError' || err?.name === 'AbortError') return;
        setItems([]);
        setIsFallback(false);
      } finally {
        if (currentRequestId === requestIdRef.current && isMountedCheck()) {
          setLoading(false);
        }
      }
    },
    [typeCode, effectiveTenantId, effectiveLocale, sessionId],
  );

  // 当租户、会话或编码变更时，清退在途请求并重拉
  useEffect(() => {
    let isMounted = true;
    const abortController = new AbortController();
    fetchDict(abortController.signal, () => isMounted);

    return () => {
      isMounted = false;
      abortController.abort();
      requestIdRef.current++;
    };
  }, [fetchDict]);

  // 跨组件/跨页面变更通知监听 (前端缓存联动)
  useEffect(() => {
    const handleInvalidate = (e: any) => {
      const code = e?.detail?.typeCode;
      if (!code || code === typeCode) {
        clearClientDictCache(typeCode);
        fetchDict();
      }
    };
    window.addEventListener('rtm:dict:invalidate', handleInvalidate);
    return () => {
      window.removeEventListener('rtm:dict:invalidate', handleInvalidate);
    };
  }, [typeCode, fetchDict]);

  const getLabel = useCallback(
    (value: string): string => {
      const item = items.find((i) => i.value === value);
      if (!item) return value;
      if (item.i18n_label && typeof item.i18n_label === 'object') {
        const localized = (item.i18n_label as Record<string, string>)[effectiveLocale];
        if (localized) return localized;
        const shortLocale = effectiveLocale.split('-')[0];
        if ((item.i18n_label as Record<string, string>)[shortLocale]) {
          return (item.i18n_label as Record<string, string>)[shortLocale];
        }
      }
      return item.label;
    },
    [items, effectiveLocale],
  );

  const getItem = useCallback(
    (value: string): DictConsumerItem | undefined => {
      return items.find((i) => i.value === value);
    },
    [items],
  );

  const defaultItem = items.find((i) => i.is_default) || null;

  const refresh = useCallback(async () => {
    clearClientDictCache(typeCode);
    await fetchDict();
  }, [fetchDict, typeCode]);

  return {
    items,
    loading,
    isFallback,
    defaultItem,
    getLabel,
    getItem,
    refresh,
  };
}
