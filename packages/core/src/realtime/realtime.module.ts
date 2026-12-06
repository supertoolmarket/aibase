import { Global, Module } from '@nestjs/common';
import { KernelDatabaseModule } from '../database/kernel-database.module.js';
import { REALTIME_EVENT_BUS } from './realtime.types.js';
import { RealtimeService } from './realtime.service.js';
import { PgEventBusService } from './pg-event-bus.service.js';
import { SseAuthGuard } from './sse-auth.guard.js';
import { RealtimeController } from './realtime.controller.js';

@Global()
@Module({
  imports: [KernelDatabaseModule],
  controllers: [RealtimeController],
  providers: [
    RealtimeService,
    PgEventBusService,
    SseAuthGuard,
    {
      provide: REALTIME_EVENT_BUS,
      useExisting: PgEventBusService,
    },
  ],
  exports: [REALTIME_EVENT_BUS, RealtimeService, SseAuthGuard],
})
export class RealtimeModule {}
