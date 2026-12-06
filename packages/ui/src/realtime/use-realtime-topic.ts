import { useEffect, useRef } from 'react';
import { realtimeClient } from './realtime-client.js';

/**
 * 通用多路复用实时主题订阅 Hook
 * 挂载到平台唯一的 SSE 连接上，组件卸载时自动解除订阅
 */
export function useRealtimeTopic(topic: string, handler: (event: any) => void) {
  const handlerRef = useRef(handler);
  handlerRef.current = handler;

  useEffect(() => {
    const unsubscribe = realtimeClient.subscribe(topic, (data) => {
      handlerRef.current?.(data);
    });
    return () => {
      unsubscribe();
    };
  }, [topic]);
}
