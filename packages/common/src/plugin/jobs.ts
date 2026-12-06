import type { Type } from '@nestjs/common';
import type { IJobHandler } from '@stm/pg-scheduler';
import type { PlatformJobMeta } from '@stm/pg-scheduler-nestjs';
import type {
  AdminPluginJobDeclaration,
  AdminPluginJobHandler,
  AdminPluginJobExecutionContext,
  AdminPluginJobExecutionResult,
} from './metadata.js';

/**
 * 平台后台任务与调度器对接模型
 * 继承 AdminPluginJobDeclaration 并对齐 @stm/pg-scheduler 与 @stm/pg-scheduler-nestjs 强类型定义
 */
export interface PlatformJobDeclaration extends AdminPluginJobDeclaration {
  /** 任务元数据（任务唯一标识 code、cronOrRepeat、分类 category、取件优先级 priority 与备注） */
  meta: PlatformJobMeta;
  /** 实现 IJobHandler 的服务类（交由 Nest IoC 容器统一实例化并注入依赖） */
  handlerClass: Type<IJobHandler>;
}

export type {
  IJobHandler,
  PlatformJobMeta,
  AdminPluginJobDeclaration,
  AdminPluginJobHandler,
  AdminPluginJobExecutionContext,
  AdminPluginJobExecutionResult,
};
