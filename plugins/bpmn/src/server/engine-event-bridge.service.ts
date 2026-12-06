import {
  Inject,
  Injectable,
  Logger,
  Optional,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { EngineEventBus, type EngineEvent } from '@stm/bpmn-engine';
import {
  REALTIME_EVENT_BUS,
  type IRealtimeEventBus,
  MemberQueryService,
  getCurrentSecurityContext,
} from '@stm/admin-core';
import { ApprovalNotifierService } from './approval-notifier.service.js';

@Injectable()
export class EngineEventBridgeService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(EngineEventBridgeService.name);
  private handle?: { unsubscribe(): void };

  constructor(
    @Optional() private readonly bus?: EngineEventBus,
    @Optional() private readonly memberQueryService?: MemberQueryService,
    @Optional() private readonly notifier?: ApprovalNotifierService,
    @Optional() @Inject(REALTIME_EVENT_BUS) private readonly realtimeBus?: IRealtimeEventBus,
  ) {}

  onModuleInit(): void {
    if (!this.bus) return;

    // 订阅 EngineEventBus：
    // APPROVAL_TODO_CHANGED 与 APPROVAL_CC_CHANGED 是在引擎业务事务提交后（runAfterCommit）由外层派发，
    // 派发点已无活动事务命令上下文，必须指定 transactionPhase: 'IMMEDIATE'（立即在提交后回调中同步执行），
    // 严禁指定 'COMMITTED'（否则将被 EventBus 判定脱节无命令上下文而丢弃）。
    this.handle = this.bus.on(
      {
        id: 'admin2-bpmn-event-bridge',
        filter: { types: ['APPROVAL_TODO_CHANGED', 'APPROVAL_CC_CHANGED'] },
        transactionPhase: 'IMMEDIATE',
      },
      (event) => this.onApprovalEvent(event),
    );
  }

  onModuleDestroy(): void {
    this.handle?.unsubscribe();
    this.handle = undefined;
  }

  private async onApprovalEvent(event: EngineEvent): Promise<void> {
    const tenantId = event.tenantId || '';
    if (!tenantId) return;

    // 1. 触发本地通知器发送站内信（完整透传 taskTargets 以携带权威 taskId）
    if (this.notifier) {
      if (event.type === 'APPROVAL_TODO_CHANGED' && typeof this.notifier.onTodoChanged === 'function') {
        await this.notifier.onTodoChanged({
          tenantId,
          processInstanceId: event.processInstanceId ?? null,
          title: event.title ?? null,
          recipients: event.recipients ?? [],
          groups: event.groups ?? [],
          taskTargets: event.taskTargets,
        });
      } else if (event.type === 'APPROVAL_CC_CHANGED' && typeof this.notifier.onCcChanged === 'function') {
        await this.notifier.onCcChanged({
          tenantId,
          title: event.title ?? null,
          recipients: event.recipients ?? [],
          triggerNode: event.triggerNode ?? null,
        });
      }
    }

    // 2. 收集全部涉及的收件成员 ID，向微内核 SSE 定向推流（按有效主体另建独立短事务）
    const recipientSet = new Set<string>(event.recipients ?? []);
    for (const target of event.taskTargets ?? []) {
      for (const r of target.recipients ?? []) {
        if (r) recipientSet.add(r);
      }
    }

    if (this.realtimeBus && recipientSet.size > 0) {
      await this.pushTargetedRealtimeEvents(tenantId, Array.from(recipientSet));
    }
  }

  private async pushTargetedRealtimeEvents(tenantId: string, recipientMemberIds: string[]): Promise<void> {
    if (!this.realtimeBus || !this.memberQueryService || recipientMemberIds.length === 0 || !tenantId) return;

    try {
      // 提交后阶段不复用已结束的引擎事务，由 MemberQueryService 按当前有效主体开启独立受控短事务查询
      const accountIds = await this.memberQueryService.resolveAccountIdsByMemberIds(
        recipientMemberIds,
        tenantId,
      );

      for (const accountId of accountIds) {
        if (!accountId) continue;
        // 严格遵循平台 RealtimeEvent 契约，瘦事件体积 < 1024 字节，不含敏感业务信息
        if (typeof (this.realtimeBus as any).publish === 'function') {
          await this.realtimeBus.publish({
            id: randomUUID(),
            topic: 'bpm:todo:update',
            tenantId,
            targetType: 'account',
            targetAccountId: accountId,
            timestamp: Date.now(),
          });
        } else if (typeof (this.realtimeBus as any).emitToAccount === 'function') {
          await (this.realtimeBus as any).emitToAccount(accountId, 'bpm:todo:update', {
            topic: 'bpm:todo:update',
            tenantId,
            timestamp: Date.now(),
          });
        }
      }
    } catch (err: any) {
      this.logger.warn(`定向 SSE 推送失败: ${err.message}`);
    }
  }
}
