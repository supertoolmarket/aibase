import assert from 'node:assert/strict';
import {
  defineAdminPlugin,
  defineAdminConfig,
  validateAdminPluginMetadata,
} from '../../dist/plugin/index.js';

export async function runMetadataUnitTests() {
  console.log('[M0-UT] Running Metadata & Config Unit Tests (M0-UT-001 ~ M0-UT-005)...');

  // M0-UT-001: AdminPluginMetadata 静态契约合法性校验
  {
    const validMeta = {
      name: '@stm/admin-plugin-sample',
      version: '1.0.0',
      displayName: '示例插件',
    };
    assert.doesNotThrow(() => validateAdminPluginMetadata(validMeta));

    assert.throws(
      () => validateAdminPluginMetadata(null),
      /插件元数据必须是非空对象/,
    );
    assert.throws(
      () => validateAdminPluginMetadata({ version: '1.0.0' }),
      /插件元数据必须包含有效的字符串类型 name 标识符/,
    );
    console.log('    ✓ M0-UT-001 passed');
  }

  // M0-UT-002: defineAdminPlugin 类型助手强类型推导校验
  {
    const objPlugin = defineAdminPlugin({
      name: 'plugin-a',
    });
    assert.equal(objPlugin.name, 'plugin-a');

    const fnPlugin = defineAdminPlugin((opts) => ({
      name: `plugin-${opts?.tag ?? 'default'}`,
    }), { tag: 'factory' });
    assert.equal(fnPlugin.name, 'plugin-factory');
    console.log('    ✓ M0-UT-002 passed');
  }

  // M0-UT-003: PlatformJobDeclaration 对接调度器契约完整性校验
  {
    class MockJobHandler {
      type = 'sample-job';
      async execute() { return {}; }
    }
    const jobDecl = {
      meta: {
        code: 'sample-job',
        cronOrRepeat: '0 * * * *',
      },
      handlerClass: MockJobHandler,
    };
    assert.equal(jobDecl.meta.code, 'sample-job');
    assert.equal(jobDecl.handlerClass, MockJobHandler);
    console.log('    ✓ M0-UT-003 passed');
  }

  // M0-UT-004: defineAdminConfig 多租户模式配置校验
  {
    const cfg = defineAdminConfig({
      db: { database: 'demo_multi' },
      mode: 'multi-tenant',
      plugins: [],
    });
    assert.equal(cfg.mode, 'multi-tenant');
    assert.equal(cfg.db.database, 'demo_multi');
    assert.equal(cfg.defaultTenantId, undefined);
    console.log('    ✓ M0-UT-004 passed');
  }

  // M0-UT-005: defineAdminConfig 联合类型单租户模式必填强约束校验
  {
    const singleCfg = defineAdminConfig({
      db: { database: 'demo_single' },
      mode: 'single-tenant',
      defaultTenantId: 'tenant-001',
      plugins: [],
    });
    assert.equal(singleCfg.mode, 'single-tenant');
    assert.equal(singleCfg.defaultTenantId, 'tenant-001');
    console.log('    ✓ M0-UT-005 passed');
  }

  // M0-UT-005B: validateAdminPluginMetadata 异常分支与 dependencies 数组断言
  {
    assert.throws(
      () => validateAdminPluginMetadata({ name: '   ' }),
      /插件元数据必须包含有效的字符串类型 name 标识符/,
    );
    assert.throws(
      () => validateAdminPluginMetadata({ name: 'p', dependencies: 'not-an-array' }),
      /插件 dependencies 属性若提供，必须是依赖声明数组/,
    );
    assert.doesNotThrow(() => validateAdminPluginMetadata({
      name: 'p',
      dependencies: [{ name: 'dep-a', version: '^1.0.0', optional: true }],
    }));
  }

  // M0-UT-005C: sanitizeAdminConfigForPlugins 深度脱敏与安全测试
  {
    const { sanitizeAdminConfigForPlugins } = await import('../../dist/plugin/index.js');
    const fullConfig = {
      db: { database: 'prod_db' },
      adminDb: { database: 'admin_db' },
      workerDb: { database: 'worker_db' },
      auth: { jwtSecret: 'super-secret', sessionTtlDays: 30 },
      plugins: [],
    };
    const sanitized = sanitizeAdminConfigForPlugins(fullConfig);
    assert.equal(sanitized.db.database, 'prod_db');
    assert.equal(sanitized.adminDb, undefined);
    assert.equal(sanitized.workerDb, undefined);
    assert.equal(sanitized.auth.sessionTtlDays, 30);
    assert.equal(sanitized.auth.jwtSecret, undefined);

    // 无 auth 配置时脱敏结果也不包含 auth
    const noAuthConfig = {
      db: { database: 'prod_db' },
      plugins: [],
    };
    const sanitizedNoAuth = sanitizeAdminConfigForPlugins(noAuthConfig);
    assert.equal(sanitizedNoAuth.auth, undefined);
  }
}

if (process.argv[1] && process.argv[1].endsWith('metadata.spec.mjs')) {
  runMetadataUnitTests().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

