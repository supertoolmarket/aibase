import { Module } from '@nestjs/common';
import { HrLeaveController } from './hr-leave.controller.js';
import { HrLeaveService } from './hr-leave.service.js';
import { HrLeaveSyncService } from './hr-leave-sync.service.js';
import { HrLeaveSeederService } from './hr-leave-seeder.service.js';
import { HrLeaveAiContributorService } from './hr-leave-ai-contributor.service.js';

@Module({
  controllers: [HrLeaveController],
  providers: [
    HrLeaveService,
    HrLeaveSyncService,
    HrLeaveSeederService,
    HrLeaveAiContributorService,
  ],
  exports: [HrLeaveService, HrLeaveSeederService, HrLeaveAiContributorService],
})
export class HrLeaveModule {}
