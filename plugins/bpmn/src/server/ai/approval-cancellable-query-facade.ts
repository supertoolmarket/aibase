import { Inject, Injectable, Optional } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { TenantContextService } from '@supertoolmarket/admin-core';
import {
  BusinessException,
  ErrorCode,
  type HitlPreflightIssue,
  type HitlPreflightResult,
  type ReconcileVerdict,
  type ToolExecutionContext,
} from '@supertoolmarket/ai-agent-core';
import { runCancellablePgQuery, throwIfToolAborted } from './abort-aware-query.js';
import type { TodoQueryInput, TodoQueryOutput } from './todo-query.tool.js';
import type { TodoOverviewInput, TodoOverviewOutput } from './todo-overview.tool.js';
import type { ApprovalDetailInput, ApprovalDetailOutput } from './approval-detail.tool.js';
import type {
  ProcessListLaunchableInput,
  ProcessListLaunchableOutput,
} from './process-list-launchable.tool.js';
import type {
  ProcessStartFormInput,
  ProcessStartFormOutput,
} from './process-start-form.tool.js';
import type {
  ProcessStartInput,
  ProcessStartOutput,
} from './process-start.tool.js';
import type { ProcessDesignContextInput } from './process-design-context.tool.js';
import type { ProcessDesignInput } from './process-design.tool.js';
import {
  SUPPORTED_APPROVER_TYPES,
  SUPPORTED_DESIGN_COMPONENTS,
  compileProcessBlueprint,
  type ResolvedStepIdentities,
} from '../../shared/process-blueprint-compiler.js';

export interface BpmnEngineServicesBundle {
  approvalQueries?: any;
  approvalService?: any;
  approvalDefs?: any;
  assignmentService?: any;
  formService?: any;
  historyService?: any;
  taskService?: any;
  database?: any;
  approverResolver?: any;
  approvalTaskService?: any;
  integratedDraft?: any;
  integratedPublish?: any;
  procCategories?: any;
  engineRlsAls?: { run: <T>(store: { tenantId: string }, fn: () => Promise<T>) => Promise<T> };
  engineSchema?: any;
}

interface StarterProfileSummary {
  memberId?: string;
  name?: string;
  primaryDeptId?: string;
  primaryDeptName?: string;
  directManagerId?: string;
  memberGroups: string[];
}

interface ExtractedStartFormField {
  key: string;
  label: string;
  type: string;
  required: boolean;
  readOnly: boolean;
  description?: string;
  options?: Array<{ label: string; value: string }>;
  defaultValue?: any;
}

const DISPLAY_ONLY_COMPONENT_TYPES = new Set(['text', 'separator', 'html', 'spacer', 'button']);
const USER_SELECT_KEY_PATTERN = /^(applicantId|directManagerId|handoverUserId|.*UserId|.*ManagerId)$/;
const CONDITION_IGNORED_IDENTIFIERS = new Set([
  'true',
  'false',
  'null',
  'undefined',
  'and',
  'or',
  'not',
  'eq',
  'ne',
  'gt',
  'lt',
  'ge',
  'le',
  'empty',
  'div',
  'mod',
  'instanceof',
  'new',
  'return',
  'Math',
  'String',
  'Number',
  'Boolean',
  'Object',
  'Array',
  'currentUser',
  'currentDept',
  'starter',
  'applicant',
  'execution',
  'task',
  'now',
  'date',
  'currentDate',
]);

function extractConditionRootIdentifiers(condition: string): string[] {
  const withoutWrappers = condition.replace(/^\s*\$\{/, '').replace(/\}\s*$/, '');
  const withoutStrings = withoutWrappers
    .replace(/'(?:\\.|[^'\\])*'/g, ' ')
    .replace(/"(?:\\.|[^"\\])*"/g, ' ');
  const identifiers = new Set<string>();
  const pattern = /(?<!\.)\b([A-Za-z_][A-Za-z0-9_]*)\b(?!\s*\()/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(withoutStrings)) !== null) {
    const token = match[1];
    if (!CONDITION_IGNORED_IDENTIFIERS.has(token)) {
      identifiers.add(token);
    }
  }
  return Array.from(identifiers);
}

function matchesDirectoryEntry(
  entry: { id?: string; code?: string; name?: string; i18nName?: Record<string, string> | null },
  keyword: string,
): boolean {
  const lower = keyword.trim().toLowerCase();
  if (!lower) return false;
  const haystacks = [
    entry.id,
    entry.code,
    entry.name,
    entry.i18nName ? JSON.stringify(entry.i18nName) : undefined,
  ]
    .filter((v): v is string => typeof v === 'string' && v.length > 0)
    .map((v) => v.toLowerCase());
  return haystacks.some((h) => h.includes(lower));
}
type ToolLocaleLang = 'zh' | 'en' | 'ja';

function normalizeToolLocale(locale?: string): ToolLocaleLang {
  if (!locale) return 'zh';
  const lower = locale.toLowerCase();
  if (lower.startsWith('en')) return 'en';
  if (lower.startsWith('ja')) return 'ja';
  return 'zh';
}

function getStandardLeaveTypeOptions(locale?: string): Array<{ label: string; value: string }> {
  const lang = normalizeToolLocale(locale);
  if (lang === 'en') {
    return [
      { label: 'Annual Leave', value: 'annual' },
      { label: 'Comp Time', value: 'comp' },
      { label: 'Personal Leave', value: 'personal' },
      { label: 'Sick Leave', value: 'sick' },
      { label: 'Marriage / Maternity / Other', value: 'other' },
    ];
  }
  if (lang === 'ja') {
    return [
      { label: '年次有給休暇', value: 'annual' },
      { label: '代休', value: 'comp' },
      { label: '私用休暇', value: 'personal' },
      { label: '病気休暇', value: 'sick' },
      { label: '慶弔・産休・その他', value: 'other' },
    ];
  }
  return [
    { label: '年假', value: 'annual' },
    { label: '调休', value: 'comp' },
    { label: '事假', value: 'personal' },
    { label: '病假', value: 'sick' },
    { label: '婚/产/其他', value: 'other' },
  ];
}

function isEmptyFormValue(val: unknown): boolean {
  if (val === undefined || val === null) return true;
  if (typeof val === 'string') return val.trim().length === 0;
  if (Array.isArray(val)) return val.length === 0;
  return false;
}

function pickLocalizedText(raw: unknown, fallback: string, locale?: string): string {
  if (typeof raw === 'string' && raw.trim()) return raw.trim();
  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    const lang = normalizeToolLocale(locale);
    const candidate =
      lang === 'en'
        ? obj.en_us ?? obj.en ?? obj.default ?? obj.zh_cn ?? obj.zh ?? obj.ja_jp ?? obj.ja
        : lang === 'ja'
          ? obj.ja_jp ?? obj.ja ?? obj.en_us ?? obj.en ?? obj.default ?? obj.zh_cn ?? obj.zh
          : obj.zh_cn ?? obj.zh ?? obj.default ?? obj.en_us ?? obj.en ?? obj.ja_jp ?? obj.ja;
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
  }
  return fallback;
}

function resolveLocalizedField(
  i18nMap: unknown,
  plain: unknown,
  fallback: string,
  locale?: string,
): string {
  if (i18nMap && typeof i18nMap === 'object') {
    const localized = pickLocalizedText(i18nMap, '', locale);
    if (localized) return localized;
  }
  if (typeof plain === 'string' && plain.trim()) return plain.trim();
  return fallback;
}

function buildTenantScopedIdFilter(
  idColumn: unknown,
  idValue: string,
  tenantColumn: unknown,
  tenantId: string,
): any {
  return and(
    eq(idColumn as Parameters<typeof eq>[0], idValue),
    eq(tenantColumn as Parameters<typeof eq>[0], tenantId),
  );
}

@Injectable()
export class ApprovalCancellableQueryFacade {
  private approvalQueries?: any;
  private approvalService?: any;
  private approvalDefs?: any;
  private assignmentService?: any;
  private formService?: any;
  private historyService?: any;
  private taskService?: any;
  private database?: any;
  private approverResolver?: any;
  private approvalTaskService?: any;
  private integratedDraft?: any;
  private integratedPublish?: any;
  private procCategories?: any;
  private engineRlsAls?: BpmnEngineServicesBundle['engineRlsAls'];
  private engineSchema?: any;

  constructor(
    @Optional()
    @Inject(TenantContextService)
    private readonly tenantContextService?: TenantContextService,
  ) {}

  configureServices(bundle: BpmnEngineServicesBundle): void {
    this.approvalQueries = bundle.approvalQueries;
    this.approvalService = bundle.approvalService;
    this.approvalDefs = bundle.approvalDefs;
    this.assignmentService = bundle.assignmentService;
    this.formService = bundle.formService;
    this.historyService = bundle.historyService;
    this.taskService = bundle.taskService;
    this.database = bundle.database;
    this.approverResolver = bundle.approverResolver;
    this.approvalTaskService = bundle.approvalTaskService;
    this.integratedDraft = bundle.integratedDraft;
    this.integratedPublish = bundle.integratedPublish;
    this.procCategories = bundle.procCategories;
    this.engineRlsAls = bundle.engineRlsAls;
    this.engineSchema = bundle.engineSchema;
  }

  private assertBpmnAvailable(): void {
    if (!this.approvalQueries || !this.historyService || !this.taskService) {
      throw new BusinessException(
        ErrorCode.INTERNAL_ERROR,
        'BPMN plugin is not enabled or engine services are unavailable',
      );
    }
  }

  async runInCancellableContext<T>(
    ctx: ToolExecutionContext,
    fn: () => Promise<T>,
  ): Promise<T> {
    throwIfToolAborted(ctx.abortSignal);
    const runWithRls = async () => {
      if (
        this.tenantContextService &&
        this.database &&
        typeof this.database.runWithExternalTransaction === 'function'
      ) {
        return this.tenantContextService.withPluginSecurityContext(ctx.tenantId!, async (safeClient) => {
          return this.database.runWithExternalTransaction(safeClient, async () => {
            throwIfToolAborted(ctx.abortSignal);
            return fn();
          });
        });
      }

      const rawPool = this.database?.rawPool;
      if (!rawPool || !this.engineSchema || typeof this.database?.runInTransactionContext !== 'function') {
        return fn();
      }
      return runCancellablePgQuery(
        {
          rawPool,
          cancelPool: this.database?.cancelPool,
          abortSignal: ctx.abortSignal,
        },
        async (client) => {
          const tx = drizzle(client, { schema: this.engineSchema });
          (tx as any)._isTransaction = true;
          (tx as any).transaction = (innerFn: any) => innerFn(tx);
          return this.database.runInTransactionContext(tx, async () => fn());
        },
      );
    };

    if (this.engineRlsAls && ctx.tenantId) {
      return this.engineRlsAls.run({ tenantId: ctx.tenantId }, runWithRls);
    }
    return runWithRls();
  }

  async safeTodoOverview(
    args: TodoOverviewInput,
    ctx: ToolExecutionContext,
  ): Promise<TodoOverviewOutput> {
    this.assertBpmnAvailable();
    return this.runInCancellableContext(ctx, async () => {
      throwIfToolAborted(ctx.abortSignal);
      const res = await this.approvalQueries.myTodo({
        page: '1',
        pageSize: '1',
        lang: args.lang || ctx.locale,
      });

      const total = res.total || 0;
      const metrics = res.metrics
        ? {
            total: Number(res.metrics.total || 0),
            tasks: Number(res.metrics.tasks || 0),
            resubmit: Number(res.metrics.resubmit || 0),
          }
        : { total, tasks: total, resubmit: 0 };

      const categories = (res.categories || []).map((c: any) => ({
        key: String(c.key || ''),
        name: String(c.name || c.key || '其他'),
        count: Number(c.count || 0),
      }));

      const categorySummary =
        categories.length > 0
          ? categories.map((c: any) => `${c.name}: ${c.count}项`).join('、')
          : '暂无分类';
      const summaryText = `当前共有 ${total} 项待办（其中待审批任务 ${metrics.tasks} 项，退回待修改申请 ${metrics.resubmit} 项）。分类分布情况：${categorySummary}。可使用 todo_query 按分类或类型进行针对性筛选。`;

      return {
        total,
        metrics,
        categories,
        summaryText,
      };
    });
  }

  async safeMyTodo(
    args: TodoQueryInput,
    ctx: ToolExecutionContext,
  ): Promise<TodoQueryOutput> {
    this.assertBpmnAvailable();
    return this.runInCancellableContext(ctx, async () => {
      throwIfToolAborted(ctx.abortSignal);
      const res = await this.approvalQueries.myTodo({
        page: String(args.page),
        pageSize: String(args.pageSize),
        keyword: args.keyword,
        category: args.category,
        todoKind: args.todoKind,
        lang: args.lang || ctx.locale,
      });

      return {
        total: res.total || 0,
        page: args.page,
        pageSize: args.pageSize,
        metrics: res.metrics
          ? {
              total: Number(res.metrics.total || 0),
              tasks: Number(res.metrics.tasks || 0),
              resubmit: Number(res.metrics.resubmit || 0),
            }
          : undefined,
        categories: res.categories
          ? res.categories.map((c: any) => ({
              key: String(c.key || ''),
              name: String(c.name || c.key || '其他'),
              count: Number(c.count || 0),
            }))
          : undefined,
        items: (res.items || []).map((t: any) => {
          const todoKind: 'task' | 'resubmit' = t.todoKind === 'resubmit' ? 'resubmit' : 'task';
          const processInstanceId = String(
            t.instId || t.procInstId || t.instanceId || (todoKind === 'resubmit' ? t.id : '') || '',
          );
          if (args.compact) {
            return {
              todoKind,
              ...(todoKind === 'task' && t.id ? { taskId: String(t.id) } : {}),
              processInstanceId,
              processTitle: t.instName || t.title || t.procDefName || t.docTitle || '审批申请单',
              starterName: t.applicantName || '系统用户',
              category: t.category || t.categoryCode || undefined,
            };
          }
          return {
            todoKind,
            ...(todoKind === 'task' && t.id ? { taskId: String(t.id) } : {}),
            taskName:
              t.name ||
              t.currentNode ||
              t.taskDefKey ||
              (todoKind === 'resubmit' ? '发起节点（修改）' : '待审批节点'),
            processInstanceId,
            processTitle: t.instName || t.title || t.procDefName || t.docTitle || '审批申请单',
            starterName: t.applicantName || '系统用户',
            category: t.category || t.categoryCode || undefined,
            createTime: t.createTime
              ? new Date(t.createTime).toISOString()
              : new Date().toISOString(),
            priority:
              t.priority !== undefined && t.priority !== null ? String(t.priority) : undefined,
          };
        }),
      };
    });
  }

  async resolveApplicationDetailTarget(
    args: { taskId?: string; processInstanceId?: string },
    tenantId: string,
    abortSignal?: AbortSignal,
  ): Promise<string> {
    throwIfToolAborted(abortSignal);
    const db = (this.database?.dbInTransaction?.() ?? this.database?.db) as any;
    const bpmRuTask = this.engineSchema?.bpmRuTask;
    const bpmHiProcInst = this.engineSchema?.bpmHiProcInst;

    if (!db || !bpmRuTask || !bpmHiProcInst) {
      throw new BusinessException(
        ErrorCode.INTERNAL_ERROR,
        'DatabaseService or BPMN schema unavailable for target resolution',
      );
    }

    if (args.taskId) {
      const rows: Array<{ id: string; procInstId: string | null }> = await db
        .select({ id: bpmRuTask.id, procInstId: bpmRuTask.procInstId })
        .from(bpmRuTask)
        .where(
          buildTenantScopedIdFilter(
            bpmRuTask.id,
            args.taskId,
            bpmRuTask.tenantId,
            tenantId,
          ),
        )
        .limit(1);
      const taskRow = rows?.[0];

      if (!taskRow || !taskRow.procInstId) {
        const instRows: Array<{ id: string }> = await db
          .select({ id: bpmHiProcInst.id })
          .from(bpmHiProcInst)
          .where(
            buildTenantScopedIdFilter(
              bpmHiProcInst.id,
              args.taskId,
              bpmHiProcInst.tenantId,
              tenantId,
            ),
          )
          .limit(1);
        if (instRows?.[0]?.id) {
          return instRows[0].id;
        }
        throw new BusinessException(
          ErrorCode.NOT_FOUND,
          `Task [${args.taskId}] not found in current tenant.`,
        );
      }
      return taskRow.procInstId;
    }

    const rows: Array<{ id: string }> = await db
      .select({ id: bpmHiProcInst.id })
      .from(bpmHiProcInst)
      .where(
        buildTenantScopedIdFilter(
          bpmHiProcInst.id,
          args.processInstanceId!,
          bpmHiProcInst.tenantId,
          tenantId,
        ),
      )
      .limit(1);
    if (!rows?.[0]) {
      throw new BusinessException(
        ErrorCode.NOT_FOUND,
        `Approval instance [${args.processInstanceId}] not found in current tenant.`,
      );
    }
    return args.processInstanceId!;
  }

  async safeApplicationDetail(
    args: ApprovalDetailInput,
    ctx: ToolExecutionContext,
  ): Promise<ApprovalDetailOutput> {
    this.assertBpmnAvailable();
    const actorId = this.resolveActorMemberId(ctx);
    return this.runInCancellableContext(ctx, async () => {
      throwIfToolAborted(ctx.abortSignal);
      const targetInstId = await this.resolveApplicationDetailTarget(
        args,
        ctx.tenantId!,
        ctx.abortSignal,
      );

      throwIfToolAborted(ctx.abortSignal);
      const detail = await this.approvalQueries.applicationDetail(targetInstId);
      if (!detail || !detail.instance) {
        throw new BusinessException(
          ErrorCode.NOT_FOUND,
          `Approval instance [${targetInstId}] not found.`,
        );
      }

      const inst = detail.instance as any;
      throwIfToolAborted(ctx.abortSignal);

      const isApplicant = inst.startUserId === actorId;
      const isHistoricApprover = (detail.comments || []).some(
        (c: any) => c.approverId === actorId || c.userId === actorId,
      );

      let isCurrentParticipant = false;
      if (!isApplicant && !isHistoricApprover && actorId) {
        const activeTasks = await this.taskService.findTasks({
          procInstId: targetInstId,
          tenantId: ctx.tenantId,
          includeCandidates: true,
        });
        for (const t of activeTasks || []) {
          if (t.assignee === actorId) {
            isCurrentParticipant = true;
            break;
          }
          if (Array.isArray(t.candidates) && t.candidates.includes(actorId)) {
            isCurrentParticipant = true;
            break;
          }
          if (
            Array.isArray(t.candidateGroups) &&
            this.approverResolver &&
            typeof this.approverResolver.resolveGroupMembers === 'function'
          ) {
            for (const groupId of t.candidateGroups) {
              const members = await this.approverResolver.resolveGroupMembers(groupId, ctx.tenantId!);
              if (Array.isArray(members) && members.includes(actorId)) {
                isCurrentParticipant = true;
                break;
              }
            }
          }
          if (isCurrentParticipant) break;
        }
      }

      if (!isApplicant && !isHistoricApprover && !isCurrentParticipant) {
        throw new BusinessException(
          ErrorCode.AI_PERMISSION_DENIED,
          'You do not have permission to view this approval instance.',
        );
      }

      throwIfToolAborted(ctx.abortSignal);
      const varRows = await this.historyService.getHistoricVariableInstances(
        targetInstId,
        ctx.tenantId,
      );
      const formData: Record<string, any> = {};
      for (const v of varRows || []) {
        if (v.name && !v.name.startsWith('_')) {
          formData[v.name] = (v as any).value ?? v.textValue ?? v.longValue ?? v.doubleValue;
        }
      }

      throwIfToolAborted(ctx.abortSignal);
      let starterName: string | undefined;
      if (inst.startUserId && this.approverResolver) {
        if (typeof this.approverResolver.getVariableContext === 'function') {
          try {
            const varCtx = await this.approverResolver.getVariableContext({
              actorId: inst.startUserId,
              tenantId: ctx.tenantId,
              procDefKey: '',
            });
            const localizedName = pickLocalizedText((varCtx as any)?.applicant?.name, '', ctx.locale);
            if (localizedName) starterName = localizedName;
          } catch {
            // Fall through to resolveUserNames
          }
        }
        if (!starterName && typeof this.approverResolver.resolveUserNames === 'function') {
          try {
            const names = await this.approverResolver.resolveUserNames([inst.startUserId], ctx.tenantId);
            starterName = names?.[inst.startUserId];
          } catch {
            starterName = undefined;
          }
        }
      }

      return {
        processInstanceId: String(inst.id || targetInstId),
        processDefinitionKey: inst.procDefKey || undefined,
        title: inst.name || '审批工单详情',
        starter: {
          userId: inst.startUserId || 'unknown',
          userName: starterName || inst.startUserId || '申请人',
        },
        status: inst.businessStatus || inst.status || 'RUNNING',
        formData,
        timeline: (detail.comments || []).map((c: any) => ({
          activityName: c.nodeName || '审批节点',
          assigneeName: c.approverName || c.userName || '审批人',
          action: c.action || '审批',
          comment: c.comment || c.message || '',
          finishTime: c.createdAt ? new Date(c.createdAt).toISOString() : undefined,
        })),
      };
    });
  }

  private resolveActorMemberId(ctx: ToolExecutionContext): string | undefined {
    return (
      (ctx.extra?.rawContext?.user?.membershipId as string | undefined) ||
      ctx.userId
    );
  }

  async safeTransferTask(
    args: { taskId: string; targetUserId: string; reason?: string },
    ctx: ToolExecutionContext,
  ): Promise<{
    success: boolean;
    taskId: string;
    targetUserId: string;
    reason?: string;
    idempotencyKey?: string;
  }> {
    throwIfToolAborted(ctx.abortSignal);
    if (process.env.BPMN_READONLY_MODE === 'true') {
      throw new BusinessException(
        ErrorCode.AI_TOOL_EXECUTION_FAILED,
        'BPMN 处于只读验证模式，禁止转交审批任务',
      );
    }
    const actorId = this.resolveActorMemberId(ctx);
    if (!ctx.tenantId || !actorId) {
      throw new BusinessException(
        ErrorCode.AI_PERMISSION_DENIED,
        'Execution context requires tenantId and member identity',
      );
    }
    if (!this.approvalTaskService) {
      throw new BusinessException(
        ErrorCode.INTERNAL_ERROR,
        'ApprovalTaskService is not available in BPMN plugin context',
      );
    }

    return this.runInCancellableContext(ctx, async () => {
      throwIfToolAborted(ctx.abortSignal);
      let resolvedAssignee = args.targetUserId;
      if (
        this.approverResolver &&
        typeof this.approverResolver.resolveUserId === 'function'
      ) {
        const validMemberId = await this.approverResolver.resolveUserId(
          args.targetUserId,
          ctx.tenantId,
        );
        if (!validMemberId) {
          throw new BusinessException(
            ErrorCode.AI_PERMISSION_DENIED,
            `Target user [${args.targetUserId}] is not a valid member in current tenant`,
          );
        }
        resolvedAssignee = validMemberId;
      }
      if (resolvedAssignee === actorId) {
        throw new BusinessException(
          ErrorCode.AI_TOOL_VALIDATION_FAILED,
          'Cannot transfer approval task to yourself',
        );
      }

      const result = await this.approvalTaskService.act(args.taskId, {
        action: 'transfer',
        assignee: resolvedAssignee,
        comment: args.reason,
        requestKey: ctx.idempotencyKey,
      });
      return {
        success: Boolean((result as any)?.ok ?? true),
        taskId: args.taskId,
        targetUserId: resolvedAssignee,
        reason: args.reason,
        idempotencyKey: ctx.idempotencyKey,
      };
    });
  }

  async reconcileTransferTask(
    ctx: ToolExecutionContext,
    idempotencyKey: string,
    args: Record<string, any>,
  ): Promise<{
    verdict: ReconcileVerdict;
    output?: any;
    error?: any;
  }> {
    try {
      const actorId = this.resolveActorMemberId(ctx);
      const bpmApprovalCommand = this.engineSchema?.bpmApprovalCommand;
      if (!ctx.tenantId || !actorId || !this.database || !bpmApprovalCommand) {
        return {
          verdict: 'UNKNOWN',
          error: 'DatabaseService or tenant context unavailable for reconciliation',
        };
      }

      return await this.runInCancellableContext(
        { ...ctx, userId: actorId },
        async () => {
          const db = (this.database.dbInTransaction?.() ?? this.database.db) as any;
          if (!db || typeof db.select !== 'function') {
            return {
              verdict: 'UNKNOWN',
              error: 'Database handle unavailable for reconciliation',
            };
          }
          const keyFilter = buildTenantScopedIdFilter(
            bpmApprovalCommand.requestKey,
            idempotencyKey,
            bpmApprovalCommand.tenantId,
            ctx.tenantId!,
          );
          const actorFilter = eq(
            bpmApprovalCommand.actorId as unknown as Parameters<typeof eq>[0],
            actorId,
          );
          const rows = await db
            .select()
            .from(bpmApprovalCommand)
            .where(and(keyFilter, actorFilter))
            .limit(1);

          const row = rows?.[0];
          if (row && row.result != null) {
            let parsedResult: Record<string, any> = {};
            try {
              parsedResult = JSON.parse(row.result);
            } catch {
              parsedResult = {};
            }
            return {
              verdict: 'CONFIRMED_EXECUTED',
              output: {
                success: Boolean(parsedResult.ok ?? true),
                taskId: args.taskId,
                targetUserId: args.targetUserId,
                reason: args.reason,
                idempotencyKey,
              },
            };
          }
          return { verdict: 'CONFIRMED_NOT_EXECUTED' };
        },
      );
    } catch (err: any) {
      return {
        verdict: 'UNKNOWN',
        error: err?.message || String(err),
      };
    }
  }

  private assertLaunchServicesAvailable(): void {
    if (!this.approvalService || !this.approvalDefs || !this.formService) {
      throw new BusinessException(
        ErrorCode.INTERNAL_ERROR,
        'BPMN launch services are not enabled or unavailable',
      );
    }
  }

  private async resolveStarterProfile(
    actorId: string | undefined,
    tenantId: string,
    locale?: string,
  ): Promise<StarterProfileSummary> {
    const profile: StarterProfileSummary = {
      memberId: actorId,
      memberGroups: [],
    };
    if (!actorId || !this.approverResolver) {
      return profile;
    }

    if (typeof this.approverResolver.getVariableContext === 'function') {
      try {
        const varCtx = await this.approverResolver.getVariableContext({
          actorId,
          tenantId,
          procDefKey: '',
        });
        const applicant = (varCtx as any)?.applicant;
        if (applicant?.name) {
          const localizedName = pickLocalizedText(applicant.name, '', locale);
          if (localizedName) profile.name = localizedName;
        }
        if (applicant?.dept) {
          const localizedDept = pickLocalizedText(applicant.dept, '', locale);
          if (localizedDept) profile.primaryDeptName = localizedDept;
        }
      } catch {
        // Optional enrichment failure should not block process launch
      }
    }

    if (!profile.name && typeof this.approverResolver.resolveUserNames === 'function') {
      try {
        const names = await this.approverResolver.resolveUserNames([actorId], tenantId);
        if (names?.[actorId]) profile.name = String(names[actorId]);
      } catch {
        // Optional enrichment failure should not block process launch
      }
    }

    if (typeof this.approverResolver.resolveStarterDeptHeads === 'function') {
      try {
        const primaryInfo = await this.approverResolver.resolveStarterDeptHeads(actorId, tenantId, {
          scope: 'primary',
        });
        if (Array.isArray(primaryInfo?.deptIds) && primaryInfo.deptIds[0]) {
          profile.primaryDeptId = String(primaryInfo.deptIds[0]);
        }
      } catch {
        // Optional enrichment failure should not block process launch
      }
    }

    if (typeof this.approverResolver.resolveDirectManager === 'function') {
      try {
        const managerId = await this.approverResolver.resolveDirectManager(actorId, tenantId);
        if (managerId) profile.directManagerId = String(managerId);
      } catch {
        // Optional enrichment failure should not block process launch
      }
    }

    if (typeof this.approverResolver.resolveMemberGroupIds === 'function') {
      try {
        const groups = await this.approverResolver.resolveMemberGroupIds(actorId, tenantId);
        if (Array.isArray(groups)) {
          profile.memberGroups = groups.map((g) => String(g)).filter(Boolean);
        }
      } catch {
        // Optional enrichment failure should not block process launch
      }
    }

    return profile;
  }

  private async resolveUserSelectValue(rawValue: unknown, tenantId: string): Promise<unknown> {
    if (typeof rawValue !== 'string') return rawValue;
    const trimmed = rawValue.trim();
    if (!trimmed || !this.approverResolver) return rawValue;

    if (typeof this.approverResolver.resolveUserId === 'function') {
      const exactId = await this.approverResolver.resolveUserId(trimmed, tenantId);
      if (exactId) return String(exactId);
    }

    if (typeof this.approverResolver.resolveUserIdsByKeyword === 'function') {
      const matches = await this.approverResolver.resolveUserIdsByKeyword(trimmed, tenantId);
      if (Array.isArray(matches)) {
        if (matches.length === 1) return String(matches[0]);
        if (matches.length > 1) {
          throw new BusinessException(
            ErrorCode.AI_TOOL_VALIDATION_FAILED,
            `人员标识「${trimmed}」匹配到多名成员，请提供更精确的姓名或成员 ID`,
          );
        }
      }
    }

    return rawValue;
  }

  private resolveAutoDefaultForKey(
    key: string,
    rawDefault: unknown,
    starterProfile: StarterProfileSummary,
  ): unknown {
    if (rawDefault === '${currentUser}') {
      return starterProfile.memberId;
    }
    if (rawDefault === '${currentDept}') {
      return starterProfile.primaryDeptId;
    }
    if (!isEmptyFormValue(rawDefault)) {
      return rawDefault;
    }
    if (key === 'applicantId') return starterProfile.memberId;
    if (key === 'applicantDeptId' || key === 'costDeptId') return starterProfile.primaryDeptId;
    if (key === 'directManagerId') return starterProfile.directManagerId;
    return undefined;
  }

  private extractStartFormFields(
    startCtx: any,
    starterProfile: StarterProfileSummary,
    locale?: string,
  ): {
    fields: ExtractedStartFormField[];
    autoFilledDefaults: Record<string, unknown>;
  } {
    const access = (startCtx?.access ?? {}) as Record<string, string>;
    const components = startCtx?.schema?.components;
    const variables = startCtx?.variables;
    const fields: ExtractedStartFormField[] = [];
    const autoFilledDefaults: Record<string, unknown> = {};

    if (Array.isArray(components) && components.length > 0) {
      for (const comp of components) {
        if (!comp || typeof comp !== 'object') continue;
        const type = String(comp.type || 'string');
        if (DISPLAY_ONLY_COMPONENT_TYPES.has(type)) continue;
        const key = typeof comp.key === 'string' ? comp.key.trim() : '';
        if (!key) continue;
        const fieldAccess = access[key];
        if (fieldAccess === 'hidden') continue;

        const readOnly = Boolean(comp.disabled || comp.readonly || fieldAccess === 'readonly');
        const required = !readOnly && Boolean(comp.validate?.required || fieldAccess === 'required');
        const label = pickLocalizedText(comp.labelI18n ?? comp.label, key, locale);
        const description = comp.description
          ? pickLocalizedText(comp.descriptionI18n ?? comp.description, '', locale)
          : undefined;
        const options = Array.isArray(comp.values)
          ? comp.values
              .filter((v: any) => v && v.value !== undefined)
              .map((v: any) => ({
                label: pickLocalizedText(v.labelI18n ?? v.label, String(v.value), locale),
                value: String(v.value),
              }))
          : undefined;
        const resolvedDefault = this.resolveAutoDefaultForKey(
          key,
          comp.defaultValue,
          starterProfile,
        );

        fields.push({
          key,
          label,
          type,
          required,
          readOnly,
          ...(description ? { description } : {}),
          ...(options && options.length > 0 ? { options } : {}),
          ...(resolvedDefault !== undefined ? { defaultValue: resolvedDefault } : {}),
        });
        if (!isEmptyFormValue(resolvedDefault)) {
          autoFilledDefaults[key] = resolvedDefault;
        }
      }
    } else if (Array.isArray(variables) && variables.length > 0) {
      for (const v of variables) {
        if (!v || typeof v !== 'object') continue;
        const key = typeof v.key === 'string' ? v.key.trim() : '';
        if (!key) continue;
        const fieldAccess = access[key];
        if (fieldAccess === 'hidden') continue;

        const readOnly = fieldAccess === 'readonly';
        const required = !readOnly && Boolean(v.required || fieldAccess === 'required');
        const label = pickLocalizedText(v.label, key, locale);
        const type = String(v.type || 'string');
        let options: Array<{ label: string; value: string }> | undefined;
        if (Array.isArray(v.options)) {
          options = v.options
            .filter((o: any) => o && o.value !== undefined)
            .map((o: any) => ({
              label: pickLocalizedText(o.label, String(o.value), locale),
              value: String(o.value),
            }));
        } else if (key === 'leaveType') {
          options = getStandardLeaveTypeOptions(locale);
        }
        const resolvedDefault = this.resolveAutoDefaultForKey(
          key,
          v.defaultValue,
          starterProfile,
        );

        fields.push({
          key,
          label,
          type,
          required,
          readOnly,
          ...(options && options.length > 0 ? { options } : {}),
          ...(resolvedDefault !== undefined ? { defaultValue: resolvedDefault } : {}),
        });
        if (!isEmptyFormValue(resolvedDefault)) {
          autoFilledDefaults[key] = resolvedDefault;
        }
      }
    }

    return { fields, autoFilledDefaults };
  }

  async safeListLaunchableProcesses(
    args: ProcessListLaunchableInput,
    ctx: ToolExecutionContext,
  ): Promise<ProcessListLaunchableOutput> {
    this.assertLaunchServicesAvailable();
    const actorId = this.resolveActorMemberId(ctx);
    return this.runInCancellableContext(ctx, async () => {
      throwIfToolAborted(ctx.abortSignal);
      const profile = await this.resolveStarterProfile(actorId, ctx.tenantId!, ctx.locale);
      const rawList = await this.approvalDefs.listLaunchable(args.groupCode, profile.memberGroups);
      const kw = args.keyword?.trim().toLowerCase();
      const resolveDefKey = (def: any): string =>
        String(def?.procDefKey || def?.code || def?.key || def?.id || '');
      const filtered = (Array.isArray(rawList) ? rawList : []).filter((def: any) => {
        if (!kw) return true;
        const i18nNames =
          def.i18nName && typeof def.i18nName === 'object' ? Object.values(def.i18nName) : [];
        const i18nDescriptions =
          def.i18nDescription && typeof def.i18nDescription === 'object'
            ? Object.values(def.i18nDescription)
            : [];
        return [
          def.name,
          ...i18nNames,
          def.procDefKey,
          def.code,
          def.key,
          def.description,
          ...i18nDescriptions,
          def.groupName,
        ]
          .filter(Boolean)
          .some((val) => String(val).toLowerCase().includes(kw));
      });
      const items = filtered.map((def: any) => {
        const defKey = resolveDefKey(def);
        const description =
          def.i18nDescription || def.description
            ? resolveLocalizedField(def.i18nDescription, def.description, '', ctx.locale) || undefined
            : undefined;
        return {
          id: String(def.id),
          key: defKey,
          name: resolveLocalizedField(def.i18nName, def.name, defKey, ctx.locale),
          groupCode: def.groupCode ? String(def.groupCode) : undefined,
          groupName: def.groupName ? String(def.groupName) : undefined,
          description,
          startFormKey: def.startFormKey ? String(def.startFormKey) : undefined,
          version: typeof def.version === 'number' ? def.version : undefined,
        };
      });
      return { total: items.length, items };
    });
  }

  async safeGetProcessStartForm(
    args: ProcessStartFormInput,
    ctx: ToolExecutionContext,
  ): Promise<ProcessStartFormOutput> {
    this.assertLaunchServicesAvailable();
    const actorId = this.resolveActorMemberId(ctx);
    return this.runInCancellableContext(ctx, async () => {
      throwIfToolAborted(ctx.abortSignal);
      const profile = await this.resolveStarterProfile(actorId, ctx.tenantId!, ctx.locale);
      const def = await this.approvalDefs.getLaunchableDef(args.processKeyOrId, profile.memberGroups);
      if (!def) {
        throw new BusinessException(
          ErrorCode.NOT_FOUND,
          `Launchable process [${args.processKeyOrId}] not found in current tenant`,
        );
      }
      const startCtx = await this.formService.startContext(def.id, 'apply');
      const { fields, autoFilledDefaults } = this.extractStartFormFields(
        startCtx,
        profile,
        ctx.locale,
      );
      const defKey = String(def.procDefKey || def.code || def.key || def.id || '');
      const description =
        def.i18nDescription || def.description
          ? resolveLocalizedField(def.i18nDescription, def.description, '', ctx.locale) || undefined
          : undefined;
      return {
        procDefId: String(def.id),
        processKey: defKey,
        processName: resolveLocalizedField(def.i18nName, def.name, defKey, ctx.locale),
        description,
        formKey: startCtx?.formKey ?? def.startFormKey ?? null,
        currentDate: new Date().toISOString().slice(0, 10),
        starterProfile: {
          memberId: profile.memberId,
          name: profile.name,
          primaryDeptId: profile.primaryDeptId,
          primaryDeptName: profile.primaryDeptName,
          directManagerId: profile.directManagerId,
        },
        fields,
        autoFilledDefaults,
      };
    });
  }

  async safeStartProcess(
    args: ProcessStartInput,
    ctx: ToolExecutionContext,
  ): Promise<ProcessStartOutput> {
    throwIfToolAborted(ctx.abortSignal);
    if (process.env.BPMN_READONLY_MODE === 'true') {
      throw new BusinessException(
        ErrorCode.AI_TOOL_EXECUTION_FAILED,
        'BPMN is in read-only mode; process launch is disabled',
      );
    }
    const actorId = this.resolveActorMemberId(ctx);
    if (!ctx.tenantId || !actorId) {
      throw new BusinessException(
        ErrorCode.AI_PERMISSION_DENIED,
        'Execution context requires tenantId and member identity',
      );
    }
    this.assertLaunchServicesAvailable();

    return this.runInCancellableContext(ctx, async () => {
      throwIfToolAborted(ctx.abortSignal);
      const profile = await this.resolveStarterProfile(actorId, ctx.tenantId!, ctx.locale);
      const def = await this.approvalDefs.getLaunchableDef(args.processKeyOrId, profile.memberGroups);
      if (!def) {
        throw new BusinessException(
          ErrorCode.NOT_FOUND,
          `Launchable process [${args.processKeyOrId}] not found in current tenant`,
        );
      }

      const startCtx = await this.formService.startContext(def.id, 'apply');
      const { fields, autoFilledDefaults } = this.extractStartFormFields(
        startCtx,
        profile,
        ctx.locale,
      );
      const mergedVariables: Record<string, any> = {
        ...autoFilledDefaults,
        ...(args.variables || {}),
      };

      const fieldMap = new Map(fields.map((f) => [f.key, f]));
      for (const [key, val] of Object.entries(mergedVariables)) {
        const field = fieldMap.get(key);
        const isUserField = field?.type === 'userSelect' || USER_SELECT_KEY_PATTERN.test(key);
        if (isUserField && typeof val === 'string' && val.trim()) {
          mergedVariables[key] = await this.resolveUserSelectValue(val, ctx.tenantId!);
        }
      }

      // Sync leaveDays from requestedDays when the form defines both (e.g., leave_apply_demo)
      if (
        fieldMap.has('requestedDays') &&
        fieldMap.has('leaveDays') &&
        mergedVariables.leaveDays == null &&
        mergedVariables.requestedDays != null
      ) {
        mergedVariables.leaveDays = Number(mergedVariables.requestedDays);
      }

      const missingFields = fields
        .filter((f) => !f.readOnly && f.required && isEmptyFormValue(mergedVariables[f.key]))
        .map((f) => `${f.label} (${f.key})`);
      if (missingFields.length > 0) {
        throw new BusinessException(
          ErrorCode.AI_TOOL_VALIDATION_FAILED,
          `缺少必填表单字段: ${missingFields.join('、')}`,
        );
      }

      // ApprovalService.launchCore calls AssignmentService.buildDecisions whenever dto.assignment is set,
      // so we must generate a valid previewToken via AssignmentService.preview (never pass requestKey alone).
      let assignment: { previewToken: string; nextAssignees: Array<{ targetRef: string; memberId: string }>; requestKey?: string } | undefined;
      if (this.assignmentService && typeof this.assignmentService.preview === 'function') {
        const preview = await this.assignmentService.preview({
          kind: 'launch',
          defId: def.id,
          variables: mergedVariables,
          businessKey: args.businessKey,
        });
        const selectionTargets = (Array.isArray(preview?.targets) ? preview.targets : []).filter(
          (t: any) => t?.needsSelection,
        );
        if (selectionTargets.length > 0) {
          const nodeLabels = selectionTargets
            .map((t: any) => t.nodeName || t.nodeId || t.targetRef)
            .join('、');
          throw new BusinessException(
            ErrorCode.AI_TOOL_VALIDATION_FAILED,
            `该流程在审批节点「${nodeLabels}」需要手动指定审批人，请前往「发起申请 (/bpm/launch)」页面选择审批人后提交`,
          );
        }
        if (preview?.previewToken) {
          assignment = {
            previewToken: String(preview.previewToken),
            nextAssignees: [],
            ...(ctx.idempotencyKey ? { requestKey: ctx.idempotencyKey } : {}),
          };
        }
      }

      const result = await this.approvalService.launch(def.id, {
        name: args.title?.trim() || undefined,
        businessKey: args.businessKey,
        variables: mergedVariables,
        assignment,
      });

      const defKey = String(def.procDefKey || def.code || def.key || def.id || '');
      const localizedProcessName = resolveLocalizedField(def.i18nName, def.name, defKey, ctx.locale);
      return {
        success: true,
        processInstanceId: String(result.id),
        processDefinitionId: String(def.id),
        processDefinitionKey: defKey,
        processName: localizedProcessName,
        title: String(result.name || args.title?.trim() || localizedProcessName),
        businessStatus: String(result.businessStatus || 'RUNNING'),
        submittedVariables: mergedVariables,
        idempotencyKey: ctx.idempotencyKey,
      };
    });
  }

  async reconcileStartProcess(
    ctx: ToolExecutionContext,
    idempotencyKey: string,
    args: Record<string, any>,
  ): Promise<{
    verdict: ReconcileVerdict;
    output?: any;
    error?: any;
  }> {
    try {
      const actorId = this.resolveActorMemberId(ctx);
      const bpmApprovalCommand = this.engineSchema?.bpmApprovalCommand;
      if (!ctx.tenantId || !actorId || !this.database || !bpmApprovalCommand) {
        return {
          verdict: 'UNKNOWN',
          error: 'DatabaseService or tenant context unavailable for reconciliation',
        };
      }

      return await this.runInCancellableContext(
        { ...ctx, userId: actorId },
        async () => {
          const db = (this.database.dbInTransaction?.() ?? this.database.db) as any;
          if (!db || typeof db.select !== 'function') {
            return {
              verdict: 'UNKNOWN',
              error: 'Database handle unavailable for reconciliation',
            };
          }
          const keyFilter = buildTenantScopedIdFilter(
            bpmApprovalCommand.requestKey,
            idempotencyKey,
            bpmApprovalCommand.tenantId,
            ctx.tenantId!,
          );
          const actorFilter = eq(
            bpmApprovalCommand.actorId as unknown as Parameters<typeof eq>[0],
            actorId,
          );
          const rows = await db
            .select()
            .from(bpmApprovalCommand)
            .where(and(keyFilter, actorFilter))
            .limit(1);

          const row = rows?.[0];
          if (row && row.result != null) {
            let parsedResult: Record<string, any> = {};
            try {
              parsedResult = JSON.parse(row.result);
            } catch {
              parsedResult = {};
            }
            return {
              verdict: 'CONFIRMED_EXECUTED',
              output: {
                success: Boolean(parsedResult.id),
                processInstanceId: String(parsedResult.id || ''),
                processDefinitionId: String(row.sourceRef || args.processKeyOrId || ''),
                processDefinitionKey: String(args.processKeyOrId || ''),
                processName: String(parsedResult.name || args.title || args.processKeyOrId || ''),
                title: String(parsedResult.name || args.title || args.processKeyOrId || ''),
                businessStatus: String(parsedResult.businessStatus || 'RUNNING'),
                submittedVariables: args.variables || {},
                idempotencyKey,
              },
            };
          }
          return { verdict: 'CONFIRMED_NOT_EXECUTED' };
        },
      );
    } catch (err: any) {
      return {
        verdict: 'UNKNOWN',
        error: err?.message || String(err),
      };
    }
  }

  async safeGetDesignContext(
    args: ProcessDesignContextInput,
    ctx: ToolExecutionContext,
  ): Promise<Record<string, unknown>> {
    throwIfToolAborted(ctx.abortSignal);
    if (!ctx.tenantId) {
      throw new BusinessException(
        ErrorCode.AI_PERMISSION_DENIED,
        'Execution context requires tenantId',
      );
    }
    if (!this.integratedDraft && !this.integratedPublish) {
      throw new BusinessException(
        ErrorCode.INTERNAL_ERROR,
        'BPMN design services are not available',
      );
    }

    return this.runInCancellableContext(ctx, async () => {
      throwIfToolAborted(ctx.abortSignal);

      let categories: Array<{ code: string; name: string }> = [];
      if (this.procCategories && typeof this.procCategories.list === 'function') {
        try {
          const list = await this.procCategories.list();
          categories = (Array.isArray(list) ? list : []).map((c: any) => ({
            code: String(c.code || c.id || ''),
            name: resolveLocalizedField(c.i18nName, c.name, String(c.code || ''), ctx.locale),
          }));
        } catch {
          categories = [];
        }
      }

      let existingProcesses: Array<{ code: string; name: string }> = [];
      if (this.approvalDefs && typeof this.approvalDefs.listDefs === 'function') {
        try {
          const defs = await this.approvalDefs.listDefs({ includeDeleted: false });
          existingProcesses = (Array.isArray(defs) ? defs : []).map((d: any) => {
            const code = String(d.procDefKey || d.code || d.id || '');
            return {
              code,
              name: resolveLocalizedField(d.i18nName, d.name, code, ctx.locale),
            };
          });
        } catch {
          existingProcesses = [];
        }
      }

      const rawDirectory =
        this.approverResolver && typeof this.approverResolver.listDesignDirectory === 'function'
          ? await this.approverResolver.listDesignDirectory(ctx.tenantId).catch(() => ({
              roles: [],
              groups: [],
              departments: [],
              members: [],
            }))
          : { roles: [], groups: [], departments: [], members: [] };

      const includeMembers = args?.includeMembers !== false;

      return {
        categories,
        existingProcesses,
        directory: {
          roles: (rawDirectory.roles || []).map((r: any) => ({
            id: String(r.id),
            ...(r.code ? { code: String(r.code) } : {}),
            name: resolveLocalizedField(r.i18nName, r.name, String(r.code || r.id), ctx.locale),
          })),
          groups: (rawDirectory.groups || []).map((g: any) => ({
            id: String(g.id),
            ...(g.code ? { code: String(g.code) } : {}),
            name: resolveLocalizedField(g.i18nName, g.name, String(g.code || g.id), ctx.locale),
          })),
          departments: (rawDirectory.departments || []).map((d: any) => ({
            id: String(d.id),
            name: resolveLocalizedField(d.i18nName, d.name, String(d.id), ctx.locale),
          })),
          members: includeMembers
            ? (rawDirectory.members || []).map((m: any) => ({
                id: String(m.id),
                name: resolveLocalizedField(m.i18nName, m.name, String(m.username || m.id), ctx.locale),
                ...(m.username ? { username: String(m.username) } : {}),
              }))
            : [],
        },
        supportedComponents: SUPPORTED_DESIGN_COMPONENTS,
        supportedApproverTypes: SUPPORTED_APPROVER_TYPES,
      };
    });
  }

  /**
   * Collect all structural, permission, condition, and tenant-directory issues
   * for a workflow design blueprint before showing a HITL confirmation card.
   */
  async safeValidateDesignProcess(
    args: ProcessDesignInput,
    ctx: ToolExecutionContext,
  ): Promise<HitlPreflightResult & { resolvedIdentities?: ResolvedStepIdentities }> {
    throwIfToolAborted(ctx.abortSignal);
    if (!ctx.tenantId) {
      return {
        valid: false,
        summary: 'Missing tenantId in tool execution context.',
        issues: [
          {
            code: 'MISSING_TENANT_CONTEXT',
            message: 'Execution context requires tenantId.',
          },
        ],
      };
    }

    const issues: HitlPreflightIssue[] = [];
    const fields = Array.isArray(args?.fields) ? args.fields : [];
    const steps = Array.isArray(args?.steps) ? args.steps : [];

    // 1. Field declarations
    const seenFieldKeys = new Set<string>();
    const dataFieldKeys = new Set<string>();
    const userFieldKeys = new Set<string>();
    fields.forEach((field, index) => {
      if (seenFieldKeys.has(field.key)) {
        issues.push({
          code: 'DUPLICATE_FIELD_KEY',
          path: `fields[${index}].key`,
          message: `Duplicate field key "${field.key}".`,
          suggestion: 'Rename one of the duplicate fields so every key is unique.',
        });
      }
      seenFieldKeys.add(field.key);
      if (field.type !== 'text') {
        dataFieldKeys.add(field.key);
      }
      if (field.type === 'userSelect') {
        userFieldKeys.add(field.key);
      }
      if (field.type === 'select' && (!Array.isArray(field.options) || field.options.length === 0)) {
        issues.push({
          code: 'SELECT_OPTIONS_REQUIRED',
          path: `fields[${index}].options`,
          message: `Select field "${field.key}" must define at least one option.`,
          suggestion: 'Provide options: [{ value, label, labelI18n }].',
        });
      }
    });

    // 2. Step structure, permissions, and condition identifiers
    const seenStepIds = new Set<string>();
    const allowedDataFields = Array.from(dataFieldKeys);
    const allowedUserFields = Array.from(userFieldKeys);
    steps.forEach((step, index) => {
      if (seenStepIds.has(step.id)) {
        issues.push({
          code: 'DUPLICATE_STEP_ID',
          path: `steps[${index}].id`,
          message: `Duplicate step id "${step.id}".`,
          suggestion: 'Assign a unique ASCII step id for each approval step.',
        });
      }
      seenStepIds.add(step.id);

      if (step.approver?.type === 'form_user_field' && !userFieldKeys.has(step.approver.fieldKey)) {
        issues.push({
          code: 'INVALID_FORM_USER_FIELD',
          path: `steps[${index}].approver.fieldKey`,
          message: `Step "${step.name}" references form_user_field "${step.approver.fieldKey}", which is not a userSelect field in this form.`,
          suggestion:
            allowedUserFields.length > 0
              ? `Use one of the declared userSelect field keys: ${allowedUserFields.join(', ')}.`
              : 'Add a field with type "userSelect" or choose a different approver type.',
          allowedValues: allowedUserFields,
        });
      }

      for (const permProp of ['editableFields', 'requiredFields', 'hiddenFields'] as const) {
        const list = step[permProp];
        if (!Array.isArray(list)) continue;
        for (const fieldKey of list) {
          if (!dataFieldKeys.has(fieldKey)) {
            issues.push({
              code: 'UNKNOWN_PERMISSION_FIELD',
              path: `steps[${index}].${permProp}`,
              message: `Step "${step.name}" lists unknown field "${fieldKey}" in ${permProp}.`,
              suggestion: `Use only declared data field keys: ${allowedDataFields.join(', ')}.`,
              allowedValues: allowedDataFields,
            });
          }
        }
      }

      if (typeof step.condition === 'string' && step.condition.trim()) {
        const refs = extractConditionRootIdentifiers(step.condition);
        for (const ref of refs) {
          if (!dataFieldKeys.has(ref)) {
            issues.push({
              code: 'UNKNOWN_CONDITION_FIELD',
              path: `steps[${index}].condition`,
              message: `Condition "${step.condition}" on step "${step.name}" references undeclared field "${ref}".`,
              suggestion: `Replace "${ref}" with a declared form field key (${allowedDataFields.join(', ')}) or add the field first.`,
              allowedValues: allowedDataFields,
            });
          }
        }
      }
    });

    // 3. Tenant directory, category, and approver identity checks
    const resolvedIdentities: ResolvedStepIdentities = {};
    await this.runInCancellableContext(ctx, async () => {
      throwIfToolAborted(ctx.abortSignal);

      if (args.groupCode?.trim() && this.procCategories && typeof this.procCategories.list === 'function') {
        try {
          const list = await this.procCategories.list();
          const categories = (Array.isArray(list) ? list : []).map((c: any) => ({
            code: String(c.code || c.id || ''),
            name: resolveLocalizedField(c.i18nName, c.name, String(c.code || ''), ctx.locale),
          }));
          if (
            categories.length > 0 &&
            !categories.some((c) => c.code === args.groupCode!.trim())
          ) {
            issues.push({
              code: 'CATEGORY_NOT_FOUND',
              path: 'groupCode',
              message: `Process category "${args.groupCode}" does not exist in current tenant.`,
              suggestion: `Choose one of the existing category codes: ${categories.map((c) => `${c.code} (${c.name})`).join(', ')}.`,
              allowedValues: categories,
            });
          }
        } catch {
          // Non-fatal if category catalog cannot be queried during pre-flight
        }
      }

      const rawDirectory =
        this.approverResolver && typeof this.approverResolver.listDesignDirectory === 'function'
          ? await this.approverResolver.listDesignDirectory(ctx.tenantId).catch(() => ({
              roles: [],
              groups: [],
              departments: [],
              members: [],
            }))
          : { roles: [], groups: [], departments: [], members: [] };

      const availableRoles = (rawDirectory.roles || []).map((r: any) => ({
        id: String(r.id),
        ...(r.code ? { code: String(r.code) } : {}),
        name: resolveLocalizedField(r.i18nName, r.name, String(r.code || r.id), ctx.locale),
      }));
      const availableGroups = (rawDirectory.groups || []).map((g: any) => ({
        id: String(g.id),
        ...(g.code ? { code: String(g.code) } : {}),
        name: resolveLocalizedField(g.i18nName, g.name, String(g.code || g.id), ctx.locale),
      }));

      for (let i = 0; i < steps.length; i += 1) {
        const step = steps[i];
        if (step.approver?.type === 'users') {
          const userIds: string[] = [];
          const memberOptions = (rawDirectory.members || []).slice(0, 15).map((m: any) => ({
            id: String(m.id),
            name: resolveLocalizedField(m.i18nName, m.name, String(m.username || m.id), ctx.locale),
            ...(m.username ? { username: String(m.username) } : {}),
          }));
          for (const rawUser of step.approver.namesOrIds) {
            const trimmed = String(rawUser || '').trim();
            let resolved: string | null = null;
            let ambiguousError: string | null = null;

            if (this.approverResolver && typeof this.approverResolver.resolveUserId === 'function') {
              try {
                const exactId = await this.approverResolver.resolveUserId(trimmed, ctx.tenantId!);
                if (exactId) resolved = String(exactId).trim();
              } catch {
                // Fall through to keyword / directory lookup
              }
            }
            if (
              !resolved &&
              this.approverResolver &&
              typeof this.approverResolver.resolveUserIdsByKeyword === 'function'
            ) {
              try {
                const matches = await this.approverResolver.resolveUserIdsByKeyword(
                  trimmed,
                  ctx.tenantId!,
                );
                if (Array.isArray(matches)) {
                  if (matches.length === 1) {
                    resolved = String(matches[0]).trim();
                  } else if (matches.length > 1) {
                    ambiguousError = `User "${trimmed}" matched multiple members (${matches.length}).`;
                  }
                }
              } catch {
                // Fall through to directory lookup
              }
            }
            if (!resolved && !ambiguousError) {
              const lower = trimmed.toLowerCase();
              const dirMatches = (rawDirectory.members || []).filter((m: any) => {
                if (String(m.id) === trimmed) return true;
                if (m.username && String(m.username).toLowerCase() === lower) return true;
                return matchesDirectoryEntry(m, trimmed);
              });
              if (dirMatches.length === 1) {
                resolved = String(dirMatches[0].id);
              } else if (dirMatches.length > 1) {
                ambiguousError = `User "${trimmed}" matched multiple members: ${dirMatches.map((m: any) => `${m.name} (${m.id})`).join(', ')}.`;
              }
            }

            if (ambiguousError) {
              issues.push({
                code: 'USER_AMBIGUOUS',
                path: `steps[${i}].approver.namesOrIds`,
                message: ambiguousError,
                suggestion: 'Use an exact member ID or username from directory.members.',
                allowedValues: memberOptions,
              });
            } else if (!resolved) {
              issues.push({
                code: 'USER_NOT_FOUND',
                path: `steps[${i}].approver.namesOrIds`,
                message: `User "${rawUser}" on step "${step.name}" was not found in current tenant.`,
                suggestion: 'Use a valid member ID, username, or display name from bpmn_get_design_context directory.members.',
                allowedValues: memberOptions,
              });
            } else {
              userIds.push(resolved);
            }
          }
          if (userIds.length > 0) {
            resolvedIdentities[step.id] = { userIds };
          }
        } else if (step.approver?.type === 'role') {
          const keyword = step.approver.roleNameOrId;
          const roleId =
            this.approverResolver && typeof this.approverResolver.resolveRoleIdByKeyword === 'function'
              ? await this.approverResolver.resolveRoleIdByKeyword(keyword, ctx.tenantId!)
              : null;
          if (!roleId) {
            const matchingGroups = (rawDirectory.groups || [])
              .filter((g: any) => matchesDirectoryEntry(g, keyword))
              .map((g: any) => ({
                id: String(g.id),
                ...(g.code ? { code: String(g.code) } : {}),
                name: resolveLocalizedField(g.i18nName, g.name, String(g.code || g.id), ctx.locale),
              }));
            const suggestion =
              matchingGroups.length > 0
                ? `No role matched "${keyword}", but matching user group(s) were found: ${matchingGroups.map((g: any) => `${g.name}${g.code ? ` [${g.code}]` : ''} (id: ${g.id})`).join(', ')}. Switch approver to { type: "group", groupNameOrId: "${matchingGroups[0].code || matchingGroups[0].id}" }.`
                : `Use one of the available roles (${availableRoles.map((r: any) => `${r.name}${r.code ? ` [${r.code}]` : ''}`).join(', ') || 'none'}) or switch to an existing user group (${availableGroups.map((g: any) => `${g.name}${g.code ? ` [${g.code}]` : ''}`).join(', ') || 'none'}).`;
            issues.push({
              code: 'ROLE_NOT_FOUND',
              path: `steps[${i}].approver.roleNameOrId`,
              message: `Role "${keyword}" not found in current tenant.`,
              suggestion,
              allowedValues: [
                ...availableRoles.map((r: any) => ({ kind: 'role', ...r })),
                ...(matchingGroups.length > 0
                  ? matchingGroups.map((g: any) => ({ kind: 'group', ...g }))
                  : availableGroups.map((g: any) => ({ kind: 'group', ...g }))),
              ],
            });
          } else {
            resolvedIdentities[step.id] = { roleId };
          }
        } else if (step.approver?.type === 'group') {
          const keyword = step.approver.groupNameOrId;
          const groupId =
            this.approverResolver && typeof this.approverResolver.resolveGroupIdByKeyword === 'function'
              ? await this.approverResolver.resolveGroupIdByKeyword(keyword, ctx.tenantId!)
              : null;
          if (!groupId) {
            const matchingRoles = (rawDirectory.roles || [])
              .filter((r: any) => matchesDirectoryEntry(r, keyword))
              .map((r: any) => ({
                id: String(r.id),
                ...(r.code ? { code: String(r.code) } : {}),
                name: resolveLocalizedField(r.i18nName, r.name, String(r.code || r.id), ctx.locale),
              }));
            const suggestion =
              matchingRoles.length > 0
                ? `No user group matched "${keyword}", but matching role(s) were found: ${matchingRoles.map((r: any) => `${r.name}${r.code ? ` [${r.code}]` : ''} (id: ${r.id})`).join(', ')}. Switch approver to { type: "role", roleNameOrId: "${matchingRoles[0].code || matchingRoles[0].id}" }.`
                : `Use one of the available user groups (${availableGroups.map((g: any) => `${g.name}${g.code ? ` [${g.code}]` : ''}`).join(', ') || 'none'}) or switch to an existing role (${availableRoles.map((r: any) => `${r.name}${r.code ? ` [${r.code}]` : ''}`).join(', ') || 'none'}).`;
            issues.push({
              code: 'GROUP_NOT_FOUND',
              path: `steps[${i}].approver.groupNameOrId`,
              message: `User group "${keyword}" not found in current tenant.`,
              suggestion,
              allowedValues: [
                ...availableGroups.map((g: any) => ({ kind: 'group', ...g })),
                ...(matchingRoles.length > 0
                  ? matchingRoles.map((r: any) => ({ kind: 'role', ...r }))
                  : availableRoles.map((r: any) => ({ kind: 'role', ...r }))),
              ],
            });
          } else {
            resolvedIdentities[step.id] = { groupId };
          }
        }
      }
    });

    // 4. Dry-run blueprint compilation to guarantee valid FormJS & BPMN XML with DI
    if (issues.length === 0) {
      try {
        compileProcessBlueprint(args, resolvedIdentities);
      } catch (err: any) {
        issues.push({
          code: 'COMPILE_ERROR',
          message: err?.message || String(err),
          suggestion: 'Adjust the workflow blueprint fields or step definitions and retry.',
        });
      }
    }

    if (issues.length > 0) {
      return {
        valid: false,
        summary: `Workflow blueprint validation failed with ${issues.length} issue(s): ${issues.map((i) => i.message).join(' ')}`,
        issues,
      };
    }

    return {
      valid: true,
      resolvedIdentities,
    };
  }

  async safeDesignProcess(
    args: ProcessDesignInput,
    ctx: ToolExecutionContext,
  ): Promise<Record<string, unknown>> {
    throwIfToolAborted(ctx.abortSignal);
    if (process.env.BPMN_READONLY_MODE === 'true') {
      throw new BusinessException(
        ErrorCode.AI_TOOL_EXECUTION_FAILED,
        'BPMN is in read-only mode; workflow design is disabled',
      );
    }
    const actorId = this.resolveActorMemberId(ctx);
    if (!ctx.tenantId || !actorId) {
      throw new BusinessException(
        ErrorCode.AI_PERMISSION_DENIED,
        'Execution context requires tenantId and member identity',
      );
    }

    const mode: 'draft' | 'publish' = args.mode === 'publish' ? 'publish' : 'draft';
    if (mode === 'publish' && !this.integratedPublish) {
      throw new BusinessException(
        ErrorCode.INTERNAL_ERROR,
        'IntegratedPublishService is not available',
      );
    }
    if (mode === 'draft' && !this.integratedDraft) {
      throw new BusinessException(
        ErrorCode.INTERNAL_ERROR,
        'IntegratedDraftService is not available',
      );
    }

    const validation = await this.safeValidateDesignProcess(args, ctx);
    if (!validation.valid) {
      throw new BusinessException(
        ErrorCode.AI_TOOL_VALIDATION_FAILED,
        validation.summary || 'Workflow blueprint validation failed.',
        { issues: validation.issues },
      );
    }

    return this.runInCancellableContext(ctx, async () => {
      throwIfToolAborted(ctx.abortSignal);
      const compiled = compileProcessBlueprint(args, validation.resolvedIdentities ?? {});
      const persistRes =
        mode === 'publish'
          ? await this.integratedPublish.publish(compiled.publishDto)
          : await this.integratedDraft.save(compiled.publishDto);

      const localizedName = resolveLocalizedField(
        compiled.i18nName,
        compiled.name,
        compiled.code,
        ctx.locale,
      );

      return {
        success: true,
        mode,
        code: compiled.code,
        name: localizedName,
        formKey: compiled.formKey,
        stepCount: compiled.normalizedSteps.length,
        fieldCount: args.fields.filter((f) => f.type !== 'text').length,
        designerPath: `/bpm/models?code=${encodeURIComponent(compiled.code)}`,
        ...(mode === 'publish' ? { launchPath: '/bpm/launch' } : {}),
        ...(persistRes && typeof persistRes === 'object' && 'version' in persistRes
          ? { version: (persistRes as any).version }
          : {}),
      };
    });
  }
}
