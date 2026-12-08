import type { Type } from '@nestjs/common';
import type { IJobHandler } from '@supertoolmarket/pg-scheduler';
import type { PlatformJobMeta } from '@supertoolmarket/pg-scheduler-nestjs';
import type {
  AdminPluginJobDeclaration,
  AdminPluginJobHandler,
  AdminPluginJobExecutionContext,
  AdminPluginJobExecutionResult,
} from './metadata.js';

export interface PlatformJobDeclaration extends AdminPluginJobDeclaration {
  meta: PlatformJobMeta;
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
