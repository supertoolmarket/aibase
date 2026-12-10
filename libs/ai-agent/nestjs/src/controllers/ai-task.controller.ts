import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Optional,
  Param,
  Post,
  Req,
  Res,
  Type,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import {
  AI_TASK_STORAGE_PROVIDER_TOKEN,
  BusinessException,
  ErrorCode,
  type AiStorageRequestContext,
  type AiTaskStorageProvider,
} from '@supertoolmarket/ai-agent-core';
import { AiExceptionFilter } from '../filters/ai-exception.filter';
import { DynamicAiAgentGuard } from '../guards/dynamic-ai-agent.guard';
import { HumanPresenceGuard } from '../security/human-presence.guard';
import { ActionTicketService } from '../security/action-ticket.service';
import {
  AI_AGENT_CONTEXT_RESOLVER,
  type AiAgentChatContext,
} from './ai-agent-gateway.controller';
import { TaskCancellationService } from '../task/task-cancellation.service';
import { TaskRegistryService } from '../services/task-registry.service';

export function normalizeTasksEndpoint(endpoint?: string): string {
  if (!endpoint) return 'ai-agent/tasks';
  const clean = endpoint.trim().replace(/^\/+|\/+$/g, '');
  if (!clean) return 'ai-agent/tasks';
  if (clean.endsWith('/chat')) {
    return `${clean.slice(0, -'/chat'.length)}/tasks`;
  }
  if (clean === 'chat') {
    return 'tasks';
  }
  return clean;
}

export class AiTaskControllerBase {
  constructor(
    @Inject(TaskCancellationService)
    protected readonly cancellationService: TaskCancellationService,
    @Optional()
    @Inject(AI_TASK_STORAGE_PROVIDER_TOKEN)
    protected readonly taskStorage?: AiTaskStorageProvider,
    @Optional()
    @Inject(TaskRegistryService)
    protected readonly taskRegistry?: TaskRegistryService,
    @Optional()
    @Inject(AI_AGENT_CONTEXT_RESOLVER)
    protected readonly contextResolver?: (req: any) => AiAgentChatContext | Promise<AiAgentChatContext>,
    @Optional()
    @Inject(ActionTicketService)
    protected readonly actionTicketService?: ActionTicketService,
  ) {}

  protected async resolveStorageContext(req: Request): Promise<AiStorageRequestContext> {
    let chatCtx: AiAgentChatContext;
    if (this.contextResolver) {
      chatCtx = await this.contextResolver(req);
    } else {
      chatCtx = {
        user: (req as any)?.user,
        tenantId: (req as any)?.user?.tenantId || (req as any)?.tenantId,
        req,
      };
    }

    if (!chatCtx?.user) {
      throw new BusinessException(ErrorCode.UNAUTHORIZED, 'Authentication required');
    }

    const user = chatCtx.user;
    return {
      tenantId: chatCtx.tenantId || user?.tenantId || 'default',
      memberId: user?.membershipId || user?.id || user?.userId || 'anonymous',
      accountId: user?.accountId,
      isPlatformOperator: Boolean(user?.isPlatformOperator),
    };
  }

  async handleGetTask(taskId: string, req: Request) {
    const storageCtx = await this.resolveStorageContext(req);
    if (!taskId) {
      throw new BusinessException(ErrorCode.AI_PROTOCOL_VIOLATION, 'Missing taskId');
    }

    const task = this.taskStorage ? await this.taskStorage.getTaskRun(storageCtx, taskId) : null;
    if (!task) {
      if (this.taskRegistry) {
        this.taskRegistry.verifyOwnership(taskId, storageCtx.tenantId, storageCtx.memberId, true);
        const info = this.taskRegistry.getTask(taskId);
        if (info?.record || info?.tombstone) {
          return {
            code: ErrorCode.SUCCESS,
            data: {
              id: taskId,
              tenantId: storageCtx.tenantId,
              userId: storageCtx.memberId,
              status: info.record?.status || info.tombstone?.status,
              streamEpoch: info.record?.data?.streamEpoch ?? 1,
            },
            message: 'Success',
          };
        }
      }
      throw new BusinessException(ErrorCode.AI_TASK_NOT_FOUND, `Task ${taskId} not found`);
    }

    if (task.tenantId !== storageCtx.tenantId || task.userId !== storageCtx.memberId) {
      throw new BusinessException(
        ErrorCode.AI_PERMISSION_DENIED,
        'Cannot access task owned by another user',
      );
    }

    return {
      code: ErrorCode.SUCCESS,
      data: task,
      message: 'Success',
    };
  }

  async handleCancelTask(taskId: string, body: any, req: Request) {
    const storageCtx = await this.resolveStorageContext(req);
    if (!taskId) {
      throw new BusinessException(ErrorCode.AI_PROTOCOL_VIOLATION, 'Missing taskId for cancellation');
    }
    return this.cancellationService.cancelTask(storageCtx, taskId, body?.reason);
  }

  async handleRefreshHitlTicket(taskId: string, body: any, req: Request) {
    const delegate = this.actionTicketService?.getHitlDelegate();
    if (!delegate) {
      throw new BusinessException(
        ErrorCode.INTERNAL_ERROR,
        'HITL gateway delegate is not initialized',
      );
    }
    return delegate.handleRefreshHitlTicket(taskId, body, req);
  }

  async handleHitlDecision(taskId: string, body: any, req: Request) {
    const delegate = this.actionTicketService?.getHitlDelegate();
    if (!delegate) {
      throw new BusinessException(
        ErrorCode.INTERNAL_ERROR,
        'HITL gateway delegate is not initialized',
      );
    }
    return delegate.handleHitlDecision(taskId, body, req);
  }
}

const taskControllerCache = new Map<string, Type<any>>();

export function createAiTaskController(tasksEndpoint: string = 'ai-agent/tasks'): Type<any> {
  const cleanPath = normalizeTasksEndpoint(tasksEndpoint);
  const existing = taskControllerCache.get(cleanPath);
  if (existing) {
    return existing;
  }

  @Controller(cleanPath)
  @UseFilters(AiExceptionFilter)
  @UseGuards(DynamicAiAgentGuard)
  class DynamicAiTaskController extends AiTaskControllerBase {
    @Get(':id')
    async getTask(@Param('id') id: string, @Res() res: Response, @Req() req: Request) {
      const payload = await this.handleGetTask(id, req);
      res.status(HttpStatus.OK).json(payload);
    }

    @Post(':id/cancel')
    @HttpCode(HttpStatus.OK)
    async cancelTask(
      @Param('id') id: string,
      @Body() body: any,
      @Res() res: Response,
      @Req() req: Request,
    ) {
      const payload = await this.handleCancelTask(id, body, req);
      res.status(HttpStatus.OK).json(payload);
    }

    @Post(':id/hitl-ticket')
    @HttpCode(HttpStatus.OK)
    async refreshHitlTicket(
      @Param('id') id: string,
      @Body() body: any,
      @Res() res: Response,
      @Req() req: Request,
    ) {
      const payload = await this.handleRefreshHitlTicket(id, body, req);
      res.status(HttpStatus.OK).json(payload);
    }

    @Post(':id/hitl-decision')
    @UseGuards(HumanPresenceGuard)
    @HttpCode(HttpStatus.OK)
    async hitlDecision(
      @Param('id') id: string,
      @Body() body: any,
      @Res() res: Response,
      @Req() req: Request,
    ) {
      const payload = await this.handleHitlDecision(id, body, req);
      res.status(HttpStatus.OK).json(payload);
    }
  }

  Object.defineProperty(DynamicAiTaskController, 'name', {
    value: `AiTaskController_${cleanPath.replace(/[^a-zA-Z0-9]/g, '_')}`,
  });

  taskControllerCache.set(cleanPath, DynamicAiTaskController);
  return DynamicAiTaskController;
}
