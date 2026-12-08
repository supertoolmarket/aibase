import { Body, Controller, Get, Post } from '@nestjs/common';
import { Public } from './public.decorator.js';
import { SetupService } from './setup.service.js';
import { DbConfigDto, QuickSetupDto, SetupDto } from './dto/setup.dto.js';

@Controller('setup')
export class SetupController {
  constructor(private readonly setup: SetupService) {}

  @Public()
  @Get('status')
  async status() {
    return { setupCompleted: await this.setup.isCompleted() };
  }

  @Public()
  @Get('db-status')
  async dbStatus() {
    return this.setup.getDbStatus();
  }

  @Public()
  @Post('test-db')
  async testDb(@Body() body: DbConfigDto) {
    return this.setup.testDbConnection(body);
  }

  @Public()
  @Post('init-db')
  async initDb(@Body() body: DbConfigDto) {
    return this.setup.initDbTables(body);
  }

  @Public()
  @Post()
  async run(@Body() body: SetupDto) {
    return this.setup.run(body);
  }

  @Public()
  @Post('quick')
  async runQuick(@Body() body: QuickSetupDto) {
    return this.setup.runQuick(body);
  }
}
