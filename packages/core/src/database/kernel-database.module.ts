import { Inject, Module, OnModuleInit, OnApplicationShutdown, Logger } from '@nestjs/common';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema.js';
import { KERNEL_PG_POOL, KERNEL_DRIZZLE } from './kernel-tokens.js';
import { ensureInternalContextSecret } from './internal-security-context.js';

/**
 * 内核特权数据库模块（仅限认证中心与会话管理内部私有使用，非全局，严禁对外导出给业务插件）
 */
@Module({
  providers: [
    {
      provide: KERNEL_PG_POOL,
      useFactory: () => {
        const user = process.env.DB_ADMIN_USER;
        const password = process.env.DB_ADMIN_PASSWORD;
        if (!user || !password) {
          throw new Error('[KernelDatabaseModule] 缺少必须的数据库凭据 (DB_ADMIN_USER / DB_ADMIN_PASSWORD)');
        }
        return new pg.Pool({
          host: process.env.DB_HOST || 'localhost',
          port: parseInt(process.env.DB_PORT || '5432', 10),
          user,
          password,
          database: process.env.DB_NAME || 'admin2_dev',
          max: 10,
        });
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
