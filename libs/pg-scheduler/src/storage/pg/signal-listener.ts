// ─────────────────────────────────────────────────────────────────────────────
// storage/pg/signal-listener.ts — LISTEN/NOTIFY 长连接 + 自愈重连（R5/C5）
//
// PG 专属基础设施（LISTEN/NOTIFY），因此落在 storage/pg 而非框架/存储无关的 core/。
// 入队时同事务 pg_notify(channel) → 监听方立即唤醒去排空；断线指数退避重连，
// 重连成功后立即触发一轮排空补偿（防 down 期间漏掉的入队）。
// ─────────────────────────────────────────────────────────────────────────────
import pg from 'pg';
import type { Client, ClientConfig } from 'pg';

export type SignalSource = string | ClientConfig;
type SignalCallback = (payload: string) => void;

export class SignalListener {
  private readonly config: ClientConfig;
  private readonly channel: string;
  private readonly listeners = new Set<SignalCallback>();
  private client: Client | null = null;
  private running = false;
  private reconnectDelayMs = 100;
  private readonly maxReconnectDelayMs = 5_000;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(source: SignalSource, channel: string) {
    this.config = typeof source === 'string' ? { connectionString: source } : source;
    this.channel = channel;
  }

  onSignal(cb: SignalCallback): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    await this.connect(false);
  }

  private async connect(isReconnect: boolean): Promise<void> {
    const client = new pg.Client(this.config);
    this.client = client;
    client.on('notification', (msg) => {
      this.emit(msg.payload ?? '');
    });
    client.on('error', () => this.scheduleReconnect());
    client.on('end', () => this.scheduleReconnect());
    await client.connect();
    await client.query(`LISTEN ${this.channel}`);
    this.reconnectDelayMs = 100;
    // 重连成功 → 立刻触发一轮排空补偿（R5-U04）。
    if (isReconnect) this.emit('');
  }

  private emit(payload: string): void {
    for (const cb of this.listeners) {
      try {
        cb(payload);
      } catch {
        // 单个回调异常不影响其它。
      }
    }
  }

  private scheduleReconnect(): void {
    if (!this.running || this.reconnectTimer !== null) return;
    const delay = this.reconnectDelayMs;
    this.reconnectDelayMs = Math.min(this.reconnectDelayMs * 2, this.maxReconnectDelayMs);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.running) return;
      this.connect(true).catch(() => this.scheduleReconnect());
    }, delay);
    if (typeof this.reconnectTimer.unref === 'function') this.reconnectTimer.unref();
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const client = this.client;
    this.client = null;
    if (client) await client.end().catch(() => undefined);
  }
}
