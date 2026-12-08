import type {
  AdminBackendPlugin,
  AdminFrontendPlugin,
  ExtensionSaveContext,
  ExtensionLoadContext,
} from '@supertoolmarket/admin-common';
import { SampleModule } from './server/sample.module.js';
import { SampleHeartbeatJobHandler } from './server/sample.job.js';
import { SAMPLE_SCHEMA_SQL } from './server/sample.schema.js';
import { sampleDashboardExtension } from './client/sample.client.js';

export * from './server/sample.controller.js';
export * from './server/sample.service.js';
export * from './server/sample.job.js';
export * from './server/sample.module.js';
export * from './server/sample.schema.js';
export * from './client/sample.client.js';

export const sampleBackendPlugin: AdminBackendPlugin = {
  name: 'sample',
  displayName: '样板演示插件',
  version: '0.1.0',
  kind: 'fullstack',
  modules: [SampleModule],
  jobs: [SampleHeartbeatJobHandler],
  schemaSql: SAMPLE_SCHEMA_SQL,
  targetSchema: 'public',
  permissions: [
    {
      module: 'sample',
      moduleName: '样板演示',
      permissions: [
        { code: 'sample:record:view', name: '查看样板记录' },
        { code: 'sample:record:edit', name: '编辑样板记录' },
      ],
    },
  ],
  onSaveEntityExtensions: async (entityType: string, ctx: ExtensionSaveContext) => {
    if (entityType === 'member') {
      const tag = ctx.data?.sampleTag || (ctx as any).extensions?.sampleTag;
      if (tag) {
        if (tag === 'TRIGGER_ROLLBACK' || tag === 'INVALID_TAG') {
          throw new Error('TAG_INVALID: 标签校验失败触发事务全流程原子回滚');
        }
        await ctx.store.insert('admin_sample_member_ext', {
          tag,
          extra_info: JSON.stringify({ savedAt: new Date().toISOString() }),
        });
      }
    }
  },
  onLoadEntityExtensions: async (entityType: string, ctx: ExtensionLoadContext) => {
    if (entityType === 'member') {
      const row = await ctx.store.findOne<{ tag?: string }>('admin_sample_member_ext');
      return row?.tag ? { sampleTag: row.tag } : {};
    }
    return {};
  },
};

export const sampleFrontendPlugin: AdminFrontendPlugin = {
  name: 'sample',
  displayName: '样板演示插件',
  version: '0.1.0',
  kind: 'fullstack',
  extension: sampleDashboardExtension,
};

export const backendPlugin: AdminBackendPlugin = sampleBackendPlugin;
export const frontendPlugin: AdminFrontendPlugin = sampleFrontendPlugin;
export default backendPlugin;
