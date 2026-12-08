import {
  defineAdminConfig,
  defineAdminPlugin,
  type PermissionPointDef,
  type OutboxEventRecord,
} from '@supertoolmarket/admin-common';

// @ts-expect-error - Expected defaultTenantId in single-tenant mode
defineAdminConfig({ db: { database: 'db' }, mode: 'single-tenant', plugins: [] });

// @ts-expect-error - Property 'name' is missing
const p1: PermissionPointDef = { type: 'operation', code: 'org:dept:view' };

// @ts-expect-error - Type '"invalid_type"' is not assignable to type '"menu" | "operation" | "field"'
const p2: PermissionPointDef = { type: 'invalid_type', code: 'a:b:c', name: '测试' };

// @ts-expect-error - Property 'idempotencyKey' is missing
const evt: OutboxEventRecord = { id: '1', eventName: 'e', payload: {}, status: 'PENDING', retryCount: 0 };

defineAdminPlugin({
  name: 'test-invalid-module-str',
  // @ts-expect-error - Type 'string' is not assignable to type 'PluginModuleEntry'
  imports: ['invalid-module-string'],
});

defineAdminPlugin({
  name: 'test-invalid-module-obj',
  // @ts-expect-error - Type '{ invalid: boolean }' is not assignable to type 'PluginModuleEntry'
  imports: [{ invalid: true }],
});

defineAdminPlugin({
  name: 'test-invalid-dynamic-module-not-class',
  imports: [
    // @ts-expect-error - Type 'number' is not assignable to type 'PluginClassType<any>'
    { module: 123 },
  ],
});

defineAdminPlugin({
  name: 'test-invalid-job-cron',
  schedulerJobs: [
    {
      // @ts-expect-error - Property 'cronOrRepeat' is missing in type '{ code: string; }'
      meta: { code: 'job-without-cron' },
      handlerClass: class {
        readonly type = 'valid';
        async execute() {}
      },
    },
  ],
});

defineAdminPlugin({
  name: 'test-invalid-job-handler',
  schedulerJobs: [
    // @ts-expect-error - Property 'handlerClass' is missing
    {
      meta: { code: 'job-without-handler', cronOrRepeat: '0 * * * *' },
    },
  ],
});

defineAdminPlugin({
  name: 'test-invalid-job-handler-empty-class',
  schedulerJobs: [
    {
      meta: { code: 'job-empty-handler', cronOrRepeat: '0 * * * *' },
      // @ts-expect-error - Type 'typeof EmptyHandler' is not assignable to type 'PluginClassType<AdminPluginJobHandler>'
      handlerClass: class EmptyHandler {},
    },
  ],
});

defineAdminPlugin({
  name: 'test-invalid-job-handler-no-exec-fn',
  schedulerJobs: [
    {
      meta: { code: 'job-without-exec', cronOrRepeat: '0 * * * *' },
      // @ts-expect-error - Property 'execute' is missing in type '{ type: string; }'
      handlerClass: class HandlerWithoutExec {
        readonly type = 'sample';
      },
    },
  ],
});

defineAdminPlugin({
  name: 'test-invalid-job-handler-bad-return',
  schedulerJobs: [
    {
      meta: { code: 'job-bad-return', cronOrRepeat: '0 * * * *' },
      // @ts-expect-error - Type 'typeof HandlerWithBadReturn' is not assignable to type 'PluginClassType<AdminPluginJobHandler>'
      handlerClass: class HandlerWithBadReturn {
        readonly type = 'sample';
        async execute() {
          return { outcome: 'FAILED' };
        }
      },
    },
  ],
});

// @ts-expect-error - Expected defaultTenantId in single-tenant mode for PluginAdminConfig
const invalidPluginConfig: import('@supertoolmarket/admin-common').PluginAdminConfig = {
  db: { database: 'db' },
  mode: 'single-tenant',
  plugins: [],
};

const validPluginConfig: import('@supertoolmarket/admin-common').PluginAdminConfig = {
  db: { database: 'db' },
  mode: 'single-tenant',
  defaultTenantId: 'tenant-1',
  plugins: [],
  // @ts-expect-error - 'workerDb' does not exist in type 'PluginAdminConfig'
  workerDb: { database: 'worker-db' },
};

export { p1, p2, evt, invalidPluginConfig, validPluginConfig };

