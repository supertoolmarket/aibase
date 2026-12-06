import {
  defineAdminConfig,
  defineAdminPlugin,
  type PermissionPointDef,
  type OutboxEventRecord,
} from '@stm/admin-common';

// 1. 单租户模式缺失 defaultTenantId 必须报错
// @ts-expect-error - Expected defaultTenantId in single-tenant mode
defineAdminConfig({ db: { database: 'db' }, mode: 'single-tenant', plugins: [] });

// 2. 权限点缺少必填 name 必须报错
// @ts-expect-error - Property 'name' is missing
const p1: PermissionPointDef = { type: 'operation', code: 'org:dept:view' };

// 3. 权限点非法 type 必须报错
// @ts-expect-error - Type '"invalid_type"' is not assignable to type '"menu" | "operation" | "field"'
const p2: PermissionPointDef = { type: 'invalid_type', code: 'a:b:c', name: '测试' };

// 4. Outbox 事件缺失必填 idempotencyKey 必须报错
// @ts-expect-error - Property 'idempotencyKey' is missing
const evt: OutboxEventRecord = { id: '1', eventName: 'e', payload: {}, status: 'PENDING', retryCount: 0 };

// 5. 插件 imports 非法字符串模块必须报错
defineAdminPlugin({
  name: 'test-invalid-module-str',
  // @ts-expect-error - Type 'string' is not assignable to type 'PluginModuleEntry'
  imports: ['invalid-module-string'],
});

// 6. 插件 imports 非法普通对象（缺少 module 属性）必须报错
defineAdminPlugin({
  name: 'test-invalid-module-obj',
  // @ts-expect-error - Type '{ invalid: boolean }' is not assignable to type 'PluginModuleEntry'
  imports: [{ invalid: true }],
});

// 6b. 插件 imports 动态模块 module 属性为非法类型（非类构造器）必须报错
defineAdminPlugin({
  name: 'test-invalid-dynamic-module-not-class',
  imports: [
    // @ts-expect-error - Type 'number' is not assignable to type 'PluginClassType<any>'
    { module: 123 },
  ],
});

// 7. 插件 schedulerJobs 任务缺少必填 cronOrRepeat 必须报错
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

// 8. 插件 schedulerJobs 任务缺少必填 handlerClass 必须报错
defineAdminPlugin({
  name: 'test-invalid-job-handler',
  schedulerJobs: [
    // @ts-expect-error - Property 'handlerClass' is missing
    {
      meta: { code: 'job-without-handler', cronOrRepeat: '0 * * * *' },
    },
  ],
});

// 9. 插件 schedulerJobs 完整元数据配合非法处理器类（空类，缺少 type 和 execute）必须报错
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

// 10. 插件 schedulerJobs 处理器类缺少 execute 方法必须报错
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

// 11. 插件 schedulerJobs 处理器 execute 返回非法结构必须报错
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

// 12. PluginAdminConfig 在 single-tenant 模式下缺失 defaultTenantId 必须报错
// @ts-expect-error - Expected defaultTenantId in single-tenant mode for PluginAdminConfig
const invalidPluginConfig: import('@stm/admin-common').PluginAdminConfig = {
  db: { database: 'db' },
  mode: 'single-tenant',
  plugins: [],
};

// 13. PluginAdminConfig 严禁允许包含 workerDb 属性
const validPluginConfig: import('@stm/admin-common').PluginAdminConfig = {
  db: { database: 'db' },
  mode: 'single-tenant',
  defaultTenantId: 'tenant-1',
  plugins: [],
  // @ts-expect-error - 'workerDb' does not exist in type 'PluginAdminConfig'
  workerDb: { database: 'worker-db' },
};

export { p1, p2, evt, invalidPluginConfig, validPluginConfig };

