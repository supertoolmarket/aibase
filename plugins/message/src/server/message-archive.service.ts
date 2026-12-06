import { Injectable, Inject } from '@nestjs/common';
import pg from 'pg';
import { MESSAGE_DATABASE_POOL } from './message-publisher.service.js';

@Injectable()
export class MessageArchiveService {
  constructor(
    @Inject(MESSAGE_DATABASE_POOL) private readonly pool: pg.Pool,
  ) {}

  async archiveExpiredMessages(
    retentionDays: number = 90,
    batchSize: number = 500,
  ): Promise<{ archivedMessagesCount: number; archivedRecipientsCount: number }> {
    const client = await this.pool.connect();
    try {
      const res = await client.query(
        `SELECT * FROM admin_fn_archive_expired_messages($1, $2);`,
        [retentionDays, batchSize],
      );
      const row = res.rows[0];
      return {
        archivedMessagesCount: Number(row?.archived_messages_count) || 0,
        archivedRecipientsCount: Number(row?.archived_recipients_count) || 0,
      };
    } finally {
      client.release();
    }
  }
}
