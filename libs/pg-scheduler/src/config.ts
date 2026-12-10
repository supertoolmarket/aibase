// ─────────────────────────────────────────────────────────────────────────────
// config.ts — 调度器配置（所有硬编码参数收敛于此；R11 落 DB 的开关除外）
// ─────────────────────────────────────────────────────────────────────────────
import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { DEFAULT_TABLE_PREFIX, defaultJobNotifyChannel } from './storage/pg/schema-sql.ts';

export interface SchedulerConfig {
  /** 本实例节点标识（R17 对账）。默认随机 uuid。 */
  nodeId?: string;
  /** 每轮取件批量上限。默认 10。 */
  batchSize?: number;
  /** 取件锁有效期（毫秒）。默认 5 分钟。 */
  lockDurationMs?: number;
  /** 执行期心跳续租间隔（毫秒，R12）。<=0 关闭心跳。默认 lockDurationMs/3。 */
  heartbeatMs?: number;
  /** 低频兜底轮询间隔（毫秒，R5/D1）。默认 30s。 */
  bootstrapPollMs?: number;
  /** timer 到期扫描间隔（毫秒，R7）。默认 5s。 */
  timerPollMs?: number;
  /** 节点心跳上报间隔（毫秒，R17）。默认 10s。 */
  nodeHeartbeatMs?: number;
  /** 超时锁回收间隔（毫秒，R12）。默认 30s：周期把 lock_until 过期的 LOCKED 回 READY。 */
  resetPollMs?: number;
  /** NOTIFY 广播频道（C5，先单 channel）。默认随 Storage 频道派生。 */
  channel?: string;
  /** 指数退避基数（秒，R6）。delay = base * 2^failureIndex。默认 10。 */
  backoffBaseSeconds?: number;
  /** 单个 timer 扫描每轮上限。默认 50。 */
  timerScanLimit?: number;
  /** 本 Scheduler 所属应用模块：所有经它入队的 job 缺省写此值（同域区分第一维度）。默认 null。 */
  appModule?: string | null;
}

export interface ResolvedConfig {
  nodeId: string;
  batchSize: number;
  lockDurationMs: number;
  heartbeatMs: number;
  bootstrapPollMs: number;
  timerPollMs: number;
  nodeHeartbeatMs: number;
  resetPollMs: number;
  channel: string;
  backoffBaseSeconds: number;
  timerScanLimit: number;
  appModule: string | null;
}

export function resolveConfig(cfg: SchedulerConfig = {}, defaultChannel?: string): ResolvedConfig {
  const lockDurationMs = cfg.lockDurationMs ?? 5 * 60 * 1000;
  const channel = cfg.channel ?? defaultChannel ?? defaultJobNotifyChannel(DEFAULT_TABLE_PREFIX);
  return {
    nodeId: cfg.nodeId ?? `${hostname()}-${process.pid}-${randomUUID().slice(0, 8)}`,
    batchSize: cfg.batchSize ?? 10,
    lockDurationMs,
    heartbeatMs: cfg.heartbeatMs ?? Math.floor(lockDurationMs / 3),
    bootstrapPollMs: cfg.bootstrapPollMs ?? 30_000,
    timerPollMs: cfg.timerPollMs ?? 5_000,
    nodeHeartbeatMs: cfg.nodeHeartbeatMs ?? 10_000,
    resetPollMs: cfg.resetPollMs ?? 30_000,
    channel,
    backoffBaseSeconds: cfg.backoffBaseSeconds ?? 10,
    timerScanLimit: cfg.timerScanLimit ?? 50,
    appModule: cfg.appModule ?? null,
  };
}

/** 指数退避延迟（秒）：base * 2^failureIndex。failureIndex 从 0 起（R6：10/20/40…）。 */
export function backoffDelaySeconds(failureIndex: number, baseSeconds = 10): number {
  return baseSeconds * Math.pow(2, failureIndex);
}
