import { Body, Controller, Get, Post } from '@nestjs/common';
import { Public } from './public.decorator.js';
import { SetupService } from './setup.service.js';
import { DbConfigDto, SetupDto } from './dto/setup.dto.js';

/**
 * 首次安装向导公开接口（全部标 @Public() 供冷启动空库访问；
 * test-db / init-db / POST /setup 在系统初始化完成后永久锁死返回 403）。
 */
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
}
