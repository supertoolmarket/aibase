import * as crypto from 'crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  BusinessException,
  ErrorCode,
  TaskStatus,
  stableJsonSerialize,
  type ActionTicketPayload,
  type ActionTicketStatus,
  type AiTaskRunSummary,
} from '@supertoolmarket/ai-agent-core';

export const AI_ACTION_TICKET_OPTIONS_TOKEN = Symbol('AI_ACTION_TICKET_OPTIONS_TOKEN');

export interface ActionTicketOptions {
  /** HMAC-SHA256 签名密钥 */
  secret?: string;
  /** 票据有效期（毫秒），默认 5 分钟 (300_000ms) */
  ttlMs?: number;
  /** 过期票据及已吊销任务内存台账滞留回收期（毫秒），默认 1 小时 */
  retentionMs?: number;
}

export interface IssueActionTicketParams {
  tenantId: string;
  memberId: string;
  taskId: string;
  toolCallId: string;
  toolName: string;
  args?: Record<string, any>;
  proposalVersion?: number;
}

export interface VerifyActionTicketExpected {
  tenantId: string;
  memberId: string;
  taskId: string;
  toolCallId: string;
  toolName: string;
  args?: Record<string, any>;
}

export interface HitlGatewayDelegate {
  handleRefreshHitlTicket(taskId: string, body: any, req?: any): Promise<any>;
  handleHitlDecision(taskId: string, body: any, req?: any): Promise<any>;
}

export interface NormalizeHitlArgsParams {
  incomingArgs: unknown;
  existingNormalizedArgs?: Record<string, any>;
  toolName: string;
  parametersSchema?: {
    safeParseAsync?: (val: unknown) => Promise<{ success: boolean; data?: any; error?: any }>;
  };
  actionTicketService?: ActionTicketService;
  rawTicket?: string;
  identity?: Omit<VerifyActionTicketExpected, 'args'>;
  runIdentityPreVerify?: boolean;
}

/**
 * 统一 HITL 入参归一化与前置身份核验辅助器：
 * 1. 若未传 incomingArgs 或传入值与已归一化参数等价，直接复用已有结果，绝不重复触发非幂等 .transform()；
 * 2. 需要执行 safeParseAsync 前按需预检票据签名/身份/状态/有效期（步骤 1~6）。
 */
export async function normalizeHitlSubmissionArgs(
  params: NormalizeHitlArgsParams,
): Promise<Record<string, any>> {
  const {
    incomingArgs,
    existingNormalizedArgs,
    toolName,
    parametersSchema,
    actionTicketService,
    rawTicket,
    identity,
    runIdentityPreVerify = false,
  } = params;

  if (incomingArgs === undefined) {
    return existingNormalizedArgs ?? {};
  }

  if (
    existingNormalizedArgs !== undefined &&
    stableJsonSerialize(incomingArgs) === stableJsonSerialize(existingNormalizedArgs)
  ) {
    return existingNormalizedArgs;
  }

  if (runIdentityPreVerify && actionTicketService && identity) {
    actionTicketService.preVerifyTicketWithoutArgs(rawTicket, identity);
  }

  if (parametersSchema && typeof parametersSchema.safeParseAsync === 'function') {
    const parsed = await parametersSchema.safeParseAsync(incomingArgs);
    if (!parsed.success) {
      const msg = Array.isArray(parsed.error?.issues)
        ? parsed.error.issues
            .map((i: any) => `${(i.path || []).join('.') || 'args'}: ${i.message}`)
            .join('; ')
        : String(parsed.error?.message || 'Validation failed');
      throw new BusinessException(
        ErrorCode.AI_TOOL_VALIDATION_FAILED,
        `Tool [${toolName}] input validation failed: ${msg}`,
      );
    }
    return parsed.data;
  }

  return incomingArgs as Record<string, any>;
}

interface ActionTicketRecord {
  payload: ActionTicketPayload;
  ticket: string;
  status: ActionTicketStatus;
  issuedAt: number;
  consumedAt?: number;
  revokedAt?: number;
  revokeReason?: string;
}

const DEFAULT_ACTION_TICKET_TTL_MS = 5 * 60 * 1000;
const DEFAULT_TICKET_LEDGER_RETENTION_MS = 60 * 60 * 1000;
const PRUNE_INTERVAL_MS = 60 * 1000;
const PRUNE_SIZE_THRESHOLD = 1000;
const DEFAULT_DEV_SECRET = 'stm-ai-agent-hitl-ticket-secret-key';

/**
 * 真人在场防伪票据服务 (`ActionTicketService`)
 * 1. 七元组绑定签发：`(tenantId, memberId, taskId, toolCallId, toolName, argsHash, proposalVersion)` + 128-bit Nonce + 5 分钟 TTL；
 * 2. 四态单次消费账本：`PENDING -> CONSUMED / SUPERSEDED / REVOKED`；
 * 3. 七步严格验签序：格式 -> HMAC 签名 -> 身份 -> 槽位 -> 单次消费/吊销状态 -> TTL -> 参数 SHA-256 防篡改；
 * 4. 支持参数微调换绑刷新 (`refreshTicket`)、任务级批量吊销 (`revokeTaskTickets`)、重启恢复重建 (`restorePendingTicketsFromRecovery`) 及过期台账惰性回收。
 */
@Injectable()
export class ActionTicketService {
  private readonly secret: string;
  private readonly ttlMs: number;
  private readonly retentionMs: number;
  private readonly ticketsByNonce = new Map<string, ActionTicketRecord>();
  private readonly noncesByTaskSlot = new Map<string, string>();
  private readonly revokedTasks = new Map<string, number>();
  private lastPruneAt = 0;
  private hitlDelegate?: HitlGatewayDelegate;

  public registerHitlDelegate(delegate: HitlGatewayDelegate): void {
    this.hitlDelegate = delegate;
  }

  public getHitlDelegate(): HitlGatewayDelegate | undefined {
    return this.hitlDelegate;
  }

  constructor(
    @Optional()
    @Inject(AI_ACTION_TICKET_OPTIONS_TOKEN)
    options?: ActionTicketOptions,
  ) {
    this.secret =
      options?.secret ||
      process.env.AI_ACTION_TICKET_SECRET ||
      process.env.JWT_SECRET ||
      DEFAULT_DEV_SECRET;
    this.ttlMs =
      typeof options?.ttlMs === 'number' && options.ttlMs > 0
        ? options.ttlMs
        : DEFAULT_ACTION_TICKET_TTL_MS;
    this.retentionMs =
      typeof options?.retentionMs === 'number' && options.retentionMs >= 0
        ? options.retentionMs
        : Math.max(this.ttlMs, DEFAULT_TICKET_LEDGER_RETENTION_MS);
  }

  /**
   * 惰性清理超期票据与历史吊销记录，避免长稳运行内存无限累积
   */
  public pruneExpiredEntries(force: boolean = false, now: number = Date.now()): void {
    const overThreshold =
      this.ticketsByNonce.size > PRUNE_SIZE_THRESHOLD ||
      this.revokedTasks.size > PRUNE_SIZE_THRESHOLD;
    if (!force && !overThreshold && now - this.lastPruneAt < PRUNE_INTERVAL_MS) {
      return;
    }
    this.lastPruneAt = now;

    for (const [nonce, record] of this.ticketsByNonce.entries()) {
      if (now > record.payload.expiresAt + this.retentionMs) {
        this.ticketsByNonce.delete(nonce);
        const slot = this.slotKey(record.payload.taskId, record.payload.toolCallId);
        if (this.noncesByTaskSlot.get(slot) === nonce) {
          this.noncesByTaskSlot.delete(slot);
        }
      }
    }

    for (const [taskId, revokedAt] of this.revokedTasks.entries()) {
      if (now > revokedAt + this.retentionMs) {
        this.revokedTasks.delete(taskId);
      }
    }
  }

  /**
   * 获取当前内存台账规模（主要用于运维监控与内存回收单测）
   */
  public getLedgerStats(): { tickets: number; slots: number; revokedTasks: number } {
    return {
      tickets: this.ticketsByNonce.size,
      slots: this.noncesByTaskSlot.size,
      revokedTasks: this.revokedTasks.size,
    };
  }

  private slotKey(taskId: string, toolCallId: string): string {
    return `${taskId}:${toolCallId}`;
  }

  private signPayloadB64(payloadB64: string): string {
    return crypto.createHmac('sha256', this.secret).update(payloadB64).digest('base64url');
  }

  public computeArgsHash(args?: Record<string, any>): string {
    const canonical = stableJsonSerialize(args ?? {});
    return crypto.createHash('sha256').update(canonical).digest('hex');
  }

  /**
   * 签发新的 HITL 防伪确认票据（默认 proposalVersion = 1，TTL = 5 分钟）
   */
  public issueTicket(params: IssueActionTicketParams): {
    ticket: string;
    payload: ActionTicketPayload;
    expiresAt: number;
    proposalVersion: number;
  } {
    const now = Date.now();
    this.pruneExpiredEntries(false, now);
    if (this.revokedTasks.has(params.taskId)) {
      throw new BusinessException(
        ErrorCode.AI_PERMISSION_DENIED,
        'Cannot issue actionTicket for a revoked task',
        { hardGate: true, reason: 'TICKET_TASK_REVOKED' },
      );
    }

    const slot = this.slotKey(params.taskId, params.toolCallId);
    const prevNonce = this.noncesByTaskSlot.get(slot);
    if (prevNonce) {
      const prevRecord = this.ticketsByNonce.get(prevNonce);
      if (prevRecord && prevRecord.status === 'PENDING') {
        prevRecord.status = 'SUPERSEDED';
        prevRecord.revokedAt = Date.now();
        prevRecord.revokeReason = 'SUPERSEDED_BY_NEW_ISSUE';
      }
    }

    const issuedAt = Date.now();
    const expiresAt = issuedAt + this.ttlMs;
    const proposalVersion = params.proposalVersion ?? 1;
    const payload: ActionTicketPayload = {
      v: 1,
      nonce: crypto.randomBytes(16).toString('hex'),
      tenantId: params.tenantId,
      memberId: params.memberId,
      taskId: params.taskId,
      toolCallId: params.toolCallId,
      toolName: params.toolName,
      argsHash: this.computeArgsHash(params.args),
      proposalVersion,
      issuedAt,
      expiresAt,
    };

    const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sigB64 = this.signPayloadB64(payloadB64);
    const ticket = `at_v1.${payloadB64}.${sigB64}`;

    this.ticketsByNonce.set(payload.nonce, {
      payload,
      ticket,
      status: 'PENDING',
      issuedAt,
    });
    this.noncesByTaskSlot.set(slot, payload.nonce);

    return { ticket, payload, expiresAt, proposalVersion };
  }

  /**
   * 微调参数或过期刷新换绑：将同槽位旧票标记为 SUPERSEDED，递增 proposalVersion 并签发绑定新 argsHash 的新票据
   */
  public refreshTicket(
    params: IssueActionTicketParams & { previousProposalVersion?: number },
  ): {
    ticket: string;
    payload: ActionTicketPayload;
    expiresAt: number;
    proposalVersion: number;
  } {
    if (this.revokedTasks.has(params.taskId)) {
      throw new BusinessException(
        ErrorCode.AI_PERMISSION_DENIED,
        'Cannot refresh actionTicket for a revoked task',
        { hardGate: true, reason: 'TICKET_TASK_REVOKED' },
      );
    }
    const slot = this.slotKey(params.taskId, params.toolCallId);
    const prevNonce = this.noncesByTaskSlot.get(slot);
    const prevRecord = prevNonce ? this.ticketsByNonce.get(prevNonce) : undefined;
    if (prevRecord && prevRecord.status === 'PENDING') {
      prevRecord.status = 'SUPERSEDED';
      prevRecord.revokedAt = Date.now();
      prevRecord.revokeReason = 'REFRESHED';
    }

    const baseVersion = Math.max(
      prevRecord?.payload.proposalVersion ?? 0,
      params.previousProposalVersion ?? 0,
      1,
    );

    return this.issueTicket({
      ...params,
      proposalVersion: baseVersion + 1,
    });
  }

  /**
   * 仅预检票据格式、HMAC 签名、身份、槽位、状态与有效期（步骤 1~6），不校参且不消费 Nonce，
   * 供 Schema 解析前与模型 Stage-2 修复前快速拦截伪造/过期/已消费票据
   */
  public preVerifyTicketWithoutArgs(
    ticket: string | undefined,
    expected: Omit<VerifyActionTicketExpected, 'args'>,
  ): ActionTicketPayload {
    return this.verifyInternal(ticket, { ...expected, args: undefined }, 'preVerifyWithoutArgs');
  }

  /**
   * 仅预检票据合法性（不消耗单次 Nonce），供 HumanPresenceGuard 与网关决策前置校验使用
   */
  public preVerifyTicket(
    ticket: string | undefined,
    expected: VerifyActionTicketExpected,
  ): ActionTicketPayload {
    return this.verifyInternal(ticket, expected, 'preVerify');
  }

  /**
   * 七步严格验签并在通过后同步原子消费 Nonce（PENDING -> CONSUMED），彻底阻断重放攻击
   */
  public verifyAndConsumeTicket(
    ticket: string | undefined,
    expected: VerifyActionTicketExpected,
  ): ActionTicketPayload {
    return this.verifyInternal(ticket, expected, 'consume');
  }

  /**
   * 任务级批量吊销：取消任务、人工拒绝或切换上下文时即时作废所有未决票据
   */
  public revokeTaskTickets(taskId: string, reason: string = 'TASK_REVOKED'): void {
    if (!taskId) return;
    const now = Date.now();
    this.pruneExpiredEntries(false, now);
    this.revokedTasks.set(taskId, now);
    for (const record of this.ticketsByNonce.values()) {
      if (record.payload.taskId === taskId && record.status === 'PENDING') {
        record.status = 'REVOKED';
        record.revokedAt = now;
        record.revokeReason = reason;
      }
    }
  }

  /**
   * 查询指定票据当前记录状态（主要用于调试与测试断言）
   */
  public getTicketStatus(ticketOrNonce: string): ActionTicketStatus | undefined {
    const direct = this.ticketsByNonce.get(ticketOrNonce);
    if (direct) {
      return direct.status;
    }
    const parts = ticketOrNonce.split('.');
    if (parts.length === 3 && parts[0] === 'at_v1') {
      try {
        const parsed = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
        return this.ticketsByNonce.get(parsed?.nonce)?.status;
      } catch {
        return undefined;
      }
    }
    return undefined;
  }

  /**
   * 崩溃恢复重启时，从数据库 admin_ai_task_runs.recoveryContext 重建未决 WAITING_APPROVAL 票据账本
   */
  public restorePendingTicketsFromRecovery(task: AiTaskRunSummary): number {
    if (!task || task.status !== TaskStatus.WAITING_APPROVAL) {
      return 0;
    }
    if (this.revokedTasks.has(task.id)) {
      return 0;
    }

    const pendingTools = task.recoveryContext?.pendingTools || [];
    let restored = 0;

    for (const pt of pendingTools) {
      if (!pt?.actionTicket || typeof pt.actionTicket !== 'string') {
        continue;
      }
      const parsed = this.tryParseAndVerifySignatureOnly(pt.actionTicket);
      if (!parsed) {
        continue;
      }
      if (
        parsed.tenantId !== task.tenantId ||
        parsed.memberId !== task.userId ||
        parsed.taskId !== task.id ||
        parsed.toolCallId !== pt.toolCallId ||
        parsed.toolName !== pt.toolName
      ) {
        continue;
      }

      const existing = this.ticketsByNonce.get(parsed.nonce);
      if (existing) {
        continue;
      }

      this.ticketsByNonce.set(parsed.nonce, {
        payload: parsed,
        ticket: pt.actionTicket,
        status: 'PENDING',
        issuedAt: parsed.issuedAt,
      });

      const slot = this.slotKey(task.id, pt.toolCallId);
      const currentSlotNonce = this.noncesByTaskSlot.get(slot);
      const currentSlotRecord = currentSlotNonce
        ? this.ticketsByNonce.get(currentSlotNonce)
        : undefined;
      if (
        !currentSlotRecord ||
        parsed.proposalVersion >= currentSlotRecord.payload.proposalVersion
      ) {
        if (currentSlotRecord && currentSlotRecord.status === 'PENDING' && currentSlotNonce !== parsed.nonce) {
          currentSlotRecord.status = 'SUPERSEDED';
          currentSlotRecord.revokeReason = 'RECOVERY_NEWER_VERSION';
        }
        this.noncesByTaskSlot.set(slot, parsed.nonce);
      }
      restored++;
    }

    return restored;
  }

  private tryParseAndVerifySignatureOnly(ticket: string): ActionTicketPayload | null {
    const parts = ticket.split('.');
    if (parts.length !== 3 || parts[0] !== 'at_v1' || !parts[1] || !parts[2]) {
      return null;
    }
    const [_, payloadB64, sigB64] = parts;
    const expectedSig = this.signPayloadB64(payloadB64);
    const actualBuf = Buffer.from(sigB64, 'utf8');
    const expectedBuf = Buffer.from(expectedSig, 'utf8');
    if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
      return null;
    }
    try {
      const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
      if (
        !payload ||
        payload.v !== 1 ||
        typeof payload.nonce !== 'string' ||
        typeof payload.taskId !== 'string'
      ) {
        return null;
      }
      return payload as ActionTicketPayload;
    } catch {
      return null;
    }
  }

  private verifyInternal(
    ticket: string | undefined,
    expected: VerifyActionTicketExpected,
    mode: 'preVerify' | 'preVerifyWithoutArgs' | 'consume',
  ): ActionTicketPayload {
    // 1. 票据存在性与格式校验 (HTTP 428)
    if (!ticket || typeof ticket !== 'string' || !ticket.trim()) {
      throw new BusinessException(
        ErrorCode.AI_HUMAN_CONFIRMATION_REQUIRED,
        'Missing actionTicket for human-in-the-loop confirmation',
        { hardGate: true, reason: 'TICKET_MISSING' },
      );
    }

    const parts = ticket.trim().split('.');
    if (parts.length !== 3 || parts[0] !== 'at_v1' || !parts[1] || !parts[2]) {
      throw new BusinessException(
        ErrorCode.AI_HUMAN_CONFIRMATION_REQUIRED,
        'Malformed actionTicket format',
        { hardGate: true, reason: 'TICKET_MALFORMED' },
      );
    }

    const [, payloadB64, sigB64] = parts;

    // 2. HMAC-SHA256 密码学签名恒定时间比对 (HTTP 403)
    const expectedSigB64 = this.signPayloadB64(payloadB64);
    const actualSigBuf = Buffer.from(sigB64, 'utf8');
    const expectedSigBuf = Buffer.from(expectedSigB64, 'utf8');
    if (
      actualSigBuf.length !== expectedSigBuf.length ||
      !crypto.timingSafeEqual(actualSigBuf, expectedSigBuf)
    ) {
      throw new BusinessException(
        ErrorCode.AI_PERMISSION_DENIED,
        'Invalid actionTicket signature',
        { hardGate: true, reason: 'TICKET_SIGNATURE_INVALID' },
      );
    }

    let payload: ActionTicketPayload;
    try {
      payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    } catch {
      throw new BusinessException(
        ErrorCode.AI_HUMAN_CONFIRMATION_REQUIRED,
        'Malformed actionTicket payload encoding',
        { hardGate: true, reason: 'TICKET_MALFORMED' },
      );
    }

    if (
      !payload ||
      payload.v !== 1 ||
      typeof payload.nonce !== 'string' ||
      typeof payload.tenantId !== 'string' ||
      typeof payload.memberId !== 'string' ||
      typeof payload.taskId !== 'string' ||
      typeof payload.toolCallId !== 'string' ||
      typeof payload.toolName !== 'string' ||
      typeof payload.argsHash !== 'string' ||
      typeof payload.expiresAt !== 'number'
    ) {
      throw new BusinessException(
        ErrorCode.AI_HUMAN_CONFIRMATION_REQUIRED,
        'Incomplete actionTicket payload fields',
        { hardGate: true, reason: 'TICKET_MALFORMED' },
      );
    }

    // 3. 租户与成员身份强绑定校验 (HTTP 403)
    if (payload.tenantId !== expected.tenantId || payload.memberId !== expected.memberId) {
      throw new BusinessException(
        ErrorCode.AI_PERMISSION_DENIED,
        'ActionTicket identity binding mismatch',
        { hardGate: true, reason: 'TICKET_IDENTITY_MISMATCH' },
      );
    }

    // 4. 任务与工具调用槽位绑定校验 (HTTP 403)
    if (
      payload.taskId !== expected.taskId ||
      payload.toolCallId !== expected.toolCallId ||
      payload.toolName !== expected.toolName
    ) {
      throw new BusinessException(
        ErrorCode.AI_PERMISSION_DENIED,
        'ActionTicket task or tool slot binding mismatch',
        { hardGate: true, reason: 'TICKET_CONTEXT_MISMATCH' },
      );
    }

    // 5. 单次消费与吊销状态核验 (409 已消费重放 / 403 已取代或吊销)
    const slot = this.slotKey(payload.taskId, payload.toolCallId);
    const activeSlotNonce = this.noncesByTaskSlot.get(slot);
    const ledgerRecord = this.ticketsByNonce.get(payload.nonce);

    if (ledgerRecord?.status === 'CONSUMED') {
      throw new BusinessException(
        ErrorCode.AI_CONCURRENT_CONFLICT,
        'ActionTicket has already been consumed',
        { hardGate: true, reason: 'TICKET_ALREADY_CONSUMED' },
      );
    }

    if (
      this.revokedTasks.has(payload.taskId) ||
      ledgerRecord?.status === 'REVOKED' ||
      ledgerRecord?.status === 'SUPERSEDED' ||
      (activeSlotNonce && activeSlotNonce !== payload.nonce)
    ) {
      throw new BusinessException(
        ErrorCode.AI_PERMISSION_DENIED,
        'ActionTicket has been revoked or superseded',
        { hardGate: true, reason: 'TICKET_REVOKED_OR_SUPERSEDED' },
      );
    }

    // 6. 5 分钟 TTL 有效期核验 (HTTP 428, 可刷新)
    if (Date.now() > payload.expiresAt) {
      throw new BusinessException(
        ErrorCode.AI_HUMAN_CONFIRMATION_REQUIRED,
        'ActionTicket has expired, please refresh and re-confirm',
        { hardGate: true, reason: 'TICKET_EXPIRED', refreshable: true },
      );
    }

    if (mode === 'preVerifyWithoutArgs') {
      return payload;
    }

    // 7. 规范化参数哈希防篡改校验 (HTTP 403)
    const submittedHash = this.computeArgsHash(expected.args);
    if (submittedHash !== payload.argsHash) {
      throw new BusinessException(
        ErrorCode.AI_PERMISSION_DENIED,
        'ActionTicket arguments do not match signed hash',
        { hardGate: true, reason: 'TICKET_ARGS_TAMPERED' },
      );
    }

    // 通过全部 7 步后，仅 consume 模式同步翻转为 CONSUMED 防止重放
    if (mode === 'consume') {
      if (ledgerRecord) {
        ledgerRecord.status = 'CONSUMED';
        ledgerRecord.consumedAt = Date.now();
      } else {
        this.ticketsByNonce.set(payload.nonce, {
          payload,
          ticket: ticket.trim(),
          status: 'CONSUMED',
          issuedAt: payload.issuedAt,
          consumedAt: Date.now(),
        });
        this.noncesByTaskSlot.set(slot, payload.nonce);
      }
    }

    return payload;
  }
}
