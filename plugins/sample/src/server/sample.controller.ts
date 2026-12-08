import { Controller, Get } from '@nestjs/common';
import { Public } from '@supertoolmarket/admin-core';
import { SampleService, SampleRecord } from './sample.service.js';

@Controller('sample')
export class SampleController {
  constructor(private readonly sampleService: SampleService) {}

  @Public()
  @Get('records')
  getRecords(): { items: SampleRecord[]; total: number } {
    const items = this.sampleService.getRecords();
    return {
      items,
      total: items.length,
    };
  }
}
