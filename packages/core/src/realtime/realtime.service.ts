import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import type { Response } from 'express';
import { type RealtimeEvent, VALID_TARGET_TYPES } from './realtime.types.js';

interface ClientConnection {
  res: Response;
  sessionId: string;
  accountId: string;
  tenantId: string;
  status: 'pending' | 'active' | 'closed';
  lifespanTimer: NodeJS.Timeout;
  createdAt: number;
}

@Injectable()
export class RealtimeService implements OnModuleDestroy {
  private readonly logger = new Logger(RealtimeService.name);
  private readonly connections = new Map<string, Set<ClientConnection>>();
  private readonly heartbeatTimer: NodeJS.Timeout;

  constructor() {
    // 15 秒心跳保活注释包，防止 NAT / 反向代理超时静默切断连接
    this.heartbeatTimer = setInterval(() => {
      this.sendHeartbeat();
    }, 15000);
  }

  onModuleDestroy() {
    clearInterval(this.heartbeatTimer);
    for (const [, set] of this.connections.entries()) {
      for (const conn of set) {
        conn.status = 'closed';
        clearTimeout(conn.lifespanTimer);
        try {
          conn.res.end();
        } catch {}
      }
    }
    this.connections.clear();
  }

  /**
   * 三阶段安全连接挂载
   */
  async connect(
    sessionId: string,
    accountId: string,
    tenantId: string,
    res: Response,
    verifySessionFn: () => Promise<boolean>,
  ): Promise<void> {
    // 阶段一：不可投递挂载 (Pending)
    const conn: ClientConnection = {
      res,
      sessionId,
      accountId,
      tenantId,
      status: 'pending',
      createdAt: Date.now(),
      lifespanTimer: setTimeout(() => {
        this.logger.debug(`SSE connection for session ${sessionId} reached 30m maximum lifespan, gracefully closing`);
        this.closeConnection(conn);
      }, 30 * 60 * 1000), // 30 分钟最长生命周期
    };

    let sessionSet = this.connections.get(sessionId);
    if (!sessionSet) {
      sessionSet = new Set<ClientConnection>();
      this.connections.set(sessionId, sessionSet);
    }
    sessionSet.add(conn);

    res.on('close', () => {
      this.removeConnection(conn);
    });

    // 阶段二：实库会话与主体复核
    let isValid = false;
    try {
      isValid = await verifySessionFn();
    } catch (err: any) {
      this.logger.error(`Failed to verify session ${sessionId} during SSE connect: ${err.message}`);
      isValid = false;
    }

    // 严格闭合竞态：若会话失效、或在挂载期间收到踢出事件已被置为 closed、或已被从连接池移除
    if (!isValid || conn.status !== 'pending' || !sessionSet.has(conn)) {
      this.closeConnection(conn);
      return;
    }

    // 阶段三：激活投递与就绪握手 (Active)
    conn.status = 'active';

    try {
      res.write(': heartbeat\n\n');
      const readyPayload = JSON.stringify({
        status: 'ready',
        epoch: Date.now(),
        sessionId,
      });
      res.write(`event: realtime:ready\ndata: ${readyPayload}\n\n`);
    } catch (err: any) {
      this.logger.warn(`Failed to send ready handshake to session ${sessionId}: ${err.message}`);
      this.closeConnection(conn);
    }
  }

  /**
   * 分发实时事件
   */
  dispatch(event: RealtimeEvent): void {
    const raw = JSON.stringify(event);
    const byteLen = Buffer.byteLength(raw, 'utf8');

    if (byteLen > 1024) {
      this.logger.warn(
        `REALTIME_PAYLOAD_EXCEEDED: Realtime event [${event.topic}] size (${byteLen} bytes) exceeds 1024 bytes limit. Dropped.`,
      );
      return;
    }

    const isSystemResync = event.topic === 'realtime:resync';
    const isSessionKick =
      event.topic === 'session.kicked' || event.topic === 'realtime:session.kicked';

    // 1. 严格受众判别与白名单枚举校验，严禁未知类型注入
    if (!event || !VALID_TARGET_TYPES.includes(event.targetType)) {
      this.logger.warn(`REALTIME_SECURITY_DROP: Unknown or invalid targetType [${event?.targetType}]. Dropped.`);
      return;
    }
    if (!isSystemResync && !isSessionKick && event.tenantId === '*') {
      this.logger.warn(`REALTIME_SECURITY_DROP: Business event [${event.topic}] cannot use wildcard tenant. Dropped.`);
      return;
    }
    if (event.targetType === 'account' && !event.targetAccountId) {
      this.logger.warn(`REALTIME_SECURITY_DROP: TargetType=account requires targetAccountId. Dropped.`);
      return;
    }
    if (event.targetType === 'session' && !event.targetSessionId) {
      this.logger.warn(`REALTIME_SECURITY_DROP: TargetType=session requires targetSessionId. Dropped.`);
      return;
    }

    // 2. 会话踢出优先处理（覆盖 pending 与 active 两阶段，彻底解决建连撤销竞态）
    // 严格按 targetType 分支匹配：session 仅精准匹配 sessionId；account 仅精准匹配 accountId；严禁 OR 扩大受众！
    if (isSessionKick) {
      if (event.targetType === 'session') {
        const targetSid = event.targetSessionId;
        for (const [sid, set] of this.connections.entries()) {
          if (sid === targetSid) {
            for (const conn of Array.from(set)) {
              if (event.targetAccountId && conn.accountId !== event.targetAccountId) {
                continue;
              }
              try {
                conn.res.write(`event: session.kicked\ndata: ${raw}\n\n`);
              } catch {}
              this.closeConnection(conn);
            }
          }
        }
      } else {
        const targetAid = event.targetAccountId;
        for (const [, set] of this.connections.entries()) {
          for (const conn of Array.from(set)) {
            if (conn.accountId === targetAid) {
              try {
                conn.res.write(`event: session.kicked\ndata: ${raw}\n\n`);
              } catch {}
              this.closeConnection(conn);
            }
          }
        }
      }
      return;
    }

    // 3. 常规业务事件定向分发（仅投递给 active 状态连接）
    for (const [, set] of this.connections.entries()) {
      for (const conn of Array.from(set)) {
        if (conn.status !== 'active') {
          continue;
        }

        // 租户隔离校验
        if (!isSystemResync && conn.tenantId !== event.tenantId) {
          continue;
        }

        // 目标主体定向校验（严格分支匹配，未知类型已被入口拦截，杜绝回退为广播）
        if (event.targetType === 'account') {
          if (conn.accountId !== event.targetAccountId) continue;
        } else if (event.targetType === 'session') {
          if (conn.sessionId !== event.targetSessionId) continue;
        }

        // 投递事件
        try {
          conn.res.write(`event: ${event.topic}\ndata: ${raw}\n\n`);
        } catch (err: any) {
          this.logger.warn(`Failed to write event to conn: ${err.message}`);
          this.removeConnection(conn);
        }
      }
    }
  }

  /**
   * 吊销/踢出会话对应的所有连接
   */
  kickSession(sessionId: string, reason = 'session_revoked'): void {
    const set = this.connections.get(sessionId);
    if (!set) return;

    const payload = JSON.stringify({
      topic: 'session.kicked',
      sessionId,
      reason,
      timestamp: Date.now(),
    });

    for (const conn of Array.from(set)) {
      try {
        conn.res.write(`event: session.kicked\ndata: ${payload}\n\n`);
      } catch {}
      this.closeConnection(conn);
    }
  }

  /**
   * 节点全部活跃连接兜底广播（用于集群 PG 连接重连后的权威全量对账触发）
   */
  dispatchAllActive(event: RealtimeEvent): void {
    this.dispatch(event);
  }

  private sendHeartbeat(): void {
    for (const [, set] of this.connections.entries()) {
      for (const conn of Array.from(set)) {
        if (conn.status === 'closed') continue;
        try {
          conn.res.write(': ping\n\n');
        } catch {
          this.removeConnection(conn);
        }
      }
    }
  }

  private closeConnection(conn: ClientConnection): void {
    conn.status = 'closed';
    clearTimeout(conn.lifespanTimer);
    try {
      conn.res.end();
    } catch {}
    this.removeConnection(conn);
  }

  private removeConnection(conn: ClientConnection): void {
    clearTimeout(conn.lifespanTimer);
    const set = this.connections.get(conn.sessionId);
    if (set) {
      set.delete(conn);
      if (set.size === 0) {
        this.connections.delete(conn.sessionId);
      }
    }
  }
}
