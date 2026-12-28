import {
  Inject,
  Injectable,
  Logger,
  Optional,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import type {
  PluginAiContribution,
  PluginAiContributorSPI,
} from '@supertoolmarket/admin-common';
import { KernelSpiRegistry } from '@supertoolmarket/admin-core';
import type { ServerToolManifest } from '@supertoolmarket/ai-agent-core';
import {
  ApprovalDefsService,
  ApprovalQueryService,
  ApprovalService,
  ApprovalTaskService,
  AssignmentService,
  DatabaseService,
  FormService,
  HistoryService,
  IntegratedDraftService,
  IntegratedPublishService,
  ProcCategoryService,
  TaskService,
  engineRlsAls,
  schema as engineSchema,
} from '@supertoolmarket/bpmn-engine';
import { BPMN_PERMISSIONS } from '../../permissions.js';
import { ApprovalCancellableQueryFacade } from './approval-cancellable-query-facade.js';
import { ApprovalDetailToolProvider } from './approval-detail.tool.js';
import { ApprovalForceTerminateToolProvider } from './approval-force-terminate.tool.js';
import { ApprovalTransferTaskToolProvider } from './approval-transfer-task.tool.js';
import { BPMN_BUILTIN_SKILLS } from './bpmn-ai.skills.js';
import { ProcessDesignContextToolProvider } from './process-design-context.tool.js';
import { ProcessDesignToolProvider } from './process-design.tool.js';
import { ProcessListLaunchableToolProvider } from './process-list-launchable.tool.js';
import { ProcessStartFormToolProvider } from './process-start-form.tool.js';
import { ProcessStartToolProvider } from './process-start.tool.js';
import { TodoOverviewToolProvider } from './todo-overview.tool.js';
import { TodoQueryToolProvider } from './todo-query.tool.js';

@Injectable()
export class BpmnAiContributorService
  implements PluginAiContributorSPI, OnModuleInit, OnModuleDestroy
{
  readonly key = 'bpmn';
  private readonly logger = new Logger(BpmnAiContributorService.name);
  private servicesReady = false;
  private launchServicesReady = false;
  private designServicesReady = false;

  constructor(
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
    @Optional()
    @Inject(KernelSpiRegistry)
    private readonly spiRegistry?: KernelSpiRegistry,
    @Optional()
    @Inject(ModuleRef)
    private readonly moduleRef?: ModuleRef,
    @Optional()
    @Inject(ApprovalQueryService)
    private readonly approvalQueries?: ApprovalQueryService,
    @Optional()
    @Inject(ApprovalService)
    private readonly approvalService?: ApprovalService,
    @Optional()
    @Inject(ApprovalDefsService)
    private readonly approvalDefs?: ApprovalDefsService,
    @Optional()
    @Inject(AssignmentService)
    private readonly assignmentService?: AssignmentService,
    @Optional()
    @Inject(FormService)
    private readonly formService?: FormService,
    @Optional()
    @Inject(HistoryService)
    private readonly historyService?: HistoryService,
    @Optional()
    @Inject(TaskService)
    private readonly taskService?: TaskService,
    @Optional()
    @Inject(DatabaseService)
    private readonly database?: DatabaseService,
    @Optional()
    @Inject(ApprovalTaskService)
    private readonly approvalTaskService?: ApprovalTaskService,
    @Optional()
    @Inject('BpmnResolverRegistry')
    private readonly resolverRegistry?: { approverResolver?: any },
    @Optional()
    @Inject(ProcessDesignContextToolProvider)
    private readonly processDesignContextTool?: ProcessDesignContextToolProvider,
    @Optional()
    @Inject(ProcessDesignToolProvider)
    private readonly processDesignTool?: ProcessDesignToolProvider,
    @Optional()
    @Inject(IntegratedDraftService)
    private readonly integratedDraft?: IntegratedDraftService,
    @Optional()
    @Inject(IntegratedPublishService)
    private readonly integratedPublish?: IntegratedPublishService,
    @Optional()
    @Inject(ProcCategoryService)
    private readonly procCategories?: ProcCategoryService,
  ) {}

  private resolveOptional<T>(token: any): T | undefined {
    if (!token || !this.moduleRef) return undefined;
    try {
      return this.moduleRef.get<T>(token, { strict: false });
    } catch {
      return undefined;
    }
  }

  private configureServices(): void {
    const approvalQueries = this.approvalQueries ?? this.resolveOptional(ApprovalQueryService);
    const approvalService = this.approvalService ?? this.resolveOptional(ApprovalService);
    const approvalDefs = this.approvalDefs ?? this.resolveOptional(ApprovalDefsService);
    const assignmentService = this.assignmentService ?? this.resolveOptional(AssignmentService);
    const formService = this.formService ?? this.resolveOptional(FormService);
    const historyService = this.historyService ?? this.resolveOptional(HistoryService);
    const taskService = this.taskService ?? this.resolveOptional(TaskService);
    const database = this.database ?? this.resolveOptional(DatabaseService);
    const approvalTaskService =
      this.approvalTaskService ?? this.resolveOptional(ApprovalTaskService);
    const resolverRegistry =
      this.resolverRegistry ??
      this.resolveOptional<{ approverResolver?: any }>('BpmnResolverRegistry');
    const integratedDraft =
      this.integratedDraft ?? this.resolveOptional(IntegratedDraftService);
    const integratedPublish =
      this.integratedPublish ?? this.resolveOptional(IntegratedPublishService);
    const procCategories =
      this.procCategories ?? this.resolveOptional(ProcCategoryService);

    if (!approvalQueries || !historyService || !taskService) {
      this.servicesReady = false;
      this.launchServicesReady = false;
      this.designServicesReady = false;
      this.logger.log('BPMN engine services not available in container; AI contribution skipped');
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
      integratedDraft,
      integratedPublish,
      procCategories,
      approverResolver: resolverRegistry?.approverResolver,
      engineRlsAls,
      engineSchema,
    });

    this.servicesReady = true;
    this.launchServicesReady = Boolean(approvalService && approvalDefs && formService);
    this.designServicesReady = Boolean(integratedDraft || integratedPublish);
  }

  onModuleInit(): void {
    this.configureServices();
    this.spiRegistry?.registerAiContributor(this);
  }

  onModuleDestroy(): void {
    this.spiRegistry?.unregisterAiContributor(this);
  }

  getAiContribution(): PluginAiContribution {
    if (!this.servicesReady) {
      return { tools: [], skills: [], promptFragments: [], marketplaceGroups: [] };
    }

    const tools: ServerToolManifest<any, any>[] = [
      this.approvalDetailTool.getManifest(),
      this.approvalTransferTaskTool.getManifest(),
      this.approvalForceTerminateTool.getManifest(),
    ];

    if (
      this.launchServicesReady &&
      this.processListLaunchableTool &&
      this.processStartFormTool &&
      this.processStartTool
    ) {
      tools.push(
        this.processListLaunchableTool.getManifest(),
        this.processStartFormTool.getManifest(),
        this.processStartTool.getManifest(),
      );
    }

    if (
      this.designServicesReady &&
      this.processDesignContextTool &&
      this.processDesignTool
    ) {
      tools.push(
        this.processDesignContextTool.getManifest(),
        this.processDesignTool.getManifest(),
      );
    }

    if (process.env.BPMN_BACKEND_TOOLS_ENABLED !== 'false') {
      tools.push(this.todoOverviewTool.getManifest(), this.todoQueryTool.getManifest());
    }

    const promptFragments = [
      {
        key: 'bpmn:process-launch',
        moduleKey: 'bpmn',
        requiredPermissions: [BPMN_PERMISSIONS.TASK_APPLY],
        content:
          '对话式发起流程：当用户提出发起请假、报销等流程申请时，先调用 bpmn_list_launchable_processes 定位流程模板，再调用 bpmn_get_process_start_form 获取启动表单字段、当前日期与服务端自动填充默认值。仅向用户追问缺失的必填业务字段（不要让用户手填自动填充的系统 ID，如申请人/部门/直属主管）；一旦必填字段齐备，直接调用 bpmn_start_process 弹出人工确认卡片（不要先用纯文本让用户回复“确认”再调用），严禁在用户批准前声称已发起成功。',
      },
      {
        key: 'bpmn:process-design',
        moduleKey: 'bpmn',
        requiredPermissions: [BPMN_PERMISSIONS.MODEL_MANAGE],
        content:
          'AI workflow design: When an admin asks to create or configure an approval workflow, call bpmn_get_design_context first to inspect tenant categories, roles, user groups, departments, members, and supported custom form components (userSelect with defaultToCurrentUser, deptSelect with defaultToCurrentDept, filepicker, select options, etc.). Compile a complete multilingual (i18nName, labelI18n) blueprint with sensible org picker defaults, field permissions per step (editableFields/requiredFields/hiddenFields), and mode="draft" unless the user explicitly asks to publish immediately. Call bpmn_design_process directly to show the interactive preview card — never ask the user to type "confirm" in plain text first, and never claim the workflow is saved before confirmation.',
      },
      {
        key: 'bpmn:approval-safety',
        moduleKey: 'bpmn',
        requiredPermissions: [BPMN_PERMISSIONS.TASK_HANDLE, BPMN_PERMISSIONS.PROCESS_MONITOR],
        content:
          '审批高敏操作安全规范：调用审批转办 (approval_transfer_task) 等 HITL 工具会暂停任务并弹出人工确认卡片，严禁在用户批准前声称已完成；强制终止流程 (approval_force_terminate) 属于 HUMAN_ONLY 操作，需引导用户前往流程监控页面 (/bpmn/monitor) 人工完成。',
      },
    ];

    return {
      module: {
        key: 'bpmn',
        name: '审批流程中心',
        summary: '查询可发起审批模板与启动表单、对话式发起流程申请、查询待办与单据详情、审批转办、AI 配置新审批流程',
        keywords: [
          '请假',
          '报销',
          '审批',
          '流程',
          '待办',
          '发起申请',
          '单据',
          '转办',
          '撤回',
          '配置流程',
          '新建流程',
          '创建流程',
          '设计流程',
          '审批流',
          'create workflow',
          'design process',
        ],
        category: 'workflow',
        loadMode: 'deferred',
      },
      tools,
      skills: [...BPMN_BUILTIN_SKILLS],
      promptFragments,
      marketplaceGroups: [
        {
          pluginKey: 'bpmn-workflow-tools',
          name: 'BPM 流程审批 AI 工具集',
          description:
            '提供待办查询、单据详情、流程对话式发起与审批转办等 BPMN 业务 AI 工具。',
          category: 'workflow',
          icon: 'GitBranch',
          version: '1.0.0',
          managedToolNames: tools.map((t) => t.name),
          defaultEnabled: true,
        },
      ],
    };
  }

  isBpmnAiReady(): boolean {
    return this.servicesReady;
  }
}
