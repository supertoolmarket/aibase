import { Injectable, Inject, Optional, Logger } from '@nestjs/common';
import pg from 'pg';
import { BusinessException } from '@supertoolmarket/admin-common';
import { TenantContextService, REALTIME_EVENT_BUS, type IRealtimeEventBus, type RealtimeEvent } from '@supertoolmarket/admin-core';
import { MESSAGE_DATABASE_POOL } from './message-publisher.service.js';
import type { MessageMeta } from './types.js';
import type { QueryMyMessagesDto, QueryArchivesDto } from './dto/message.dto.js';

@Injectable()
export class MessageService {
  private readonly logger = new Logger(MessageService.name);

  constructor(
    @Inject(MESSAGE_DATABASE_POOL) private readonly pool: pg.Pool,
    @Optional() private readonly tenantContextService?: TenantContextService,
    @Inject(REALTIME_EVENT_BUS) @Optional() private readonly eventBus?: IRealtimeEventBus,
  ) {}

  private async withClient<T>(
    tenantId: string,
    fn: (client: pg.PoolClient) => Promise<T>,
  ): Promise<T> {
    if (this.tenantContextService) {
      return this.tenantContextService.withPluginSecurityContext(tenantId, fn);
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

  async getMyUnreadCount(tenantId: string, accountId: string): Promise<number> {
    return this.withClient(tenantId, async (client) => {
      const res = await client.query(
        `SELECT count(*)::int AS count
         FROM admin_message_recipients
         WHERE tenant_id = $1 AND recipient_account_id = $2 AND read_at IS NULL`,
        [tenantId, accountId],
      );
      return res.rows[0]?.count || 0;
    });
  }

  async listMyMessages(
    tenantId: string,
    accountId: string,
    query: QueryMyMessagesDto,
  ): Promise<{ items: MessageMeta[]; total: number; page: number; pageSize: number }> {
    return this.withClient(tenantId, async (client) => {
      const page = Math.max(1, Number(query.page) || 1);
      const pageSize = Math.min(100, Math.max(1, Number(query.pageSize) || 20));
      const offset = (page - 1) * pageSize;

      const whereClauses: string[] = [
        'r.tenant_id = $1',
        'r.recipient_account_id = $2',
      ];
      const params: any[] = [tenantId, accountId];

      if (query.category) {
        params.push(query.category);
        whereClauses.push(`m.category = $${params.length}`);
      }

      if (query.type) {
        params.push(query.type);
        whereClauses.push(`m.type = $${params.length}`);
      }

      if (query.isRead !== undefined && query.isRead !== '') {
        const isReadBool = String(query.isRead) === 'true';
        if (isReadBool) {
          whereClauses.push('r.read_at IS NOT NULL');
        } else {
          whereClauses.push('r.read_at IS NULL');
        }
      }

      const whereSql = whereClauses.join(' AND ');

      const countRes = await client.query(
        `SELECT count(*)::int AS total
         FROM admin_message_recipients r
         JOIN admin_messages m ON m.tenant_id = r.tenant_id AND m.id = r.message_id
         WHERE ${whereSql}`,
        params,
      );
      const total = countRes.rows[0]?.total || 0;

      const listParams = [...params, pageSize, offset];
      const listSql = `
        SELECT 
          m.id, m.tenant_id, m.category, m.type, m.title, m.title_i18n, m.content,
          m.content_type, m.content_params, m.link, m.priority, m.pinned, m.status,
          m.publish_at, m.expires_at, m.sender_member_id, m.sender_account_id,
          m.created_at, m.updated_at,
          (r.read_at IS NOT NULL) AS is_read,
          r.read_at, r.delivered_at
        FROM admin_message_recipients r
        JOIN admin_messages m ON m.tenant_id = r.tenant_id AND m.id = r.message_id
        WHERE ${whereSql}
        ORDER BY m.pinned DESC, m.created_at DESC
        LIMIT $${listParams.length - 1} OFFSET $${listParams.length}
      `;

      const listRes = await client.query(listSql, listParams);

      const items: MessageMeta[] = listRes.rows.map((r: any) => ({
        id: r.id,
        tenantId: r.tenant_id,
        category: r.category,
        type: r.type,
        title: r.title,
        titleI18n: r.title_i18n,
        content: r.content,
        contentType: r.content_type,
        contentParams: r.content_params,
        link: r.link,
        priority: r.priority,
        pinned: r.pinned,
        status: r.status,
        publishAt: r.publish_at,
        expiresAt: r.expires_at,
        senderMemberId: r.sender_member_id,
        senderAccountId: r.sender_account_id,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        isRead: r.is_read,
        readAt: r.read_at,
        deliveredAt: r.delivered_at,
      }));

      return { items, total, page, pageSize };
    });
  }

  async markAsRead(tenantId: string, accountId: string, messageId: string): Promise<boolean> {
    const success = await this.withClient(tenantId, async (client) => {
      const res = await client.query(
        `UPDATE admin_message_recipients
         SET read_at = clock_timestamp()
         WHERE tenant_id = $1 AND recipient_account_id = $2 AND message_id = $3 AND read_at IS NULL
         RETURNING message_id`,
        [tenantId, accountId, messageId],
      );
      if (res.rowCount === 0) {
        const check = await client.query(
          `SELECT 1 FROM admin_message_recipients WHERE tenant_id = $1 AND recipient_account_id = $2 AND message_id = $3`,
          [tenantId, accountId, messageId],
        );
        if (check.rowCount === 0) {
          throw new BusinessException('MESSAGE_NOT_FOUND', '消息记录不存在或无权访问', 404);
        }
      }
      return true;
    });

    const eventBus = this.eventBus;
    if (eventBus && success) {
      eventBus.publish({
        id: `read_evt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        topic: 'message:read',
        tenantId,
        targetType: 'account',
        targetAccountId: accountId,
        resourceId: messageId,
        timestamp: Date.now(),
      }).catch((err) => {
        this.logger.warn(`Failed to broadcast message:read event: ${err.message}`);
      });
    }

    return success;
  }

  async markAllAsRead(tenantId: string, accountId: string, category?: string): Promise<number> {
    const count = await this.withClient(tenantId, async (client) => {
      if (!category) {
        const res = await client.query(
          `UPDATE admin_message_recipients
           SET read_at = clock_timestamp()
           WHERE tenant_id = $1 AND recipient_account_id = $2 AND read_at IS NULL`,
          [tenantId, accountId],
        );
        return res.rowCount || 0;
      }
      const res = await client.query(
        `UPDATE admin_message_recipients r
         SET read_at = clock_timestamp()
         FROM admin_messages m
         WHERE r.message_id = m.id AND r.tenant_id = m.tenant_id
           AND r.tenant_id = $1 AND r.recipient_account_id = $2 AND m.category = $3
           AND r.read_at IS NULL`,
        [tenantId, accountId, category],
      );
      return res.rowCount || 0;
    });

    const eventBus = this.eventBus;
    if (eventBus && count > 0) {
      eventBus.publish({
        id: `read_all_evt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        topic: 'message:read',
        tenantId,
        targetType: 'account',
        targetAccountId: accountId,
        timestamp: Date.now(),
      }).catch((err) => {
        this.logger.warn(`Failed to broadcast message:read event: ${err.message}`);
      });
    }

    return count;
  }

  async listArchives(
    tenantId: string,
    accountId: string,
    query: QueryArchivesDto,
  ): Promise<{ items: any[]; total: number; page: number; pageSize: number }> {
    return this.withClient(tenantId, async (client) => {
      const page = Math.max(1, Number(query.page) || 1);
      const pageSize = Math.min(100, Math.max(1, Number(query.pageSize) || 20));
      const offset = (page - 1) * pageSize;

      const whereClauses: string[] = [
        'r.tenant_id = $1',
        'r.recipient_account_id = $2',
      ];
      const params: any[] = [tenantId, accountId];

      if (query.category) {
        params.push(query.category);
        whereClauses.push(`a.category = $${params.length}`);
      }

      if (query.type) {
        params.push(query.type);
        whereClauses.push(`a.type = $${params.length}`);
      }

      const whereSql = whereClauses.join(' AND ');

      const countRes = await client.query(
        `SELECT count(*)::int AS total
         FROM admin_message_archive_recipients r
         JOIN admin_message_archives a ON a.tenant_id = r.tenant_id AND a.id = r.message_id
         WHERE ${whereSql}`,
        params,
      );
      const total = countRes.rows[0]?.total || 0;

      const listParams = [...params, pageSize, offset];
      const listSql = `
        SELECT 
          a.id, a.tenant_id, a.category, a.type, a.title, a.title_i18n, a.content,
          a.content_params, a.link, a.priority, a.published_at, a.archived_at, a.created_at,
          (r.read_at IS NOT NULL) AS is_read,
          r.read_at, r.delivered_at
        FROM admin_message_archive_recipients r
        JOIN admin_message_archives a ON a.tenant_id = r.tenant_id AND a.id = r.message_id
        WHERE ${whereSql}
        ORDER BY a.archived_at DESC
        LIMIT $${listParams.length - 1} OFFSET $${listParams.length}
      `;

      const listRes = await client.query(listSql, listParams);
      return { items: listRes.rows, total, page, pageSize };
    });
  }
}
