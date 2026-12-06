import { Injectable, Logger, Optional } from '@nestjs/common';
import { BusinessException } from '@stm/admin-common';
import { LoginThrottleService } from './login-throttle.service.js';

interface AttemptRecord {
  failures: number;
  lockedUntil: number | null;
  lastAttemptAt: number;
}

/**
 * 登录认证与 MFA 频率限制及防暴力破解服务
 * 规则：连续 5 次失败锁定 15 分钟，成功登录立即清除计数；并接入 PostgreSQL 持久化 LoginThrottleService。
 */
@Injectable()
export class RateLimiterService {
  private readonly logger = new Logger(RateLimiterService.name);
  private readonly records = new Map<string, AttemptRecord>();

  private readonly maxFailures = parseInt(process.env.AUTH_MAX_FAILURES || '5', 10);
  private readonly lockoutMs = parseInt(process.env.AUTH_LOCKOUT_SECONDS || '900', 10) * 1000; // 默认 15 分钟
  private readonly windowMs = 30 * 60 * 1000; // 30 分钟计数窗口

  constructor(@Optional() private readonly throttle?: LoginThrottleService) {}

  /** 联合校验（DB 持久化防爆破优先；无 DB 时降级使用内存限流） */
  async checkLimitAsync(identifier: string, ip?: string | null): Promise<void> {
    if (this.throttle?.hasDb?.()) {
      await this.throttle.assertNotLocked(this.throttle.hashKey(identifier), ip);
      return;
    }
    this.checkLimit(identifier, ip);
    if (this.throttle) {
      await this.throttle.assertNotLocked(this.throttle.hashKey(identifier), ip);
    }
  }

  /** 联合记录失败（有 DB 时以 PG 为唯一真实来源；无 DB 时降级使用内存计数） */
  async recordFailureAsync(identifier: string, ip?: string | null, accountId?: string | null): Promise<void> {
    if (this.throttle?.hasDb?.()) {
      await this.throttle.recordFailure(this.throttle.hashKey(identifier), ip, accountId);
      return;
    }
    this.recordFailure(identifier, ip);
    if (this.throttle) {
      await this.throttle.recordFailure(this.throttle.hashKey(identifier), ip, accountId);
    }
  }

  /** 联合重置（清除内存计数 + PG 持久化成功重置） */
  async clearFailureAsync(identifier: string, ip?: string | null): Promise<void> {
    this.clearFailure(identifier, ip);
    if (this.throttle) {
      await this.throttle.recordSuccess(this.throttle.hashKey(identifier), ip);
    }
  }

  /** 检查是否被限流或锁定，超限直接阻断抛错 */
  checkLimit(identifier: string, ip?: string | null): void {
    const now = Date.now();
    this.cleanExpired(now);

    const keys = [this.idKey(identifier)];
    if (ip) keys.push(this.ipKey(ip));

    for (const key of keys) {
      const record = this.records.get(key);
      if (!record) continue;

      if (record.lockedUntil && record.lockedUntil > now) {
        const remainingMinutes = Math.ceil((record.lockedUntil - now) / 60000);
        this.logger.warn(`Auth blocked by rate limiter: key=${key}, remaining=${remainingMinutes}min`);
        throw new BusinessException(
          'TOO_MANY_REQUESTS',
          `连续认证失败次数超限，已触发临时锁定，请 ${remainingMinutes} 分钟后再试或联系管理员解锁`,
          429,
        );
      }
    }
  }

  /** 记录一次认证失败 */
  recordFailure(identifier: string, ip?: string | null): void {
    const now = Date.now();
    const keys = [this.idKey(identifier)];
    if (ip) keys.push(this.ipKey(ip));

    for (const key of keys) {
      let record = this.records.get(key);
      if (!record || now - record.lastAttemptAt > this.windowMs) {
        record = { failures: 1, lockedUntil: null, lastAttemptAt: now };
      } else {
        record.failures += 1;
        record.lastAttemptAt = now;
      }

      if (record.failures >= this.maxFailures) {
        record.lockedUntil = now + this.lockoutMs;
        this.logger.warn(`Auth locked: key=${key}, failures=${record.failures}, duration=${this.lockoutMs / 1000}s`);
      }

      this.records.set(key, record);
    }
  }

  /** 认证成功：立即重置计数 */
  clearFailure(identifier: string, ip?: string | null): void {
    this.records.delete(this.idKey(identifier));
    if (ip) this.records.delete(this.ipKey(ip));
  }

  /** 手动解锁账号（同步清除内存计数 + 异步写入 PG 成功记录以重置 DB 锁定窗口） */
  async unlock(identifier: string): Promise<boolean> {
    const key = this.idKey(identifier);
    const existed = this.records.has(key);
    this.records.delete(key);
    if (this.throttle) {
      await this.throttle.recordSuccess(this.throttle.hashKey(identifier), null);
    }
    this.logger.log(`Account unlocked manually: identifier=${identifier}`);
    return existed;
  }

  private idKey(identifier: string): string {
    return `id:${identifier.trim().toLowerCase()}`;
  }

  private ipKey(ip: string): string {
    return `ip:${ip.trim()}`;
  }

  private cleanExpired(now: number): void {
    for (const [key, record] of this.records.entries()) {
      if (record.lockedUntil && record.lockedUntil <= now) {
        this.records.delete(key);
      } else if (!record.lockedUntil && now - record.lastAttemptAt > this.windowMs) {
        this.records.delete(key);
      }
    }
  }
}
