import { CanActivate, ExecutionContext, Inject, Injectable, Optional } from '@nestjs/common';
import {
  AI_TASK_STORAGE_PROVIDER_TOKEN,
  BusinessException,
  ErrorCode,
  type AiTaskStorageProvider,
} from '@supertoolmarket/ai-agent-core';
import {
  ActionTicketService,
  normalizeHitlSubmissionArgs,
} from './action-ticket.service';
import { TaskRegistryService } from '../services/task-registry.service';
import { ServerToolRegistry } from '../tools/server-tool.registry';
import { AI_AGENT_CONTEXT_RESOLVER } from '../constants';
import type { AiAgentChatContext } from '../controllers/ai-agent-gateway.controller';

/**
 * 真人在场防御路由守卫 (`HumanPresenceGuard`)
 * 1. 从 `x-action-ticket` Header 或 `body.actionTicket` 双源提取防伪票据；
 * 2. 若 `decision === 'reject'`，认证用户可随时免票终止挂起任务，避免过期票据死锁拒绝通道；
 * 3. 若 `decision === 'approve'`（默认），按单次 Schema 归一化语义执行 7 步防伪票据前置预检，通过后挂载于 `req.verifiedActionTicket` 与 `req.normalizedHitlArgs`。
 */
@Injectable()
export class HumanPresenceGuard implements CanActivate {
  constructor(
    @Optional()
    @Inject(ActionTicketService)
    private readonly actionTicketService?: ActionTicketService,
    @Optional()
    @Inject(AI_TASK_STORAGE_PROVIDER_TOKEN)
    private readonly taskStorage?: AiTaskStorageProvider,
    @Optional()
    @Inject(TaskRegistryService)
    private readonly taskRegistry?: TaskRegistryService,
    @Optional()
    @Inject(AI_AGENT_CONTEXT_RESOLVER)
    private readonly contextResolver?: (req: any) => AiAgentChatContext | Promise<AiAgentChatContext>,
    @Optional()
    @Inject(ServerToolRegistry)
    private readonly serverToolRegistry?: ServerToolRegistry,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest();
    const chatCtx: AiAgentChatContext = this.contextResolver
      ? await this.contextResolver(req)
      : {
          user: req?.user,
          tenantId: req?.user?.tenantId || req?.tenantId,
          req,
        };

    const user = chatCtx?.user;
    if (!user) {
      throw new BusinessException(ErrorCode.UNAUTHORIZED, 'Authentication required');
    }

    const body = req?.body || {};
    if (body.decision === 'reject') {
      return true;
    }

    if (!this.actionTicketService) {
      throw new BusinessException(
        ErrorCode.INTERNAL_ERROR,
        'ActionTicketService is required to verify human presence',
      );
    }

    const tenantId = chatCtx.tenantId || user?.tenantId || 'default';
    const memberId = user?.membershipId || user?.id || user?.userId || 'anonymous';
    const taskId = String(req?.params?.id || body?.taskId || '');
    const toolCallId = String(body?.toolCallId || '');

    const headerTicket = req?.headers?.['x-action-ticket'];
    const rawHeaderTicket = Array.isArray(headerTicket) ? headerTicket[0] : headerTicket;
    const rawTicket =
      (typeof rawHeaderTicket === 'string' && rawHeaderTicket.trim()
        ? rawHeaderTicket.trim()
        : undefined) ||
      (typeof body?.actionTicket === 'string' && body.actionTicket.trim()
        ? body.actionTicket.trim()
        : undefined);

    let pendingTool: any = this.taskRegistry
      ?.getTask(taskId)
      ?.record?.data?.pendingTools?.find((pt: any) => pt?.toolCallId === toolCallId);

    if (!pendingTool && this.taskStorage && taskId) {
      const persistedTask = await this.taskStorage.getTaskRun(
        {
          tenantId,
          memberId,
          accountId: user?.accountId,
          isPlatformOperator: Boolean(user?.isPlatformOperator),
        },
        taskId,
      );
      pendingTool = persistedTask?.recoveryContext?.pendingTools?.find(
        (pt) => pt.toolCallId === toolCallId,
      );
    }

    const toolName = String(pendingTool?.toolName || body?.toolName || '');
    const toolManifest = toolName ? this.serverToolRegistry?.getTool(toolName) : undefined;
    const effectiveArgs = await normalizeHitlSubmissionArgs({
      incomingArgs: body?.args,
      existingNormalizedArgs: pendingTool?.args,
      toolName,
      parametersSchema: toolManifest?.parameters,
      actionTicketService: this.actionTicketService,
      rawTicket,
      identity: { tenantId, memberId, taskId, toolCallId, toolName },
      runIdentityPreVerify: true,
    });

    const verified = this.actionTicketService.preVerifyTicket(rawTicket, {
      tenantId,
      memberId,
      taskId,
      toolCallId,
      toolName,
      args: effectiveArgs,
    });

    req.verifiedActionTicket = verified;
    req.normalizedHitlArgs = effectiveArgs;
    return true;
  }
}
