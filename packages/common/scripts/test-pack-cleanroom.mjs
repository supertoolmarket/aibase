import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const packageRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(packageRoot, '../../..');

console.log('[M0-BT-006] Starting Clean-room Tarball Isolation Verification...');

console.log('  0. Building dependencies in order: pg-scheduler -> pg-scheduler-nestjs -> admin-common...');
execSync('pnpm --filter @supertoolmarket/pg-scheduler build', { cwd: repoRoot, stdio: 'inherit' });
execSync('pnpm --filter @supertoolmarket/pg-scheduler-nestjs build', { cwd: repoRoot, stdio: 'inherit' });
execSync('pnpm --filter @supertoolmarket/admin-common build', { cwd: repoRoot, stdio: 'inherit' });

console.log('  1. Packing scheduler workspace dependencies via pnpm pack...');
const pgSchedulerDir = path.resolve(repoRoot, 'libs/pg-scheduler');
const pgSchedulerNestDir = path.resolve(repoRoot, 'libs/pg-scheduler-nestjs');

const schedulerPackOut = execSync('pnpm pack', { cwd: pgSchedulerDir, encoding: 'utf8' }).trim();
const schedulerTgzName = schedulerPackOut.split('\n').pop().trim();
const schedulerTgzPath = path.join(pgSchedulerDir, schedulerTgzName);

const schedulerNestPackOut = execSync('pnpm pack', { cwd: pgSchedulerNestDir, encoding: 'utf8' }).trim();
const schedulerNestTgzName = schedulerNestPackOut.split('\n').pop().trim();
const schedulerNestTgzPath = path.join(pgSchedulerNestDir, schedulerNestTgzName);

console.log('  2. Packing @supertoolmarket/admin-common into .tgz via pnpm pack...');
const packOutput = execSync('pnpm pack', { cwd: packageRoot, encoding: 'utf8' }).trim();
const tgzName = packOutput.split('\n').pop().trim();
const tgzPath = path.join(packageRoot, tgzName);
assertExists(tgzPath, 'Packed .tgz file must exist');

const stats = fs.statSync(tgzPath);
console.log(`     Tarball created: ${tgzName} (${(stats.size / 1024).toFixed(1)} KB)`);

if (stats.size > 50 * 1024) {
  console.warn(`[WARN] Tarball size is ${(stats.size / 1024).toFixed(1)} KB (expected < 50 KB)`);
}

const pkgJsonInTarball = execSync(`tar -xzf "${tgzPath}" package/package.json -O`, { encoding: 'utf8' });
if (pkgJsonInTarball.includes('workspace:')) {
  throw new Error('[M0-BT-006 FAIL] Release tarball contains unresolved workspace:* protocol!');
}

console.log('     Verifying declaration files in tarball...');
const tarballFiles = execSync(`tar -tf "${tgzPath}"`, { encoding: 'utf8' })
  .split('\n')
  .map((s) => s.trim());
const requiredDeclarations = [
  'package/dist/index.d.ts',
  'package/dist/index.d.cts',
  'package/dist/exceptions/index.d.ts',
  'package/dist/exceptions/index.d.cts',
  'package/dist/spi/index.d.ts',
  'package/dist/spi/index.d.cts',
  'package/dist/manifest/index.d.ts',
  'package/dist/manifest/index.d.cts',
  'package/dist/events/index.d.ts',
  'package/dist/events/index.d.cts',
  'package/dist/custom-fields/index.d.ts',
  'package/dist/custom-fields/index.d.cts',
  'package/dist/dashboard/index.d.ts',
  'package/dist/dashboard/index.d.cts',
  'package/dist/plugin/index.d.ts',
  'package/dist/plugin/index.d.cts',
];
for (const reqDts of requiredDeclarations) {
  if (!tarballFiles.includes(reqDts)) {
    throw new Error(`[M0-BT-006 FAIL] Tarball missing required declaration file: ${reqDts}`);
  }
}

const tempDir = path.join(os.tmpdir(), `admin-common-clean-room-${Date.now()}`);
fs.mkdirSync(tempDir, { recursive: true });
console.log(`  3. Initializing clean-room sandbox at ${tempDir}...`);

fs.writeFileSync(
  path.join(tempDir, 'package.json'),
  JSON.stringify({ name: 'clean-room-consumer', version: '1.0.0', type: 'commonjs' }, null, 2),
);

console.log('  4. Performing real installation of tarball into clean-room sandbox...');
execSync(`npm install --no-package-lock --no-audit "${tgzPath}" @types/node@^22.0.0`, {
  cwd: tempDir,
  stdio: 'inherit',
});

const installedAdminCommonDir = path.join(tempDir, 'node_modules/@supertoolmarket/admin-common');
assertExists(installedAdminCommonDir, 'Module must be installed into node_modules/@supertoolmarket/admin-common');
const installedFiles = fs.readdirSync(installedAdminCommonDir);
if (installedFiles.includes('src')) {
  throw new Error('[M0-BT-006 FAIL] Source directory "src/" leaked into release tarball!');
}
if (!installedFiles.includes('dist') || !installedFiles.includes('package.json')) {
  throw new Error('[M0-BT-006 FAIL] Installed tarball must contain dist/ and package.json');
}

console.log('  5. Executing Phase 1: Zero-Peer Baseline runtime & root entry types validation...');

const consumerCjs = `
const common = require('@supertoolmarket/admin-common');
const { AUDIT_SINK_SPI, NoopAuditSink, STORAGE_PROVIDER_SPI, NoopStorageProvider, ORG_CONTEXT_SPI, NoopOrgMembershipProvider, MESSAGE_CHANNEL_SPI } = require('@supertoolmarket/admin-common/spi');
const { isBusinessException, BusinessException, StorageNotConfiguredException } = require('@supertoolmarket/admin-common/exceptions');
const { validateManifestConflicts } = require('@supertoolmarket/admin-common/manifest');
const { MemoryEventBus } = require('@supertoolmarket/admin-common/events');
const { defineAdminExtension } = require('@supertoolmarket/admin-common/dashboard');

if (typeof AUDIT_SINK_SPI !== 'symbol') process.exit(1);
if (typeof NoopAuditSink !== 'function') process.exit(1);
if (!isBusinessException(new BusinessException('TEST', 'msg'))) process.exit(1);
if (!isBusinessException(new StorageNotConfiguredException())) process.exit(1);
console.log('     ✓ Phase 1 CJS runtime loading verified');
`;
fs.writeFileSync(path.join(tempDir, 'consumer.cjs'), consumerCjs);
execSync(`node consumer.cjs`, { cwd: tempDir, stdio: 'inherit' });

const consumerMjs = `
import * as common from '@supertoolmarket/admin-common';
import { AUDIT_SINK_SPI, NoopAuditSink, STORAGE_PROVIDER_SPI } from '@supertoolmarket/admin-common/spi';
import { isBusinessException, BusinessException } from '@supertoolmarket/admin-common/exceptions';

if (typeof AUDIT_SINK_SPI !== 'symbol') process.exit(1);
if (typeof NoopAuditSink !== 'function') process.exit(1);
if (!isBusinessException(new BusinessException('TEST', 'msg'))) process.exit(1);
console.log('     ✓ Phase 1 ESM runtime loading verified');
`;
fs.writeFileSync(path.join(tempDir, 'consumer.mjs'), consumerMjs);
execSync(`node consumer.mjs`, { cwd: tempDir, stdio: 'inherit' });

const consumerBaselineTs = `
// 1. 从根入口 @supertoolmarket/admin-common 导入纯净核心契约与配置定义（零 Peer 验证）
import {
  BusinessException,
  isBusinessException,
  StorageNotConfiguredException,
  AUDIT_SINK_SPI,
  NoopAuditSink,
  STORAGE_PROVIDER_SPI,
  NoopStorageProvider,
  defineAdminConfig,
  defineAdminPlugin,
  type AdminConfig,
  type AdminPluginMetadata,
} from '@supertoolmarket/admin-common';

// 2. 从子路径导入契约类型
import type { MenuDef, PermissionPointDef } from '@supertoolmarket/admin-common/manifest';
import type { MemoryEvent, OutboxEventRecord, MemoryEventBus } from '@supertoolmarket/admin-common/events';
import type { CustomFieldConfig } from '@supertoolmarket/admin-common/custom-fields';

const ex: BusinessException = new BusinessException('TEST', 'msg');
const isBiz: boolean = isBusinessException(ex);
const sink = new NoopAuditSink();
const storage = new NoopStorageProvider();
const menu: MenuDef = { code: 'm', name: 'menu' };
const point: PermissionPointDef = { type: 'operation', code: 'a:b:c', name: 'opt' };
const outbox: OutboxEventRecord = { id: '1', eventName: 'e', idempotencyKey: 'k', payload: {}, status: 'PENDING', retryCount: 0 };
const bus: MemoryEventBus = { emit: () => {}, on: () => {} };

const appCfg: AdminConfig = defineAdminConfig({
  db: { database: 'demo_db' },
  mode: 'multi-tenant',
  plugins: [],
});

const samplePlugin: AdminPluginMetadata = defineAdminPlugin({
  name: 'test-plugin',
  displayName: '测试插件',
});
`;
fs.writeFileSync(path.join(tempDir, 'consumer-baseline.ts'), consumerBaselineTs);

const tsconfigBaseline = {
  compilerOptions: {
    module: 'node16',
    moduleResolution: 'node16',
    target: 'ES2022',
    strict: true,
    noEmit: true,
    skipLibCheck: false,
    types: ['node'],
  },
  include: ['consumer-baseline.ts'],
};
fs.writeFileSync(path.join(tempDir, 'tsconfig.baseline.json'), JSON.stringify(tsconfigBaseline, null, 2));

let tscBin = path.resolve(packageRoot, 'node_modules/.bin/tsc');
if (!fs.existsSync(tscBin)) {
  tscBin = path.resolve(repoRoot, 'node_modules/.bin/tsc');
}
if (!fs.existsSync(tscBin)) {
  tscBin = path.resolve(repoRoot, 'packages/bpmn-engine-nest/node_modules/.bin/tsc');
}

execSync(`"${tscBin}" -p tsconfig.baseline.json`, { cwd: tempDir, stdio: 'inherit' });
console.log('     ✓ Phase 1 tsc-baseline verified 0 TS errors (Zero-Peer root & subpath imports)');

console.log('  6. Executing Phase 2: Full-Peer Consumer Validation with real npm install (no symlinks)...');

execSync(
  `npm install --no-package-lock --no-audit "${schedulerTgzPath}" "${schedulerNestTgzPath}" react@^19.0.0 @types/react@^19.0.0 @nestjs/common@^11.0.0 rxjs@^7.8.0 @types/pg@^8.11.0`,
  {
    cwd: tempDir,
    stdio: 'inherit',
  },
);

const consumerNode16Cts = `
import { AUDIT_SINK_SPI, NoopAuditSink } from '@supertoolmarket/admin-common/spi';
import { defineAdminConfig, type AdminConfig, type PlatformJobDeclaration, type IJobHandler } from '@supertoolmarket/admin-common/plugin';
import type { AdminDashboardExtensionConfig } from '@supertoolmarket/admin-common/dashboard';

class SampleJobHandler implements IJobHandler {
  readonly type = 'sample-job';
  async execute() {}
}

const job: PlatformJobDeclaration = {
  meta: {
    code: 'sample-job',
    cronOrRepeat: '0 * * * *',
    category: 'maintenance',
  },
  handlerClass: SampleJobHandler,
};

const cfg: AdminConfig = defineAdminConfig({
  db: { database: 'db' },
  mode: 'multi-tenant',
  plugins: [],
});
`;
fs.writeFileSync(path.join(tempDir, 'consumer-node16.cts'), consumerNode16Cts);

const tsconfigCts = {
  compilerOptions: {
    module: 'node16',
    moduleResolution: 'node16',
    target: 'ES2022',
    strict: true,
    noEmit: true,
    skipLibCheck: false,
    types: ['node'],
  },
  include: ['consumer-node16.cts'],
};
fs.writeFileSync(path.join(tempDir, 'tsconfig.node16-cjs.json'), JSON.stringify(tsconfigCts, null, 2));

execSync(`"${tscBin}" -p tsconfig.node16-cjs.json`, { cwd: tempDir, stdio: 'inherit' });
console.log('     ✓ Phase 2 Node16 CJS verified 0 TS errors');

const consumerNode16Mts = `
import { AUDIT_SINK_SPI, NoopAuditSink } from '@supertoolmarket/admin-common/spi';
import { defineAdminConfig, type AdminConfig, type PlatformJobDeclaration, type IJobHandler } from '@supertoolmarket/admin-common/plugin';
import type { AdminDashboardExtensionConfig } from '@supertoolmarket/admin-common/dashboard';

class SampleJobHandler implements IJobHandler {
  readonly type = 'sample-job';
  async execute() {}
}

const job: PlatformJobDeclaration = {
  meta: {
    code: 'sample-job',
    cronOrRepeat: '0 * * * *',
  },
  handlerClass: SampleJobHandler,
};

const cfg: AdminConfig = defineAdminConfig({
  db: { database: 'db' },
  mode: 'multi-tenant',
  plugins: [],
});
`;
fs.writeFileSync(path.join(tempDir, 'consumer-node16.mts'), consumerNode16Mts);

const tsconfigMts = {
  compilerOptions: {
    module: 'node16',
    moduleResolution: 'node16',
    target: 'ES2022',
    strict: true,
    noEmit: true,
    skipLibCheck: false,
    types: ['node'],
  },
  include: ['consumer-node16.mts'],
};
fs.writeFileSync(path.join(tempDir, 'tsconfig.node16-esm.json'), JSON.stringify(tsconfigMts, null, 2));

execSync(`"${tscBin}" -p tsconfig.node16-esm.json`, { cwd: tempDir, stdio: 'inherit' });
console.log('     ✓ Phase 2 Node16 ESM verified 0 TS errors');

const consumerBundlerTs = `
import { defineAdminExtension } from '@supertoolmarket/admin-common/dashboard';
import { defineAdminPlugin } from '@supertoolmarket/admin-common/plugin';

const ext = defineAdminExtension({
  actionBarItems: [
    { pageId: 'p1', id: 'btn', component: () => null, order: 'before' },
  ],
});
`;
fs.writeFileSync(path.join(tempDir, 'consumer-bundler.ts'), consumerBundlerTs);

const tsconfigBundler = {
  compilerOptions: {
    module: 'esnext',
    moduleResolution: 'bundler',
    target: 'ES2022',
    strict: true,
    noEmit: true,
    skipLibCheck: false,
    types: ['node'],
  },
  include: ['consumer-bundler.ts'],
};
fs.writeFileSync(path.join(tempDir, 'tsconfig.bundler.json'), JSON.stringify(tsconfigBundler, null, 2));

execSync(`"${tscBin}" -p tsconfig.bundler.json`, { cwd: tempDir, stdio: 'inherit' });
console.log('     ✓ Phase 2 Bundler mode verified 0 TS errors');

console.log('  7. Cleaning up clean-room sandbox and tarball...');
fs.rmSync(tempDir, { recursive: true, force: true });
fs.rmSync(tgzPath, { force: true });
fs.rmSync(schedulerTgzPath, { force: true });
fs.rmSync(schedulerNestTgzPath, { force: true });

console.log('[M0-BT-006] Clean-room Tarball Isolation Verification passed successfully!\n');

function assertExists(p, msg) {
  if (!fs.existsSync(p)) throw new Error(msg);
}
