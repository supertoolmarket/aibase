import { Global, Module } from '@nestjs/common';
import { TenantContextService } from './tenant-context.service.js';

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
