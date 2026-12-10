import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { Logger } from '@nestjs/common';
import { AppModule } from './app.module';

async function bootstrap() {
  const logger = new Logger('AiAgentDemoServer');
  const app = await NestFactory.create(AppModule);

  app.enableCors({
    origin: '*',
    methods: 'GET,HEAD,PUT,PATCH,POST,DELETE',
    credentials: true,
  });

  const port = 4600;
  await app.listen(port);
  logger.log(`
============================================================
  🤖 AI Agent 独立样板演示站 (Standalone Demo)
  ----------------------------------------------------------
  🖥️  前端页面 (Web):   http://localhost:5175
  🚀 后端网关 (API):   http://localhost:${port}/api/ai-agent/chat
  📁 前端源码目录:     packages/ai-agent/demo/client
  📁 后端源码目录:     packages/ai-agent/demo/server
============================================================
`);
}

bootstrap();
