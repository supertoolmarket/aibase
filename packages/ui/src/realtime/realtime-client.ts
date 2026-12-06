import { apiPost } from '../http/client.js';

export type RealtimeConnectionState = 'disconnected' | 'connecting' | 'connected' | 'reconnecting';

export interface SseTokenResponse {
  token: string;
  expiresIn: number;
}

const CORE_TOPICS = new Set(['realtime:ready', 'realtime:resync', 'session.kicked']);

export class RealtimeClient {
  private es: EventSource | null = null;
  private state: RealtimeConnectionState = 'disconnected';
  private enabled = false;
  private isConnecting = false;
  private epoch = 0;
  private attemptId = 0;
  private reconnectAttempts = 0;
  private reconnectTimer: any = null;
  private reconcileTimer: any = null;
  private readonly listeners = new Map<string, Set<(data: any) => void>>();
  private readonly attachedTopics = new Set<string>();

  constructor() {
    globalThis.document?.addEventListener('visibilitychange', () => {
      if (!this.enabled) return;

      if (document.visibilityState === 'visible') {
        if (this.state === 'connected') {
          this.emit('realtime:visibility-reconcile', { timestamp: Date.now() });
        } else if (this.state === 'reconnecting' || this.state === 'disconnected') {
          this.reconnectImmediate();
        }
      }
    });
  }

  public getState(): RealtimeConnectionState {
    return this.state;
  }

  public isConnected(): boolean {
    return this.state === 'connected';
  }

  public start(): void {
    this.enabled = true;
    this.epoch++;
    this.reconnectAttempts = 0;
    this.clearTimers();
    this.closeEventSource();
    this.startOnlineReconciler();
    this.connect();
  }

  public stop(): void {
    this.enabled = false;
    this.isConnecting = false;
    this.epoch++;
    this.clearTimers();
    this.closeEventSource();
    this.state = 'disconnected';
  }

  public restart(): void {
    this.start();
  }

  public subscribe(topic: string, handler: (data: any) => void): () => void {
    let set = this.listeners.get(topic);
    if (!set) {
      set = new Set();
      this.listeners.set(topic, set);
    }
    set.add(handler);

    if (this.es && !CORE_TOPICS.has(topic) && !this.attachedTopics.has(topic)) {
      this.bindTopicToEventSource(this.es, topic, this.epoch);
    }

    return () => {
      const currentSet = this.listeners.get(topic);
      if (currentSet) {
        currentSet.delete(handler);
        if (currentSet.size === 0) {
          this.listeners.delete(topic);
        }
      }
    };
  }

  public emit(topic: string, data: any): void {
    const set = this.listeners.get(topic);
    if (set) {
      for (const handler of Array.from(set)) {
        try {
          handler(data);
        } catch (err) {
          console.error(`[RealtimeClient] Error in listener for topic [${topic}]:`, err);
        }
      }
    }
  }

  private async connect(): Promise<void> {
    if (!this.enabled || this.isConnecting) return;
    this.isConnecting = true;

    const activeEpoch = this.epoch;
    const currentAttemptId = ++this.attemptId;
    this.state = 'connecting';

    let tokenRes: SseTokenResponse;
    try {
      tokenRes = await apiPost<SseTokenResponse>('/realtime/sse-token');
    } catch (err: any) {
      this.isConnecting = false;
      if (!this.enabled || this.epoch !== activeEpoch || this.attemptId !== currentAttemptId) return;
      console.warn('[RealtimeClient] Failed to obtain SSE token:', err?.message || err);
      this.scheduleReconnect();
      return;
    } finally {
      this.isConnecting = false;
    }

    if (!this.enabled || this.epoch !== activeEpoch || this.attemptId !== currentAttemptId) {
      return;
    }

    try {
      const streamUrl = `/api/realtime/stream?token=${encodeURIComponent(tokenRes.token)}`;
      this.closeEventSource();
      const es = new EventSource(streamUrl);
      this.es = es;
      this.attachedTopics.clear();

      es.onopen = () => {
        if (!this.enabled || this.epoch !== activeEpoch || this.es !== es) {
          try { es.close(); } catch {}
          return;
        }
      };

      es.onerror = () => {
        if (!this.enabled || this.epoch !== activeEpoch || this.es !== es) {
          try {
            es.close();
          } catch {}
          return;
        }
        this.closeEventSource();
        this.scheduleReconnect();
      };

      es.addEventListener('realtime:ready', (e: MessageEvent) => {
        if (!this.enabled || this.epoch !== activeEpoch || this.es !== es) return;
        this.state = 'connected';
        this.reconnectAttempts = 0;
        let payload: any = {};
        try {
          payload = JSON.parse(e.data);
        } catch {}
        this.emit('realtime:ready', payload);
      });

      es.addEventListener('realtime:resync', (e: MessageEvent) => {
        if (!this.enabled || this.epoch !== activeEpoch || this.es !== es) return;
        let payload: any = {};
        try {
          payload = JSON.parse(e.data);
        } catch {}
        this.emit('realtime:resync', payload);
      });

      es.addEventListener('session.kicked', (e: MessageEvent) => {
        if (!this.enabled || this.epoch !== activeEpoch || this.es !== es) return;
        console.warn('[RealtimeClient] Current session was kicked by server.');
        this.stop();
        let payload: any = {};
        try {
          payload = JSON.parse(e.data);
        } catch {}
        this.emit('session.kicked', payload);
      });

      for (const topic of this.listeners.keys()) {
        if (!CORE_TOPICS.has(topic)) {
          this.bindTopicToEventSource(es, topic, activeEpoch);
        }
      }
    } catch (err) {
      if (!this.enabled || this.epoch !== activeEpoch || this.attemptId !== currentAttemptId) return;
      console.error('[RealtimeClient] Fatal error initializing EventSource:', err);
      this.scheduleReconnect();
    }
  }

  private bindTopicToEventSource(
    es: EventSource,
    topic: string,
    boundEpoch: number,
  ): void {
    if (this.attachedTopics.has(topic)) return;
    this.attachedTopics.add(topic);

    es.addEventListener(topic, (e: MessageEvent) => {
      if (!this.enabled || this.epoch !== boundEpoch || this.es !== es) {
        return;
      }
      let payload: any = {};
      try {
        payload = JSON.parse(e.data);
      } catch {
        payload = e.data;
      }
      this.emit(topic, payload);
    });
  }

  private scheduleReconnect(): void {
    if (!this.enabled) return;
    this.state = 'reconnecting';
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    this.reconnectAttempts++;
    const baseDelay = Math.min(1000 * Math.pow(2, this.reconnectAttempts - 1), 30000);
    const jitter = Math.floor(Math.random() * 1000);
    const delay = baseDelay + jitter;

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  private reconnectImmediate(): void {
    if (!this.enabled) return;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.connect();
  }

  private startOnlineReconciler(): void {
    if (this.reconcileTimer) {
      clearInterval(this.reconcileTimer);
    }
    this.reconcileTimer = setInterval(() => {
      if (this.enabled) {
        this.emit('realtime:heartbeat-reconcile', { timestamp: Date.now() });
      }
    }, 60000);
  }

  private clearTimers(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.reconcileTimer) {
      clearInterval(this.reconcileTimer);
      this.reconcileTimer = null;
    }
  }

  private closeEventSource(): void {
    if (this.es) {
      try {
        this.es.close();
      } catch {}
      this.es = null;
    }
    this.attachedTopics.clear();
  }
}

export const realtimeClient = new RealtimeClient();
