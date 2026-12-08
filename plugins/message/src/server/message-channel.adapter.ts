import { Injectable } from '@nestjs/common';
import {
  type MessageChannelSPI,
  type MessagePayload,
  type MessageSendResult,
} from '@supertoolmarket/admin-common';
import { MessagePublisherService } from './message-publisher.service.js';

@Injectable()
export class MessageChannelAdapter implements MessageChannelSPI {
  constructor(private readonly publisher: MessagePublisherService) {}

  async sendMessage(payload: MessagePayload): Promise<MessageSendResult> {
    const memberIds = (payload.recipients || [])
      .map((r) => r.userId)
      .filter((id): id is string => typeof id === 'string' && Boolean(id));

    const rawLink = (payload.meta?.link as string) || (payload as any).link;
    const link = typeof rawLink === 'string' && rawLink.trim() ? rawLink.trim() : undefined;

    const rawCat = payload.meta?.category;
    const category: 'announcement' | 'notification' | 'todo' =
      rawCat === 'announcement' || rawCat === 'notification' || rawCat === 'todo'
        ? rawCat
        : payload.meta?.type === 'bpmn.task'
          ? 'todo'
          : 'notification';

    const res = await this.publisher.publish(
      payload.tenantId,
      { memberId: 'system' },
      {
        title: payload.subject || '消息通知',
        content: payload.content || '',
        category,
        type: (payload.meta?.type as string) || 'notification',
        priority: (payload.meta?.priority as any) || 'normal',
        link,
        targetType: 'members',
        targetIds: memberIds,
      },
    );

    return {
      messageId: res.messageId,
      status: 'SENT',
      deliveredCount: res.recipientCount,
    };
  }
}
