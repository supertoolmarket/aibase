import { Controller, Get, Module } from '@nestjs/common';
import type { AdminBackendPlugin } from '@supertoolmarket/admin-common';

@Controller('hello')
class HelloController {
  @Get()
  ping() {
    return { message: 'Hello from your custom AIBase plugin!' };
  }
}

@Module({
  controllers: [HelloController],
})
class HelloModule {}

export const backendPlugin: AdminBackendPlugin = {
  name: 'local-plugin-hello',
  displayName: 'Hello Sample Plugin',
  version: '0.1.0',
  kind: 'server-only',
  modules: [HelloModule],
};

export default backendPlugin;
