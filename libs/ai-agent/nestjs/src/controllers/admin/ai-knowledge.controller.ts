import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  Post,
  Query,
  UploadedFile,
  UseFilters,
  UseGuards,
  UseInterceptors,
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
import { FileInterceptor } from '@nestjs/platform-express';
import {
  BusinessException as AiBusinessException,
  ErrorCode,
  MAX_ATTACHMENT_SIZE_BYTES,
  type AiStorageRequestContext,
  type HybridSearchQuery,
} from '@supertoolmarket/ai-agent-core';
import { HybridSearchService } from '../../knowledge/hybrid-search.service';

interface UploadedFileLike {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

@Controller('ai-agent/knowledge')
@UseGuards(DynamicAiAgentGuard, AiAdminPermissionGuard)
@UseFilters(AiExceptionFilter)
export class AiKnowledgeController {
  constructor(
    @Inject(HybridSearchService)
    private readonly hybridSearchService: HybridSearchService,
  ) {}

  private buildContext(sec: AiSecurityContext): AiStorageRequestContext {
    return toAiStorageContext(sec);
  }

  private async runMapped<T>(fn: () => Promise<T>): Promise<T> {
    return fn();
  }

  @Get('documents')
  @AiRequirePermissions(['ai:knowledge:view', 'ai:knowledge:manage'])
  async listDocuments(
    @AiCurrentContext() user: AiSecurityContext,
    @Query('categoryId') categoryId?: string,
    @Query('keyword') keyword?: string,
  ) {
    return this.runMapped(() =>
      this.hybridSearchService.listDocuments(this.buildContext(user), {
        categoryId: categoryId || undefined,
        keyword: keyword || undefined,
      }),
    );
  }

  @Post('documents')
  @AiRequirePermissions('ai:knowledge:manage')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: MAX_ATTACHMENT_SIZE_BYTES + 1024 * 1024 },
    }),
  )
  async ingestDocument(
    @AiCurrentContext() user: AiSecurityContext,
    @UploadedFile() file: UploadedFileLike | undefined,
    @Body()
    body: {
      documentId?: string;
      categoryId?: string;
      title?: string;
      fileName?: string;
      text?: string;
    },
  ) {
    let filename = file?.originalname || body?.fileName || '';
    if (file?.originalname) {
      const decoded = Buffer.from(file.originalname, 'latin1').toString('utf8');
      if (/[\u4e00-\u9fff]/.test(decoded) && !/[\u4e00-\u9fff]/.test(file.originalname)) {
        filename = decoded;
      }
    }

    const title = body?.title?.trim() || filename.replace(/\.[^.]+$/, '') || '未命名制度文档';

    return this.runMapped(() =>
      this.hybridSearchService.ingestDocument(this.buildContext(user), {
        documentId: body?.documentId,
        categoryId: body?.categoryId,
        title,
        fileName: filename || `${title}.txt`,
        mimeType: file?.mimetype || 'text/plain',
        text: body?.text,
        buffer: file?.buffer,
      }),
    );
  }

  @Delete('documents/:id')
  @AiRequirePermissions('ai:knowledge:manage')
  async deleteDocument(
    @AiCurrentContext() user: AiSecurityContext,
    @Param('id') id: string,
  ) {
    return this.runMapped(() =>
      this.hybridSearchService.deleteDocument(this.buildContext(user), id),
    );
  }

  @Post('search')
  @AiRequirePermissions(['ai:knowledge:view', 'ai:knowledge:manage'])
  async searchKnowledge(
    @AiCurrentContext() user: AiSecurityContext,
    @Body() body: HybridSearchQuery,
  ) {
    return this.runMapped(() =>
      this.hybridSearchService.search(this.buildContext(user), body || { query: '' }),
    );
  }
}
