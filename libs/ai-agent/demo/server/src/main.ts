import 'reflect-metadata';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { NestFactory } from '@nestjs/core';
import { Logger } from '@nestjs/common';
import { AppModule } from './app.module';

// Load optional .env files (server-local overrides demo root) without clobbering existing env vars
function loadDemoEnv(): void {
  const candidates = [resolve(__dirname, '../.env'), resolve(__dirname, '../../.env')];
  for (const envPath of candidates) {
    if (existsSync(envPath)) {
      process.loadEnvFile(envPath);
    }
  }
}

async function bootstrap() {
  loadDemoEnv();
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
