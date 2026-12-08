import { Injectable, Logger, Optional, Inject } from '@nestjs/common';
import { DatabaseService } from '@supertoolmarket/bpmn-engine';
import { BusinessException, NoopStorageProvider, STORAGE_PROVIDER_SPI, type StorageProviderSPI } from '@supertoolmarket/admin-common';
import { TenantContextService, KernelSpiRegistry } from '@supertoolmarket/admin-core';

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

  async submitWithAttachments<T>(options: SubmitApprovalOptions): Promise<T> {
    const { tenantId, instanceId, attachmentIds, action } = options;
    const storage = this.getStorageProvider();

    if (attachmentIds && attachmentIds.length > 0 && !storage) {
      throw new BusinessException(
        'STORAGE_NOT_CONFIGURED',
        '系统未配置存储插件，无法处理附件表单，提交已终止',
        400,
      );
    }

    if (!this.tenantContextService || !this.databaseService) {
      throw new Error('[FormAttachmentService] TenantContextService 或 DatabaseService 未就绪');
    }
    const tenantCtx = this.tenantContextService;
    const dbSvc = this.databaseService;
    return tenantCtx.withPluginSecurityContext(tenantId, async (safeClient) => {
      return dbSvc.runWithExternalTransaction(safeClient, async (tx) => {
        const actionResult = await action(tx);
        const resolvedInstanceId = instanceId || (actionResult as any)?.instanceId || (actionResult as any)?.id || '';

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
