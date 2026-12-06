import 'reflect-metadata';
import assert from 'node:assert/strict';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import * as schema from '../dist/database/schema.js';
import { PermissionRegistry } from '../dist/auth/permission-registry.js';
import { RolesService } from '../dist/auth/roles.service.js';
import { PermissionService } from '../dist/auth/permission.service.js';

console.log('================================================================');
console.log('=== [SUITE 3] PermissionRegistry 动态聚合与权限树改造 (4 TC) ===');
console.log('================================================================\n');

const pool = new pg.Pool({
  host: 'localhost',
  port: 5432,
  user: 'superme',
  password: 'superme',
  database: 'admin2_dev',
});
const db = drizzle(pool, { schema });
const permissionService = new PermissionService(db);

let passedCount = 0;

try {
  // -----------------------------------------------------------------------------
  // TC-PERM-01：微内核内置基础权限目录预加载
  // -----------------------------------------------------------------------------
  console.log('[TC-PERM-01] 正在测试微内核内置基础权限目录预加载...');
  const registry = new PermissionRegistry();
  const tree = registry.getTree();
  const moduleKeys = tree.map((m) => m.module);

  assert.ok(moduleKeys.includes('system:members'), '必须包含 system:members 模块');
  assert.ok(moduleKeys.includes('system:roles'), '必须包含 system:roles 模块');
  assert.ok(moduleKeys.includes('system:settings'), '必须包含 system:settings 模块');
  assert.ok(moduleKeys.includes('workbench'), '必须包含 workbench 模块');

  const membersModule = tree.find((m) => m.module === 'system:members');
  assert.ok(membersModule, 'membersModule 必须存在');
  const memberPermCodes = membersModule.permissions.map((p) => p.code);
  assert.ok(memberPermCodes.includes('sys:member:list'), '必须包含 sys:member:list 编码');
  assert.ok(memberPermCodes.includes('sys:member:create'), '必须包含 sys:member:create 编码');
  console.log('[TC-PERM-01] PASS: 内置 4 大模块与核心权限点预加载正常');
  passedCount++;

  // -----------------------------------------------------------------------------
  // TC-PERM-02：插件权限动态注册与同名冲突去重
  // -----------------------------------------------------------------------------
  console.log('\n[TC-PERM-02] 正在测试插件权限动态注册与同名冲突去重...');
  registry.register('sample', '样板模块', [
    { code: 'sample:record:view', name: '查看样板记录' },
  ]);
  assert.equal(registry.has('sample:record:view'), true, '权限点已成功注册');

  // 第二次注册同名权限编码（不同名称，验证以先注册者为准保持去重稳定）
  registry.register('sample_conflict', '冲突模块', [
    { code: 'sample:record:view', name: '重复注册冲突名称' },
  ]);

  const updatedTree = registry.getTree();
  const sampleMod = updatedTree.find((m) => m.module === 'sample');
  assert.ok(sampleMod, 'sample 模块应存在');
  const viewPerm = sampleMod.permissions.find((p) => p.code === 'sample:record:view');
  assert.equal(viewPerm?.name, '查看样板记录', '先注册者名称未被篡改覆盖');

  // 冲突模块中不应存在重复编码项
  const conflictMod = updatedTree.find((m) => m.module === 'sample_conflict');
  const dupInConflict = conflictMod?.permissions.some((p) => p.code === 'sample:record:view');
  assert.equal(dupInConflict || false, false, '重复编码未在冲突模块中重复生成');
  console.log('[TC-PERM-02] PASS: 动态注册与同名冲突去重（先入为主）生效');
  passedCount++;

  // -----------------------------------------------------------------------------
  // TC-PERM-03：父节点缺失时的容错挂载
  // -----------------------------------------------------------------------------
  console.log('\n[TC-PERM-03] 正在测试父节点缺失时的容错挂载...');
  registry.register('sample', '样板模块', [
    { code: 'sample:orphan:sub', name: '孤儿权限点', parentCode: 'non_existent_parent_code' },
  ]);
  const treeWithOrphan = registry.getTree();
  const sampleWithOrphan = treeWithOrphan.find((m) => m.module === 'sample');
  assert.ok(sampleWithOrphan, 'sampleWithOrphan 必须存在');
  const orphan = sampleWithOrphan.permissions.find((p) => p.code === 'sample:orphan:sub');
  assert.ok(orphan, '孤儿权限点绝不丢失，容错平铺挂载于当前模块下');
  assert.equal(orphan.name, '孤儿权限点');
  console.log('[TC-PERM-03] PASS: 父节点缺失时自动容错平铺挂载于当前模块');
  passedCount++;

  // -----------------------------------------------------------------------------
  // TC-PERM-04：现有角色授权接口统一消费 Registry
  // -----------------------------------------------------------------------------
  console.log('\n[TC-PERM-04] 正在测试现有角色授权接口统一消费 Registry...');
  const testRegistry = new PermissionRegistry();
  const rolesServiceWithRegistry = new RolesService(db, permissionService, testRegistry);

  // 1. 纯净内核状态下的角色树
  const initialTree = rolesServiceWithRegistry.getPermissionsTree();
  assert.equal(initialTree.some((m) => m.module === 'sample'), false, '未启用插件时树中无 sample 模块');

  // 2. 启用样板插件动态注册权限点
  testRegistry.register('sample', '样板演示', [
    { code: 'sample:record:view', name: '查看样板记录' },
    { code: 'sample:record:edit', name: '编辑样板记录' },
  ]);
  const activeTree = rolesServiceWithRegistry.getPermissionsTree();
  const dynamicSample = activeTree.find((m) => m.module === 'sample');
  assert.ok(dynamicSample, 'RolesService.getPermissionsTree() 动态长出样板模块分类');
  assert.equal(dynamicSample.permissions.length, 2, '动态挂载了 2 个样板权限点');

  // 3. 停用插件注销后该分类自动消失
  testRegistry.unregisterModule('sample');
  const prunedTree = rolesServiceWithRegistry.getPermissionsTree();
  assert.equal(prunedTree.some((m) => m.module === 'sample'), false, '停用插件注销后该分类自动消失');
  assert.ok(prunedTree.some((m) => m.module === 'system:members'), '核心分类保持完好');
  console.log('[TC-PERM-04] PASS: RolesService 完美统一消费 PermissionRegistry 动态聚合 SSOT');
  passedCount++;

  console.log('\n================================================================');
  console.log(`=== [SUITE 3 COMPLETED] All ${passedCount}/4 tests passed! 100% GREEN ===`);
  console.log('================================================================\n');
} catch (err) {
  console.error('[SUITE 3 FAILED]:', err);
  process.exitCode = 1;
} finally {
  await pool.end();
}
