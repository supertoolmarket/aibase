import {
  Inject,
  Injectable,
  Logger,
  Optional,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { EngineEventBus, type EngineEvent } from '@supertoolmarket/bpmn-engine';
import {
  REALTIME_EVENT_BUS,
  type IRealtimeEventBus,
  MemberQueryService,
  getCurrentSecurityContext,
} from '@supertoolmarket/admin-core';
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
      const accountIds = await this.memberQueryService.resolveAccountIdsByMemberIds(
        recipientMemberIds,
        tenantId,
      );

      for (const accountId of accountIds) {
        if (!accountId) continue;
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
