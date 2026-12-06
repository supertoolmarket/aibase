import { Inject, Injectable, Logger, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import pg from 'pg';
import { KERNEL_PG_POOL } from '../database/kernel-tokens.js';
import { RealtimeService } from './realtime.service.js';
import { type IRealtimeEventBus, type RealtimeEvent, VALID_TARGET_TYPES } from './realtime.types.js';

/**
 * 实时事件运行时严格强校验（发布与订阅共用，彻底杜绝畸形受众退化为广播）
 */
export function validateRealtimeEvent(event: any): { valid: true; event: RealtimeEvent } | { valid: false; reason: string } {
  if (!event || typeof event !== 'object') {
    return { valid: false, reason: '事件对象为空或非对象' };
  }
  if (!event.topic || typeof event.topic !== 'string') {
    return { valid: false, reason: '缺少有效 topic 字段' };
  }
  if (!event.tenantId || typeof event.tenantId !== 'string') {
    return { valid: false, reason: '缺少有效 tenantId 字段' };
  }
  if (!VALID_TARGET_TYPES.includes(event.targetType)) {
    return { valid: false, reason: `非法受众类型 [${event.targetType}], 仅允许 all, account, session` };
  }
  if (event.targetType === 'account' && (!event.targetAccountId || typeof event.targetAccountId !== 'string')) {
    return { valid: false, reason: 'targetType=account 必须携带非空 targetAccountId' };
  }
  if (event.targetType === 'session' && (!event.targetSessionId || typeof event.targetSessionId !== 'string')) {
    return { valid: false, reason: 'targetType=session 必须携带非空 targetSessionId' };
  }
  if (event.tenantId === '*' && event.topic !== 'realtime:resync' && event.topic !== 'session.kicked') {
    return { valid: false, reason: '业务事件严禁使用通配租户 tenantId=*' };
  }
  return { valid: true, event };
}

@Injectable()
export class PgEventBusService implements IRealtimeEventBus, OnModuleInit, OnModuleDestroy {
  readonly #pool: pg.Pool;
  #listenerClient: pg.PoolClient | null = null;
  private readonly logger = new Logger(PgEventBusService.name);
  private isDestroyed = false;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectAttempts = 0;

  constructor(
    @Inject(KERNEL_PG_POOL) pool: pg.Pool,
    private readonly realtimeService: RealtimeService,
  ) {
    this.#pool = pool;
  }

  async onModuleInit() {
    await this.initListener();
  }

  async onModuleDestroy() {
    this.isDestroyed = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.#listenerClient) {
      const client = this.#listenerClient;
      this.#listenerClient = null;
      let unlistenErr: unknown;
      try {
        await client.query('UNLISTEN admin2_realtime');
      } catch (err) {
        unlistenErr = err;
      } finally {
        try {
          client.release(Boolean(unlistenErr));
        } catch {}
      }
    }
  }

  /**
   * 生产者发布轻量级失效事件 (Non-blocking, < 1024 bytes)
   */
  async publish(event: RealtimeEvent): Promise<void> {
    const validation = validateRealtimeEvent(event);
    if (!validation.valid) {
      throw new Error(`INVALID_REALTIME_EVENT: ${validation.reason}`);
    }

    const payload = JSON.stringify(validation.event);
    const byteLen = Buffer.byteLength(payload, 'utf8');

    if (byteLen > 1024) {
      throw new Error(`REALTIME_PAYLOAD_EXCEEDED: 实时事件体积 [${byteLen}] 超过 1024 字节上限`);
    }

    try {
      await this.#pool.query('SELECT pg_notify($1, $2)', ['admin2_realtime', payload]);
    } catch (err: any) {
      this.logger.error(`Failed to publish realtime event [${event.topic}]: ${err.message}`, err.stack);
      throw err;
    }
  }

  private async initListener(): Promise<void> {
    if (this.isDestroyed) return;

    let client: pg.PoolClient | null = null;
    try {
      client = await this.#pool.connect();
      if (this.isDestroyed) {
        try {
          client.release();
        } catch {}
        return;
      }

      client.on('notification', (msg) => {
        if (msg.channel === 'admin2_realtime' && msg.payload) {
          try {
            const raw = JSON.parse(msg.payload);
            const validation = validateRealtimeEvent(raw);
            if (!validation.valid) {
              this.logger.warn(`REALTIME_SECURITY_DROP: 丢弃非法通知 payload: ${validation.reason}`);
              return;
            }
            this.realtimeService.dispatch(validation.event);
          } catch (err: any) {
            this.logger.error(`Failed to parse notification payload: ${err.message}`);
          }
        }
      });

      client.on('error', (err) => {
        this.logger.warn(`Realtime PG listener client encountered error: ${err.message}`);
        this.scheduleReconnect();
      });

      client.on('end', () => {
        this.logger.warn('Realtime PG listener client connection ended.');
        this.scheduleReconnect();
      });

      this.#listenerClient = client;
      await client.query('LISTEN admin2_realtime');
      if (this.isDestroyed) {
        if (this.#listenerClient === client) {
          this.#listenerClient = null;
          try {
            client.release();
          } catch {}
        }
        return;
      }
      this.logger.log('PostgreSQL LISTEN admin2_realtime established successfully.');

      // 若为断线重连恢复，广播兜底对账事件
      if (this.reconnectAttempts > 0) {
        this.logger.log('Listener reconnected after outage. Emitting realtime:resync to trigger full reconciliation.');
        this.realtimeService.dispatchAllActive({
          id: `resync_${Date.now()}`,
          topic: 'realtime:resync',
          tenantId: '*',
          targetType: 'all',
          timestamp: Date.now(),
        });
      }

      this.reconnectAttempts = 0;
    } catch (err: any) {
      if (this.isDestroyed && client) {
        if (this.#listenerClient === client) {
          this.#listenerClient = null;
          try {
            client.release(true);
          } catch {}
        }
        return;
      }
      this.logger.error(`Failed to establish LISTEN admin2_realtime: ${err.message}`);
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.isDestroyed || this.reconnectTimer) return;

    if (this.#listenerClient) {
      try {
        this.#listenerClient.release();
      } catch {}
      this.#listenerClient = null;
    }

    this.reconnectAttempts++;
    const delay = Math.min(1000 * Math.pow(2, this.reconnectAttempts), 30000); // 指数退避，最高 30 秒
    this.logger.log(`Scheduling PG listener reconnect attempt #${this.reconnectAttempts} in ${delay}ms...`);

    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null;
      await this.initListener();
    }, delay);
  }
}
