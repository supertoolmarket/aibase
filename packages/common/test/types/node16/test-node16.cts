import {
  BusinessException,
  isBusinessException,
  StorageNotConfiguredException,
} from '@supertoolmarket/admin-common/exceptions';
import {
  AUDIT_SINK_SPI,
  NoopAuditSink,
  STORAGE_PROVIDER_SPI,
  NoopStorageProvider,
  ORG_CONTEXT_SPI,
  NoopOrgMembershipProvider,
} from '@supertoolmarket/admin-common/spi';
import {
  defineAdminConfig,
  defineAdminPlugin,
  type AdminConfig,
  type AdminPluginMetadata,
} from '@supertoolmarket/admin-common/plugin';
import {
  type MenuDef,
  type PermissionPointDef,
  type AdminPluginManifest,
} from '@supertoolmarket/admin-common/manifest';
import {
  type MemoryEvent,
  type OutboxEventRecord,
} from '@supertoolmarket/admin-common/events';

// 验证 CJS 环境下准确解析 .d.cts 并推导类型
const ex: BusinessException = new BusinessException('CODE', 'msg');
const isBiz: boolean = isBusinessException(ex);

const config: AdminConfig = defineAdminConfig({
  db: { database: 'test' },
  mode: 'multi-tenant',
  plugins: [],
});

// 验证配置类型：开启认证时 complianceReader 必填强校验（正例）
const configWithAuth: AdminConfig = defineAdminConfig({
  db: { database: 'test' },
  mode: 'multi-tenant',
  auth: { jwtSecret: 'super-secret-key-that-is-very-long-32-chars!' },
  complianceReader: async () => ({ session: { idleTimeoutMin: 30 } }),
  plugins: [],
});

// 验证配置类型：开启认证但缺失 complianceReader 时编译阻断（负例）
// @ts-expect-error 缺失必填的 complianceReader
const configMissingReader: AdminConfig = defineAdminConfig({
  db: { database: 'test' },
  mode: 'multi-tenant',
  auth: { jwtSecret: 'super-secret-key-that-is-very-long-32-chars!' },
  plugins: [],
});

const plugin: AdminPluginMetadata = defineAdminPlugin({
  name: 'test-plugin',
});

const menu: MenuDef = {
  code: 'm1',
  name: '菜单1',
};

const point: PermissionPointDef = {
  type: 'operation',
  code: 'sys:op:run',
  name: '运行操作',
};

const outbox: OutboxEventRecord = {
  id: 'o-1',
  eventName: 'evt',
  idempotencyKey: 'key-1',
  payload: {},
  status: 'PENDING',
  retryCount: 0,
};

export { ex, isBiz, config, plugin, menu, point, outbox };

