import { Global, Module } from '@nestjs/common';
import { TenantContextService } from './tenant-context.service.js';

/**
 * 运行时受限数据库模块：
 * 1. 严格收敛公共数据库接口，仅导出受控 TenantContextService 单例，彻底移除非安全 Provider (如 PG_POOL)；
 * 2. 杜绝通过 NestJS ModuleRef 非严格模式跨模块检索底层连接池；
 * 3. 运行角色为最小权限 admin2_app_user，物理受 PostgreSQL 行级安全性 (RLS) 与列级撤权约束。
 */
@Global()
@Module({
  providers: [
    {
      provide: TenantContextService,
      useFactory: (pool?: any, schedulerPool?: any) =>
        new TenantContextService(pool, schedulerPool),
      inject: [
        { token: 'TENANT_DATABASE_POOL', optional: true },
        { token: 'SCHEDULER_DATABASE_POOL', optional: true },
      ],
    },
  ],
  exports: [TenantContextService],
})
export class DatabaseModule {}
