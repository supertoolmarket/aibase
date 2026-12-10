import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Optional,
  Param,
  Patch,
  Post,
  Query,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import type { AiSecurityContext } from '@supertoolmarket/ai-agent-core';
import { AiExceptionFilter } from '../../filters/ai-exception.filter';
import { DynamicAiAgentGuard } from '../../guards/dynamic-ai-agent.guard';
import {
  AiAdminPermissionGuard,
  AiBypassTransform,
  AiCurrentContext,
  AiRequirePermissions,
} from '../../security/admin-auth';
import { throwMappedAdminError, toAiStorageContext } from './admin-controller.utils';
import { createHash } from 'node:crypto';
import {
  AI_SESSION_SHARE_PROVIDER_TOKEN,
  BusinessException as AiBusinessException,
  ErrorCode,
  STORAGE_PROVIDER_TOKEN,
  type AiSessionShareProvider,
  type AiStorageProvider,
  type AiStorageRequestContext,
  type CreateSessionDto,
  type CreateSessionShareDto,
  type ForkSessionDto,
  type UpdateSessionDto,
} from '@supertoolmarket/ai-agent-core';
import { AiAuditService } from '../../audit/ai-audit.service';
import { PiiMaskerService } from '../../security/pii-masker';
import { SessionForkService } from '../../session/session-fork.service';
import { TaskRegistryService } from '../../services/task-registry.service';

export function extractAutoTitle(prompt?: string): string {
  if (!prompt || typeof prompt !== 'string') return '新对话';
  let cleaned = prompt
    .replace(/<[^>]+>/g, '')
    .replace(/^[\s\r\n\t]+|[\s\r\n\t]+$/g, '')
    .replace(
      /^(请帮我|请协助我|请协助|帮我|请问一下|请问|我想了解|我想查询|请查询|请说明|查询|如何|怎样|能不能|可以帮我|帮我查一下|查一下)+/g,
      '',
    )
    .replace(/[？?！!，,。.\n\r]+$/g, '')
    .trim();

  if (!cleaned) return '新对话';
  if (cleaned.length > 20) {
    cleaned = `${cleaned.slice(0, 18)}...`;
  }
  return cleaned;
}

@UseGuards(DynamicAiAgentGuard, AiAdminPermissionGuard)
@UseFilters(AiExceptionFilter)
@Controller('ai-agent/sessions')
export class AiSessionController {
  constructor(
    @Inject(STORAGE_PROVIDER_TOKEN)
    private readonly storage: AiStorageProvider,
    @Inject(TaskRegistryService)
    private readonly taskRegistry: TaskRegistryService,
    @Optional()
    @Inject(SessionForkService)
    private readonly forkService?: SessionForkService,
    @Optional()
    @Inject(AI_SESSION_SHARE_PROVIDER_TOKEN)
    private readonly shareProvider?: AiSessionShareProvider,
    @Optional()
    @Inject(PiiMaskerService)
    private readonly piiMasker?: PiiMaskerService,
    @Optional()
    @Inject(AiAuditService)
    private readonly auditService?: AiAuditService,
  ) {}

  private async runMapped<T>(fn: () => Promise<T>): Promise<T> {
    return fn();
  }

  private buildContext(sec: AiSecurityContext): AiStorageRequestContext {
    return toAiStorageContext(sec);
  }

  @Get()
  async listSessions(
    @AiCurrentContext() user: AiSecurityContext,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('status') status?: string,
    @Query('archived') archived?: string,
    @Query('keyword') keyword?: string,
  ) {
    const ctx = this.buildContext(user);
    return this.storage.listSessions(ctx, {
      page: page ? parseInt(page, 10) : 1,
      pageSize: pageSize ? parseInt(pageSize, 10) : 20,
      status,
      isArchived: archived !== undefined ? archived === 'true' : undefined,
      keyword: keyword ? keyword.trim() : undefined,
    });
  }

  @Delete()
  async clearSessions(@AiCurrentContext() user: AiSecurityContext) {
    const ctx = this.buildContext(user);
    const res = await (this.storage as any).clearSessions?.(ctx);
    return { success: true, count: res?.count ?? 0 };
  }

  @Post()
  async createSession(
    @AiCurrentContext() user: AiSecurityContext,
    @Body() body: CreateSessionDto,
  ) {
    const ctx = this.buildContext(user);
    return this.storage.createSession(ctx, body || {});
  }

  @Get('shares/:token')
  async getSharedSnapshot(
    @AiCurrentContext() user: AiSecurityContext,
    @Param('token') token: string,
  ) {
    const ctx = this.buildContext(user);
    if (!this.shareProvider) {
      throwMappedAdminError('NOT_FOUND', '会话分享功能未启用');
    }
    return this.runMapped(async () => {
      const share = await this.shareProvider!.getShareByToken(ctx, token);
      if (!share) {
        throwMappedAdminError('NOT_FOUND', '分享链接不存在、已过期或已被撤销');
      }
      void this.auditService
        ?.recordBestEffort(ctx, {
          tenantId: ctx.tenantId,
          traceId: `share_view_${share.id}`,
          sessionId: share.sessionId,
          actorMemberId: ctx.memberId,
          actorAccountId: ctx.accountId,
          eventType: 'task_lifecycle' as any,
          outcome: 'SUCCESS',
          outputSnapshot: { action: 'session_share_viewed', shareId: share.id, viewCount: share.viewCount },
        })
        .catch(() => {});
      return share;
    });
  }

  @Delete('shares/:shareId')
  async revokeSharedSnapshot(
    @AiCurrentContext() user: AiSecurityContext,
    @Param('shareId') shareId: string,
  ) {
    const ctx = this.buildContext(user);
    if (!this.shareProvider) {
      throwMappedAdminError('NOT_FOUND', '会话分享功能未启用');
    }
    return this.runMapped(async () => {
      const ok = await this.shareProvider!.revokeShare(ctx, shareId);
      if (!ok) {
        throwMappedAdminError('NOT_FOUND', `分享记录 ${shareId} 不存在`);
      }
      return { success: true };
    });
  }

  @Get(':id')
  async getSession(
    @AiCurrentContext() user: AiSecurityContext,
    @Param('id') id: string,
  ) {
    const ctx = this.buildContext(user);
    const session = await this.storage.getSession(ctx, id);
    if (!session) {
      throwMappedAdminError('NOT_FOUND', `会话 ${id} 不存在`);
    }
    return session;
  }

  @Patch(':id')
  async updateSession(
    @AiCurrentContext() user: AiSecurityContext,
    @Param('id') id: string,
    @Body() body: UpdateSessionDto,
  ) {
    if (body?.title !== undefined) {
      if (
        typeof body.title !== 'string' ||
        body.title.trim().length === 0 ||
        body.title.length > 200
      ) {
        throwMappedAdminError('BAD_REQUEST', '会话标题不能为空且不能超过 200 个字符');
      }
    }

    const ctx = this.buildContext(user);
    await this.storage.updateSession(ctx, id, body || {});
    return { success: true };
  }

  @Post(':id/auto-title')
  async autoTitle(
    @AiCurrentContext() user: AiSecurityContext,
    @Param('id') id: string,
    @Body() body?: { prompt?: string },
  ) {
    const ctx = this.buildContext(user);
    const session = await this.storage.getSession(ctx, id);
    if (!session) {
      throwMappedAdminError('NOT_FOUND', `会话 ${id} 不存在`);
    }

    let rawPrompt = body?.prompt;
    if (!rawPrompt) {
      const msgResult = await this.storage.listMessages(ctx, id);
      const firstUserMsg = (msgResult.messages || []).find((m: any) => m.role === 'user');
      rawPrompt = firstUserMsg?.content || '';
    }

    const title = extractAutoTitle(rawPrompt);
    await this.storage.updateSession(ctx, id, { title });
    return { title };
  }

  @Delete(':id')
  async deleteSession(
    @AiCurrentContext() user: AiSecurityContext,
    @Param('id') id: string,
  ) {
    const ctx = this.buildContext(user);
    await this.storage.deleteSession(ctx, id);
    return { success: true };
  }

  @Get(':id/messages')
  async listMessages(
    @AiCurrentContext() user: AiSecurityContext,
    @Param('id') id: string,
  ) {
    const ctx = this.buildContext(user);
    const result = await this.storage.listMessages(ctx, id);

    let activeTask = result.activeTask;
    if (!activeTask && this.taskRegistry) {
      activeTask =
        this.taskRegistry.getActiveTaskBySession(id, ctx.tenantId, ctx.memberId) || undefined;
    }

    return {
      messages: result.messages,
      activeTask,
    };
  }

  @Post(':id/fork')
  async forkSession(
    @AiCurrentContext() user: AiSecurityContext,
    @Param('id') id: string,
    @Body() body: ForkSessionDto,
  ) {
    const ctx = this.buildContext(user);
    if (!this.forkService) {
      throwMappedAdminError('INTERNAL_ERROR', 'SessionForkService 未装配');
    }
    return this.runMapped(() => this.forkService!.forkSession(ctx, id, body || ({} as any)));
  }

  @Get(':id/branches')
  async listBranches(
    @AiCurrentContext() user: AiSecurityContext,
    @Param('id') id: string,
  ) {
    const ctx = this.buildContext(user);
    if (!this.forkService) {
      return { items: [] };
    }
    const items = await this.runMapped(() => this.forkService!.listBranches(ctx, id));
    return { items };
  }

  @Get(':id/shares')
  async listSessionShares(
    @AiCurrentContext() user: AiSecurityContext,
    @Param('id') id: string,
  ) {
    const ctx = this.buildContext(user);
    if (!this.shareProvider) return { items: [] };
    const items = await this.runMapped(() => this.shareProvider!.listSharesBySession(ctx, id));
    return { items };
  }

  @Post(':id/shares')
  async createSessionShare(
    @AiCurrentContext() user: AiSecurityContext,
    @Param('id') id: string,
    @Body() body?: CreateSessionShareDto,
  ) {
    const ctx = this.buildContext(user);
    if (!this.shareProvider) {
      throwMappedAdminError('INTERNAL_ERROR', 'AiSessionShareProvider 未装配');
    }
    return this.runMapped(async () => {
      const session = await this.storage.getSession(ctx, id);
      if (!session) {
        throwMappedAdminError('NOT_FOUND', `会话 ${id} 不存在`);
      }
      const { messages } = await this.storage.listMessages(ctx, id);
      const mask = (text: string) =>
        this.piiMasker ? this.piiMasker.maskText(text).masked : text;

      const maskDeep = (val: unknown): unknown => {
        if (typeof val === 'string') return mask(val);
        if (Array.isArray(val)) return val.map((item) => maskDeep(item));
        if (val && typeof val === 'object') {
          const next: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
            next[k] = maskDeep(v);
          }
          return next;
        }
        return val;
      };

      const sanitizedMessages = (messages || []).map((m) => ({
        id: m.id,
        role: m.role,
        content: mask(m.content || ''),
        parts: Array.isArray(m.parts) ? (maskDeep(m.parts) as any[]) : undefined,
        createdAt: m.createdAt,
      }));

      const nowIso = new Date().toISOString();
      const watermarkText = `${ctx.tenantId} · ${ctx.memberId} · ${nowIso.slice(0, 19).replace('T', ' ')}`;
      const signatureHash = createHash('sha256')
        .update(JSON.stringify({ sessionId: id, watermarkText, sanitizedMessages }))
        .digest('hex');

      const expiresAt =
        body?.expiresInDays && Number.isFinite(body.expiresInDays) && body.expiresInDays > 0
          ? new Date(Date.now() + body.expiresInDays * 24 * 60 * 60 * 1000).toISOString()
          : null;

      const created = await this.shareProvider!.createShare(ctx, {
        sessionId: id,
        title: (body?.title || session.title || 'AI 会话只读快照').trim(),
        watermarkText,
        signatureHash,
        sanitizedMessages,
        expiresAt,
      });

      void this.auditService
        ?.recordBestEffort(ctx, {
          tenantId: ctx.tenantId,
          traceId: `share_create_${created.id}`,
          sessionId: id,
          actorMemberId: ctx.memberId,
          actorAccountId: ctx.accountId,
          eventType: 'task_lifecycle' as any,
          outcome: 'SUCCESS',
          outputSnapshot: { action: 'session_share_created', shareId: created.id, expiresAt, signatureHash },
        })
        .catch(() => {});

      return created;
    });
  }
}
