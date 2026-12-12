import test from 'node:test';
import assert from 'node:assert/strict';
import 'reflect-metadata';
import { GUARDS_METADATA } from '@nestjs/common/constants.js';
import {
  InstanceOperatorGuard,
  JwtAuthGuard,
  PermissionGuard,
  REQUIRE_PERMISSIONS_KEY,
} from '@supertoolmarket/admin-core';
import { canOperateInstance } from '@supertoolmarket/admin-common';
import { BackupController } from '../dist/server/backup.controller.js';

test('BackupController enforces JwtAuthGuard + InstanceOperatorGuard + PermissionGuard', () => {
  const guards = Reflect.getMetadata(GUARDS_METADATA, BackupController) || [];
  assert.ok(guards.includes(JwtAuthGuard));
  assert.ok(guards.includes(InstanceOperatorGuard));
  assert.ok(guards.includes(PermissionGuard));

  assert.deepEqual(
    Reflect.getMetadata(REQUIRE_PERMISSIONS_KEY, BackupController.prototype.getConfig),
    { permissions: ['op:backup:view'], mode: 'any' },
  );
  assert.deepEqual(
    Reflect.getMetadata(REQUIRE_PERMISSIONS_KEY, BackupController.prototype.saveConfig),
    { permissions: ['op:backup:manage'], mode: 'any' },
  );
  assert.deepEqual(
    Reflect.getMetadata(REQUIRE_PERMISSIONS_KEY, BackupController.prototype.runNow),
    { permissions: ['op:backup:manage'], mode: 'any' },
  );
});

test('InstanceOperatorGuard matrix: single-tenant superadmin allowed, multi-tenant sudo/tenant-admin/member denied', async () => {
  const mkCtx = (user) => ({
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  });

  // 1. Single-tenant mode: sole tenant superadmin allowed; normal member denied; passwordResetRequired denied
  const singleGuard = new InstanceOperatorGuard({
    getInstanceMaintenanceScope: async () => ({ deploymentMode: 'singleTenant', isSystemTenant: false }),
  });
  assert.equal(
    await singleGuard.canActivate(
      mkCtx({
        accountId: 'a1',
        tokenType: 'access',
        tenantId: 't1',
        membershipId: 'm1',
        isPlatformOperator: false,
        tenantIsSuperAdmin: true,
        passwordResetRequired: false,
      }),
    ),
    true,
  );
  await assert.rejects(
    () =>
      singleGuard.canActivate(
        mkCtx({
          accountId: 'a2',
          tokenType: 'access',
          tenantId: 't1',
          membershipId: 'm2',
          isPlatformOperator: false,
          tenantIsSuperAdmin: false,
          passwordResetRequired: false,
        }),
      ),
    /仅实例运维管理员/,
  );

  // 2. Multi-tenant mode: platform operator in platform tenant allowed; Sudo (membershipId=null or non-system tenant) & tenant admin denied
  const multiGuard = new InstanceOperatorGuard({
    getInstanceMaintenanceScope: async (tid) => ({
      deploymentMode: 'multiTenant',
      isSystemTenant: tid === 'platform',
    }),
  });
  assert.equal(
    await multiGuard.canActivate(
      mkCtx({
        accountId: 'op1',
        tokenType: 'access',
        tenantId: 'platform',
        membershipId: 'mp1',
        isPlatformOperator: true,
        tenantIsSuperAdmin: false,
        passwordResetRequired: false,
      }),
    ),
    true,
  );
  // Sudo session in business tenant (even with isPlatformOperator=true) MUST be denied
  await assert.rejects(
    () =>
      multiGuard.canActivate(
        mkCtx({
          accountId: 'op1',
          tokenType: 'access',
          tenantId: 'biz_a',
          membershipId: null,
          isPlatformOperator: true,
          tenantIsSuperAdmin: false,
          passwordResetRequired: false,
        }),
      ),
    /仅实例运维管理员/,
  );
  // Business tenant superadmin after single->multi upgrade MUST be denied
  await assert.rejects(
    () =>
      multiGuard.canActivate(
        mkCtx({
          accountId: 'a1',
          tokenType: 'access',
          tenantId: 't1',
          membershipId: 'm1',
          isPlatformOperator: false,
          tenantIsSuperAdmin: true,
          passwordResetRequired: false,
        }),
      ),
    /仅实例运维管理员/,
  );
  // canOperateInstance sanity check for passwordResetRequired
  assert.equal(
    canOperateInstance({
      deploymentMode: 'multiTenant',
      hasTenantContext: true,
      isSystemTenant: true,
      isPlatformOperator: true,
      isTenantSuperAdmin: false,
      passwordResetRequired: true,
    }),
    false,
  );
});
