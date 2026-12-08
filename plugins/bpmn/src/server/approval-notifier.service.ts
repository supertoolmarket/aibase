import { Injectable, Logger, Optional, Inject } from '@nestjs/common';
import type { ApprovalTerminalInfo, ApprovalTodoChangedInfo, ApprovalCcChangedInfo } from '@supertoolmarket/bpmn-engine';
import {
  MESSAGE_CHANNEL_SPI,
  NoopMessageChannel,
  type MessageChannelSPI,
} from '@supertoolmarket/admin-common';
import { KernelSpiRegistry, getCurrentSecurityContext } from '@supertoolmarket/admin-core';

@Injectable()
export class ApprovalNotifierService {
  private readonly logger = new Logger(ApprovalNotifierService.name);

  constructor(
    @Optional() private readonly spiRegistry?: KernelSpiRegistry,
    @Optional() @Inject(MESSAGE_CHANNEL_SPI) private readonly directMessageChannel?: MessageChannelSPI,
  ) {}

  private getMessageChannel(): MessageChannelSPI | undefined {
    const fromRegistry = this.spiRegistry?.getMessageChannel();
    if (fromRegistry) return fromRegistry;
    if (this.directMessageChannel && !(this.directMessageChannel instanceof NoopMessageChannel)) {
      return this.directMessageChannel;
    }
    return undefined;
  }

  async onTodoChanged(info: ApprovalTodoChangedInfo): Promise<void> {
    const tenantId = info.tenantId;
    if (!tenantId) return;

    const channel = this.getMessageChannel();
    if (!channel) {
      this.logger.warn(`Message 插件未安装，跳过审批待办站内信派发 (tenant: ${tenantId})`);
      return;
    }

    try {
      const title = info.title || '新审批待办提醒';
      const instId = info.processInstanceId || '';
      const taskTargets = Array.isArray(info.taskTargets) ? info.taskTargets : [];

      if (taskTargets.length > 0) {
        for (const target of taskTargets) {
          const uniqueRecipients = Array.from(new Set((target.recipients || []).filter(Boolean)));
          if (uniqueRecipients.length === 0) continue;

          const qs = new URLSearchParams();
          if (target.taskId) qs.set('taskId', target.taskId);
          if (instId) qs.set('instId', instId);
          const link = `/bpm/todo${qs.toString() ? `?${qs.toString()}` : ''}`;

          for (const memberId of uniqueRecipients) {
            await this.sendNotificationSafe(channel, tenantId, {
              receiverMemberId: memberId,
              category: 'bpmn',
              type: 'bpmn.task',
              title,
              content: target.taskName
                ? `您有一条新的审批待办需要处理：${title}（${target.taskName}）`
                : `您有一条新的审批待办需要处理：${title}`,
              link,
              priority: 'high',
              taskId: target.taskId,
              processInstanceId: instId || undefined,
            });
          }
        }
        return;
      }

      const fallbackLink = instId ? `/bpm/todo?instId=${encodeURIComponent(instId)}` : '/bpm/todo';
      for (const memberId of Array.from(new Set((info.recipients || []).filter(Boolean)))) {
        await this.sendNotificationSafe(channel, tenantId, {
          receiverMemberId: memberId,
          category: 'bpmn',
          type: 'bpmn.task',
          title,
          content: `您有一条新的审批待办需要处理：${title}`,
          link: fallbackLink,
          priority: 'high',
          processInstanceId: instId || undefined,
        });
      }
    } catch (err: any) {
      this.logger.warn(`审批通知派发异常（已安全捕获降级，不阻断流程）：${err.message}`);
    }
  }

  async onCcChanged(info: ApprovalCcChangedInfo): Promise<void> {
    const tenantId = info.tenantId;
    if (!tenantId) return;

    const channel = this.getMessageChannel();
    if (!channel) {
      this.logger.warn(`Message 插件未安装，跳过审批抄送知会派发 (tenant: ${tenantId})`);
      return;
    }

    try {
      const title = info.title || '审批抄送知会';
      for (const memberId of Array.from(new Set((info.recipients || []).filter(Boolean)))) {
        await this.sendNotificationSafe(channel, tenantId, {
          receiverMemberId: memberId,
          category: 'bpmn',
          type: 'bpmn.cc',
          title,
          content: `您收到一条新的审批抄送知会：${title}`,
          link: '/bpm/cc',
          priority: 'normal',
        });
      }
    } catch (err: any) {
      this.logger.warn(`抄送通知派发异常（已安全捕获降级，不阻断流程）：${err.message}`);
    }
  }

  async sendNotificationSafe(
    channel: MessageChannelSPI,
    tenantId: string,
    payload: {
      receiverMemberId?: string;
      category?: string;
      type?: string;
      title?: string;
      content?: string;
      link?: string;
      priority?: string;
      taskId?: string;
      processInstanceId?: string;
    },
  ): Promise<void> {
    if (!tenantId) {
      this.logger.warn(`当前审批事件缺少有效租户 ID，跳过通知发送`);
      return;
    }

    try {
      await channel.sendMessage({
        tenantId,
        recipients: payload.receiverMemberId ? [{ userId: payload.receiverMemberId }] : [],
        subject: payload.title,
        content: payload.content,
        meta: {
          category: payload.category || 'bpmn',
          link: payload.link,
          type: payload.type || 'bpmn.task',
          priority: payload.priority || 'normal',
          taskId: payload.taskId,
          processInstanceId: payload.processInstanceId,
        },
      });
    } catch (err: any) {
      this.logger.warn(`审批通知持久化失败（已安全捕获降级）: ${err.message}`);
    }
  }

  async handleTerminal(info: ApprovalTerminalInfo): Promise<void> {
    if (info?.defCode === 'approval_sudo') {
      const handler = this.spiRegistry?.getSudoApprovalTerminalHandler();
      if (handler) {
        await handler({
          procInstId: info.procInstId,
          defCode: info.defCode,
          title: info.title,
          businessKey: info.businessKey ?? null,
          applicantId: info.applicantId ?? null,
          tenantId: info.tenantId,
          businessStatus: info.businessStatus,
        }).catch((err) => this.logger.warn(`Sudo 审批终态回调处理失败: ${err?.message}`));
      }
      return;
    }

    if (!info?.tenantId || !info?.applicantId) return;
    if (info.businessStatus === 'WITHDRAWN') return;

    const channel = this.getMessageChannel();
    if (!channel) return;

    const approved = info.businessStatus === 'APPROVED';
    const resultText = approved ? '已通过' : '已驳回';
    const docTitle = info.title || '未命名申请单';
    const qs = new URLSearchParams();
    if (info.procInstId) qs.set('instId', info.procInstId);
    qs.set('name', docTitle);

    await this.sendNotificationSafe(channel, info.tenantId, {
      receiverMemberId: info.applicantId,
      category: 'bpmn',
      type: approved ? 'bpmn.approved' : 'bpmn.rejected',
      title: `审批${resultText}：${docTitle}`,
      content: `「${docTitle}」${resultText}`,
      link: `/bpm/my?${qs.toString()}`,
      priority: 'normal',
      processInstanceId: info.procInstId || undefined,
    });
  }
}
