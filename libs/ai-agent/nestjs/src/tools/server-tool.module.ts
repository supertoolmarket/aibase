import { Global, Module } from '@nestjs/common';
import { ServerToolRegistry } from './server-tool.registry';

/**
 * 全局共享服务端工具核心模块
 * 标注 @Global() 确保在动态 AiAgentModule 与各业务宿主模块之间共享唯一单例 ServerToolRegistry 实例
 */
@Global()
@Module({
  providers: [ServerToolRegistry],
  exports: [ServerToolRegistry],
})
export class AiAgentToolsCoreModule {}
