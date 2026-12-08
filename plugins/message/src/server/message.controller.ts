import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  RequirePermissions,
  CurrentUser,
  JwtAuthGuard,
  PermissionGuard,
} from '@supertoolmarket/admin-core';
import type { RequestContext } from '@supertoolmarket/admin-core';
import { MessageService } from './message.service.js';
import { MessagePublisherService } from './message-publisher.service.js';
import { QueryMyMessagesDto, QueryArchivesDto, SendMessageDto } from './dto/message.dto.js';

@UseGuards(JwtAuthGuard, PermissionGuard)
@Controller('message')
export class MessageController {
  constructor(
    private readonly messageService: MessageService,
    private readonly publisherService: MessagePublisherService,
  ) {}

  @Get('unread-count')
  async getUnreadCount(@CurrentUser() u: RequestContext) {
    const count = await this.messageService.getMyUnreadCount(u.tenantId!, u.accountId);
    return { count };
  }

  @Get('my')
  async listMyMessages(@CurrentUser() u: RequestContext, @Query() query: QueryMyMessagesDto) {
    return this.messageService.listMyMessages(u.tenantId!, u.accountId, query);
  }

  @Post('my/:id/read')
  async markAsRead(@CurrentUser() u: RequestContext, @Param('id') messageId: string) {
    const success = await this.messageService.markAsRead(u.tenantId!, u.accountId, messageId);
    return { success };
  }

  @Post('my/read-all')
  async markAllAsRead(@CurrentUser() u: RequestContext, @Body('category') category?: string) {
    const updatedCount = await this.messageService.markAllAsRead(u.tenantId!, u.accountId, category);
    return { updatedCount };
  }

  @Get('my/archives')
  async listMyArchives(@CurrentUser() u: RequestContext, @Query() query: QueryArchivesDto) {
    return this.messageService.listArchives(u.tenantId!, u.accountId, query);
  }

  @RequirePermissions('message:message:send')
  @Post('publish')
  async publishMessage(@CurrentUser() u: RequestContext, @Body() dto: SendMessageDto) {
    const sender = {
      memberId: u.membershipId,
      accountId: u.accountId,
    };
    return this.publisherService.publish(u.tenantId!, sender, dto);
  }
}
