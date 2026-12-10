import { Injectable, Logger } from '@nestjs/common';

export type McpClientStatus = 'CONNECTED' | 'RECONNECTING' | 'OFFLINE';

export interface McpTransportLike {
  onclose?: () => void;
  onerror?: (err: Error) => void;
  connect: () => Promise<void>;
  close: () => Promise<void>;
}

@Injectable()
export class McpClientManagerService {
  private readonly logger = new Logger(McpClientManagerService.name);

  public status: McpClientStatus = 'CONNECTED';
  public retryAttempt: number = 0;
  public readonly retryDelays = [200, 1000, 2000]; // 200ms, 1s, 2s

  public isTestEnv: boolean = true;
  private retryTimer: any = null;
  private probeTimer: any = null;

  private transport: McpTransportLike | null = null;
  public disconnectTimestamp: number = 0;
  public reconnectTimestamps: number[] = [];

  public get probeInterval(): number {
    return this.isTestEnv ? 2000 : 10000; // 测试环境 2s / 生产环境 10s
  }

  public bindTransport(transport: McpTransportLike): void {
    this.transport = transport;
    this.status = 'CONNECTED';
    this.retryAttempt = 0;

    transport.onclose = () => {
      this.handleTransportDisconnect(new Error('Transport connection closed'));
    };

    transport.onerror = (err: Error) => {
      this.handleTransportDisconnect(err);
    };
  }

  /**
   * 传输层断线即时感知 (<100ms) 并启动指数退避重连 (TC-V05-01, TC-V05-02)
   */
  public handleTransportDisconnect(err?: Error): void {
    if (this.status === 'RECONNECTING' || this.status === 'OFFLINE') {
      return;
    }

    this.disconnectTimestamp = Date.now();
    this.status = 'RECONNECTING';
    this.retryAttempt = 0;
    this.reconnectTimestamps = [];

    this.logger.warn(`MCP transport disconnected: ${err?.message || 'unknown'}. Starting backoff retry...`);
    this.scheduleNextRetry();
  }

  private scheduleNextRetry(): void {
    if (this.retryAttempt >= this.retryDelays.length) {
      // 连续 3 次均失败，转入 OFFLINE 离线态 (TC-V05-03)
      this.transitionToOffline();
      return;
    }

    const delay = this.retryDelays[this.retryAttempt];
    this.retryTimer = setTimeout(async () => {
      this.retryAttempt++;
      this.reconnectTimestamps.push(Date.now());
      try {
        if (this.transport) {
          await this.transport.connect();
          // 重连成功，恢复 CONNECTED
          this.status = 'CONNECTED';
          this.retryAttempt = 0;
          this.logger.log('MCP client successfully reconnected');
          return;
        }
      } catch {
        this.logger.warn(`MCP reconnect attempt ${this.retryAttempt} failed`);
      }
      this.scheduleNextRetry();
    }, delay);
  }

  private transitionToOffline(): void {
    this.status = 'OFFLINE';
    this.logger.warn(`MCP client entered OFFLINE mode. Starting background probe (interval: ${this.probeInterval}ms)...`);
    this.startBackgroundProbe();
  }

  private startBackgroundProbe(): void {
    this.stopBackgroundProbe();
    this.probeTimer = setInterval(async () => {
      try {
        if (this.transport) {
          await this.transport.connect();
          this.stopBackgroundProbe();
          this.status = 'CONNECTED';
          this.retryAttempt = 0;
          this.logger.log('MCP client auto-healed via background probe');
        }
      } catch {
        // probe failed, wait for next interval
      }
    }, this.probeInterval);
  }

  public stopBackgroundProbe(): void {
    if (this.probeTimer) {
      clearInterval(this.probeTimer);
      this.probeTimer = null;
    }
  }

  /**
   * 手动一键重试恢复 (TC-V05-04)
   */
  public async manualReconnect(): Promise<boolean> {
    this.stopBackgroundProbe();
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }

    try {
      if (this.transport) {
        await this.transport.connect();
        this.status = 'CONNECTED';
        this.retryAttempt = 0;
        this.logger.log('MCP client reconnected via manual trigger');
        return true;
      }
    } catch (err) {
      this.logger.warn(`Manual reconnect failed: ${err}`);
      this.transitionToOffline();
    }
    return false;
  }

  public cleanup(): void {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    this.stopBackgroundProbe();
    try {
      void this.transport?.close?.();
    } catch {
      // ignore
    }
  }
}
