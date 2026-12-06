import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Logger,
  Optional,
  Param,
  Post,
  Query,
  Req,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Request, Response } from 'express';
import {
  RequirePermissions,
  CurrentUser,
  JwtAuthGuard,
  PermissionGuard,
  ComplianceService,
  type RequestContext,
} from '@stm/admin-core';
import { AUDIT_SINK_SPI, type AuditSinkSPI, BusinessException } from '@stm/admin-common';
import { StorageService } from './storage.service.js';
import { HARD_CAP } from './storage.constants.js';

interface UploadedFileLike {
  buffer: Buffer;
  mimetype: string;
  originalname: string;
  size: number;
}

export interface UploadObjectDto {
  bucket: string;
  objectKey?: string;
  expiresAt?: string;
  tenantId?: string;
}

export interface ListObjectsDto {
  bucket?: string;
  search?: string;
  page?: string;
  pageSize?: string;
}

const CP1252_TO_BYTE: Record<number, number> = {
  0x20ac: 0x80, 0x201a: 0x82, 0x0192: 0x83, 0x201e: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87,
  0x02c6: 0x88, 0x2030: 0x89, 0x0160: 0x8a, 0x2039: 0x8b, 0x0152: 0x8c, 0x017d: 0x8e, 0x2018: 0x91,
  0x2019: 0x92, 0x201c: 0x93, 0x201d: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97, 0x02dc: 0x98,
  0x2122: 0x99, 0x0161: 0x9a, 0x203a: 0x9b, 0x0153: 0x9c, 0x017e: 0x9e, 0x0178: 0x9f,
};

/**
 * 修复 multer/busboy 在 latin1/cp1252 下解析 utf-8 文件名乱码的问题（例如 '00ç©ºç™½.docx' -> '00空白.docx'）。
 */
export function decodeUploadFilename(name: string): string {
  if (!name || /^[\x00-\x7F]*$/.test(name)) return name;

  const bytes: number[] = [];
  for (let i = 0; i < name.length; i++) {
    const code = name.charCodeAt(i);
    if (code in CP1252_TO_BYTE) {
      bytes.push(CP1252_TO_BYTE[code]!);
    } else if (code <= 0xff) {
      bytes.push(code);
    } else {
      return name;
    }
  }
  const decoded = Buffer.from(bytes).toString('utf8');
  if (decoded.includes('\uFFFD')) return name;
  return decoded;
}

@Controller('storage')
@UseGuards(JwtAuthGuard, PermissionGuard)
export class StorageController {
  private readonly logger = new Logger(StorageController.name);
  private readonly downloadLimits = new Map<string, { count: number; resetAt: number }>();
  private cachedRateLimit: { value: number; expiresAt: number } | null = null;

  constructor(
    private readonly svc: StorageService,
    @Optional() @Inject(AUDIT_SINK_SPI) private readonly auditSink?: AuditSinkSPI,
    @Optional() private readonly compliance?: ComplianceService,
  ) {}

  private async resolveDownloadRateLimit(): Promise<number> {
    const now = Date.now();
    if (this.cachedRateLimit && now < this.cachedRateLimit.expiresAt) {
      return this.cachedRateLimit.value;
    }
    let value = 30;
    if (this.compliance) {
      try {
        value = await this.compliance.getStorageDownloadRateLimit();
      } catch {
        value = 30;
      }
    }
    this.cachedRateLimit = { value, expiresAt: now + 30_000 };
    return value;
  }

  private async checkDownloadRateLimit(key: string, windowMs = 60000): Promise<void> {
    const limit = await this.resolveDownloadRateLimit();
    if (limit <= 0) return;
    const now = Date.now();
    const entry = this.downloadLimits.get(key);
    if (!entry || now > entry.resetAt) {
      this.downloadLimits.set(key, { count: 1, resetAt: now + windowMs });
      return;
    }
    if (entry.count >= limit) {
      this.logger.warn(`[StorageController] 下载频次超限阻断: key=${key} count=${entry.count} limit=${limit}`);
      throw new BusinessException('TOO_MANY_REQUESTS', '文件下载频次超出限制，请稍后重试', 429);
    }
    entry.count += 1;
  }

  private resolveTenant(u: RequestContext, requested?: string): string {
    if (requested && (u.isSuperAdmin || !u.tenantId)) return requested;
    return u.tenantId || requested || '';
  }

  // ---- 上传（登录即可；平台运营可指定目标租户，普通租户锁定本租户）----
  @Post('objects')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: HARD_CAP } }))
  async upload(
    @CurrentUser() u: RequestContext,
    @UploadedFile() file: UploadedFileLike | undefined,
    @Body() dto: UploadObjectDto,
  ) {
    if (!file) {
      throw new BusinessException('BAD_REQUEST', '缺少上传文件（字段名 file）', 400);
    }
    const tenantId = this.resolveTenant(u, dto.tenantId);
    return this.svc.put(tenantId, {
      bucket: dto.bucket,
      buffer: file.buffer,
      contentType: file.mimetype,
      filename: decodeUploadFilename(file.originalname),
      objectKey: dto.objectKey,
      expiresAt: dto.expiresAt ?? null,
      actor: u.membershipId,
    });
  }

  // ---- 下载（登录即可，直接输出二进制流）----
  @Get('objects/:id/download')
  async download(
    @CurrentUser() u: RequestContext,
    @Param('id') id: string,
    @Query('tenantId') tenantId?: string,
    @Res() res?: Response,
  ) {
    const tnt = this.resolveTenant(u, tenantId);
    if (!tnt) {
      throw new BusinessException('BAD_REQUEST', '缺少 tenantId', 400);
    }

    const rateLimitKey = `${tnt}:${u?.accountId || 'anonymous'}`;
    try {
      await this.checkDownloadRateLimit(rateLimitKey);
    } catch (limitErr: any) {
      await this.recordDownloadAudit({
        tenantId: tnt,
        objectId: id,
        actorId: u?.accountId,
        result: 'rejected',
        errorMessage: limitErr.message,
      });
      throw limitErr;
    }

    try {
      const { buffer, contentType, filename } = await this.svc.fetch(tnt, id);
      const disposition = contentType.startsWith('image/') ? 'inline' : 'attachment';
      const encoded = encodeURIComponent(filename);

      await this.recordDownloadAudit({
        tenantId: tnt,
        objectId: id,
        actorId: u?.accountId,
        result: 'success',
        filename,
      });

      res!.setHeader('Content-Type', contentType);
      res!.setHeader('Content-Disposition', `${disposition}; filename="${encoded}"; filename*=UTF-8''${encoded}`);
      res!.send(buffer);
    } catch (err: any) {
      await this.recordDownloadAudit({
        tenantId: tnt,
        objectId: id,
        actorId: u?.accountId,
        result: 'failed',
        errorMessage: err.message,
      });
      throw err;
    }
  }

  private async recordDownloadAudit(event: {
    tenantId: string;
    objectId: string;
    actorId?: string;
    result: 'success' | 'failed' | 'rejected';
    filename?: string;
    errorMessage?: string;
  }): Promise<void> {
    try {
      this.logger.log(
        `[StorageAudit] ${event.result.toUpperCase()} - tenantId=${event.tenantId} objectId=${event.objectId} actor=${event.actorId || 'anonymous'}${
          event.filename ? ' filename=' + event.filename : ''
        }${event.errorMessage ? ' error=' + event.errorMessage : ''}`,
      );

      if (this.auditSink) {
        await this.auditSink.logOperation({
          action: 'storage:object:download',
          targetType: 'storage_object',
          targetId: event.objectId,
          status: event.result === 'success' ? 'SUCCESS' : 'FAILURE',
          errorMessage: event.errorMessage,
          details: {
            result: event.result,
            filename: event.filename,
          },
          ctx: {
            tenantId: event.tenantId,
            actorId: event.actorId,
          },
        }).catch((err: any) => {
          this.logger.warn(`[StorageAudit] 异步提交审计存证异常: ${err?.message}`);
        });
      }
    } catch {
      // 审计日志异常绝对不影响正常文件传输
    }
  }

  // ---- 预签名（S3 驱动生效，PG 返回 null）----
  @Get('objects/:id/presign')
  async presign(
    @CurrentUser() u: RequestContext,
    @Param('id') id: string,
    @Query('op') op?: string,
  ) {
    return this.svc.presignedUrl(u.tenantId!, id, op === 'put' ? 'put' : 'get');
  }

  // ---- 列表（管理页，仅当前租户）----
  @RequirePermissions('storage:object:view')
  @Get('objects')
  async list(@CurrentUser() u: RequestContext, @Query() q: ListObjectsDto) {
    return this.svc.list(u.tenantId!, {
      bucket: q.bucket,
      search: q.search,
      page: q.page ? parseInt(q.page, 10) : 1,
      pageSize: q.pageSize ? parseInt(q.pageSize, 10) : 20,
    });
  }

  // ---- 用量概览（仅当前租户）----
  @RequirePermissions('storage:object:view')
  @Get('stats')
  async stats(@CurrentUser() u: RequestContext) {
    return this.svc.stats(u.tenantId!);
  }

  // ---- 删除（仅当前租户）----
  @RequirePermissions('storage:object:manage')
  @Delete('objects/:id')
  async remove(@CurrentUser() u: RequestContext, @Param('id') id: string) {
    await this.svc.remove(u.tenantId!, id);
    return { success: true };
  }

  // ---- 清理过期（仅当前租户）----
  @RequirePermissions('storage:object:manage')
  @Post('cleanup')
  async cleanup(@CurrentUser() u: RequestContext) {
    return this.svc.cleanupExpired(u.tenantId!);
  }
}
