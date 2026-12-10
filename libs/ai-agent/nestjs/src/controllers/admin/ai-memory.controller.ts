import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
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
import {
  BusinessException as AiBusinessException,
  ErrorCode,
  type AiMemoryCategory,
  type AiMemoryStatus,
  type AiStorageRequestContext,
  type UpdateAiMemorySettingsInput,
  type UpdateAiUserMemoryInput,
} from '@supertoolmarket/ai-agent-core';
import { UserMemoryService } from '../../memory/user-memory.service';

@Controller('ai-agent/memories')
@UseGuards(DynamicAiAgentGuard, AiAdminPermissionGuard)
@UseFilters(AiExceptionFilter)
@AiRequirePermissions('ai:assistant:use')
export class AiMemoryController {
  constructor(
    @Inject(UserMemoryService)
    private readonly userMemoryService: UserMemoryService,
  ) {}

  private buildContext(sec: AiSecurityContext): AiStorageRequestContext {
    return toAiStorageContext(sec);
  }

  private async runMapped<T>(fn: () => Promise<T>): Promise<T> {
    return fn();
  }

  @Get()
  async listMemories(
    @AiCurrentContext() user: AiSecurityContext,
    @Query('category') category?: AiMemoryCategory,
    @Query('keyword') keyword?: string,
    @Query('status') status?: AiMemoryStatus | 'all',
  ) {
    return this.runMapped(() =>
      this.userMemoryService.getOverview(this.buildContext(user), {
        category: category || undefined,
        keyword: keyword || undefined,
        status: status || undefined,
      }),
    );
  }

  @Post()
  async createMemory(
    @AiCurrentContext() user: AiSecurityContext,
    @Body()
    body: {
      category?: AiMemoryCategory;
      factKey?: string;
      content: string;
      isPinned?: boolean;
    },
  ) {
    return this.runMapped(() =>
      this.userMemoryService.createMemory(this.buildContext(user), {
        category: body?.category,
        factKey: body?.factKey,
        content: body?.content,
        isPinned: body?.isPinned,
        source: 'manual',
      }),
    );
  }

  @Patch('settings')
  async updateSettings(
    @AiCurrentContext() user: AiSecurityContext,
    @Body() body: UpdateAiMemorySettingsInput,
  ) {
    return this.runMapped(() =>
      this.userMemoryService.updateSettings(this.buildContext(user), body || {}),
    );
  }

  @Patch(':id')
  async updateMemory(
    @AiCurrentContext() user: AiSecurityContext,
    @Param('id') id: string,
    @Body() body: UpdateAiUserMemoryInput,
  ) {
    return this.runMapped(() =>
      this.userMemoryService.updateMemory(this.buildContext(user), id, body || {}),
    );
  }

  @Post(':id/restore')
  async restoreMemory(
    @AiCurrentContext() user: AiSecurityContext,
    @Param('id') id: string,
  ) {
    return this.runMapped(() =>
      this.userMemoryService.restoreMemory(this.buildContext(user), id),
    );
  }

  @Delete(':id')
  async deleteMemory(
    @AiCurrentContext() user: AiSecurityContext,
    @Param('id') id: string,
  ) {
    return this.runMapped(() =>
      this.userMemoryService.deleteMemory(this.buildContext(user), id),
    );
  }

  @Delete()
  async clearMemories(@AiCurrentContext() user: AiSecurityContext) {
    return this.runMapped(() =>
      this.userMemoryService.clearMemories(this.buildContext(user)),
    );
  }
}
