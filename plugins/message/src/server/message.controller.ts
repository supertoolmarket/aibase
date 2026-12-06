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
} from '@stm/admin-core';
import type { RequestContext } from '@stm/admin-core';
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

  // 1. 获取当前用户个人未读消息数（所有已认证自然人成员均可读取自己的未读计数）
  @Get('unread-count')
  async getUnreadCount(@CurrentUser() u: RequestContext) {
    const count = await this.messageService.getMyUnreadCount(u.tenantId!, u.accountId);
    return { count };
  }

  // 2. 分页查询当前用户收到的活跃消息（个人专属收件箱）
  @Get('my')
  async listMyMessages(@CurrentUser() u: RequestContext, @Query() query: QueryMyMessagesDto) {
    return this.messageService.listMyMessages(u.tenantId!, u.accountId, query);
  }

  // 3. 标记单条消息为已读（本人标记自己的收件记录）
  @Post('my/:id/read')
  async markAsRead(@CurrentUser() u: RequestContext, @Param('id') messageId: string) {
    const success = await this.messageService.markAsRead(u.tenantId!, u.accountId, messageId);
    return { success };
  }

  // 4. 全部标为已读（支持按 category 过滤）
  @Post('my/read-all')
  async markAllAsRead(@CurrentUser() u: RequestContext, @Body('category') category?: string) {
    const updatedCount = await this.messageService.markAllAsRead(u.tenantId!, u.accountId, category);
    return { updatedCount };
  }

  // 5. 分页查询当前用户已归档的历史消息
  @Get('my/archives')
  async listMyArchives(@CurrentUser() u: RequestContext, @Query() query: QueryArchivesDto) {
    return this.messageService.listArchives(u.tenantId!, u.accountId, query);
  }

  // 6. 发送系统通知/公告/待办消息（支持单人、全员、按部门/角色广播）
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
