import { Module } from '@nestjs/common';
import { SampleController } from './sample.controller.js';
import { SampleService } from './sample.service.js';
import { SampleHeartbeatJobHandler } from './sample.job.js';

@Module({
  controllers: [SampleController],
  providers: [SampleService, SampleHeartbeatJobHandler],
  exports: [SampleService, SampleHeartbeatJobHandler],
})
export class SampleModule {}
