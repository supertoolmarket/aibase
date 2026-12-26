import { Inject, Injectable, Logger, Optional, type OnModuleInit } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import type { ServerToolManifest } from '@supertoolmarket/ai-agent-core';
import { ServerToolRegistry } from '@supertoolmarket/ai-agent-nestjs';
import { ApprovalCancellableQueryFacade } from './approval-cancellable-query-facade.js';
import { ApprovalDetailToolProvider } from './approval-detail.tool.js';
import { ApprovalForceTerminateToolProvider } from './approval-force-terminate.tool.js';
import { ApprovalTransferTaskToolProvider } from './approval-transfer-task.tool.js';
import { ProcessListLaunchableToolProvider } from './process-list-launchable.tool.js';
import { ProcessStartFormToolProvider } from './process-start-form.tool.js';
import { ProcessStartToolProvider } from './process-start.tool.js';
import { TodoOverviewToolProvider } from './todo-overview.tool.js';
import { TodoQueryToolProvider } from './todo-query.tool.js';

@Injectable()
export class BpmnToolsRegistrarService implements OnModuleInit {
  private readonly logger = new Logger(BpmnToolsRegistrarService.name);
  private bpmnEnabled = false;

  constructor(
    @Inject(ModuleRef)
    private readonly moduleRef: ModuleRef,
    @Inject(ServerToolRegistry)
    private readonly toolRegistry: ServerToolRegistry,
    @Inject(ApprovalCancellableQueryFacade)
    private readonly queryFacade: ApprovalCancellableQueryFacade,
    @Inject(TodoOverviewToolProvider)
    private readonly todoOverviewTool: TodoOverviewToolProvider,
    @Inject(TodoQueryToolProvider)
    private readonly todoQueryTool: TodoQueryToolProvider,
    @Inject(ApprovalDetailToolProvider)
    private readonly approvalDetailTool: ApprovalDetailToolProvider,
    @Inject(ApprovalTransferTaskToolProvider)
    private readonly approvalTransferTaskTool: ApprovalTransferTaskToolProvider,
    @Inject(ApprovalForceTerminateToolProvider)
    private readonly approvalForceTerminateTool: ApprovalForceTerminateToolProvider,
    @Optional()
    @Inject(ProcessListLaunchableToolProvider)
    private readonly processListLaunchableTool?: ProcessListLaunchableToolProvider,
    @Optional()
    @Inject(ProcessStartFormToolProvider)
    private readonly processStartFormTool?: ProcessStartFormToolProvider,
    @Optional()
    @Inject(ProcessStartToolProvider)
    private readonly processStartTool?: ProcessStartToolProvider,
  ) {}

  private resolveOptional<T>(token: any): T | undefined {
    if (!token) return undefined;
    try {
      return this.moduleRef.get<T>(token, { strict: false });
    } catch {
      return undefined;
    }
  }

  async onModuleInit(): Promise<void> {
    let enginePkg: any = null;
    try {
      enginePkg = await import('@supertoolmarket/bpmn-engine');
    } catch {
      enginePkg = null;
    }

    if (!enginePkg) {
      this.logger.log('BPMN engine package not present; skipping BPMN AI tools registration');
      return;
    }

    const approvalQueries = this.resolveOptional(enginePkg.ApprovalQueryService);
    const approvalService = this.resolveOptional(enginePkg.ApprovalService);
    const approvalDefs = this.resolveOptional(enginePkg.ApprovalDefsService);
    const assignmentService = this.resolveOptional(enginePkg.AssignmentService);
    const formService = this.resolveOptional(enginePkg.FormService);
    const historyService = this.resolveOptional(enginePkg.HistoryService);
    const taskService = this.resolveOptional(enginePkg.TaskService);
    const database = this.resolveOptional(enginePkg.DatabaseService);
    const approvalTaskService = this.resolveOptional(enginePkg.ApprovalTaskService);
    const resolverRegistry = this.resolveOptional<{ approverResolver?: any }>('BpmnResolverRegistry');

    if (!approvalQueries || !historyService || !taskService) {
      this.logger.log('BPMN plugin services not loaded in container; BPMN AI tools disabled');
      return;
    }

    this.queryFacade.configureServices({
      approvalQueries,
      approvalService,
      approvalDefs,
      assignmentService,
      formService,
      historyService,
      taskService,
      database,
      approvalTaskService,
      approverResolver: resolverRegistry?.approverResolver,
      engineRlsAls: enginePkg.engineRlsAls,
      engineSchema: enginePkg.schema,
    });

    const manifests: ServerToolManifest<any, any>[] = [
      this.approvalDetailTool.getManifest(),
      this.approvalTransferTaskTool.getManifest(),
      this.approvalForceTerminateTool.getManifest(),
    ];

    if (
      approvalService &&
      approvalDefs &&
      formService &&
      this.processListLaunchableTool &&
      this.processStartFormTool &&
      this.processStartTool
    ) {
      manifests.push(
        this.processListLaunchableTool.getManifest(),
        this.processStartFormTool.getManifest(),
        this.processStartTool.getManifest(),
      );
    }

    if (process.env.BPMN_BACKEND_TOOLS_ENABLED !== 'false') {
      manifests.push(this.todoOverviewTool.getManifest(), this.todoQueryTool.getManifest());
    }

    this.toolRegistry.registerTools(manifests);
    this.bpmnEnabled = true;
    this.logger.log(
      `Registered ${manifests.length} BPMN AI tools: ${manifests.map((m) => m.name).join(', ')}`,
    );
  }

  isBpmnToolsEnabled(): boolean {
    return this.bpmnEnabled;
  }
}
