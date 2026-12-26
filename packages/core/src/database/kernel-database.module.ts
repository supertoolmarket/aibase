import { Inject, Module, OnModuleInit, OnApplicationShutdown, Logger } from '@nestjs/common';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema.js';
import { KERNEL_PG_POOL, KERNEL_DRIZZLE } from './kernel-tokens.js';
import { ensureInternalContextSecret } from './internal-security-context.js';

@Module({
  providers: [
    {
      provide: KERNEL_PG_POOL,
      useFactory: () => {
        const user = process.env.DB_ADMIN_USER;
        const password = process.env.DB_ADMIN_PASSWORD;
        if (!user || !password) {
          throw new Error(
            '[KernelDatabaseModule] Missing required database credentials (DB_ADMIN_USER / DB_ADMIN_PASSWORD)',
          );
        }
        const pool = new pg.Pool({
          host: process.env.DB_HOST || 'localhost',
          port: parseInt(process.env.DB_PORT || '5432', 10),
          user,
          password,
          database: process.env.DB_NAME || 'admin2_dev',
          max: 10,
        });
        pool.on('error', (err) => {
          console.error('[KernelDatabaseModule] Idle PostgreSQL client error:', err?.message || err);
        });
        return pool;
      },
    },
    {
      provide: KERNEL_DRIZZLE,
      inject: [KERNEL_PG_POOL],
      useFactory: (pool: pg.Pool) => {
        return drizzle(pool, { schema });
      },
    },
  ],
  exports: [KERNEL_PG_POOL, KERNEL_DRIZZLE],
})
export class KernelDatabaseModule implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(KernelDatabaseModule.name);

  constructor(@Inject(KERNEL_PG_POOL) private readonly pool: pg.Pool) {}

  async onApplicationShutdown() {
    await this.pool.end().catch(() => {});
  }

  async onModuleInit() {
    try {
      await ensureInternalContextSecret(this.pool);
      this.logger.log('Kernel database module initialized authoritative security context secret.');
    } catch (err: any) {
      this.logger.error(`Database context secret initialization error: ${err.message}`, err.stack);
      throw err;
    }
  }
}
