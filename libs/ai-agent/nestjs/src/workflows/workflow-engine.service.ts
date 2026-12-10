import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  BusinessException,
  ErrorCode,
  ExecutionMode,
  type AiStorageRequestContext,
  type ServerToolManifest,
  type WorkflowDefinition,
  type WorkflowExecutionTrace,
  type WorkflowNodeDefinition,
  type WorkflowNodeRuntime,
  type WorkflowStepRecord,
} from '@supertoolmarket/ai-agent-core';
import { AiAuditService } from '../audit/ai-audit.service';

export interface ExecuteWorkflowOptions {
  runId?: string;
  approvedNodes?: string[];
  auditContext?: AiStorageRequestContext;
}

@Injectable()
export class WorkflowEngineService {
  private readonly logger = new Logger(WorkflowEngineService.name);
  private readonly workflows = new Map<string, WorkflowDefinition<any>>();

  constructor(
    @Optional()
    @Inject(AiAuditService)
    private readonly auditService?: AiAuditService,
  ) {}

  registerWorkflow<TContext extends Record<string, any>>(def: WorkflowDefinition<TContext>): void {
    if (!def?.id || !def.initialState || !def.nodes?.[def.initialState]) {
      throw new BusinessException(
        ErrorCode.AI_TOOL_VALIDATION_FAILED,
        `Invalid WorkflowDefinition: ${String(def?.id)}`,
      );
    }
    this.workflows.set(def.id, def);
  }

  getWorkflow(id: string): WorkflowDefinition<any> | undefined {
    return this.workflows.get(id);
  }

  listWorkflows(): WorkflowDefinition<any>[] {
    return Array.from(this.workflows.values());
  }

  async executeWorkflow<TContext extends Record<string, any>>(
    workflowId: string,
    initialContext: TContext,
    options?: ExecuteWorkflowOptions,
  ): Promise<WorkflowExecutionTrace> {
    const def = this.workflows.get(workflowId);
    if (!def) {
      throw new BusinessException(ErrorCode.NOT_FOUND, `Workflow "${workflowId}" not found`);
    }

    const runId = options?.runId || `wfrun_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const approvedNodes = new Set<string>(options?.approvedNodes || []);
    const context: Record<string, any> = { ...(initialContext || {}) };

    return this.runFromState(def, runId, def.initialState, context, [], [], approvedNodes, options?.auditContext);
  }

  async resumeWorkflow(
    trace: WorkflowExecutionTrace,
    params: { approveNodeId: string; extraContext?: Record<string, any>; auditContext?: AiStorageRequestContext },
  ): Promise<WorkflowExecutionTrace> {
    const def = this.workflows.get(trace.workflowId);
    if (!def) {
      throw new BusinessException(ErrorCode.NOT_FOUND, `Workflow "${trace.workflowId}" not found`);
    }
    if (trace.status !== 'waiting_approval') {
      return trace;
    }

    const approvedNodes = new Set<string>(
      (trace.steps || [])
        .filter((s) => s.state === 'completed' && def.nodes[s.nodeId]?.requiresApproval)
        .map((s) => s.nodeId),
    );
    approvedNodes.add(params.approveNodeId);
    const context = { ...(trace.context || {}), ...(params.extraContext || {}) };

    return this.runFromState(
      def,
      trace.runId,
      trace.currentState,
      context,
      [...trace.visitedStates],
      [...trace.steps],
      approvedNodes,
      params.auditContext,
    );
  }

  private async runFromState(
    def: WorkflowDefinition<any>,
    runId: string,
    startState: string,
    context: Record<string, any>,
    visitedStates: string[],
    steps: WorkflowStepRecord[],
    approvedNodes: Set<string>,
    auditCtx?: AiStorageRequestContext,
  ): Promise<WorkflowExecutionTrace> {
    const t0 = Date.now();
    const maxTransitions = Math.max(1, def.maxTransitions ?? 20);
    let currentState: string | null = startState;
    let transitions = visitedStates.length;

    while (currentState) {
      if (transitions >= maxTransitions) {
        const trace: WorkflowExecutionTrace = {
          workflowId: def.id,
          runId,
          status: 'failed',
          currentState,
          visitedStates,
          steps,
          context,
          errorMessage: `Workflow "${def.id}" exceeded maxTransitions (${maxTransitions})`,
          durationMs: Date.now() - t0,
        };
        this.recordAudit(auditCtx, trace);
        return trace;
      }

      const node: WorkflowNodeDefinition<any> | undefined = def.nodes[currentState];
      if (!node) {
        const trace: WorkflowExecutionTrace = {
          workflowId: def.id,
          runId,
          status: 'failed',
          currentState,
          visitedStates,
          steps,
          context,
          errorMessage: `Workflow state "${currentState}" not found in "${def.id}"`,
          durationMs: Date.now() - t0,
        };
        this.recordAudit(auditCtx, trace);
        return trace;
      }

      if (node.requiresApproval && !approvedNodes.has(node.id)) {
        const nowIso = new Date().toISOString();
        steps.push({
          nodeId: node.id,
          label: node.label,
          state: 'waiting_approval',
          startedAt: nowIso,
          completedAt: nowIso,
          durationMs: 0,
        });
        const trace: WorkflowExecutionTrace = {
          workflowId: def.id,
          runId,
          status: 'waiting_approval',
          currentState: node.id,
          visitedStates,
          steps,
          context,
          durationMs: Date.now() - t0,
        };
        this.recordAudit(auditCtx, trace);
        return trace;
      }

      visitedStates.push(node.id);
      transitions += 1;
      const stepStartMs = Date.now();
      const startedAt = new Date(stepStartMs).toISOString();

      // 前置守卫检查，严禁跳步
      if (node.guard) {
        const guardPassed = await Promise.resolve(node.guard(context));
        if (!guardPassed) {
          const completedAt = new Date().toISOString();
          steps.push({
            nodeId: node.id,
            label: node.label,
            state: 'skipped',
            startedAt,
            completedAt,
            durationMs: Date.now() - stepStartMs,
            errorMessage: `Guard rejected at node "${node.id}"`,
          });
          const trace: WorkflowExecutionTrace = {
            workflowId: def.id,
            runId,
            status: 'failed',
            currentState: node.id,
            visitedStates,
            steps,
            context,
            errorMessage: `Guard condition rejected execution of "${node.id}"`,
            durationMs: Date.now() - t0,
          };
          this.recordAudit(auditCtx, trace);
          return trace;
        }
      }

      try {
        const runtime: WorkflowNodeRuntime = {
          workflowId: def.id,
          runId,
          currentState: node.id,
          approvedNodes,
        };
        const patch = await node.execute(context, runtime);
        if (patch && typeof patch === 'object') {
          Object.assign(context, patch);
        }
        const completedAt = new Date().toISOString();
        steps.push({
          nodeId: node.id,
          label: node.label,
          state: 'completed',
          startedAt,
          completedAt,
          durationMs: Date.now() - stepStartMs,
          outputPatch: patch && typeof patch === 'object' ? patch : undefined,
        });
        currentState =
          typeof node.next === 'function' ? node.next(context) : node.next ?? null;
      } catch (err: any) {
        const completedAt = new Date().toISOString();
        const errMsg = err?.message || String(err || 'Node execution failed');
        steps.push({
          nodeId: node.id,
          label: node.label,
          state: 'failed',
          startedAt,
          completedAt,
          durationMs: Date.now() - stepStartMs,
          errorMessage: errMsg,
        });

        if (node.onError === 'skip') {
          currentState =
            typeof node.next === 'function' ? node.next(context) : node.next ?? null;
          continue;
        }
        if (node.onError && node.onError !== 'fail' && def.nodes[node.onError]) {
          currentState = node.onError;
          continue;
        }

        const trace: WorkflowExecutionTrace = {
          workflowId: def.id,
          runId,
          status: 'failed',
          currentState: node.id,
          visitedStates,
          steps,
          context,
          errorMessage: errMsg,
          durationMs: Date.now() - t0,
        };
        this.recordAudit(auditCtx, trace);
        return trace;
      }
    }

    const trace: WorkflowExecutionTrace = {
      workflowId: def.id,
      runId,
      status: 'completed',
      currentState: visitedStates[visitedStates.length - 1] || startState,
      visitedStates,
      steps,
      context,
      durationMs: Date.now() - t0,
    };
    this.recordAudit(auditCtx, trace);
    return trace;
  }

  private recordAudit(auditCtx: AiStorageRequestContext | undefined, trace: WorkflowExecutionTrace): void {
    if (!this.auditService || !auditCtx?.tenantId) return;
    void this.auditService
      .recordBestEffort(auditCtx, {
        tenantId: auditCtx.tenantId,
        traceId: `wf_${trace.runId}`,
        actorMemberId: auditCtx.memberId,
        actorAccountId: auditCtx.accountId,
        eventType: 'task_lifecycle' as any,
        outcome: trace.status === 'failed' ? 'FAILED' : 'SUCCESS',
        outputSnapshot: {
          action: 'workflow_executed',
          workflowId: trace.workflowId,
          runId: trace.runId,
          status: trace.status,
          visitedStates: trace.visitedStates,
          durationMs: trace.durationMs,
        },
      })
      .catch((err: any) => this.logger.debug(`Workflow audit skipped: ${err?.message || err}`));
  }

  /**
   * 一键将固化状态机封装为标准 ServerToolManifest 注册暴露给大模型
   */
  createWorkflowToolManifest<TParams extends Record<string, any>>(
    def: WorkflowDefinition<any>,
    inputSchema: z.ZodType<TParams, z.ZodTypeDef, any>,
    toolMeta?: { name?: string; label?: string; description?: string },
  ): ServerToolManifest<TParams, WorkflowExecutionTrace> {
    this.registerWorkflow(def);
    return {
      name: toolMeta?.name || `workflow_${def.id}`,
      label: toolMeta?.label || def.name,
      description: toolMeta?.description || def.description || `执行固化工作流：${def.name}`,
      target: 'server',
      executionMode: ExecutionMode.AUTONOMOUS,
      parameters: inputSchema,
      outputSchema: z.any(),
      execute: async (args, ctx) => {
        return this.executeWorkflow(def.id, args || {}, {
          auditContext: {
            tenantId: ctx.tenantId || '',
            memberId: ctx.userId || '',
            accountId: ctx.extra?.accountId,
            sessionId: ctx.sessionId,
            isPlatformOperator: Boolean(ctx.extra?.isPlatformOperator),
          } as any,
        });
      },
    };
  }
}
