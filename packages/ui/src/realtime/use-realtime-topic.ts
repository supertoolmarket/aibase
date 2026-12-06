import { useEffect, useRef } from 'react';
import { realtimeClient } from './realtime-client.js';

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
