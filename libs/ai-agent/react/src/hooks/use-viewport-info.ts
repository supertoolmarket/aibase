import { useEffect, useMemo, useRef } from 'react';
import { ViewportContextPayload, ViewportContextOptions } from '@supertoolmarket/ai-agent-core';
import { useAiViewportContext } from '../context/AiViewportContext';

let metadataSourceCounter = 0;

/**
 * 获取当前视口经过白名单过滤与安全清洗后的纯净上下文 Payload
 */
export function useViewportInfo(options?: ViewportContextOptions): ViewportContextPayload {
  const { getSanitizedViewport } = useAiViewportContext();
  return useMemo(() => getSanitizedViewport(options), [getSanitizedViewport, options]);
}

/**
 * 业务页面便捷 Hook：注册自定义业务元数据并在组件卸载或依赖变更时自动维护生命周期
 */
export function useRegisterViewportMetadata(
  metadata: Record<string, any>,
  deps: any[] = [],
  customSourceId?: string
): void {
  const { registerMetadata, unregisterMetadata } = useAiViewportContext();
  const sourceIdRef = useRef<string>(customSourceId || '');

  if (!sourceIdRef.current) {
    metadataSourceCounter += 1;
    sourceIdRef.current = `meta_src_${metadataSourceCounter}_${Date.now()}`;
  }

  const currentSourceId = sourceIdRef.current;
  const safeDeps = Array.isArray(deps) ? deps : [deps];

  useEffect(() => {
    registerMetadata(currentSourceId, metadata);
    return () => {
      unregisterMetadata(currentSourceId);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentSourceId, registerMetadata, unregisterMetadata, ...safeDeps]);
}
