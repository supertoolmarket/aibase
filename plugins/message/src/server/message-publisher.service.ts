import { Injectable, Inject, Optional, Logger } from '@nestjs/common';
import pg from 'pg';
import {
  BusinessException,
  ORG_CONTEXT_SPI,
  NoopOrgMembershipProvider,
  type OrgContextSPI,
} from '@stm/admin-common';
import {
  TenantContextService,
  KernelSpiRegistry,
  REALTIME_EVENT_BUS,
  type IRealtimeEventBus,
  type RealtimeEvent,
  getCurrentSecurityContext,
} from '@stm/admin-core';
import type { PublishMessageDto } from './types.js';

export const MESSAGE_DATABASE_POOL = 'MESSAGE_DATABASE_POOL';

@Injectable()
export class MessagePublisherService {
  private readonly logger = new Logger(MessagePublisherService.name);

  constructor(
    @Inject(MESSAGE_DATABASE_POOL) private readonly pool: pg.Pool,
    @Optional() private readonly tenantContextService?: TenantContextService,
    @Optional() @Inject(ORG_CONTEXT_SPI) private readonly directOrgContext?: OrgContextSPI,
    @Inject(REALTIME_EVENT_BUS) @Optional() private readonly eventBus?: IRealtimeEventBus,
    @Optional() private readonly spiRegistry?: KernelSpiRegistry,
  ) {}

  #resolveOrgContext(): OrgContextSPI | undefined {
    const fromRegistry = this.spiRegistry?.getOrgContext();
    if (fromRegistry) return fromRegistry;
    if (this.directOrgContext && !(this.directOrgContext instanceof NoopOrgMembershipProvider)) {
      return this.directOrgContext;
    }
    return undefined;
  }

  private async withClient<T>(
    tenantId: string,
    fn: (client: pg.PoolClient) => Promise<T>,
  ): Promise<T> {
    if (this.tenantContextService) {
      const sec = getCurrentSecurityContext();
      if (sec?.accountId && sec?.sessionId) {
        return this.tenantContextService.withPluginSecurityContext(tenantId, fn);
      }
    }
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.current_tenant_id', $1, true)", [tenantId]);
      const res = await fn(client);
      await client.query('COMMIT');
      return res;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  }

  async publish(
    tenantId: string,
    sender: { memberId?: string; accountId?: string },
    dto: PublishMessageDto,
  ): Promise<{ messageId: string; recipientCount: number }> {
    const result = await this.withClient(tenantId, async (client) => {
      let targetMemberIds: string[] = [];

      if (dto.targetType === 'members') {
        targetMemberIds = dto.targetIds || [];
      } else if (dto.targetType === 'all') {
        const allRes = await client.query(
          `SELECT m.id 
           FROM admin_memberships m
           JOIN admin_accounts a ON a.id = m.account_id
           WHERE m.tenant_id = $1 AND m.status = 'active' AND a.status = 'active'`,
          [tenantId],
        );
        targetMemberIds = allRes.rows.map((r: { id: string }) => r.id);
      } else if (dto.targetType === 'roles') {
        const orgContext = this.#resolveOrgContext();
        if (!orgContext) {
          throw new BusinessException(
            'ORG_RESOLVER_UNAVAILABLE',
            '组织架构成员展开服务不可用，无法按角色广播消息',
            400,
          );
        }
        const set = new Set<string>();
        for (const roleKey of dto.targetIds || []) {
          const members = await orgContext.resolveRoleMembers(roleKey, tenantId, { tx: client });
          members.forEach((m) => set.add(m));
        }
        targetMemberIds = Array.from(set);
      } else if (dto.targetType === 'departments') {
        const orgContext = this.#resolveOrgContext();
        if (!orgContext) {
          throw new BusinessException(
            'ORG_RESOLVER_UNAVAILABLE',
            '组织架构成员展开服务不可用，无法按部门广播消息',
            400,
          );
        }
        targetMemberIds = await orgContext.resolveDeptMembers(
          dto.targetIds || [],
          tenantId,
          { includeSubtree: true, tx: client },
        );
      }

      if (targetMemberIds.length === 0) {
        return { messageId: '', recipientCount: 0, targetAccountIds: [] };
      }

      // 获取目标成员的有效账号映射
      const membersRes = await client.query(
        `SELECT m.id AS member_id, m.account_id
         FROM admin_memberships m
         JOIN admin_accounts a ON a.id = m.account_id
         WHERE m.tenant_id = $1 
           AND m.id = ANY($2::text[])
           AND m.status = 'active'
           AND a.status = 'active'`,
        [tenantId, targetMemberIds],
      );

      if (membersRes.rows.length === 0) {
        return { messageId: '', recipientCount: 0, targetAccountIds: [] };
      }

      const messageId = `msg_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;

      // 1. 插入消息主记录
      await client.query(
        `INSERT INTO admin_messages (
          id, tenant_id, category, type, title, title_i18n, content, content_type, content_params,
          link, priority, pinned, status, publish_at, expires_at, sender_member_id, sender_account_id,
          creator, updater
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'published',
          clock_timestamp(), $13, $14, $15, $16, $16
        )`,
        [
          messageId,
          tenantId,
          dto.category,
          dto.type,
          dto.title,
          dto.titleI18n ? JSON.stringify(dto.titleI18n) : null,
          dto.content || null,
          dto.contentType || 'text',
          dto.contentParams ? JSON.stringify(dto.contentParams) : null,
          dto.link || null,
          dto.priority || 'normal',
          Boolean(dto.pinned),
          dto.expiresAt ? new Date(dto.expiresAt) : null,
          sender.memberId || null,
          sender.accountId || null,
          sender.memberId || 'system',
        ],
      );

      // 2. 批量插入收件人记录 (去重 recipient_account_id)
      const recipientAccountMap = new Map<string, string>();
      for (const row of membersRes.rows) {
        recipientAccountMap.set(row.account_id, row.member_id);
      }

      for (const [accountId, memberId] of recipientAccountMap.entries()) {
        await client.query(
          `INSERT INTO admin_message_recipients (
            message_id, tenant_id, recipient_account_id, recipient_member_id, read_at, delivered_at
          ) VALUES ($1, $2, $3, $4, NULL, clock_timestamp())
          ON CONFLICT (message_id, tenant_id, recipient_account_id) DO NOTHING`,
          [messageId, tenantId, accountId, memberId],
        );
      }

      return {
        messageId,
        recipientCount: recipientAccountMap.size,
        targetAccountIds: Array.from(recipientAccountMap.keys()),
      };
    });

    const eventBus = this.eventBus;
    if (eventBus && result.messageId) {
      if (dto.targetType === 'all') {
        // 仅当显式全租户广播时才发布 targetType='all'
        const evt: RealtimeEvent = {
          id: `msg_evt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
          topic: 'message:new',
          tenantId,
          targetType: 'all',
          resourceId: result.messageId,
          timestamp: Date.now(),
        };
        eventBus.publish(evt).catch((err) => {
          this.logger.warn(`Failed to broadcast message:new event: ${err.message}`);
        });
      } else {
        // 其他场景（指定成员、角色或部门广播）严格按落库目标账号集合精准定向发布，严禁受众泄漏
        for (const targetAccountId of result.targetAccountIds) {
          const evt: RealtimeEvent = {
            id: `msg_evt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
            topic: 'message:new',
            tenantId,
            targetType: 'account',
            targetAccountId,
            resourceId: result.messageId,
            timestamp: Date.now(),
          };
          eventBus.publish(evt).catch((err) => {
            this.logger.warn(`Failed to broadcast message:new event: ${err.message}`);
          });
        }
      }
    }

    return {
      messageId: result.messageId,
      recipientCount: result.recipientCount,
    };
  }
}
