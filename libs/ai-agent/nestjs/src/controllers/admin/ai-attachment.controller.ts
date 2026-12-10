import {
  Controller,
  Inject,
  Post,
  UploadedFile,
  UseFilters,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { BusinessException, ErrorCode, type AiSecurityContext } from '@supertoolmarket/ai-agent-core';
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
  MAX_ATTACHMENT_SIZE_BYTES,
  type AttachmentParseResult,
} from '@supertoolmarket/ai-agent-core';
import { AttachmentParserService } from '../../services/attachment-parser.service';

interface UploadedFileLike {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

@Controller('ai-agent/attachments')
@UseGuards(DynamicAiAgentGuard, AiAdminPermissionGuard)
@UseFilters(AiExceptionFilter)
export class AiAttachmentController {
  constructor(
    @Inject(AttachmentParserService)
    private readonly attachmentParser: AttachmentParserService,
  ) {}

  @Post('parse')
  @AiRequirePermissions('ai:assistant:use')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: MAX_ATTACHMENT_SIZE_BYTES + 1024 * 1024 },
    }),
  )
  async parseAttachment(
    @UploadedFile() file: UploadedFileLike | undefined,
  ): Promise<AttachmentParseResult> {
    if (!file || !file.buffer) {
      throwMappedAdminError('BAD_REQUEST', '请上传要解析的附件文件（multipart 字段名: file）');
    }

    // 修复 multipart 表单中中文文件名可能被 latin1 解码导致的乱码
    let filename = file.originalname || 'attachment';
    const decoded = Buffer.from(filename, 'latin1').toString('utf8');
    if (/[\u4e00-\u9fff]/.test(decoded) && !/[\u4e00-\u9fff]/.test(filename)) {
      filename = decoded;
    }

    try {
      return this.attachmentParser.parseBuffer({
        buffer: file.buffer,
        filename,
        mimeType: file.mimetype,
      });
    } catch (err: any) {
      if (err instanceof AiBusinessException || typeof err?.code === 'number') {
        throwMappedAdminError('BAD_REQUEST', err?.message || '附件校验或解析失败');
      }
      throw err;
    }
  }
}
