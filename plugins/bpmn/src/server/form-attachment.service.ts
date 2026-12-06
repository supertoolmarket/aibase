import { Injectable, Logger, Optional, Inject } from '@nestjs/common';
import { DatabaseService } from '@stm/bpmn-engine';
import { BusinessException, NoopStorageProvider, STORAGE_PROVIDER_SPI, type StorageProviderSPI } from '@stm/admin-common';
import { TenantContextService, KernelSpiRegistry } from '@stm/admin-core';

export interface SubmitApprovalOptions {
  tenantId: string;
  instanceId?: string;
  taskId?: string;
  attachmentIds?: string[];
  action: (tx: any) => Promise<any>;
}

@Injectable()
export class FormAttachmentService {
  private readonly logger = new Logger(FormAttachmentService.name);

  constructor(
    @Optional() private readonly databaseService?: DatabaseService,
    @Optional() private readonly tenantContextService?: TenantContextService,
    @Optional() @Inject(STORAGE_PROVIDER_SPI) private readonly explicitStorage?: StorageProviderSPI,
    @Optional() private readonly kernelSpiRegistry?: KernelSpiRegistry,
  ) {}

  private getStorageProvider(): StorageProviderSPI | undefined {
    if (this.explicitStorage && !(this.explicitStorage instanceof NoopStorageProvider)) {
      return this.explicitStorage;
    }
    if (this.kernelSpiRegistry) {
      if (typeof (this.kernelSpiRegistry as any).getStorageProvider === 'function') {
        const fromRegistry = this.kernelSpiRegistry.getStorageProvider();
        if (fromRegistry && !(fromRegistry instanceof NoopStorageProvider)) {
          return fromRegistry;
        }
      }
    }
    return undefined;
  }

  /**
   * 提交带附件的审批单据或任务推进
   * 1. 外部受控事务接入协议：通过 withPluginSecurityContext 开启物理事务并获得 safeClient；
   * 2. 调用 databaseService.runWithExternalTransaction 将 safeClient 登记入 txAls；
   * 3. 在同一事务连接上原子执行主流程推进 action(tx) 与 StorageService.bindAttachments；
   * 4. 若附件绑定失败，外部事务 100% 回滚，流程引擎变更与提交后通知被彻底抑制。
   */
  async submitWithAttachments<T>(options: SubmitApprovalOptions): Promise<T> {
    const { tenantId, instanceId, attachmentIds, action } = options;
    const storage = this.getStorageProvider();

    // 1. 存储插件缺失时的优雅降级判断
    if (attachmentIds && attachmentIds.length > 0 && !storage) {
      throw new BusinessException(
        'STORAGE_NOT_CONFIGURED',
        '系统未配置存储插件，无法处理附件表单，提交已终止',
        400,
      );
    }

    // 2. 外部事务原子执行链路
    if (!this.tenantContextService || !this.databaseService) {
      throw new Error('[FormAttachmentService] TenantContextService 或 DatabaseService 未就绪');
    }
    const tenantCtx = this.tenantContextService;
    const dbSvc = this.databaseService;
    return tenantCtx.withPluginSecurityContext(tenantId, async (safeClient) => {
      return dbSvc.runWithExternalTransaction(safeClient, async (tx) => {
        // 步骤 A: 推进主流程/完成任务
        const actionResult = await action(tx);
        const resolvedInstanceId = instanceId || (actionResult as any)?.instanceId || (actionResult as any)?.id || '';

        // 步骤 B: 绑定表单附件至流程实例 (同物理事务)
        if (attachmentIds && attachmentIds.length > 0 && storage) {
          try {
            await storage.bindAttachments(
              attachmentIds,
              {
                targetType: 'bpmn_instance',
                targetId: resolvedInstanceId,
              },
              { tenantId, tx: safeClient },
            );
          } catch (err: any) {
            this.logger.error(`表单附件绑定失败，触发全事务回滚: ${err.message}`);
            throw err;
          }
        }

        return actionResult;
      });
    });
  }
}
