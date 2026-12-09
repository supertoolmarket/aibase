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

    const recipientSet = new Set<string>(event.recipients ?? []);
    for (const target of event.taskTargets ?? []) {
      for (const recipient of target.recipients ?? []) {
        if (recipient) recipientSet.add(recipient);
      }
    }

    // A completed task can leave the current actor's inbox even when there are no next recipients.
    const actor = event.type === 'APPROVAL_TODO_CHANGED' ? getCurrentSecurityContext() : undefined;
    await this.pushTargetedRealtimeEvents(
      tenantId,
      Array.from(recipientSet),
      actor?.tenantId === tenantId ? actor.accountId : undefined,
    );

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
  }

  private async pushTargetedRealtimeEvents(
    tenantId: string,
    recipientMemberIds: string[],
    actorAccountId?: string,
  ): Promise<void> {
    if (!this.realtimeBus || !tenantId) return;

    const accountIds = new Set<string>();
    if (actorAccountId) accountIds.add(actorAccountId);
    if (recipientMemberIds.length > 0 && this.memberQueryService) {
      try {
        const recipients = await this.memberQueryService.resolveAccountIdsByMemberIds(
          recipientMemberIds,
          tenantId,
        );
        for (const accountId of recipients) {
          if (accountId) accountIds.add(accountId);
        }
      } catch (err) {
        this.logger.warn(`Failed to resolve accounts for todo updates: ${String(err)}`);
      }
    }

    try {
      for (const accountId of accountIds) {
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
    } catch (err) {
      this.logger.warn(`Failed to publish todo update: ${String(err)}`);
    }
  }
}
