import { NOOP_SPI_BRAND } from './org-context.spi.js';

export const MESSAGE_CHANNEL_SPI = Symbol.for('@supertoolmarket/admin:MESSAGE_CHANNEL_SPI');

export interface MessageRecipient {
  userId?: string;
  account?: string;
  email?: string;
  phone?: string;
  channelSpecificId?: string;
}

export interface MessagePayload {
  templateCode?: string;
  subject?: string;
  content?: string;
  variables?: Record<string, any>;
  recipients: MessageRecipient[];
  tenantId: string;
  channel?: 'in_app' | 'email' | 'feishu' | 'wecom' | 'sms' | string;
  meta?: Record<string, any>;
}

export interface MessageSendResult {
  messageId: string;
  status: 'SENT' | 'QUEUED' | 'FAILED';
  errorMessage?: string;
  deliveredCount?: number;
}

export interface MessageChannelSPI {
  sendMessage(payload: MessagePayload): Promise<MessageSendResult>;
}

export class NoopMessageChannel implements MessageChannelSPI {
  readonly [NOOP_SPI_BRAND] = true;
  async sendMessage(payload: MessagePayload): Promise<MessageSendResult> {
    return {
      messageId: `noop-${Date.now()}`,
      status: 'FAILED',
      errorMessage: '系统未装配可用消息渠道插件 (@supertoolmarket/admin-plugin-message)，通知未发送',
      deliveredCount: 0,
    };
  }
}
