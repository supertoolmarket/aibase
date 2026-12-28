import {
  Inject,
  Injectable,
  Logger,
  Optional,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { EngineEventBus, type EngineEvent } from '@supertoolmarket/bpmn-engine';
import { HrLeaveService } from './hr-leave.service.js';

/**
 * Listens for committed BPMN workflow lifecycle events and projects leave
 * process instances into the standalone hr_leave_records ledger table.
 */
@Injectable()
export class HrLeaveSyncService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(HrLeaveSyncService.name);
  private handle?: { unsubscribe(): void };

  constructor(
    @Inject(HrLeaveService)
    private readonly leaveService: HrLeaveService,
    @Optional()
    @Inject(EngineEventBus)
    private readonly eventBus?: EngineEventBus,
  ) {}

  onModuleInit(): void {
    if (!this.eventBus) {
      this.logger.log('EngineEventBus not available; live leave ledger sync disabled');
      return;
    }

    this.handle = this.eventBus.on(
      {
        id: 'admin2-hr-leave-ledger-sync',
        filter: {
          types: [
            'PROCESS_STARTED',
            'TASK_CREATED',
            'TASK_COMPLETED',
            'PROCESS_COMPLETED',
            'PROCESS_COMPLETED_WITH_TERMINATE_END_EVENT',
            'PROCESS_CANCELLED',
            'APPROVAL_TODO_CHANGED',
          ],
        },
        transactionPhase: 'COMMITTED',
      },
      (event: EngineEvent) => this.handleEngineEvent(event),
    );
  }

  onModuleDestroy(): void {
    this.handle?.unsubscribe();
    this.handle = undefined;
  }

  private handleEngineEvent(event: EngineEvent): void {
    const tenantId = event.tenantId?.trim();
    const procInstId = event.processInstanceId?.trim();
    if (!tenantId || !procInstId) return;

    void this.leaveService.upsertFromProcessInstance(tenantId, procInstId).catch((err) => {
      this.logger.warn(
        `Failed to sync leave ledger for instance ${procInstId}: ${(err as Error).message}`,
      );
    });
  }
}
