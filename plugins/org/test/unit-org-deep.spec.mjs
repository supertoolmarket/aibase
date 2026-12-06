import './setup-env.mjs';
import 'reflect-metadata';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { BusinessException } from '@stm/admin-common';
import { apiClient, useAuthStore, realtimeClient, i18n } from '@stm/admin-ui';
import {
  ORG_DATABASE_POOL,
  ORG_SCHEMA_SQL,
  OrgModule,
  OrgController,
  DepartmentService,
  UserGroupService,
  OrgRoleService,
  RoleMembershipResolver,
  MemberExtensionListener,
  createOrgDefaultPool,
  toRows,
  stripRolePrefix,
  mapDepartmentRow,
  orgBackendPlugin,
  orgFrontendPlugin,
  orgDashboardExtension,
  DeptManagePage,
  getErrMsg,
  UserGroupManagePage,
  MemberAffiliationField,
  MemberAffiliationDetailBlock,
  MemberDeptColumn,
  invalidateMemberDeptCache,
  getCachedAffiliation,
  setCachedAffiliation,
  createOrgIdentityPickerCapability,
  fetchScopedJson,
  extractList,
  loadIdentityOptionsByType,
  toIdentityEntry,
  getEntryDisplayName,
  toNamedList,
  OrgIdentityPickerModal,
  OrgCcConfigModal,
  backendPlugin,
  frontendPlugin,
  departments,
  memberDepartments,
  userGroups,
  memberGroups,
  departmentRoles,
  userGroupRoles,
} from '../dist/index.js';

console.log('>>> [START] admin-plugin-org Exhaustive 100% Coverage Suite');

// Helper to render React components in happy-dom
function render(element) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(element);
  });
  return {
    container,
    root,
    rerender: (el) => {
      act(() => {
        root.render(el);
      });
    },
    unmount: () => {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

function setInputValue(element, value) {
  if (!element) return;
  const tracker = element._valueTracker;
  if (tracker) {
    tracker.setValue('');
  }
  const proto = element instanceof window.HTMLTextAreaElement 
    ? window.HTMLTextAreaElement.prototype 
    : window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) {
    setter.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  }
}

// ==============================================================================
// SUITE 1: Constants, Schema, and Plugin Registrations
// ==============================================================================
console.log('>>> [SUITE 1] Constants, Schema & Plugin Registrations');

{
  assert.equal(ORG_DATABASE_POOL, 'ORG_DATABASE_POOL');
  assert.ok(ORG_SCHEMA_SQL.includes('admin_departments'));
  assert.ok(ORG_SCHEMA_SQL.includes('admin_member_departments'));
  assert.ok(ORG_SCHEMA_SQL.includes('admin_user_groups'));
  assert.ok(ORG_SCHEMA_SQL.includes('admin_member_groups'));

  // Backend plugin metadata
  assert.equal(orgBackendPlugin.name, 'org');
  assert.equal(backendPlugin.name, 'org');
  assert.equal(orgFrontendPlugin.name, 'org');
  assert.equal(frontendPlugin.name, 'org');

  // onSaveEntityExtensions - non-member
  await orgBackendPlugin.onSaveEntityExtensions('role', { tenantId: 't1', entityId: 'r1' });

  // onSaveEntityExtensions - member with empty extensions
  await orgBackendPlugin.onSaveEntityExtensions('member', { tenantId: 't1', entityId: 'm1', data: {} });

  // onSaveEntityExtensions - member with affiliations payload and mock store
  let savedStoreAffiliations = null;
  const mockStore = {
    delete: async (tbl, cond) => {
      savedStoreAffiliations = [];
    },
    insert: async (tbl, data) => {
      savedStoreAffiliations.push(data);
    },
    findMany: async (tbl, cond) => {
      if (tbl === 'admin_departments') {
        return [{ id: 'dept_1', path: '/dept_1/' }];
      }
      if (tbl === 'admin_department_roles') {
        return [];
      }
      return [];
    },
  };

  await orgBackendPlugin.onSaveEntityExtensions('member', {
    tenantId: 't1',
    entityId: 'm1',
    data: {
      org_affiliations: {
        primaryDeptId: 'dept_1',
        affiliations: [{ deptId: 'dept_1', isPrimary: true, position: 'Engineer', sortOrder: 1 }],
      },
    },
    store: mockStore,
    operatorPermissions: ['org:department:manage'],
    isSuperAdmin: true,
  });
  assert.ok(savedStoreAffiliations);

  // onLoadEntityExtensions - non-member
  const nonMemberLoaded = await orgBackendPlugin.onLoadEntityExtensions('role', { tenantId: 't1', entityId: 'r1' });
  assert.deepEqual(nonMemberLoaded, {});

  // onLoadEntityExtensions - member without store
  const noStoreLoaded = await orgBackendPlugin.onLoadEntityExtensions('member', { tenantId: 't1', entityId: 'm1' });
  assert.deepEqual(noStoreLoaded, {});

  // onLoadEntityExtensions - member with store
  const mockLoadStore = {
    findMany: async () => [
      { dept_id: 'dept_1', is_primary: true, position: 'Dev Lead', sort_order: 1 },
      { dept_id: 'dept_2', is_primary: false, position: null, sort_order: null },
    ],
  };
  const memberLoaded = await orgBackendPlugin.onLoadEntityExtensions('member', {
    tenantId: 't1',
    entityId: 'm1',
    store: mockLoadStore,
  });
  assert.equal(memberLoaded.org_affiliations.primaryDeptId, 'dept_1');
  assert.equal(memberLoaded.org_affiliations.affiliations.length, 2);
  assert.equal(memberLoaded.org_affiliations.affiliations[0].isPrimary, true);
  assert.equal(memberLoaded.org_affiliations.affiliations[1].isPrimary, false);
  assert.equal(memberLoaded.org_affiliations.affiliations[1].position, undefined);

  // Frontend extension routes, navItems, formFields, pageBlocks, dataTables, capabilities
  assert.equal(orgDashboardExtension.routes.length, 2);
  assert.equal(orgDashboardExtension.navItems.length, 2);
  assert.equal(orgDashboardExtension.formFields.length, 1);
  assert.equal(orgDashboardExtension.pageBlocks.length, 1);
  assert.equal(orgDashboardExtension.dataTables.length, 1);
  assert.equal(orgDashboardExtension.capabilities.length, 1);

  // Test capability lifecycle
  const capDef = orgDashboardExtension.capabilities[0];
  const capInstance = capDef.create({ signal: new AbortController().signal });
  assert.ok(capInstance);
  capDef.dispose(capInstance);

  console.log('  ✓ SUITE 1: 常量、Schema、插件扩展规范与全量生命周期断言通过');
}

// ==============================================================================
// SUITE 2: OrgModule Dynamic Module & SPI Registrations
// ==============================================================================
console.log('>>> [SUITE 2] OrgModule Dynamic Module & SPI Registrations');

{
  // OrgModule.register with pool vs without pool
  const mockPool = {
    query: async () => ({ rows: [] }),
    connect: async () => ({
      query: async () => ({ rows: [] }),
      release: () => {},
    }),
  };

  const dynamicWithPool = OrgModule.register({ pool: mockPool });
  assert.ok(dynamicWithPool.providers.find((p) => p.provide === ORG_DATABASE_POOL && p.useValue === mockPool));

  const dynamicWithoutPool = OrgModule.register({});
  const factoryProvider = dynamicWithoutPool.providers.find((p) => p.provide === ORG_DATABASE_POOL && typeof p.useFactory === 'function');
  assert.ok(factoryProvider);
  // Execute factory in test environment
  const generatedPool = factoryProvider.useFactory();
  assert.ok(generatedPool);
  await generatedPool.end().catch(() => {});

  // Test Module onModuleInit & onModuleDestroy with mock SPI and extensionService
  let registeredRoleResolver = null;
  let registeredOrgContext = null;
  let registeredPlugin = null;
  let unregisteredRoleResolver = null;
  let unregisteredOrgContext = null;
  let unregisteredPluginName = null;

  const mockSpiRegistry = {
    registerOrgRoleResolver: (inst) => { registeredRoleResolver = inst; },
    registerOrgContext: (inst) => { registeredOrgContext = inst; },
    unregisterOrgRoleResolver: (inst) => { unregisteredRoleResolver = inst; },
    unregisterOrgContext: (inst) => { unregisteredOrgContext = inst; },
  };

  const mockExtensionService = {
    registerPlugin: (plugin) => { registeredPlugin = plugin; },
    unregisterPlugin: (name) => { unregisteredPluginName = name; },
  };

  const mockRoleService = new OrgRoleService(mockPool);
  const mockResolver = new RoleMembershipResolver(mockPool, null, mockRoleService);
  const mockListener = new MemberExtensionListener(mockPool);

  const orgModule = new OrgModule(
    mockRoleService,
    mockResolver,
    mockListener,
    mockSpiRegistry,
    mockExtensionService,
  );

  orgModule.onModuleInit();
  assert.equal(registeredRoleResolver, mockRoleService);
  assert.equal(registeredOrgContext, mockResolver);
  assert.equal(registeredPlugin.name, 'org');

  // Test plugin onSaveEntityExtensions from registeredPlugin
  await registeredPlugin.onSaveEntityExtensions('role', { tenantId: 't1', entityId: 'r1' });
  await registeredPlugin.onSaveEntityExtensions('member', {
    tenantId: 't1',
    entityId: 'm1',
    data: {
      org_affiliations: {
        primaryDeptId: 'd1',
        affiliations: [{ deptId: 'd1', isPrimary: true }],
      },
    },
    store: {
      findMany: async (tbl) => {
        if (tbl === 'admin_departments') return [{ id: 'd1', path: '/d1/' }];
        return [];
      },
      delete: async () => {},
      insert: async () => {},
    },
    operatorPermissions: ['*'],
  });

  // Test plugin onLoadEntityExtensions from registeredPlugin
  const loadedRes = await registeredPlugin.onLoadEntityExtensions('member', {
    tenantId: 't1',
    entityId: 'm1',
    store: {
      findMany: async () => [
        { dept_id: 'dept_A', is_primary: true, position: 'Manager', sort_order: 1 },
      ],
    },
  });
  assert.equal(loadedRes.org_affiliations.primaryDeptId, 'dept_A');

  const loadedNonMember = await registeredPlugin.onLoadEntityExtensions('role', { tenantId: 't1', entityId: 'r1' });
  assert.deepEqual(loadedNonMember, {});

  orgModule.onModuleDestroy();
  assert.equal(unregisteredRoleResolver, mockRoleService);
  assert.equal(unregisteredOrgContext, mockResolver);
  assert.equal(unregisteredPluginName, 'org');

  // Test Module without optional spiRegistry and extensionService
  const orgModuleMinimal = new OrgModule(mockRoleService, mockResolver, mockListener);
  orgModuleMinimal.onModuleInit();
  orgModuleMinimal.onModuleDestroy();

  console.log('  ✓ SUITE 2: OrgModule 动态配置、生命周期与微内核扩展插槽注册断言通过');
}

// ==============================================================================
// SUITE 3: OrgRoleService (Derivations & Inherited Roles)
// ==============================================================================
console.log('>>> [SUITE 3] OrgRoleService (Derivations & Inherited Roles)');

{
  let clientQueries = [];
  let clientRollbacked = false;
  let clientCommitted = false;

  const mockClient = {
    query: async (sql, params) => {
      clientQueries.push({ sql, params });
      if (sql.includes('admin_member_groups')) {
        return {
          rows: [
            { role_id: 'role_group_1' },
            { role_id: 'role_group_2' },
          ],
        };
      }
      if (sql.includes('admin_member_departments') && sql.includes('JOIN admin_departments')) {
        return {
          rows: [
            { id: 'dept_child', path: '/dept_root/dept_mid/dept_child/' },
            { id: 'dept_nullpath', path: null },
          ],
        };
      }
      if (sql.includes('is_active FROM admin_departments WHERE tenant_id = $1 AND id = ANY')) {
        return {
          rows: [
            { id: 'dept_root', is_active: true },
            { id: 'dept_mid', is_active: true },
            { id: 'dept_child', is_active: true },
          ],
        };
      }
      if (sql.includes('admin_department_roles dr')) {
        return {
          rows: [
            { role_id: 'role_dept_root' },
            { role_id: 'role_group_1' }, // duplicate with group role
          ],
        };
      }
      if (sql.includes('COMMIT')) clientCommitted = true;
      if (sql.includes('ROLLBACK')) clientRollbacked = true;
      return { rows: [] };
    },
    release: () => {},
  };

  const mockPool = {
    connect: async () => mockClient,
  };

  const orgRoleService = new OrgRoleService(mockPool);

  // 1. All active path test
  const roles = await orgRoleService.resolveAdditionalRoleIds('mem_1', 't1');
  assert.deepEqual(roles.sort(), ['role_dept_root', 'role_group_1', 'role_group_2'].sort());
  assert.equal(clientCommitted, true);

  // 2. Inactive ancestor path test (entire path discarded)
  const mockClientWithInactive = {
    query: async (sql, params) => {
      if (sql.includes('admin_member_groups')) return { rows: [] };
      if (sql.includes('admin_member_departments') && sql.includes('JOIN admin_departments')) {
        return { rows: [{ id: 'dept_child', path: '/dept_root/dept_mid/dept_child/' }] };
      }
      if (sql.includes('is_active FROM admin_departments WHERE tenant_id = $1 AND id = ANY')) {
        return {
          rows: [
            { id: 'dept_root', is_active: false }, // Root inactive!
            { id: 'dept_mid', is_active: true },
            { id: 'dept_child', is_active: true },
          ],
        };
      }
      if (sql.includes('admin_department_roles dr')) return { rows: [{ role_id: 'should_not_appear' }] };
      return { rows: [] };
    },
    release: () => {},
  };
  const orgRoleServiceInactive = new OrgRoleService({ connect: async () => mockClientWithInactive });
  const rolesInactive = await orgRoleServiceInactive.resolveAdditionalRoleIds('mem_1', 't1');
  assert.deepEqual(rolesInactive, []);

  // 3. No department affiliations at all
  const mockClientNoDept = {
    query: async (sql) => {
      if (sql.includes('admin_member_groups')) return { rows: [{ role_id: 'r_g1' }] };
      if (sql.includes('admin_member_departments')) return { rows: [] };
      return { rows: [] };
    },
    release: () => {},
  };
  const orgRoleServiceNoDept = new OrgRoleService({ connect: async () => mockClientNoDept });
  const rolesNoDept = await orgRoleServiceNoDept.resolveAdditionalRoleIds('mem_1', 't1');
  assert.deepEqual(rolesNoDept, ['r_g1']);

  // 4. Test with TenantContextService
  const mockTenantContextService = {
    withPluginSecurityContext: async (tenantId, fn) => {
      return fn({
        query: async (sql) => {
          if (sql.includes('admin_member_groups')) return { rows: [{ role_id: 'r_ctx_1' }] };
          if (sql.includes('admin_member_departments')) return { rows: [] };
          return { rows: [] };
        },
      });
    },
  };
  const orgRoleServiceWithCtx = new OrgRoleService(mockPool, mockTenantContextService);
  const rolesCtx = await orgRoleServiceWithCtx.resolveAdditionalRoleIds('mem_1', 't1');
  assert.deepEqual(rolesCtx, ['r_ctx_1']);

  // 5. Test error rollback in without-ctx
  const mockFailingClient = {
    query: async (sql) => {
      if (sql.includes('admin_member_groups')) throw new Error('DB Crash');
      if (sql.includes('ROLLBACK')) clientRollbacked = true;
      return { rows: [] };
    },
    release: () => {},
  };
  const orgRoleServiceFail = new OrgRoleService({ connect: async () => mockFailingClient });
  await assert.rejects(async () => {
    await orgRoleServiceFail.resolveAdditionalRoleIds('mem_1', 't1');
  }, /DB Crash/);

  console.log('  ✓ SUITE 3: OrgRoleService 正向派生角色聚合与有效物化路径断言通过');
}

// ==============================================================================
// SUITE 4: DepartmentService (Comprehensive Topology & RBAC Tests)
// ==============================================================================
console.log('>>> [SUITE 4] DepartmentService (Comprehensive Topology & RBAC Tests)');

{
  let queryLog = [];
  const createMockClient = (customHandlers = {}) => {
    return {
      query: async (sql, params = []) => {
        queryLog.push({ sql, params });
        if (customHandlers.query) {
          const custom = await customHandlers.query(sql, params);
          if (custom !== undefined) return custom;
        }
        if (sql.includes('BEGIN') || sql.includes('COMMIT') || sql.includes('ROLLBACK') || sql.includes('set_config') || sql.includes('pg_advisory')) {
          return { rows: [] };
        }
        return { rows: [] };
      },
      release: () => {},
    };
  };

  const mockPermissionService = {
    validateGrantablePermissions: (opPerms, isSuper, permCodes) => {
      if (permCodes.includes('forbidden:perm')) {
        throw new BusinessException('FORBIDDEN', '权限不足', 403);
      }
    },
  };

  // 1. list tests
  {
    let client = createMockClient({
      query: async (sql, params) => {
        if (sql.includes('FROM admin_departments d')) {
          return {
            rows: [
              {
                id: 'd1',
                tenant_id: 't1',
                parent_id: null,
                name: 'Dept 1',
                code: 'D1',
                i18n_name: '{"zh":"部门一"}',
                path: '/d1/',
                head_member_id: 'm1',
                head_member_name: 'Leader 1',
                sort_order: 10,
                is_active: true,
                created_at: new Date(),
                updated_at: new Date(),
                creator: 'u1',
                updater: 'u1',
              },
              {
                id: 'd2',
                tenant_id: 't1',
                parent_id: 'd1',
                name: 'Dept 2',
                code: 'D2',
                i18n_name: { zh: '部门二' },
                path: '/d1/d2/',
                head_member_id: null,
                head_member_name: null,
                sort_order: null,
                is_active: 0,
              },
            ],
          };
        }
      },
    });

    const deptService = new DepartmentService({ connect: async () => client }, mockPermissionService);

    // list with default options
    const list1 = await deptService.list('t1');
    assert.equal(list1.length, 2);
    assert.deepEqual(list1[0].i18nName, { zh: '部门一' });
    assert.equal(list1[0].headMemberName, 'Leader 1');
    assert.equal(list1[0].isActive, true);
    assert.deepEqual(list1[1].i18nName, { zh: '部门二' });
    assert.equal(list1[1].sortOrder, 0);
    assert.equal(list1[1].isActive, false);

    // list with isActive = true
    const list2 = await deptService.list('t1', { isActive: true });
    assert.equal(list2.length, 2);
    const activeQuery = queryLog.find((q) => q.sql.includes('AND d.is_active = $2'));
    assert.ok(activeQuery);
    assert.equal(activeQuery.params[1], true);
  }

  // 2. listOptions tests
  {
    let client = createMockClient({
      query: async (sql, params) => {
        if (sql.includes('SELECT * FROM admin_departments WHERE tenant_id = $1 AND id = ANY($2::text[])')) {
          return {
            rows: [{ id: 'd_req', code: 'REQ', name: 'Requested Dept', parent_id: null, path: '/d_root/d_req/', is_active: true }],
          };
        }
        if (sql.includes('SELECT count(*) as total FROM admin_departments')) {
          return { rows: [{ total: '1' }] };
        }
        if (sql.includes('SELECT * FROM admin_departments WHERE tenant_id = $1 AND is_active = true') && sql.includes('ORDER BY path ASC')) {
          return {
            rows: [{ id: 'd_page', code: 'PAGE', name: 'Paged Dept', parent_id: null, path: '/d_page/', is_active: true }],
          };
        }
        if (sql.includes('SELECT id, name FROM admin_departments WHERE tenant_id = $1 AND id = ANY($2::text[])')) {
          return {
            rows: [
              { id: 'd_root', name: 'Root Org' },
              { id: 'd_req', name: 'Requested Dept' },
              { id: 'd_page', name: 'Paged Dept' },
            ],
          };
        }
      },
    });

    const deptService = new DepartmentService({ connect: async () => client }, mockPermissionService);

    // With ids and search
    const opts1 = await deptService.listOptions('t1', {
      search: 'Dept',
      page: -1,
      pageSize: 500,
      ids: ['d_req'],
    });
    assert.equal(opts1.total, 1);
    assert.equal(opts1.page, 1);
    assert.equal(opts1.pageSize, 100);
    assert.equal(opts1.items.length, 2);
    assert.equal(opts1.items[0].label, 'Root Org / Requested Dept');
    assert.equal(opts1.items[1].label, 'Paged Dept');

    // Without search, empty ids, path null
    let clientNoPath = createMockClient({
      query: async (sql) => {
        if (sql.includes('SELECT count(*) as total')) return { rows: [{ total: '0' }] };
        if (sql.includes('SELECT * FROM admin_departments')) return { rows: [{ id: 'd_nopath', code: 'NP', name: 'No Path', path: null, is_active: true }] };
      },
    });
    const deptServiceNoPath = new DepartmentService({ connect: async () => clientNoPath }, mockPermissionService);
    const opts2 = await deptServiceNoPath.listOptions('t1', {});
    assert.equal(opts2.items[0].label, 'No Path');
  }

  // 3. getById tests
  {
    let client = createMockClient({
      query: async (sql, params) => {
        if (sql.includes('FROM admin_departments d')) {
          if (params[1] === 'd_found') {
            return { rows: [{ id: 'd_found', tenant_id: 't1', name: 'Found', code: 'F', path: '/d_found/', is_active: true }] };
          }
          return { rows: [] };
        }
      },
    });
    const deptService = new DepartmentService({ connect: async () => client }, mockPermissionService);

    const found = await deptService.getById('t1', 'd_found');
    assert.equal(found.id, 'd_found');

    await assert.rejects(async () => {
      await deptService.getById('t1', 'd_not_found');
    }, /部门不存在/);
  }

  // 4. create tests
  {
    let client = createMockClient({
      query: async (sql, params) => {
        if (sql.includes('SELECT id FROM admin_departments WHERE tenant_id = $1 AND code = $2')) {
          if (params[1] === 'EXISTING_CODE') return { rows: [{ id: 'd_existing' }] };
          return { rows: [] };
        }
        if (sql.includes('SELECT id, path FROM admin_departments WHERE tenant_id = $1 AND id = $2')) {
          if (params[1] === 'p_valid') return { rows: [{ id: 'p_valid', path: '/p_valid/' }] };
          return { rows: [] };
        }
        if (sql.includes('INSERT INTO admin_departments')) {
          return {
            rows: [{
              id: 'd_new',
              tenant_id: params[1],
              parent_id: params[2],
              name: params[3],
              code: params[4],
              i18n_name: params[5],
              path: params[6],
              head_member_id: params[7],
              sort_order: params[8],
              is_active: true,
              creator: params[9],
              updater: params[9],
            }],
          };
        }
        if (sql.includes('SELECT name FROM admin_memberships WHERE tenant_id = $1 AND id = $2')) {
          if (params[1] === 'm_head_found') return { rows: [{ name: 'Head Name' }] };
          return { rows: [] };
        }
      },
    });
    const deptService = new DepartmentService({ connect: async () => client }, mockPermissionService);

    // Code conflict
    await assert.rejects(async () => {
      await deptService.create('t1', { name: 'Conflict', code: 'EXISTING_CODE' }, {});
    }, /已被占用/);

    // Parent not found
    await assert.rejects(async () => {
      await deptService.create('t1', { name: 'Child', code: 'C1', parentId: 'p_invalid' }, {});
    }, /指定的父部门不存在/);

    // Success root with head member found
    const c1 = await deptService.create('t1', {
      name: 'Root',
      code: 'R1',
      headMemberId: 'm_head_found',
      sortOrder: 5,
      i18nName: { zh: '根部' },
    }, { operatorMemberId: 'op1' });
    assert.equal(c1.headMemberName, 'Head Name');
    assert.equal(c1.sortOrder, 5);

    // Success child with head member not found
    const c2 = await deptService.create('t1', {
      name: 'Child',
      code: 'C2',
      parentId: 'p_valid',
      headMemberId: 'm_head_none',
    }, {});
    assert.ok(c2.path.startsWith('/p_valid/'));
    assert.equal(c2.headMemberName, null);
  }

  // 5. update tests
  {
    let client = createMockClient({
      query: async (sql, params) => {
        if (sql.includes('SELECT * FROM admin_departments WHERE tenant_id = $1 AND id = $2 FOR UPDATE')) {
          if (params[1] === 'd_up_404') return { rows: [] };
          if (params[1] === 'd_inactive') {
            return { rows: [{ id: 'd_inactive', tenant_id: 't1', code: 'INACT', is_active: false, path: '/d_root/d_inactive/' }] };
          }
          return { rows: [{ id: 'd_up', tenant_id: 't1', code: 'OLD_CODE', is_active: true, path: '/d_up/', head_member_id: 'old_head' }] };
        }
        if (sql.includes('SELECT id FROM admin_departments WHERE tenant_id = $1 AND code = $2 AND id != $3')) {
          if (params[1] === 'TAKEN_CODE') return { rows: [{ id: 'other' }] };
          return { rows: [] };
        }
        if (sql.includes('FROM admin_department_roles dr')) {
          if (params[2] === '/d_root/d_inactive_super/') {
            return { rows: [{ role_id: 'r_super', is_super_admin: true }] };
          }
          if (params[2] === '/d_root/d_inactive_forbidden/') {
            return { rows: [{ role_id: 'r_forbidden', is_super_admin: false }] };
          }
          return { rows: [{ role_id: 'r_ok', is_super_admin: false }] };
        }
        if (sql.includes('FROM admin_role_permissions WHERE tenant_id = $1 AND role_id = ANY')) {
          if (params[1].includes('r_forbidden')) return { rows: [{ permission: 'forbidden:perm' }] };
          return { rows: [{ permission: 'org:department:view' }] };
        }
        if (sql.includes('DELETE FROM admin_departments')) {
          return { rows: [{ id: 'd1' }] };
        }
        if (sql.includes('UPDATE admin_departments')) {
          return {
            rows: [{
              id: params[8],
              tenant_id: params[7],
              name: params[0] || 'Updated Name',
              code: params[1] || 'OLD_CODE',
              head_member_id: params[2],
              sort_order: params[3] ?? 0,
              is_active: params[4] ?? true,
              i18n_name: params[5],
            }],
          };
        }
        if (sql.includes('SELECT name FROM admin_memberships WHERE tenant_id = $1 AND id = $2')) {
          return { rows: [{ name: 'New Head' }] };
        }
      },
    });
    const deptService = new DepartmentService({ connect: async () => client }, mockPermissionService);

    // 404
    await assert.rejects(async () => {
      await deptService.update('t1', 'd_up_404', {}, {});
    }, /部门不存在/);

    // Code conflict
    await assert.rejects(async () => {
      await deptService.update('t1', 'd_up', { code: 'TAKEN_CODE' }, {});
    }, /已被占用/);

    // Anti-escalation: Reactivate with superadmin role -> denied
    let clientSuper = createMockClient({
      query: async (sql, params) => {
        if (sql.includes('FOR UPDATE')) return { rows: [{ id: 'd_in', is_active: false, code: 'C', path: '/d_in/' }] };
        if (sql.includes('admin_department_roles dr')) return { rows: [{ role_id: 'r_s', is_super_admin: true }] };
        if (sql.includes('UPDATE admin_departments')) return { rows: [{ id: 'd_in', is_active: true, code: 'C' }] };
      },
    });
    const deptServiceSuper = new DepartmentService({ connect: async () => clientSuper }, mockPermissionService);
    await assert.rejects(async () => {
      await deptServiceSuper.update('t1', 'd_in', { isActive: true }, { isSuperAdmin: false });
    }, /禁止恢复包含超级管理员角色的部门/);

    // Anti-escalation: Reactivate with forbidden permission -> denied
    let clientForbid = createMockClient({
      query: async (sql, params) => {
        if (sql.includes('FOR UPDATE')) return { rows: [{ id: 'd_in', is_active: false, code: 'C', path: '/d_in/' }] };
        if (sql.includes('admin_department_roles dr')) return { rows: [{ role_id: 'r_f', is_super_admin: false }] };
        if (sql.includes('admin_role_permissions')) return { rows: [{ permission: 'forbidden:perm' }] };
      },
    });
    const deptServiceForbid = new DepartmentService({ connect: async () => clientForbid }, mockPermissionService);
    await assert.rejects(async () => {
      await deptServiceForbid.update('t1', 'd_in', { isActive: true }, { isSuperAdmin: false });
    }, /权限不足/);

    // SuperAdmin skips anti-escalation
    const upSuper = await deptServiceSuper.update('t1', 'd_in', { isActive: true }, { isSuperAdmin: true });
    assert.equal(upSuper.isActive, true);

    // Normal update fields
    const upNormal = await deptService.update('t1', 'd_up', {
      name: 'Renamed',
      headMemberId: 'm_new',
      sortOrder: 20,
      i18nName: { zh: '重命名' },
    }, { operatorMemberId: 'op1' });
    assert.equal(upNormal.name, 'Renamed');
    assert.equal(upNormal.headMemberName, 'New Head');

    // Update with headMemberId empty string, reactivation with null path and no roles
    let clientExtraUp = createMockClient({
      query: async (sql, params) => {
        if (sql.includes('FOR UPDATE')) return { rows: [{ id: 'd_extra', is_active: false, code: 'OLD', path: null }] };
        if (sql.includes('admin_department_roles dr')) return { rows: [] };
        if (sql.includes('UPDATE admin_departments')) return { rows: [{ id: 'd_extra', is_active: true, head_member_id: null }] };
      },
    });
    const deptExtraUp = new DepartmentService({ connect: async () => clientExtraUp }, mockPermissionService);
    const extraUp = await deptExtraUp.update('t1', 'd_extra', { headMemberId: '', isActive: true }, { isSuperAdmin: false });
    assert.equal(extraUp.headMemberId, null);
  }

  // 6. move tests
  {
    let client = createMockClient({
      query: async (sql, params) => {
        if (sql.includes('SELECT * FROM admin_departments WHERE tenant_id = $1 AND id = $2')) {
          if (params[1] === 'd_move_404') return { rows: [] };
          if (params[1] === 'd_target_404') return { rows: [] };
          if (params[1] === 'd_cur') return { rows: [{ id: 'd_cur', path: '/d_cur/' }] };
          if (params[1] === 'd_parent_ok') return { rows: [{ id: 'd_parent_ok', path: '/d_parent_ok/' }] };
          if (params[1] === 'd_child_cycle') return { rows: [{ id: 'd_child_cycle', path: '/d_cur/d_sub/d_child_cycle/' }] };
        }
        if (sql.includes('SELECT id, path, is_active FROM admin_departments WHERE tenant_id = $1 AND (path LIKE')) {
          return { rows: [{ id: 'd_cur', path: '/d_cur/', is_active: true }] };
        }
        if (sql.includes('SELECT id, is_active FROM admin_departments WHERE tenant_id = $1')) {
          return { rows: [{ id: 'd_cur', is_active: true }, { id: 'd_parent_ok', is_active: true }] };
        }
        if (sql.includes('admin_department_roles dr') && sql.includes('JOIN admin_roles r')) {
          return { rows: [{ dept_id: 'd_parent_ok', role_id: 'r_parent', is_super_admin: false }] };
        }
        if (sql.includes('SELECT id, is_super_admin FROM admin_roles WHERE tenant_id = $1 AND id = ANY')) {
          if (params[1].includes('r_super')) return { rows: [{ id: 'r_super', is_super_admin: true }] };
          return { rows: [{ id: 'r_parent', is_super_admin: false }] };
        }
        if (sql.includes('SELECT DISTINCT permission FROM admin_role_permissions')) {
          return { rows: [{ permission: 'org:department:view' }] };
        }
        if (sql.includes('UPDATE admin_departments')) return { rows: [] };
      },
    });
    const deptService = new DepartmentService({ connect: async () => client }, mockPermissionService);

    // 404
    await assert.rejects(async () => {
      await deptService.move('t1', 'd_move_404', null, 0, {});
    }, /被移动部门不存在/);

    // Self cycle
    await assert.rejects(async () => {
      await deptService.move('t1', 'd_cur', 'd_cur', 0, {});
    }, /不能移动到自身或子孙部门之下/);

    // Target parent 404
    await assert.rejects(async () => {
      await deptService.move('t1', 'd_cur', 'd_target_404', 0, {});
    }, /目标父部门不存在/);

    // Child cycle
    await assert.rejects(async () => {
      await deptService.move('t1', 'd_cur', 'd_child_cycle', 0, {});
    }, /不能移动到自身或子孙部门之下/);

    // Move to root as superAdmin
    const mRoot = await deptService.move('t1', 'd_cur', null, 1, { isSuperAdmin: true });
    assert.equal(mRoot.success, true);
    assert.equal(mRoot.newPath, '/d_cur/');

    // Move to parent as normal operator
    const mParent = await deptService.move('t1', 'd_cur', 'd_parent_ok', 2, {
      isSuperAdmin: false,
      permissions: ['org:department:view'],
    });
    assert.equal(mParent.success, true);
    assert.equal(mParent.newPath, '/d_parent_ok/d_cur/');

    // Escalation check: moving causes superAdmin role acquisition
    let clientSuperDiff = createMockClient({
      query: async (sql, params) => {
        if (sql.includes('SELECT * FROM admin_departments WHERE tenant_id = $1 AND id = $2')) {
          if (params[1] === 'd_cur') return { rows: [{ id: 'd_cur', path: '/d_cur/' }] };
          if (params[1] === 'd_parent_s') return { rows: [{ id: 'd_parent_s', path: '/d_parent_s/' }] };
        }
        if (sql.includes('SELECT id, path, is_active FROM admin_departments WHERE tenant_id = $1 AND (path LIKE')) {
          return { rows: [{ id: 'd_cur', path: '/d_cur/', is_active: true }] };
        }
        if (sql.includes('SELECT id, is_active FROM admin_departments WHERE tenant_id = $1')) {
          return { rows: [{ id: 'd_cur', is_active: true }, { id: 'd_parent_s', is_active: true }] };
        }
        if (sql.includes('admin_department_roles dr') && sql.includes('JOIN admin_roles r')) {
          return { rows: [{ dept_id: 'd_parent_s', role_id: 'r_super', is_super_admin: true }] };
        }
        if (sql.includes('SELECT id, is_super_admin FROM admin_roles')) {
          return { rows: [{ id: 'r_super', is_super_admin: true }] };
        }
      },
    });
    const deptServiceSuperDiff = new DepartmentService({ connect: async () => clientSuperDiff }, mockPermissionService);
    await assert.rejects(async () => {
      await deptServiceSuperDiff.move('t1', 'd_cur', 'd_parent_s', 0, { isSuperAdmin: false });
    }, /移动部门导致非超管用户间接获得超级管理员角色/);

    // Move with duplicate roles in same dept, inactive ancestor in path, already possessed role, no role diff
    let clientMoveEdge = createMockClient({
      query: async (sql, params) => {
        if (sql.includes('SELECT * FROM admin_departments WHERE tenant_id = $1 AND id = $2')) {
          if (params[1] === 'd_cur') return { rows: [{ id: 'd_cur', path: '/d_cur/' }] };
          if (params[1] === 'd_parent_edge') return { rows: [{ id: 'd_parent_edge', path: '/d_parent_edge/' }] };
        }
        if (sql.includes('SELECT id, path, is_active FROM admin_departments WHERE tenant_id = $1 AND (path LIKE')) {
          return { rows: [{ id: 'd_cur', path: '/d_cur/', is_active: true }] };
        }
        if (sql.includes('SELECT id, is_active FROM admin_departments WHERE tenant_id = $1')) {
          return { rows: [{ id: 'd_cur', is_active: true }, { id: 'd_parent_edge', is_active: false }] };
        }
        if (sql.includes('admin_department_roles dr') && sql.includes('JOIN admin_roles r')) {
          return {
            rows: [
              { dept_id: 'd_cur', role_id: 'r_existing', is_super_admin: false },
              { dept_id: 'd_cur', role_id: 'r_existing_2', is_super_admin: false },
            ],
          };
        }
        if (sql.includes('UPDATE admin_departments')) return { rows: [] };
      },
    });
    const deptMoveEdge = new DepartmentService({ connect: async () => clientMoveEdge }, mockPermissionService);
    const mEdge = await deptMoveEdge.move('t1', 'd_cur', 'd_parent_edge', 1, { isSuperAdmin: false });
    assert.equal(mEdge.success, true);
  }

  // 7. delete tests
  {
    let client = createMockClient({
      query: async (sql, params) => {
        if (sql.includes('SELECT count(*) as cnt FROM admin_departments WHERE tenant_id = $1 AND parent_id = $2')) {
          if (params[1] === 'd_has_children') return { rows: [{ cnt: '2' }] };
          return { rows: [{ cnt: '0' }] };
        }
        if (sql.includes('SELECT DISTINCT member_id FROM admin_member_departments WHERE tenant_id = $1 AND dept_id = $2')) {
          if (params[1] === 'd_with_members') return { rows: [{ member_id: 'm1' }] };
          return { rows: [] };
        }
        if (sql.includes('SELECT is_primary FROM admin_member_departments WHERE tenant_id = $1 AND member_id = $2 AND dept_id = $3')) {
          return { rows: [{ is_primary: true }] };
        }
        if (sql.includes('SELECT dept_id FROM admin_member_departments WHERE tenant_id = $1 AND member_id = $2 AND dept_id != $3')) {
          return { rows: [{ dept_id: 'd_replacement' }] };
        }
        if (sql.includes('DELETE FROM admin_departments WHERE tenant_id = $1 AND id = $2 RETURNING id')) {
          if (params[1] === 'd_del_404') return { rows: [] };
          return { rows: [{ id: params[1] }] };
        }
      },
    });
    const deptService = new DepartmentService({ connect: async () => client }, mockPermissionService);

    // Has children guard
    await assert.rejects(async () => {
      await deptService.delete('t1', 'd_has_children', {});
    }, /请先迁移或删除子部门/);

    // 404
    await assert.rejects(async () => {
      await deptService.delete('t1', 'd_del_404', {});
    }, /部门不存在/);

    // Success with member primary replacement
    const delRes = await deptService.delete('t1', 'd_with_members', {});
    assert.equal(delRes.success, true);

    // Delete when member is secondary (is_primary = false) and when member has no other affiliations
    let clientDelEdge = createMockClient({
      query: async (sql, params) => {
        if (sql.includes('SELECT count(*) as cnt FROM admin_departments WHERE tenant_id = $1 AND parent_id = $2')) {
          return { rows: [{ cnt: '0' }] };
        }
        if (sql.includes('SELECT DISTINCT member_id FROM admin_member_departments WHERE tenant_id = $1 AND dept_id = $2')) {
          return { rows: [{ member_id: 'm_sec' }, { member_id: 'm_alone' }] };
        }
        if (sql.includes('SELECT is_primary FROM admin_member_departments WHERE tenant_id = $1 AND member_id = $2 AND dept_id = $3')) {
          if (params[1] === 'm_sec') return { rows: [{ is_primary: false }] };
          return { rows: [{ is_primary: true }] };
        }
        if (sql.includes('SELECT dept_id FROM admin_member_departments WHERE tenant_id = $1 AND member_id = $2 AND dept_id != $3')) {
          return { rows: [] }; // no replacement
        }
        if (sql.includes('DELETE FROM admin_departments WHERE tenant_id = $1 AND id = $2 RETURNING id')) {
          return { rows: [{ id: params[1] }] };
        }
      },
    });
    const deptDelEdge = new DepartmentService({ connect: async () => clientDelEdge }, mockPermissionService);
    const delEdgeRes = await deptDelEdge.delete('t1', 'd_edge', {});
    assert.equal(delEdgeRes.success, true);
  }

  // 8. Member and Role association methods on DepartmentService
  {
    let client = createMockClient({
      query: async (sql, params) => {
        if (sql.includes('FROM admin_member_departments md') && sql.includes('JOIN admin_memberships m')) {
          return { rows: [{ member_id: 'm1', name: 'Member 1', is_primary: true }] };
        }
        if (sql.includes('SELECT id, path FROM admin_departments WHERE tenant_id = $1 AND id = $2')) {
          if (params[1] === 'd_404') return { rows: [] };
          return { rows: [{ id: params[1], path: `/${params[1]}/` }] };
        }
        if (sql.includes('SELECT id FROM admin_departments WHERE tenant_id = $1 AND id = $2 FOR UPDATE')) {
          if (params[1] === 'd_404') return { rows: [] };
          return { rows: [{ id: params[1] }] };
        }
        if (sql.includes('SELECT id FROM admin_memberships WHERE tenant_id = $1 AND id = $2')) {
          if (params[1] === 'm_404') return { rows: [] };
          return { rows: [{ id: params[1] }] };
        }
        if (sql.includes('SELECT is_primary FROM admin_member_departments WHERE tenant_id = $1 AND member_id = $2 AND dept_id = $3')) {
          if (params[1] === 'm_already') return { rows: [{ is_primary: true }] };
          if (params[1] === 'm_not_found') return { rows: [] };
          return { rows: [{ is_primary: true }] };
        }
        if (sql.includes('SELECT count(*) as cnt FROM admin_member_departments WHERE tenant_id = $1 AND member_id = $2 AND dept_id != $3')) {
          if (params[1] === 'm_has_others') return { rows: [{ cnt: '1' }] };
          return { rows: [{ cnt: '0' }] };
        }
        if (sql.includes('SELECT count(*) as cnt FROM admin_member_departments WHERE tenant_id = $1 AND member_id = $2')) {
          return { rows: [{ cnt: '0' }] }; // first affiliation
        }
        if (sql.includes('FROM admin_department_roles dr') && sql.includes('JOIN admin_roles r')) {
          return { rows: [{ role_id: 'r1', role_name: 'Role 1', is_super_admin: false }] };
        }
        if (sql.includes('SELECT id, is_super_admin FROM admin_roles WHERE tenant_id = $1 AND id = ANY')) {
          if (params[1].includes('r_super')) return { rows: [{ id: 'r_super', is_super_admin: true }] };
          return { rows: [{ id: 'r1', is_super_admin: false }] };
        }
        if (sql.includes('SELECT DISTINCT permission FROM admin_role_permissions')) {
          return { rows: [{ permission: 'org:department:manage' }] };
        }
      },
    });
    const deptService = new DepartmentService({ connect: async () => client }, mockPermissionService);

    // getMembers (default includeSubtree + only current)
    const mems = await deptService.getMembers('t1', 'd1');
    assert.equal(mems.length, 1);
    assert.equal(mems[0].member_id, 'm1');
    const directMems = await deptService.getMembers('t1', 'd1', { includeSubtree: false });
    assert.equal(directMems.length, 1);
    assert.equal(directMems[0].member_id, 'm1');

    // addMember: dept 404
    await assert.rejects(async () => {
      await deptService.addMember('t1', 'd_404', 'm1');
    }, /部门不存在/);

    // addMember: member 404
    await assert.rejects(async () => {
      await deptService.addMember('t1', 'd1', 'm_404');
    }, /成员不存在/);

    // addMember: first member auto primary
    const addRes1 = await deptService.addMember('t1', 'd1', 'm_first', 'Engineer', undefined, { isSuperAdmin: true });
    assert.equal(addRes1.success, true);

    // addMember: existing affiliation preserves primary if undefined
    const addRes2 = await deptService.addMember('t1', 'd1', 'm_already', 'Manager', undefined, { isSuperAdmin: true });
    assert.equal(addRes2.success, true);

    // removeMember: affiliation not found
    const rem1 = await deptService.removeMember('t1', 'd1', 'm_not_found');
    assert.equal(rem1.success, true);

    // removeMember: primary dept with other affiliations -> throws
    await assert.rejects(async () => {
      await deptService.removeMember('t1', 'd1', 'm_has_others');
    }, /请先指定新的主部门，再移除当前主部门任职/);

    // removeMember: primary dept with no other affiliations -> success
    const rem2 = await deptService.removeMember('t1', 'd1', 'm1');
    assert.equal(rem2.success, true);

    // getRoles (default includeSubtree + only current)
    const roles = await deptService.getRoles('t1', 'd1');
    assert.equal(roles.length, 1);
    assert.equal(roles[0].role_id, 'r1');
    const directRoles = await deptService.getRoles('t1', 'd1', { includeSubtree: false });
    assert.equal(directRoles.length, 1);
    assert.equal(directRoles[0].role_id, 'r1');

    // setRoles: dept 404
    await assert.rejects(async () => {
      await deptService.setRoles('t1', 'd_404', ['r1'], { isSuperAdmin: true });
    }, /部门不存在/);

    // setRoles: superAdmin role assigned by non-superAdmin -> throws
    await assert.rejects(async () => {
      await deptService.setRoles('t1', 'd1', ['r_super'], { isSuperAdmin: false });
    }, /超级管理员角色仅限超管分配/);

    // setRoles: success with role filtering
    const setRes = await deptService.setRoles('t1', 'd1', ['r1', '  ', null], { isSuperAdmin: true });
    assert.equal(setRes.success, true);

    // addMember with null path, no roles, explicit isPrimary false, operator without permissions
    let clientAddEdge = createMockClient({
      query: async (sql, params) => {
        if (sql.includes('SELECT id, path FROM admin_departments WHERE tenant_id = $1 AND id = $2')) {
          return { rows: [{ id: 'd_nullpath', path: null }] };
        }
        if (sql.includes('SELECT id FROM admin_departments WHERE tenant_id = $1 AND id = $2 FOR UPDATE')) {
          return { rows: [{ id: 'd_nullpath' }] };
        }
        if (sql.includes('SELECT id FROM admin_memberships WHERE tenant_id = $1 AND id = $2')) {
          return { rows: [{ id: 'm_add' }] };
        }
        if (sql.includes('admin_department_roles dr')) return { rows: [] };
        if (sql.includes('SELECT is_primary FROM admin_member_departments WHERE tenant_id = $1 AND member_id = $2 AND dept_id = $3')) {
          return { rows: [] };
        }
        if (sql.includes('SELECT count(*) as cnt FROM admin_member_departments WHERE tenant_id = $1 AND member_id = $2')) {
          return { rows: [{ cnt: '2' }] }; // not first
        }
        if (sql.includes('INSERT INTO admin_member_departments')) return { rows: [] };
      },
    });
    const deptAddEdge = new DepartmentService({ connect: async () => clientAddEdge }, mockPermissionService);
    const addEdgeRes = await deptAddEdge.addMember('t1', 'd_nullpath', 'm_add', 'Staff', false, { isSuperAdmin: false });
    assert.equal(addEdgeRes.success, true);

    // setRoles with undefined roleIds and operator without permissions
    let clientRolesEdge = createMockClient({
      query: async (sql, params) => {
        if (sql.includes('SELECT id FROM admin_departments WHERE tenant_id = $1 AND id = $2 FOR UPDATE')) {
          return { rows: [{ id: 'd_roles' }] };
        }
        if (sql.includes('DELETE FROM admin_department_roles')) return { rows: [] };
      },
    });
    const deptRolesEdge = new DepartmentService({ connect: async () => clientRolesEdge }, mockPermissionService);
    const setEdgeRes = await deptRolesEdge.setRoles('t1', 'd_roles', undefined, { isSuperAdmin: false });
    assert.equal(setEdgeRes.success, true);
  }

  console.log('  ✓ SUITE 4: DepartmentService 拓扑与反提权防御全分支覆盖通过');
}

// ==============================================================================
// SUITE 5: UserGroupService (Group Management & Anti-Escalation)
// ==============================================================================
console.log('>>> [SUITE 5] UserGroupService (Group Management & Anti-Escalation)');

{
  const createMockClient = (customHandlers = {}) => {
    return {
      query: async (sql, params = []) => {
        if (customHandlers.query) {
          const custom = await customHandlers.query(sql, params);
          if (custom !== undefined) return custom;
        }
        if (sql.includes('BEGIN') || sql.includes('COMMIT') || sql.includes('ROLLBACK') || sql.includes('set_config')) {
          return { rows: [] };
        }
        return { rows: [] };
      },
      release: () => {},
    };
  };

  const mockPermissionService = {
    validateGrantablePermissions: (opPerms, isSuper, permCodes) => {
      if (permCodes.includes('forbidden:perm')) throw new BusinessException('FORBIDDEN', '权限不足', 403);
    },
  };

  // 1. list & getById
  {
    let client = createMockClient({
      query: async (sql, params) => {
        if (sql.includes('FROM admin_user_groups ug')) {
          return {
            rows: [
              {
                id: 'g1',
                code: 'GRP1',
                name: 'Group 1',
                description: 'First Group',
                is_active: true,
                memberCount: '5',
                roleCount: '2',
                created_at: new Date(),
                updated_at: new Date(),
              },
              {
                id: 'g2',
                code: 'GRP2',
                name: 'Group 2',
                is_active: false,
                memberCount: null,
                roleCount: null,
                created_at: new Date(),
                updated_at: new Date(),
              },
            ],
          };
        }
        if (sql.includes('SELECT * FROM admin_user_groups WHERE tenant_id = $1 AND id = $2')) {
          if (params[1] === 'g_found') return { rows: [{ id: 'g_found', name: 'Found' }] };
          return { rows: [] };
        }
      },
    });

    const groupService = new UserGroupService({ connect: async () => client }, mockPermissionService);

    const list1 = await groupService.list('t1');
    assert.equal(list1.length, 2);
    assert.equal(list1[0].memberCount, 5);
    assert.equal(list1[1].memberCount, 0);
    assert.equal(list1[1].roleCount, 0);

    const list2 = await groupService.list('t1', { keyword: 'Grp' });
    assert.equal(list2.length, 2);

    const gFound = await groupService.getById('t1', 'g_found');
    assert.equal(gFound.id, 'g_found');

    await assert.rejects(async () => {
      await groupService.getById('t1', 'g_404');
    }, /用户组不存在/);
  }

  // 2. create, update, delete
  {
    let client = createMockClient({
      query: async (sql, params) => {
        if (sql.includes('SELECT id FROM admin_user_groups WHERE tenant_id = $1 AND code = $2') && !sql.includes('AND id !=')) {
          if (params[1] === 'EXISTING_CODE') return { rows: [{ id: 'g_old' }] };
          return { rows: [] };
        }
        if (sql.includes('INSERT INTO admin_user_groups')) {
          return { rows: [{ id: 'g_created', code: params[2], name: params[3] }] };
        }
        if (sql.includes('SELECT * FROM admin_user_groups WHERE tenant_id = $1 AND id = $2 FOR UPDATE')) {
          if (params[1] === 'g_404') return { rows: [] };
          if (params[1] === 'g_inactive') return { rows: [{ id: 'g_inactive', code: 'OLD', is_active: false }] };
          return { rows: [{ id: 'g_up', code: 'OLD', is_active: true }] };
        }
        if (sql.includes('SELECT id FROM admin_user_groups WHERE tenant_id = $1 AND code = $2 AND id != $3')) {
          if (params[1] === 'CONFLICT_CODE') return { rows: [{ id: 'g_other' }] };
          return { rows: [] };
        }
        if (sql.includes('FROM admin_user_group_roles ugr')) {
          if (params[1] === 'g_inactive_super') return { rows: [{ role_id: 'r_super', is_super_admin: true }] };
          return { rows: [{ role_id: 'r_ok', is_super_admin: false }] };
        }
        if (sql.includes('admin_role_permissions')) {
          return { rows: [{ permission: 'org:group:view' }] };
        }
        if (sql.includes('UPDATE admin_user_groups')) {
          return { rows: [{ id: params[7], name: params[0] || 'Updated' }] };
        }
        if (sql.includes('DELETE FROM admin_user_groups WHERE tenant_id = $1 AND id = $2 RETURNING id')) {
          if (params[1] === 'g_404') return { rows: [] };
          return { rows: [{ id: params[1] }] };
        }
      },
    });

    const groupService = new UserGroupService({ connect: async () => client }, mockPermissionService);

    // create: conflict
    await assert.rejects(async () => {
      await groupService.create('t1', { code: 'EXISTING_CODE', name: 'G' }, {});
    }, /已被占用/);

    // create: success
    const created = await groupService.create('t1', {
      code: 'NEW_CODE',
      name: 'New Group',
      description: 'Desc',
      i18nName: { zh: '新组' },
    }, { operatorMemberId: 'op1' });
    assert.equal(created.id, 'g_created');

    // update: 404
    await assert.rejects(async () => {
      await groupService.update('t1', 'g_404', {}, {});
    }, /用户组不存在/);

    // update: code conflict
    await assert.rejects(async () => {
      await groupService.update('t1', 'g_up', { code: 'CONFLICT_CODE' }, {});
    }, /已被占用/);

    // update: anti-escalation reactivation with superAdmin role -> throws
    let clientSuperGrp = createMockClient({
      query: async (sql, params) => {
        if (sql.includes('FOR UPDATE')) return { rows: [{ id: 'g_in', is_active: false, code: 'OLD' }] };
        if (sql.includes('FROM admin_user_group_roles ugr')) return { rows: [{ role_id: 'r_s', is_super_admin: true }] };
      },
    });
    const groupServiceSuper = new UserGroupService({ connect: async () => clientSuperGrp }, mockPermissionService);
    await assert.rejects(async () => {
      await groupServiceSuper.update('t1', 'g_in', { isActive: true }, { isSuperAdmin: false });
    }, /禁止恢复包含超级管理员角色的用户组/);

    // update: success
    const up = await groupService.update('t1', 'g_up', {
      name: 'Renamed Group',
      code: 'OLD',
      description: 'New Desc',
      i18nName: { zh: '更名组' },
    }, { operatorMemberId: 'op1' });
    assert.equal(up.name, 'Renamed Group');

    // delete: 404
    await assert.rejects(async () => {
      await groupService.delete('t1', 'g_404');
    }, /用户组不存在/);

    // delete: success
    const del = await groupService.delete('t1', 'g_del');
    assert.equal(del.success, true);
  }

  // 3. getMembers, addMember, removeMember, getRoles, setRoles
  {
    let client = createMockClient({
      query: async (sql, params) => {
        if (sql.includes('FROM admin_member_groups mg')) {
          return { rows: [{ memberId: 'm1', name: 'Member 1' }] };
        }
        if (sql.includes('SELECT id FROM admin_user_groups WHERE tenant_id = $1 AND id = $2 FOR UPDATE')) {
          if (params[1] === 'g_404') return { rows: [] };
          return { rows: [{ id: params[1] }] };
        }
        if (sql.includes('SELECT id FROM admin_memberships WHERE tenant_id = $1 AND id = $2')) {
          if (params[1] === 'm_404') return { rows: [] };
          return { rows: [{ id: params[1] }] };
        }
        if (sql.includes('FROM admin_user_group_roles ugr') && sql.includes('JOIN admin_roles r')) {
          if (params[1] === 'g_super') return { rows: [{ role_id: 'r_s', roleId: 'r_s', roleName: 'Super', is_super_admin: true }] };
          return { rows: [{ role_id: 'r1', roleId: 'r1', roleName: 'Role 1', is_super_admin: false }] };
        }
        if (sql.includes('SELECT id, is_super_admin FROM admin_roles WHERE tenant_id = $1 AND id = ANY')) {
          if (params[1].includes('r_super')) return { rows: [{ id: 'r_super', is_super_admin: true }] };
          return { rows: [{ id: 'r1', is_super_admin: false }] };
        }
        if (sql.includes('SELECT DISTINCT permission FROM admin_role_permissions')) {
          return { rows: [{ permission: 'org:group:manage' }] };
        }
      },
    });

    const groupService = new UserGroupService({ connect: async () => client }, mockPermissionService);

    // getMembers
    const mems = await groupService.getMembers('t1', 'g1');
    assert.equal(mems.length, 1);
    assert.equal(mems[0].memberId, 'm1');

    // addMember: group 404
    await assert.rejects(async () => {
      await groupService.addMember('t1', 'g_404', 'm1');
    }, /用户组不存在/);

    // addMember: member 404
    await assert.rejects(async () => {
      await groupService.addMember('t1', 'g1', 'm_404');
    }, /成员不存在/);

    // addMember: anti-escalation with superAdmin role -> throws
    await assert.rejects(async () => {
      await groupService.addMember('t1', 'g_super', 'm1', { isSuperAdmin: false });
    }, /禁止将成员加入包含超级管理员角色的用户组/);

    // addMember: success
    const add = await groupService.addMember('t1', 'g1', 'm1', { isSuperAdmin: true });
    assert.equal(add.success, true);

    // removeMember: success
    const rem = await groupService.removeMember('t1', 'g1', 'm1');
    assert.equal(rem.success, true);

    // getRoles
    const roles = await groupService.getRoles('t1', 'g1');
    assert.equal(roles.length, 1);
    assert.equal(roles[0].roleId, 'r1');

    // setRoles: group 404
    await assert.rejects(async () => {
      await groupService.setRoles('t1', 'g_404', ['r1'], { isSuperAdmin: true });
    }, /用户组不存在/);

    // setRoles: superAdmin role by non-superAdmin -> throws
    await assert.rejects(async () => {
      await groupService.setRoles('t1', 'g1', ['r_super'], { isSuperAdmin: false });
    }, /超级管理员角色仅限超管分配/);

    // setRoles: success with role filtering
    const setRes = await groupService.setRoles('t1', 'g1', ['r1', '  ', ''], { isSuperAdmin: true });
    assert.equal(setRes.success, true);

    // UserGroup update reactivation as superAdmin, reactivation with no roles, code conflict, operator without permissions
    let clientGrpEdge = createMockClient({
      query: async (sql, params) => {
        if (sql.includes('FOR UPDATE')) return { rows: [{ id: 'g_edge', code: 'OLD', is_active: false }] };
        if (sql.includes('FROM admin_user_group_roles ugr')) return { rows: [] };
        if (sql.includes('UPDATE admin_user_groups')) return { rows: [{ id: 'g_edge', name: 'Updated' }] };
      },
    });
    const grpEdgeService = new UserGroupService({ connect: async () => clientGrpEdge }, mockPermissionService);
    const upEdge1 = await grpEdgeService.update('t1', 'g_edge', { isActive: true }, { isSuperAdmin: true });
    assert.equal(upEdge1.id, 'g_edge');
    const upEdge2 = await grpEdgeService.update('t1', 'g_edge', { isActive: true }, { isSuperAdmin: false });
    assert.equal(upEdge2.id, 'g_edge');

    // addMember with no roles, operator without permissions
    let clientGrpAddNoRoles = createMockClient({
      query: async (sql, params) => {
        if (sql.includes('FOR UPDATE')) return { rows: [{ id: 'g_noroles' }] };
        if (sql.includes('SELECT id FROM admin_memberships')) return { rows: [{ id: 'm1' }] };
        if (sql.includes('FROM admin_user_group_roles ugr')) return { rows: [] };
        if (sql.includes('INSERT INTO admin_member_groups')) return { rows: [] };
      },
    });
    const grpAddNoRolesService = new UserGroupService({ connect: async () => clientGrpAddNoRoles }, mockPermissionService);
    const addGrpNoRoles = await grpAddNoRolesService.addMember('t1', 'g_noroles', 'm1', { isSuperAdmin: false });
    assert.equal(addGrpNoRoles.success, true);

    // setRoles with undefined roleIds
    let clientGrpRolesUndef = createMockClient({
      query: async (sql, params) => {
        if (sql.includes('FOR UPDATE')) return { rows: [{ id: 'g_undef' }] };
        if (sql.includes('DELETE FROM admin_user_group_roles')) return { rows: [] };
      },
    });
    const grpRolesUndefService = new UserGroupService({ connect: async () => clientGrpRolesUndef }, mockPermissionService);
    const setGrpUndef = await grpRolesUndefService.setRoles('t1', 'g_undef', undefined, { isSuperAdmin: false });
    assert.equal(setGrpUndef.success, true);
  }

  console.log('  ✓ SUITE 5: UserGroupService 用户组生命周期与反提权防御断言通过');
}

// ==============================================================================
// SUITE 6: RoleMembershipResolver (OrgContextSPI Implementations)
// ==============================================================================
console.log('>>> [SUITE 6] RoleMembershipResolver (OrgContextSPI Implementations)');

{
  const createMockClient = (customHandlers = {}) => {
    return {
      query: async (sql, params = []) => {
        if (customHandlers.query) {
          const custom = await customHandlers.query(sql, params);
          if (custom !== undefined) return custom;
        }
        if (sql.includes('BEGIN') || sql.includes('COMMIT') || sql.includes('ROLLBACK') || sql.includes('set_config')) {
          return { rows: [] };
        }
        return { rows: [] };
      },
      release: () => {},
    };
  };

  const mockOrgRoleService = {
    resolveAdditionalRoleIds: async (mid, tid) => ['role_derived_1'],
  };

  // 1. resolveRoleMembers
  {
    let client = createMockClient({
      query: async (sql, params) => {
        if (sql.includes('FROM admin_roles WHERE tenant_id = $1 AND (id = $2 OR code = $2 OR id = $3 OR code = $3)')) {
          if (params[1] === 'role:inactive' || params[2] === 'inactive') return { rows: [{ id: 'r_inact', status: 'disabled' }] };
          if (params[1] === 'role:404' || params[2] === '404') return { rows: [] };
          return { rows: [{ id: 'r_active', status: 'active' }] };
        }
        if (sql.includes('FROM admin_role_assignments WHERE tenant_id = $1 AND role_id = $2')) {
          return { rows: [{ member_id: 'm_direct' }] };
        }
        if (sql.includes('FROM admin_user_group_roles ugr')) {
          return { rows: [{ member_id: 'm_group' }] };
        }
        if (sql.includes('FROM admin_department_roles dr') && sql.includes('JOIN admin_departments d')) {
          return { rows: [{ dept_id: 'd_bound', path: '/d_root/d_bound/' }] };
        }
        if (sql.includes('SELECT id, path, is_active FROM admin_departments WHERE tenant_id = $1')) {
          return {
            rows: [
              { id: 'd_root', path: '/d_root/', is_active: true },
              { id: 'd_bound', path: '/d_root/d_bound/', is_active: true },
              { id: 'd_sub', path: '/d_root/d_bound/d_sub/', is_active: true },
              { id: 'd_nullpath', path: null, is_active: true },
              { id: 'd_dead_root', path: '/d_dead_root/', is_active: false },
              { id: 'd_dead_sub', path: '/d_dead_root/d_dead_sub/', is_active: true },
            ],
          };
        }
        if (sql.includes('FROM admin_member_departments md') && sql.includes('JOIN admin_departments d')) {
          return {
            rows: [
              { member_id: 'm_dept_active', path: '/d_root/d_bound/d_sub/' },
              { member_id: 'm_dept_nullpath', path: null },
              { member_id: 'm_dept_inactive_chain', path: '/d_dead_root/d_dead_sub/' },
              { member_id: 'm_dept_unrelated', path: '/d_unrelated/' },
            ],
          };
        }
        if (sql.includes('FROM admin_memberships m') && sql.includes('JOIN admin_accounts a')) {
          // final active filter: m_direct, m_group, m_dept_active
          const cand = params[1] || [];
          return {
            rows: cand.filter((id) => id !== 'm_unrelated').map((id) => ({ id })),
          };
        }
      },
    });

    const resolver = new RoleMembershipResolver({ connect: async () => client }, undefined, mockOrgRoleService);

    // Empty role ref
    assert.deepEqual(await resolver.resolveRoleMembers('', 't1'), []);
    assert.deepEqual(await resolver.resolveRoleMembers(null, 't1'), []);

    // 404 or inactive role
    assert.deepEqual(await resolver.resolveRoleMembers('role:404', 't1'), []);
    assert.deepEqual(await resolver.resolveRoleMembers('role:inactive', 't1'), []);

    // Active role with tx provided
    const mockTx = {
      query: client.query,
    };
    const members = await resolver.resolveRoleMembers('role:active', 't1', { tx: mockTx });
    assert.deepEqual(members.sort(), ['m_direct', 'm_group', 'm_dept_active'].sort());

    // Candidate members empty
    let clientEmptyCand = createMockClient({
      query: async (sql) => {
        if (sql.includes('FROM admin_roles')) return { rows: [{ id: 'r_empty', status: 'active' }] };
        return { rows: [] };
      },
    });
    const resolverEmpty = new RoleMembershipResolver({ connect: async () => clientEmptyCand }, undefined, mockOrgRoleService);
    assert.deepEqual(await resolverEmpty.resolveRoleMembers('role:empty', 't1'), []);
  }

  // 2. resolveDeptMembers
  {
    let client = createMockClient({
      query: async (sql, params) => {
        if (sql.includes('SELECT id, path, is_active FROM admin_departments WHERE tenant_id = $1')) {
          return {
            rows: [
              { id: 'd_root', path: '/d_root/', is_active: true },
              { id: 'd_child', path: '/d_root/d_child/', is_active: true },
              { id: 'd_other_active', path: '/d_other_active/', is_active: true },
              { id: 'd_nopath_row', path: null, is_active: true },
              { id: 'd_inactive_p', path: '/d_inact/', is_active: false },
              { id: 'd_inactive_c', path: '/d_inact/d_c/', is_active: true },
            ],
          };
        }
        if (sql.includes('FROM admin_member_departments md') && sql.includes('JOIN admin_memberships m')) {
          const reqDepts = params[1] || [];
          if (reqDepts.includes('d_root') && reqDepts.includes('d_child')) {
            return { rows: [{ member_id: 'm_root' }, { member_id: 'm_child' }] };
          }
          if (reqDepts.includes('d_root')) {
            return { rows: [{ member_id: 'm_root' }] };
          }
          return { rows: [] };
        }
      },
    });

    const resolver = new RoleMembershipResolver({ connect: async () => client }, undefined, mockOrgRoleService);

    // Empty depts
    assert.deepEqual(await resolver.resolveDeptMembers([], 't1'), []);

    // Inactive path
    assert.deepEqual(await resolver.resolveDeptMembers(['d_inactive_c', 'd_unknown'], 't1'), []);

    // Single dept (includeSubtree: false)
    const single = await resolver.resolveDeptMembers(['d_root'], 't1', { includeSubtree: false });
    assert.deepEqual(single, ['m_root']);

    // Subtree (includeSubtree: true)
    const sub = await resolver.resolveDeptMembers(['d_root'], 't1', { includeSubtree: true });
    assert.deepEqual(sub.sort(), ['m_root', 'm_child'].sort());
  }

  // 3. resolveGroupMembers
  {
    let client = createMockClient({
      query: async (sql, params) => {
        if (sql.includes('SELECT id, is_active FROM admin_user_groups WHERE tenant_id = $1 AND id = $2')) {
          if (params[1] === 'g_act') return { rows: [{ id: 'g_act', is_active: true }] };
          if (params[1] === 'g_inact') return { rows: [{ id: 'g_inact', is_active: false }] };
          return { rows: [] };
        }
        if (sql.includes('FROM admin_member_groups mg')) {
          return { rows: [{ member_id: 'm_grp_1' }] };
        }
      },
    });

    const resolver = new RoleMembershipResolver({ connect: async () => client }, undefined, mockOrgRoleService);

    assert.deepEqual(await resolver.resolveGroupMembers('g_404', 't1'), []);
    assert.deepEqual(await resolver.resolveGroupMembers('g_inact', 't1'), []);
    assert.deepEqual(await resolver.resolveGroupMembers('g_act', 't1'), ['m_grp_1']);
  }

  // 4. resolveLeaderMember
  {
    let client = createMockClient({
      query: async (sql, params) => {
        if (sql.includes('SELECT id, path, head_member_id, is_active FROM admin_departments WHERE tenant_id = $1 AND id = $2')) {
          if (params[1] === 'd_inact') return { rows: [{ id: 'd_inact', is_active: false }] };
          if (params[1] === 'd_head_act') return { rows: [{ id: 'd_head_act', path: '/d_head_act/', head_member_id: 'm_head_act', is_active: true }] };
          if (params[1] === 'd_head_inact') return { rows: [{ id: 'd_head_inact', path: '/d_root/d_head_inact/', head_member_id: 'm_head_inact', is_active: true }] };
          if (params[1] === 'd_no_head') return { rows: [{ id: 'd_no_head', path: '/d_ancestor/d_no_head/', head_member_id: null, is_active: true }] };
          if (params[1] === 'd_root_no_parent') return { rows: [{ id: 'd_root_no_parent', path: '/d_root_no_parent/', head_member_id: null, is_active: true }] };
          if (params[1] === 'd_nullpath') return { rows: [{ id: 'd_nullpath', path: null, head_member_id: null, is_active: true }] };
          if (params[1] === 'd_dead_ancestor_leaf') return { rows: [{ id: 'd_dead_ancestor_leaf', path: '/d_dead_p/d_dead_ancestor_leaf/', head_member_id: null, is_active: true }] };
          return { rows: [] };
        }
        if (sql.includes('FROM admin_memberships m') && sql.includes('JOIN admin_accounts a') && sql.includes('m.id = $2')) {
          if (params[1] === 'm_head_act') return { rows: [{ id: 'm_head_act' }] };
          if (params[1] === 'm_ancestor_head') return { rows: [{ id: 'm_ancestor_head' }] };
          return { rows: [] };
        }
        if (sql.includes('SELECT id, head_member_id, is_active FROM admin_departments WHERE tenant_id = $1 AND id = ANY')) {
          return {
            rows: [
              { id: 'd_root', head_member_id: 'm_ancestor_head', is_active: true },
              { id: 'd_ancestor', head_member_id: 'm_ancestor_head', is_active: true },
              { id: 'd_dead_p', head_member_id: 'm_dead_p_head', is_active: false },
            ],
          };
        }
      },
    });

    const resolver = new RoleMembershipResolver({ connect: async () => client }, undefined, mockOrgRoleService);

    // Inactive dept
    assert.equal(await resolver.resolveLeaderMember('d_inact', 't1'), null);

    // Direct active head
    assert.equal(await resolver.resolveLeaderMember('d_head_act', 't1'), 'm_head_act');

    // Inactive head without recursiveUp
    assert.equal(await resolver.resolveLeaderMember('d_head_inact', 't1', { recursiveUp: false }), null);

    // Inactive head with recursiveUp -> found ancestor active head
    assert.equal(await resolver.resolveLeaderMember('d_head_inact', 't1', { recursiveUp: true }), 'm_ancestor_head');

    // No head at root dept (no parents)
    assert.equal(await resolver.resolveLeaderMember('d_root_no_parent', 't1', { recursiveUp: true }), null);
    assert.equal(await resolver.resolveLeaderMember('d_nullpath', 't1', { recursiveUp: true }), null);

    // Dead ancestor in path breaks upward search
    assert.equal(await resolver.resolveLeaderMember('d_dead_ancestor_leaf', 't1', { recursiveUp: true }), null);
  }

  // 5. resolveStarterDeptHeads
  {
    let client = createMockClient({
      query: async (sql, params) => {
        if (sql.includes('SELECT primary_dept_id FROM admin_memberships')) {
          if (params[0] === 'starter_no_dept') return { rows: [] };
          return { rows: [{ primary_dept_id: 'dept_p' }] };
        }
        if (sql.includes('SELECT dept_id FROM admin_member_departments WHERE member_id = $1 AND tenant_id = $2 AND is_primary = true')) {
          if (params[0] === 'starter_no_dept') return { rows: [] };
          return { rows: [{ dept_id: 'dept_p' }] };
        }
        if (sql.includes('SELECT dept_id FROM admin_member_departments WHERE member_id = $1 AND tenant_id = $2')) {
          if (params[0] === 'starter_no_dept') return { rows: [] };
          return { rows: [{ dept_id: 'dept_p' }, { dept_id: 'dept_sec' }] };
        }
        if (sql.includes('SELECT d.id, d.name,')) {
          return {
            rows: [
              { id: 'dept_p', name: 'Primary Dept', head: 'm_head_1' },
              { id: 'dept_sec', name: 'Secondary Dept', head: null },
            ],
          };
        }
      },
    });

    const resolver = new RoleMembershipResolver({ connect: async () => client }, undefined, mockOrgRoleService);

    // Starter with no depts
    const rNoDept = await resolver.resolveStarterDeptHeads('starter_no_dept', 't1');
    assert.deepEqual(rNoDept.warnings, ['starter.noDept']);

    // Scope primary
    const rPrimary = await resolver.resolveStarterDeptHeads('starter_1', 't1', { scope: 'primary' });
    assert.deepEqual(rPrimary.headMemberIds, ['m_head_1']);

    // Scope all
    const rAll = await resolver.resolveStarterDeptHeads('starter_1', 't1', { scope: 'all' });
    assert.deepEqual(rAll.headMemberIds, ['m_head_1']);
    assert.deepEqual(rAll.warnings, ['dept.noHead:Secondary Dept']);
  }

  // 6. isMemberInDept, resolveMemberGroupIds, SPI shortcuts
  {
    let client = createMockClient({
      query: async (sql, params) => {
        if (sql.includes('SELECT 1 FROM admin_memberships m')) {
          if (params[2].includes('d_in')) return { rows: [{ '?column?': 1 }] };
          return { rows: [] };
        }
        if (sql.includes('FROM admin_memberships m') && sql.includes('JOIN admin_accounts a') && sql.includes('m.id = $2')) {
          if (params[1] === 'm_dead') return { rows: [] };
          return { rows: [{ id: params[1] }] };
        }
        if (sql.includes('FROM admin_member_groups mg') && sql.includes('JOIN admin_user_groups ug')) {
          return { rows: [{ group_id: 'g1' }] };
        }
        if (sql.includes('FROM admin_role_assignments ra') && sql.includes('JOIN admin_roles r')) {
          return { rows: [{ role_id: 'r_direct_1' }] };
        }
      },
    });

    const resolver = new RoleMembershipResolver({ connect: async () => client }, undefined, mockOrgRoleService);

    // isMemberInDept
    assert.equal(await resolver.isMemberInDept('m1', [], 't1'), false);
    assert.equal(await resolver.isMemberInDept('m1', ['d_in'], 't1'), true);
    assert.equal(await resolver.isMemberInDept('m1', ['d_out'], 't1'), false);

    // resolveMemberGroupIds
    assert.deepEqual(await resolver.resolveMemberGroupIds('m_dead', 't1'), []);
    const gIds = await resolver.resolveMemberGroupIds('m_active', 't1');
    assert.deepEqual(gIds.sort(), ['g1', 'r_direct_1', 'role_derived_1'].sort());

    // resolveMemberIdsByDepts
    let deptClient = createMockClient({
      query: async (sql) => {
        if (sql.includes('SELECT id, path, is_active FROM admin_departments')) {
          return { rows: [{ id: 'd1', path: '/d1/', is_active: true }] };
        }
        if (sql.includes('admin_member_departments md')) {
          return { rows: [{ member_id: 'm1' }] };
        }
      },
    });
    const resolverDepts = new RoleMembershipResolver({ connect: async () => deptClient }, undefined, mockOrgRoleService);
    const mByDept = await resolverDepts.resolveMemberIdsByDepts(['d1'], 't1', { includeSubDepts: true });
    assert.deepEqual(mByDept, ['m1']);

    // resolveMemberIdsByGroups
    let grpClient = createMockClient({
      query: async (sql) => {
        if (sql.includes('SELECT id, is_active FROM admin_user_groups')) return { rows: [{ id: 'g1', is_active: true }] };
        if (sql.includes('admin_member_groups mg')) return { rows: [{ member_id: 'm_grp' }] };
      },
    });
    const resolverGroups = new RoleMembershipResolver({ connect: async () => grpClient }, undefined, mockOrgRoleService);
    const mByGroup = await resolverGroups.resolveMemberIdsByGroups(['g1'], 't1');
    assert.deepEqual(mByGroup, ['m_grp']);

    // loadMemberOrgHierarchy
    const hierarchy = await resolver.loadMemberOrgHierarchy('m_active', 't1');
    assert.deepEqual(hierarchy.groupIds.sort(), ['g1', 'r_direct_1', 'role_derived_1'].sort());
  }

  console.log('  ✓ SUITE 6: RoleMembershipResolver OrgContextSPI 契约与逆向寻址全分支覆盖通过');
}

// ==============================================================================
// SUITE 7: MemberExtensionListener (Affiliations CRUD & Anti-Escalation)
// ==============================================================================
console.log('>>> [SUITE 7] MemberExtensionListener (Affiliations CRUD & Anti-Escalation)');

{
  const createMockClient = (customHandlers = {}) => {
    return {
      query: async (sql, params = []) => {
        if (customHandlers.query) {
          const custom = await customHandlers.query(sql, params);
          if (custom !== undefined) return custom;
        }
        if (sql.includes('BEGIN') || sql.includes('COMMIT') || sql.includes('ROLLBACK') || sql.includes('set_config')) {
          return { rows: [] };
        }
        return { rows: [] };
      },
      release: () => {},
    };
  };

  // 1. saveMemberAffiliations
  {
    const listener = new MemberExtensionListener(null);

    // payload undefined -> no-op
    await listener.saveMemberAffiliations({}, 't1', 'm1', undefined);

    // Permission forbidden: operator lacks org:department:manage
    await assert.rejects(async () => {
      await listener.saveMemberAffiliations({}, 't1', 'm1', { affiliations: [] }, ['some:other:perm'], false);
    }, /缺少管理部门架构与成员任职的必要权限/);

    // Empty affiliations -> clears records (client)
    let clientCleared = false;
    let clientEmpty = createMockClient({
      query: async (sql) => {
        if (sql.includes('DELETE FROM admin_member_departments')) clientCleared = true;
      },
    });
    await listener.saveMemberAffiliations(clientEmpty, 't1', 'm1', { affiliations: [] }, ['org:department:manage'], false);
    assert.equal(clientCleared, true);

    // Empty affiliations -> clears records (store)
    let storeDeleted = false;
    let mockStore = {
      delete: async () => { storeDeleted = true; },
      findMany: async () => [],
      insert: async () => {},
    };
    await listener.saveMemberAffiliations(mockStore, 't1', 'm1', { affiliations: [] }, ['org:department:manage'], false);
    assert.equal(storeDeleted, true);

    // Invalid primaryDeptId not in affiliations
    await assert.rejects(async () => {
      await listener.saveMemberAffiliations(clientEmpty, 't1', 'm1', {
        primaryDeptId: 'd_not_in_list',
        affiliations: [{ deptId: 'd1', isPrimary: true }],
      }, ['*'], false);
    }, /指定的主部门不在成员任职列表中/);

    // Dept not found in database (store & client)
    let clientDept404 = createMockClient({
      query: async (sql) => {
        if (sql.includes('SELECT id, path FROM admin_departments')) return { rows: [] }; // 404
      },
    });
    await assert.rejects(async () => {
      await listener.saveMemberAffiliations(clientDept404, 't1', 'm1', {
        affiliations: [{ deptId: 'd1', isPrimary: true }],
      }, ['*'], false);
    }, /指定的部门不存在或不归属当前租户/);

    // Anti-escalation without permissionService:
    // Case A: SuperAdmin role forbidden
    let clientSuperRole = createMockClient({
      query: async (sql) => {
        if (sql.includes('SELECT id, path FROM admin_departments')) return { rows: [{ id: 'd1', path: '/d1/' }] };
        if (sql.includes('FROM admin_department_roles dr')) return { rows: [{ role_id: 'r_s' }] };
        if (sql.includes('FROM admin_roles r')) return { rows: [{ id: 'r_s', is_super_admin: true }] };
      },
    });
    await assert.rejects(async () => {
      await listener.saveMemberAffiliations(clientSuperRole, 't1', 'm1', {
        affiliations: [{ deptId: 'd1', isPrimary: true }],
      }, ['org:department:manage'], false);
    }, /禁止将成员加入包含超级管理员角色的部门/);

    // Case B: Permission '*' in role forbidden for non-superAdmin
    let clientWildcard = createMockClient({
      query: async (sql) => {
        if (sql.includes('SELECT id, path FROM admin_departments')) return { rows: [{ id: 'd1', path: '/d1/' }] };
        if (sql.includes('FROM admin_department_roles dr')) return { rows: [{ role_id: 'r1' }] };
        if (sql.includes('FROM admin_roles r')) return { rows: [{ id: 'r1', is_super_admin: false }] };
        if (sql.includes('FROM admin_role_permissions')) return { rows: [{ permission: '*' }] };
      },
    });
    await assert.rejects(async () => {
      await listener.saveMemberAffiliations(clientWildcard, 't1', 'm1', {
        affiliations: [{ deptId: 'd1', isPrimary: true }],
      }, ['org:department:manage'], false);
    }, /普通管理员严禁向角色授予超级通配符/);

    // Case C: Role permission exceeds operator's held permissions
    let clientExceed = createMockClient({
      query: async (sql) => {
        if (sql.includes('SELECT id, path FROM admin_departments')) return { rows: [{ id: 'd1', path: '/d1/' }] };
        if (sql.includes('FROM admin_department_roles dr')) return { rows: [{ role_id: 'r1' }] };
        if (sql.includes('FROM admin_roles r')) return { rows: [{ id: 'r1', is_super_admin: false }] };
        if (sql.includes('FROM admin_role_permissions')) return { rows: [{ permission: 'sys:secret:manage' }] };
      },
    });
    await assert.rejects(async () => {
      await listener.saveMemberAffiliations(clientExceed, 't1', 'm1', {
        affiliations: [{ deptId: 'd1', isPrimary: true }],
      }, ['org:department:manage'], false);
    }, /严禁授予超出自身有效持有范围的权限/);

    // Success save via client
    let clientSaved = createMockClient({
      query: async (sql) => {
        if (sql.includes('SELECT id, path FROM admin_departments')) {
          return { rows: [{ id: 'd1', path: '/d1/' }, { id: 'd2', path: '/d1/d2/' }] };
        }
        if (sql.includes('FROM admin_department_roles dr')) return { rows: [] };
      },
    });
    await listener.saveMemberAffiliations(clientSaved, 't1', 'm1', {
      primaryDeptId: 'd1',
      affiliations: [
        { deptId: 'd1', isPrimary: true, position: 'Lead' },
        { deptId: 'd2', isPrimary: false, position: 'Staff' },
      ],
    }, ['*'], false);

    // Success save via store
    let storeInserts = [];
    let mockStoreSuccess = {
      delete: async () => {},
      findMany: async (table) => {
        if (table === 'admin_departments') return [{ id: 'd1' }, { id: 'd2' }];
        if (table === 'admin_department_roles') return [{ roleId: 'r_store_1' }];
        if (table === 'admin_roles') return [{ id: 'r_store_1', is_super_admin: false }];
        if (table === 'admin_role_permissions') return [{ permission: 'perm_store_1' }];
        return [];
      },
      insert: async (table, data) => { storeInserts.push(data); },
    };
    await listener.saveMemberAffiliations(mockStoreSuccess, 't1', 'm1', {
      affiliations: [
        { deptId: 'd1', isPrimary: true, position: 'Lead' },
        { deptId: 'd2', isPrimary: false },
      ],
    }, ['*'], false);
    assert.equal(storeInserts.length, 2);
    assert.equal(storeInserts[0].is_primary, true);
    assert.equal(storeInserts[1].is_primary, false);

    // Non-wildcard matching permissions
    let clientPermMatch = createMockClient({
      query: async (sql) => {
        if (sql.includes('SELECT id, path FROM admin_departments')) return { rows: [{ id: 'd1', path: '/d1/' }] };
        if (sql.includes('FROM admin_department_roles dr')) return { rows: [{ role_id: 'r_match' }] };
        if (sql.includes('admin_roles r')) return { rows: [{ id: 'r_match', is_super_admin: false }] };
        if (sql.includes('admin_role_permissions')) return { rows: [{ permission: 'org:match' }] };
        if (sql.includes('DELETE FROM admin_member_departments')) return { rows: [] };
        if (sql.includes('INSERT INTO admin_member_departments')) return { rows: [] };
      },
    });
    await listener.saveMemberAffiliations(clientPermMatch, 't1', 'm1', {
      affiliations: [{ deptId: 'd1', isPrimary: true }],
    }, ['org:department:manage', 'org:match'], false);
  }

  // 2. getMemberAffiliations
  {
    let client = createMockClient({
      query: async (sql) => {
        return {
          rows: [
            { dept_id: 'd1', is_primary: true, position: 'Lead', sort_order: 1, dept_name: 'Dept 1' },
            { dept_id: 'd2', is_primary: false, position: null, sort_order: 2, dept_name: 'Dept 2' },
          ],
        };
      },
    });
    const listener = new MemberExtensionListener({ connect: async () => client });
    const affs = await listener.getMemberAffiliations('t1', 'm1');
    assert.equal(affs.primaryDeptId, 'd1');
    assert.equal(affs.affiliations.length, 2);
    assert.equal(affs.affiliations[0].position, 'Lead');
    assert.equal(affs.affiliations[1].position, undefined);
  }

  // 3. getAffiliationsBatch
  {
    let client = createMockClient({
      query: async (sql) => {
        return {
          rows: [
            { member_id: 'm1', dept_id: 'd1', is_primary: true, position: 'Lead', dept_name: 'Dept 1' },
            { member_id: 'm1', dept_id: 'd2', is_primary: false, position: null, dept_name: 'Dept 2' },
          ],
        };
      },
    });
    const listener = new MemberExtensionListener({ connect: async () => client });

    // Empty list
    assert.deepEqual(await listener.getAffiliationsBatch('t1', []), {});

    // Populated
    const batch = await listener.getAffiliationsBatch('t1', ['m1', 'm2']);
    assert.equal(batch.m1.primaryDeptId, 'd1');
    assert.equal(batch.m1.affiliations.length, 2);
    assert.equal(batch.m2.primaryDeptId, null);
    assert.equal(batch.m2.affiliations.length, 0);
  }

  // 4. setPrimaryDept
  {
    let client = createMockClient({
      query: async (sql, params) => {
        if (sql.includes('SELECT id FROM admin_memberships WHERE tenant_id = $1 AND id = $2')) {
          return { rows: [{ id: params[1] }] };
        }
        if (sql.includes('SELECT is_primary FROM admin_member_departments WHERE tenant_id = $1 AND member_id = $2 AND dept_id = $3 FOR UPDATE')) {
          if (params[2] === 'd_not_affiliated') return { rows: [] };
          return { rows: [{ is_primary: false }] };
        }
        if (sql.includes('UPDATE admin_member_departments SET is_primary = true')) {
          if (params[2] === 'd_err_rowcount') return { rowCount: 0 };
          return { rowCount: 1 };
        }
      },
    });
    const listener = new MemberExtensionListener({ connect: async () => client });

    // Target not affiliated -> 400
    await assert.rejects(async () => {
      await listener.setPrimaryDept('t1', 'm1', 'd_not_affiliated');
    }, /成员未在该目标部门任职/);

    // Update rowCount !== 1 -> 500
    await assert.rejects(async () => {
      await listener.setPrimaryDept('t1', 'm1', 'd_err_rowcount');
    }, /主部门切换执行异常/);

    // Success
    await listener.setPrimaryDept('t1', 'm1', 'd_ok');
  }

  console.log('  ✓ SUITE 7: MemberExtensionListener 任职变更与主部门原子切换断言通过');
}

// ==============================================================================
// SUITE 8: OrgController (All 18+ Endpoints & Operator Context)
// ==============================================================================
console.log('>>> [SUITE 8] OrgController (All 18+ Endpoints & Operator Context)');

{
  let called = {};
  const mockDeptService = {
    list: async (tid, opt) => { called.deptList = { tid, opt }; return [{ id: 'd1' }]; },
    listOptions: async (tid, q) => { called.deptOptions = { tid, q }; return { items: [] }; },
    getById: async (tid, id) => { called.deptGet = { tid, id }; return { id }; },
    create: async (tid, dto, op) => { called.deptCreate = { tid, dto, op }; return { id: 'd_created' }; },
    update: async (tid, id, dto, op) => { called.deptUpdate = { tid, id, dto, op }; return { id }; },
    move: async (tid, id, pId, sort, op) => { called.deptMove = { tid, id, pId, sort, op }; return { success: true }; },
    delete: async (tid, id, op) => { called.deptDelete = { tid, id, op }; return { success: true }; },
    getMembers: async (tid, id, opts) => { called.deptMembers = { tid, id, opts }; return [{ id: 'm1' }]; },
    addMember: async (tid, id, mid, pos, isP, op) => { called.deptAddMember = { tid, id, mid, pos, isP, op }; return { success: true }; },
    removeMember: async (tid, id, mid) => { called.deptRemMember = { tid, id, mid }; return { success: true }; },
    getRoles: async (tid, id, opts) => { called.deptRoles = { tid, id, opts }; return [{ roleId: 'r1' }]; },
    setRoles: async (tid, id, rids, op) => { called.deptSetRoles = { tid, id, rids, op }; return { success: true }; },
  };

  const mockGroupService = {
    list: async (tid, q) => { called.grpList = { tid, q }; return [{ id: 'g1' }]; },
    getById: async (tid, id) => { called.grpGet = { tid, id }; return { id }; },
    create: async (tid, dto, op) => { called.grpCreate = { tid, dto, op }; return { id: 'g_created' }; },
    update: async (tid, id, dto, op) => { called.grpUpdate = { tid, id, dto, op }; return { id }; },
    delete: async (tid, id) => { called.grpDelete = { tid, id }; return { success: true }; },
    getMembers: async (tid, id) => { called.grpMembers = { tid, id }; return [{ memberId: 'm1' }]; },
    addMember: async (tid, id, mid, op) => { called.grpAddMember = { tid, id, mid, op }; return { success: true }; },
    removeMember: async (tid, id, mid) => { called.grpRemMember = { tid, id, mid }; return { success: true }; },
    getRoles: async (tid, id) => { called.grpRoles = { tid, id }; return [{ roleId: 'r1' }]; },
    setRoles: async (tid, id, rids, op) => { called.grpSetRoles = { tid, id, rids, op }; return { success: true }; },
  };

  const mockMemberExtListener = {
    getMemberAffiliations: async (tid, mid) => { called.getAff = { tid, mid }; return { primaryDeptId: 'd1', affiliations: [] }; },
    getAffiliationsBatch: async (tid, mids) => { called.getBatch = { tid, mids }; return {}; },
    setPrimaryDept: async (tid, mid, tdid) => { called.setPrimary = { tid, mid, tdid }; },
    saveMemberAffiliations: async () => { called.savedAff = true; },
    withClient: async (tid, fn) => {
      return fn({
        query: async (sql) => {
          if (sql.includes('SELECT id, path FROM admin_departments')) return { rows: [{ id: 'd1', path: '/d1/' }] };
          if (sql.includes('SELECT id FROM admin_memberships')) return { rows: [{ id: 'm1' }] };
          return { rows: [] };
        },
      });
    },
  };

  const controller = new OrgController(mockDeptService, mockGroupService, mockMemberExtListener);

  const validUser = {
    tenantId: 't1',
    membershipId: 'mem_admin',
    permissions: ['org:department:manage', 'org:group:manage'],
    isSuperAdmin: false,
  };

  // 1. Operator without tenantId -> 403
  await assert.rejects(async () => {
    await controller.listDepartments({});
  }, /未进入租户上下文/);

  // 2. Department routes
  await controller.listDepartments(validUser, 'true');
  assert.equal(called.deptList.opt.isActive, true);

  await controller.listDepartments(validUser, 'false');
  assert.equal(called.deptList.opt.isActive, false);

  await controller.listDepartments(validUser, undefined);
  assert.equal(called.deptList.opt.isActive, undefined);

  await controller.listDepartmentOptions(validUser, 'searchKey', '2', '20', 'd1,d2');
  assert.equal(called.deptOptions.q.search, 'searchKey');
  assert.equal(called.deptOptions.q.page, 2);
  assert.equal(called.deptOptions.q.pageSize, 20);
  assert.deepEqual(called.deptOptions.q.ids, ['d1', 'd2']);

  await controller.getDepartment(validUser, 'd1');
  assert.equal(called.deptGet.id, 'd1');

  await controller.createDepartment(validUser, { name: 'D', code: 'C' });
  assert.equal(called.deptCreate.dto.name, 'D');

  await controller.updateDepartment(validUser, 'd1', { name: 'D_New' });
  assert.equal(called.deptUpdate.dto.name, 'D_New');

  await controller.moveDepartment(validUser, 'd1', 'p1', 5);
  assert.equal(called.deptMove.pId, 'p1');
  assert.equal(called.deptMove.sort, 5);

  await controller.moveDepartment(validUser, 'd1', undefined, undefined);
  assert.equal(called.deptMove.pId, null);

  await controller.removeDepartment(validUser, 'd1');
  assert.equal(called.deptDelete.id, 'd1');

  await controller.listDepartmentMembers(validUser, 'd1');
  assert.equal(called.deptMembers.id, 'd1');
  assert.equal(called.deptMembers.opts?.includeSubtree, true);

  await controller.listDepartmentMembers(validUser, 'd1', 'true');
  assert.equal(called.deptMembers.id, 'd1');
  assert.equal(called.deptMembers.opts?.includeSubtree, false);

  await controller.addDepartmentMember(validUser, 'd1', 'm1', 'Eng', true);
  assert.equal(called.deptAddMember.mid, 'm1');

  await controller.removeDepartmentMember(validUser, 'd1', 'm1');
  assert.equal(called.deptRemMember.mid, 'm1');

  await controller.getDepartmentRoles(validUser, 'd1');
  assert.equal(called.deptRoles.id, 'd1');
  assert.equal(called.deptRoles.opts?.includeSubtree, true);

  await controller.getDepartmentRoles(validUser, 'd1', 'true');
  assert.equal(called.deptRoles.id, 'd1');
  assert.equal(called.deptRoles.opts?.includeSubtree, false);

  await controller.setDepartmentRoles(validUser, 'd1', ['r1']);
  assert.deepEqual(called.deptSetRoles.rids, ['r1']);

  // 3. User Group routes
  await controller.listGroups(validUser, 'keyword');
  assert.equal(called.grpList.q.keyword, 'keyword');

  await controller.getGroup(validUser, 'g1');
  assert.equal(called.grpGet.id, 'g1');

  await controller.createGroup(validUser, { code: 'G', name: 'Group' });
  assert.equal(called.grpCreate.dto.name, 'Group');

  await controller.updateGroup(validUser, 'g1', { name: 'Updated' });
  assert.equal(called.grpUpdate.dto.name, 'Updated');

  await controller.removeGroup(validUser, 'g1');
  assert.equal(called.grpDelete.id, 'g1');

  await controller.listGroupMembers(validUser, 'g1');
  assert.equal(called.grpMembers.id, 'g1');

  await controller.addGroupMember(validUser, 'g1', 'm1');
  assert.equal(called.grpAddMember.mid, 'm1');

  await controller.removeGroupMember(validUser, 'g1', 'm1');
  assert.equal(called.grpRemMember.mid, 'm1');

  await controller.getGroupRoles(validUser, 'g1');
  assert.equal(called.grpRoles.id, 'g1');

  await controller.setGroupRoles(validUser, 'g1', ['r1']);
  assert.deepEqual(called.grpSetRoles.rids, ['r1']);

  // 4. Member Affiliation routes
  await controller.getMemberAffiliations(validUser, 'm1');
  assert.equal(called.getAff.mid, 'm1');

  await controller.getMemberAffiliationsBatch(validUser, 'm1,m2');
  assert.deepEqual(called.getBatch.mids, ['m1', 'm2']);

  await controller.switchPrimaryDept(validUser, 'm1', 'd2');
  assert.equal(called.setPrimary.tdid, 'd2');

  await controller.saveMemberAffiliations(validUser, 'm1', {
    primaryDeptId: 'd1',
    affiliations: [{ deptId: 'd1', isPrimary: true }],
  });
  assert.equal(called.savedAff, true);

  // saveMemberAffiliations with member not found in controller withClient
  const mockMemberExtListener404 = {
    withClient: async (tid, fn) => {
      return fn({
        query: async (sql) => {
          if (sql.includes('SELECT id, path FROM admin_departments')) return { rows: [{ id: 'd1', path: '/d1/' }] };
          if (sql.includes('SELECT id FROM admin_memberships')) return { rows: [] }; // 404
          return { rows: [] };
        },
      });
    },
  };
  const controller404 = new OrgController(mockDeptService, mockGroupService, mockMemberExtListener404);
  await assert.rejects(async () => {
    await controller404.saveMemberAffiliations(validUser, 'm_not_found', {
      primaryDeptId: 'd1',
      affiliations: [{ deptId: 'd1', isPrimary: true }],
    });
  }, /成员不存在/);

  console.log('  ✓ SUITE 8: OrgController 全部 18+ 接口与操作人上下文断言通过');
}

// ==============================================================================
// SUITE 8.5: Server Branch Perfection & Drizzle Schema Execution
// ==============================================================================
console.log('>>> [SUITE 8.5] Server Branch Perfection & Drizzle Schema Execution');

{
  // 1. Drizzle Schema extraConfig execution
  const symBuilder = Object.getOwnPropertySymbols(departments).find((s) => s.description === 'drizzle:ExtraConfigBuilder');
  const symCols = Object.getOwnPropertySymbols(departments).find((s) => s.description === 'drizzle:ExtraConfigColumns');

  departments[symBuilder](departments[symCols]);
  memberDepartments[symBuilder](memberDepartments[symCols]);
  userGroups[symBuilder](userGroups[symCols]);
  memberGroups[symBuilder](memberGroups[symCols]);
  departmentRoles[symBuilder](departmentRoles[symCols]);
  userGroupRoles[symBuilder](userGroupRoles[symCols]);

  // 2. OrgModule factory & lifecycle branches
  // register without options
  const defaultMod = OrgModule.register();
  assert.ok(defaultMod.module);
  const poolProvider = defaultMod.providers.find((p) => p.provide === ORG_DATABASE_POOL);
  assert.ok(poolProvider);
  if (poolProvider.useFactory) {
    const origEnv = { ...process.env };
    process.env.DB_HOST = 'test-host';
    process.env.DB_PORT = '5433';
    process.env.DB_APP_USER = 'test_user';
    process.env.DB_APP_PASSWORD = 'test_password';
    process.env.DB_NAME = 'test_db';
    const testPool = poolProvider.useFactory();
    assert.equal(testPool.options.host, 'test-host');
    assert.equal(testPool.options.port, 5433);
    await testPool.end().catch(() => {});
    process.env = origEnv;
  }

  // OrgModule plugin extension callbacks
  let registeredPluginDef = null;
  const mockSpiRegistry = {
    registerOrgRoleResolver: () => {},
    registerOrgContext: () => {},
    unregisterOrgRoleResolver: () => {},
    unregisterOrgContext: () => {},
  };
  const mockExtensionService = {
    registerPlugin: (def) => { registeredPluginDef = def; },
    unregisterPlugin: () => {},
  };
  const testModuleInstance = new OrgModule(
    {},
    {},
    {
      saveMemberAffiliations: async () => {},
    },
    mockSpiRegistry,
    mockExtensionService,
  );
  testModuleInstance.onModuleInit();
  testModuleInstance.onModuleDestroy();

  assert.ok(registeredPluginDef);
  // onSaveEntityExtensions
  await registeredPluginDef.onSaveEntityExtensions('not_member', {});
  await registeredPluginDef.onSaveEntityExtensions('member', { data: {} });
  await registeredPluginDef.onSaveEntityExtensions('member', {
    data: { org_affiliations: { affiliations: [] } },
    store: {
      delete: async () => {},
    },
  });

  // onLoadEntityExtensions
  assert.deepEqual(await registeredPluginDef.onLoadEntityExtensions('not_member', {}), {});
  const loadedExt = await registeredPluginDef.onLoadEntityExtensions('member', {
    store: {
      findMany: async () => [
        { dept_id: 'd1', is_primary: true, position: 'Lead', sort_order: 1 },
        { dept_id: 'd2', is_primary: false, position: null, sort_order: null },
      ],
    },
  });
  assert.equal(loadedExt.org_affiliations.primaryDeptId, 'd1');
  assert.equal(loadedExt.org_affiliations.affiliations.length, 2);

  // 3. OrgController parameter edge cases
  const mockDeptService = {
    list: async () => [],
    listOptions: async () => ({ items: [] }),
    getById: async () => ({}),
    create: async () => ({}),
    update: async () => ({}),
    move: async () => ({}),
    delete: async () => ({}),
    getMembers: async () => [],
    addMember: async () => ({}),
    removeMember: async () => ({}),
    getRoles: async () => [],
    setRoles: async () => ({}),
  };
  const mockGroupService = {
    list: async () => [],
    getById: async () => ({}),
    create: async () => ({}),
    update: async () => ({}),
    delete: async () => ({}),
    getMembers: async () => [],
    addMember: async () => ({}),
    removeMember: async () => ({}),
    getRoles: async () => [],
    setRoles: async () => ({}),
  };
  const mockMemberExtListener = {
    getMemberAffiliations: async () => ({ affiliations: [] }),
    getAffiliationsBatch: async () => ({}),
    setPrimaryDept: async () => {},
    saveMemberAffiliations: async () => {},
    withClient: async (tid, fn) => {
      return fn({
        query: async (sql) => {
          if (sql.includes('SELECT id, path FROM admin_departments')) {
            return { rows: [{ id: 'd1', path: null }, { id: 'd2', path: '/d1/d2/' }] };
          }
          if (sql.includes('SELECT id FROM admin_memberships')) return { rows: [{ id: 'm1' }] };
          return { rows: [] };
        },
      });
    },
  };
  const ctrl = new OrgController(mockDeptService, mockGroupService, mockMemberExtListener);
  const bareUser = { tenantId: 't1', membershipId: 'm1' }; // permissions undefined, isSuperAdmin undefined
  await ctrl.listDepartmentOptions(bareUser, undefined, undefined, undefined, undefined);
  await ctrl.setDepartmentRoles(bareUser, 'd1', undefined);
  await ctrl.setGroupRoles(bareUser, 'g1', undefined);
  await ctrl.getMemberAffiliationsBatch(bareUser, undefined);
  await ctrl.saveMemberAffiliations(bareUser, 'm1', {
    primaryDeptId: null,
    affiliations: [{ deptId: 'd1', isPrimary: true }, { deptId: 'd2', isPrimary: false }],
  });
  await ctrl.saveMemberAffiliations(bareUser, 'm1', {
    primaryDeptId: null,
    affiliations: [],
  });

  // 4. member-extension.listener edge cases
  const listenerWithPool = new MemberExtensionListener({
    connect: async () => ({
      query: async (sql) => {
        if (sql.includes('BEGIN')) throw new Error('Rollback test');
        return { rows: [] };
      },
      release: () => {},
    }),
  });
  await assert.rejects(async () => {
    await listenerWithPool.getMemberAffiliations('t1', 'm1');
  }, /Rollback test/);

  // 5. role-membership-resolver edge cases
  const resolverEdge = new RoleMembershipResolver({
    connect: async () => ({
      query: async (sql) => {
        if (sql.includes('BEGIN')) throw new Error('Resolver rollback');
        return { rows: [] };
      },
      release: () => {},
    }),
  });
  await assert.rejects(async () => {
    await resolverEdge.resolveRoleMembers('role:x', 't1');
  }, /Resolver rollback/);

  // 6. org.service edge cases
  const deptServiceEdge = new DepartmentService({
    connect: async () => ({
      query: async (sql) => {
        if (sql.includes('BEGIN')) throw new Error('Dept rollback');
        return { rows: [] };
      },
      release: () => {},
    }),
  }, { validateGrantablePermissions: () => {} });
  await assert.rejects(async () => {
    await deptServiceEdge.list('t1');
  }, /Dept rollback/);

  const groupServiceEdge = new UserGroupService({
    connect: async () => ({
      query: async (sql) => {
        if (sql.includes('BEGIN')) throw new Error('Group rollback');
        return { rows: [] };
      },
      release: () => {},
    }),
  }, { validateGrantablePermissions: () => {} });
  await assert.rejects(async () => {
    await groupServiceEdge.list('t1');
  }, /Group rollback/);

  console.log('  ✓ SUITE 8.5: 服务端分支补全与 Drizzle Schema 物理索引构建断言通过');
}

// ==============================================================================
// SUITE 9: Client Components (Dept, UserGroup, Affiliation & Identity Picker)
// ==============================================================================
console.log('>>> [SUITE 9] Client Components (Dept, UserGroup, Affiliation & Identity Picker)');

{
  const origGet = apiClient.get;
  const origPost = apiClient.post;
  const origPut = apiClient.put;
  const origDelete = apiClient.delete;

  // 1. MemberDeptColumn
  {
    // A: null / empty row
    const viewEmpty = render(React.createElement(MemberDeptColumn, { row: null }));
    assert.ok(viewEmpty.container.textContent.includes('-'));
    viewEmpty.unmount();

    // B: Loading & Cache TTL expiry
    invalidateMemberDeptCache();
    apiClient.get = async (url) => {
      if (url.includes('/org/members/affiliations-batch')) {
        return {
          mem_col_1: {
            primaryDeptName: '技术部',
            affiliations: [
              { deptId: 'd1', deptName: '技术部', isPrimary: true },
              { deptId: 'd2', deptName: '架构组', isPrimary: false },
              { deptId: 'd3', deptName: '安全组', isPrimary: false },
            ],
          },
          mem_col_2: {
            primaryDeptName: null,
            affiliations: [{ deptId: 'd4', deptName: '只兼职部', isPrimary: false }],
          },
          mem_col_3: {
            primaryDeptName: null,
            affiliations: [],
          },
        };
      }
      return {};
    };

    const view1 = render(React.createElement(MemberDeptColumn, { row: { id: 'mem_col_1' } }));
    const view2 = render(React.createElement(MemberDeptColumn, { row: { id: 'mem_col_2' } }));
    const view3 = render(React.createElement(MemberDeptColumn, { row: { id: 'mem_col_3' } }));

    await act(async () => {
      await new Promise((r) => setTimeout(r, 40));
    });

    assert.ok(view1.container.textContent.includes('技术部'));
    assert.ok(view1.container.textContent.includes('+2兼'));
    assert.ok(view2.container.textContent.includes('只兼职部'));
    assert.ok(view3.container.textContent.includes('-'));

    // Cache hit on re-render
    const view1Cached = render(React.createElement(MemberDeptColumn, { row: { id: 'mem_col_1' } }));
    assert.ok(view1Cached.container.textContent.includes('技术部'));
    view1Cached.unmount();

    // Invalidate single member vs all members
    invalidateMemberDeptCache('mem_col_1');
    invalidateMemberDeptCache();

    // Event listener
    window.dispatchEvent(new CustomEvent('admin:org:invalidate', { detail: { memberId: 'mem_col_1' } }));

    view1.unmount();
    view2.unmount();
    view3.unmount();
  }

  // 2. MemberAffiliationDetailBlock
  {
    apiClient.get = async (url) => {
      if (url.includes('/org/members/affiliations-batch')) {
        return {
          m_block_1: {
            affiliations: [
              { deptId: 'd1', deptName: '核心研发部', isPrimary: true, position: '架构师' },
              { deptId: 'd2', deptName: '质量效能组', isPrimary: false, position: null },
            ],
          },
        };
      }
      return {};
    };

    // With initial affiliations
    const viewBlock1 = render(React.createElement(MemberAffiliationDetailBlock, {
      context: {
        entityId: 'm_block_1',
        entityData: {
          extensions: {
            org_affiliations: {
              affiliations: [{ deptId: 'd1', deptName: '核心研发部', isPrimary: true, position: '架构师' }],
            },
          },
        },
      },
    }));

    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    assert.ok(viewBlock1.container.textContent.includes('所属部门与兼岗'));
    assert.ok(viewBlock1.container.textContent.includes('核心研发部'));
    assert.ok(viewBlock1.container.textContent.includes('主部门'));
    assert.ok(viewBlock1.container.textContent.includes('架构师'));
    assert.ok(viewBlock1.container.textContent.includes('质量效能组'));
    assert.ok(viewBlock1.container.textContent.includes('未指定职务'));

    // Trigger invalidate event
    act(() => {
      window.dispatchEvent(new CustomEvent('admin:org:invalidate', { detail: { memberId: 'm_block_1' } }));
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    viewBlock1.unmount();

    // Empty state
    apiClient.get = async () => ({ m_empty: { affiliations: [] } });
    const viewEmpty = render(React.createElement(MemberAffiliationDetailBlock, {
      context: { entityId: 'm_empty' },
    }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    assert.ok(viewEmpty.container.textContent.includes('未加入部门'));
    viewEmpty.unmount();
  }

  // 3. MemberAffiliationField
  {
    // A: Text mode (dict 404)
    apiClient.get = async (url) => {
      if (url.includes('/org/departments/options')) {
        return {
          items: [
            { id: 'dept_a', name: '部门 A' },
            { id: 'dept_b', name: '部门 B' },
          ],
        };
      }
      if (url.includes('/dict/types/active/org_position')) {
        return { notFound: true };
      }
      return {};
    };

    let changedVal = null;
    const viewFieldText = render(React.createElement(MemberAffiliationField, {
      value: {
        primaryDeptId: 'dept_a',
        affiliations: [
          { deptId: 'dept_a', isPrimary: true, position: 'Manager' },
        ],
      },
      onChange: (val) => { changedVal = val; },
    }));

    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    assert.ok(viewFieldText.container.textContent.includes('部门 A'));

    // Click add button
    const addBtn = Array.from(viewFieldText.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('添加兼岗部门') || b.textContent?.includes('分配所属部门')
    );
    if (addBtn) {
      act(() => {
        addBtn.click();
      });
    }
    assert.ok(changedVal);
    assert.equal(changedVal.affiliations.length, 2);
    viewFieldText.unmount();

    // B: Dict mode (dict enabled)
    apiClient.get = async (url) => {
      if (url.includes('/org/departments/options')) {
        return {
          items: [{ id: 'dept_a', name: '部门 A' }],
        };
      }
      if (url.includes('/dict/types/active/org_position')) {
        return { isEnabled: true };
      }
      if (url.includes('/dict/consume/org_position')) {
        return {
          items: [
            { value: 'pos_dev', label: '研发工程师' },
            { value: 'pos_qa', label: '测试工程师' },
          ],
        };
      }
      return {};
    };

    const viewFieldDict = render(React.createElement(MemberAffiliationField, {
      value: {
        primaryDeptId: 'dept_a',
        affiliations: [{ deptId: 'dept_a', isPrimary: true, position: 'pos_dev' }],
      },
    }));

    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    viewFieldDict.unmount();

    // C: Disabled mode & Error mode
    apiClient.get = async (url) => {
      if (url.includes('/dict/types/active/org_position')) return { isEnabled: false };
      return { items: [] };
    };
    const viewFieldDisabled = render(React.createElement(MemberAffiliationField, {}));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    viewFieldDisabled.unmount();

    apiClient.get = async (url) => {
      if (url.includes('/dict/types/active/org_position')) throw new Error('Dict Crash');
      return { items: [] };
    };
    const viewFieldError = render(React.createElement(MemberAffiliationField, {}));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    assert.ok(viewFieldError.container.textContent.includes('职位字典服务连接异常') || viewFieldError.container.textContent.includes('Dict Crash'));
    viewFieldError.unmount();
  }

  // 4. DeptManagePage
  {
    apiClient.get = async (url) => {
      if (url === '/org/departments') {
        return [
          {
            id: 'dept_root',
            name: '总经办',
            code: 'CEO',
            path: '/dept_root/',
            sortOrder: 1,
            isActive: true,
          },
          {
            id: 'dept_sub',
            name: '技术中心',
            code: 'TECH',
            path: '/dept_root/dept_sub/',
            parentId: 'dept_root',
            sortOrder: 2,
            isActive: true,
          },
        ];
      }
      if (url.includes('/members')) {
        return [
          { id: 'm1', memberId: 'm1', name: '张三', isPrimary: true, status: 'active', position: 'CTO' },
        ];
      }
      if (url.includes('/roles')) {
        return [
          { id: 'r1', name: '部门主管角色', code: 'DEPT_LEAD' },
        ];
      }
      return [];
    };

    apiClient.post = async () => ({ success: true });
    apiClient.put = async () => ({ success: true });
    apiClient.delete = async () => ({ success: true });

    const viewDept = render(React.createElement(DeptManagePage));

    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });

    assert.ok(viewDept.container.textContent.includes('总经办'));
    assert.ok(viewDept.container.textContent.includes('技术中心'));
    assert.ok(viewDept.container.textContent.includes('张三'));

    // Switch tab to roles
    const rolesTabBtn = Array.from(viewDept.container.querySelectorAll('button')).find((b) => b.textContent?.includes('部门角色') || b.textContent?.includes('角色'));
    if (rolesTabBtn) {
      act(() => {
        rolesTabBtn.click();
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 20));
      });
    }

    // Click Add Department
    const addDeptBtn = Array.from(viewDept.container.querySelectorAll('button')).find((b) => b.textContent?.includes('新建部门') || b.textContent?.includes('添加部门'));
    if (addDeptBtn) {
      act(() => {
        addDeptBtn.click();
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 20));
      });
    }

    viewDept.unmount();
  }

  // 5. UserGroupManagePage
  {
    apiClient.get = async (url) => {
      if (url.includes('/org/groups')) {
        return [
          {
            id: 'grp_1',
            code: 'DEV_GRP',
            name: '前端技术评审组',
            description: '评审日常 PR',
            isActive: true,
            memberCount: 3,
            roleCount: 1,
          },
        ];
      }
      if (url.includes('/members')) {
        return [{ memberId: 'm1', name: '李四' }];
      }
      if (url.includes('/roles')) {
        return [{ roleId: 'r1', roleName: '评审员角色' }];
      }
      return [];
    };

    apiClient.post = async () => ({ success: true });
    apiClient.put = async () => ({ success: true });
    apiClient.delete = async () => ({ success: true });

    const viewGroup = render(React.createElement(UserGroupManagePage));

    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });

    assert.ok(viewGroup.container.textContent.includes('前端技术评审组'));
    assert.ok(viewGroup.container.textContent.includes('DEV_GRP'));

    // Click Create Group
    const createBtn = Array.from(viewGroup.container.querySelectorAll('button')).find((b) => b.textContent?.includes('新建用户组'));
    if (createBtn) {
      act(() => {
        createBtn.click();
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 20));
      });
    }

    viewGroup.unmount();
  }

  // 6. org-identity-picker Capability & UI
  {
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      const u = typeof url === 'string' ? url : url.toString();
      if (u.includes('/org/departments/options')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ data: { items: [{ id: 'd1', name: '研发部', code: 'DEV' }] } }),
        };
      }
      if (u.includes('/org/groups')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ data: [{ id: 'g1', name: '架构组', code: 'ARCH' }] }),
        };
      }
      if (u.includes('/roles')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ data: [{ id: 'r1', name: '超管角色', code: 'ADMIN' }] }),
        };
      }
      if (u.includes('/members')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ data: [{ id: 'u1', name: '王五', code: 'W5' }] }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: [] }),
      };
    };

    const abortController = new AbortController();
    const cap = createOrgIdentityPickerCapability({
      signal: abortController.signal,
      sessionId: 'sess_1',
      tenantId: 't1',
      generation: 1,
    });

    assert.ok(cap.starterPicker);
    assert.ok(cap.approverPicker);
    assert.ok(cap.reassignPicker);
    assert.ok(cap.assignmentUIExtensions.length > 0);
    assert.ok(cap.ccEditor);

    // getTypeLabels & getTypeIcons
    const labels = cap.starterPicker.getTypeLabels();
    assert.equal(labels.user, '成员');
    assert.equal(labels.dept, '部门');
    const icons = cap.starterPicker.getTypeIcons();
    assert.ok(icons.user);

    // resolveNames
    const resolved = await cap.starterPicker.resolveNames([
      { type: 'user', id: 'u1' },
      { type: 'dept', id: 'd1' },
      { type: 'group', id: 'g1' },
      { type: 'role', id: 'r1' },
    ]);
    assert.equal(resolved.length, 4);

    // Assignment UI Extensions summarize & selfApprovalOption
    const deptHeadsExt = cap.assignmentUIExtensions.find((e) => e.source === 'admin.starterDeptHeads');
    assert.ok(deptHeadsExt.selfApprovalOption);
    assert.equal(await deptHeadsExt.summarize({ ruleId: 'r0', source: 'admin.starterDeptHeads', sourceVersion: 1, config: {} }), '发起人所在部门负责人');

    const usersExt = cap.assignmentUIExtensions.find((e) => e.source === 'admin.users');
    const uSummary = await usersExt.summarize({
      ruleId: 'r_rule',
      source: 'admin.users',
      sourceVersion: 1,
      config: { userIds: ['u1'], userNames: ['王五'] },
    });
    assert.ok(uSummary.includes('王五'));

    const roleExt = cap.assignmentUIExtensions.find((e) => e.source === 'admin.role');
    const rSummary = await roleExt.summarize({
      ruleId: 'r_rule',
      source: 'admin.role',
      sourceVersion: 1,
      config: { roleId: 'r1', roleName: '超管' },
    });
    assert.ok(rSummary.includes('超管'));

    const grpExt = cap.assignmentUIExtensions.find((e) => e.source === 'admin.group');
    const gSummary = await grpExt.summarize({
      ruleId: 'r_rule',
      source: 'admin.group',
      sourceVersion: 1,
      config: { groupId: 'g1', groupName: '架构组' },
    });
    assert.ok(gSummary.includes('架构组'));

    // CC Editor summarize
    const ccSummary = cap.ccEditor.summarize({
      source: 'org',
      version: 1,
      config: { includeStarter: true, includeStarterDeptHeads: true },
    });
    assert.ok(ccSummary.includes('发起人'));

    // Open Picker and Cancel/Confirm
    const pickerPromise = cap.starterPicker.openPicker({
      multiple: true,
      title: '选择审批人',
    });

    await act(async () => {
      await new Promise((r) => setTimeout(r, 60));
    });

    const cancelBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('取消'));
    if (cancelBtn) {
      act(() => {
        cancelBtn.click();
      });
    }

    const pickerResult = await pickerPromise;
    assert.equal(pickerResult, null);

    // Dispose
    cap.dispose();
    globalThis.fetch = origFetch;
  }

  // Restore client methods
  apiClient.get = origGet;
  apiClient.post = origPost;
  apiClient.put = origPut;
  apiClient.delete = origDelete;

  console.log('  ✓ SUITE 9: 前端组件渲染、数据字典探活、Picker 模态框与生命周期全覆盖通过');
}

// ==============================================================================
// SUITE 10: Exhaustive Frontend Interactive Workflows & Identity Picker UI
// ==============================================================================
console.log('>>> [SUITE 10] Exhaustive Frontend Interactive Workflows & Identity Picker UI');

{
  const origGet = apiClient.get;
  const origPost = apiClient.post;
  const origPut = apiClient.put;
  const origDelete = apiClient.delete;
  const origConfirm = window.confirm;
  const origAlert = window.alert;

  window.confirm = () => true;
  window.alert = () => {};

  // 1. DeptManagePage full interactive workflows
  {
    let postUrl = '';
    let putUrl = '';
    let deleteUrl = '';
    let throwOnCreate = false;
    let throwOnUpdate = false;
    let throwOnMove = false;
    let throwOnRoles = false;

    apiClient.get = async (url) => {
      if (url === '/org/departments') {
        return [
          {
            id: 'dept_1',
            name: '技术中心',
            code: 'TECH',
            path: '/dept_1/',
            parentId: null,
            headMemberId: 'm1',
            headMemberName: '张总监',
            sortOrder: 1,
            isActive: true,
          },
          {
            id: 'dept_2',
            name: '架构组',
            code: 'ARCH',
            path: '/dept_1/dept_2/',
            parentId: 'dept_1',
            headMemberId: null,
            headMemberName: null,
            sortOrder: 2,
            isActive: false,
          },
        ];
      }
      if (url.includes('/members')) {
        if (url.includes('onlyCurrent=true')) {
          return [
            { id: 'm1', memberId: 'm1', deptId: 'dept_1', deptName: '技术中心', name: '张三', isPrimary: true, status: 'active', position: '总监' },
          ];
        }
        return [
          { id: 'm1', memberId: 'm1', deptId: 'dept_1', deptName: '技术中心', name: '张三', isPrimary: true, status: 'active', position: '总监' },
          { id: 'm2', memberId: 'm2', deptId: 'dept_2', deptName: '架构组', name: '李四', isPrimary: false, status: 'disabled', position: '架构师' },
        ];
      }
      if (url.includes('/org/departments/') && url.includes('/roles')) {
        if (url.includes('onlyCurrent=true')) {
          return [
            { deptId: 'dept_1', deptName: '技术中心', deptPath: '/dept_1/', roleId: 'role_dept_lead', roleName: '部门主管', roleCode: 'DEPT_LEAD' },
          ];
        }
        return [
          { deptId: 'dept_1', deptName: '技术中心', deptPath: '/dept_1/', roleId: 'role_dept_lead', roleName: '部门主管', roleCode: 'DEPT_LEAD' },
          { deptId: 'dept_2', deptName: '架构组', deptPath: '/dept_1/dept_2/', roleId: 'role_qa', roleName: '测试专员', roleCode: 'QA_MEMBER' },
        ];
      }
      if (url === '/roles') {
        return [
          { id: 'role_dept_lead', name: '部门主管', code: 'DEPT_LEAD' },
          { id: 'role_qa', name: '测试专员', code: 'QA_MEMBER', isSuperAdmin: true },
        ];
      }
      return [];
    };

    apiClient.post = async (url, data) => {
      postUrl = url;
      if (throwOnCreate) throw new Error('Create Error from Mock');
      return { id: 'dept_new', ...data };
    };
    apiClient.put = async (url, data) => {
      putUrl = url;
      if (throwOnUpdate) throw new Error('Update Error from Mock');
      if (throwOnMove) throw new Error('Move Error from Mock');
      if (throwOnRoles) throw new Error('Roles Error from Mock');
      return { success: true };
    };
    apiClient.delete = async (url) => {
      deleteUrl = url;
      return { success: true };
    };

    const view = render(React.createElement(DeptManagePage));

    await act(async () => {
      await new Promise((r) => setTimeout(r, 60));
    });

    // Node select
    const subDeptBtn = Array.from(view.container.querySelectorAll('button')).find((b) => b.textContent?.includes('ARCH'));
    if (subDeptBtn) {
      act(() => {
        subDeptBtn.click();
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });
    }

    // Tab switch to roles
    const rolesTabBtn = Array.from(view.container.querySelectorAll('button')).find((b) => b.textContent?.includes('部门角色'));
    if (rolesTabBtn) {
      act(() => {
        rolesTabBtn.click();
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });
    }

    // Tab switch back to members
    const membersTabBtn = Array.from(view.container.querySelectorAll('button')).find((b) => b.textContent?.includes('部门成员'));
    if (membersTabBtn) {
      act(() => {
        membersTabBtn.click();
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });
    }

    // Create Root Dept Dialog & Submit Error -> then Success
    const addRootBtn = Array.from(view.container.querySelectorAll('button')).find((b) => b.textContent?.includes('新建顶级部门'));
    if (addRootBtn) {
      act(() => {
        addRootBtn.click();
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });

      // Type inputs
      const codeInput = document.getElementById('dept-code');
      const nameInput = document.getElementById('dept-name');
      const sortInput = document.getElementById('dept-sort');
      if (codeInput) {
        act(() => {
          codeInput.value = 'NEW_ROOT';
          codeInput.dispatchEvent(new Event('input', { bubbles: true }));
          codeInput.dispatchEvent(new Event('change', { bubbles: true }));
        });
      }
      if (nameInput) {
        act(() => {
          nameInput.value = '新根部门';
          nameInput.dispatchEvent(new Event('input', { bubbles: true }));
          nameInput.dispatchEvent(new Event('change', { bubbles: true }));
        });
      }
      if (sortInput) {
        act(() => {
          sortInput.value = '10';
          sortInput.dispatchEvent(new Event('input', { bubbles: true }));
          sortInput.dispatchEvent(new Event('change', { bubbles: true }));
        });
      }

      // Submit with error
      throwOnCreate = true;
      const saveBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('确定保存'));
      if (saveBtn) {
        await act(async () => {
          saveBtn.click();
          await new Promise((r) => setTimeout(r, 30));
        });
      }

      // Submit with success
      throwOnCreate = false;
      if (saveBtn) {
        await act(async () => {
          saveBtn.click();
          await new Promise((r) => setTimeout(r, 40));
        });
      }
    }

    // Edit Dept Dialog & Submit
    const editBtn = Array.from(view.container.querySelectorAll('button')).find((b) => b.textContent?.includes('编辑'));
    if (editBtn) {
      act(() => {
        editBtn.click();
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });

      const nameInput = document.getElementById('dept-name');
      if (nameInput) {
        act(() => {
          nameInput.value = '修改后名称';
          nameInput.dispatchEvent(new Event('input', { bubbles: true }));
          nameInput.dispatchEvent(new Event('change', { bubbles: true }));
        });
      }

      // Submit error then success
      throwOnUpdate = true;
      let saveBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('确定保存'));
      if (saveBtn) {
        await act(async () => {
          saveBtn.click();
          await new Promise((r) => setTimeout(r, 30));
        });
      }

      throwOnUpdate = false;
      saveBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('确定保存'));
      if (saveBtn) {
        await act(async () => {
          saveBtn.click();
          await new Promise((r) => setTimeout(r, 30));
        });
      }
    }

    // Move Dept Dialog & Submit
    const moveBtn = Array.from(view.container.querySelectorAll('button')).find((b) => b.textContent?.includes('移动'));
    if (moveBtn) {
      act(() => {
        moveBtn.click();
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });

      throwOnMove = true;
      const moveConfirmBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('确认移动'));
      if (moveConfirmBtn) {
        await act(async () => {
          moveConfirmBtn.click();
          await new Promise((r) => setTimeout(r, 30));
        });
      }

      throwOnMove = false;
      if (moveConfirmBtn) {
        await act(async () => {
          moveConfirmBtn.click();
          await new Promise((r) => setTimeout(r, 30));
        });
      }
    }

    // Role Assign Dialog & Submit
    const roleAssignBtn = Array.from(view.container.querySelectorAll('button')).find((b) => b.textContent?.includes('分配角色'));
    if (roleAssignBtn) {
      act(() => {
        roleAssignBtn.click();
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });

      // Role search input
      const searchRoleInput = Array.from(document.querySelectorAll('input')).find((inp) =>
        inp.placeholder?.includes('搜索角色名称'),
      );
      if (searchRoleInput) {
        act(() => {
          searchRoleInput.value = '测试';
          searchRoleInput.dispatchEvent(new Event('input', { bubbles: true }));
          searchRoleInput.dispatchEvent(new Event('change', { bubbles: true }));
        });
        await act(async () => {
          await new Promise((r) => setTimeout(r, 20));
        });
      }

      // Checkbox toggle
      const roleCheck = document.querySelector('input[type="checkbox"]');
      if (roleCheck) {
        act(() => {
          roleCheck.click();
        });
      }

      // Save roles
      throwOnRoles = true;
      const saveRolesBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('保存绑定'));
      if (saveRolesBtn) {
        await act(async () => {
          saveRolesBtn.click();
          await new Promise((r) => setTimeout(r, 30));
        });
      }

      throwOnRoles = false;
      if (saveRolesBtn) {
        await act(async () => {
          saveRolesBtn.click();
          await new Promise((r) => setTimeout(r, 30));
        });
      }
    }

    // Verify Roles tab renders standard DataTable + 关联部门 + 只看本级 + PaginationBar
    const rolesTabBtn2 = Array.from(view.container.querySelectorAll('button')).find((b) => b.textContent?.includes('部门继承角色'));
    if (rolesTabBtn2) {
      act(() => { rolesTabBtn2.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      assert.ok(view.container.textContent?.includes('角色名称'));
      assert.ok(view.container.textContent?.includes('关联部门'));
      const onlyCurrRolesCb = view.container.querySelector('[data-testid="dept-roles-only-current-checkbox"]');
      assert.ok(onlyCurrRolesCb, 'Should render 只看本级 checkbox on Roles tab');
      assert.equal(onlyCurrRolesCb.checked, false, 'Roles 只看本级 checkbox should be unchecked by default');
      act(() => { onlyCurrRolesCb.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      assert.equal(onlyCurrRolesCb.checked, true);
      act(() => { onlyCurrRolesCb.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      assert.ok(view.container.textContent?.includes('条数据') || view.container.textContent?.includes('items total'));
    }

    // Switch back to Members tab: verify 所属组织 column, 只看本级 filter, Add Member button & PaginationBar
    const membersTabBtn2 = Array.from(view.container.querySelectorAll('button')).find((b) => b.textContent?.includes('部门成员'));
    if (membersTabBtn2) {
      act(() => { membersTabBtn2.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      assert.ok(view.container.textContent?.includes('所属组织'));
      const onlyCurrCb = view.container.querySelector('[data-testid="dept-only-current-checkbox"]');
      assert.ok(onlyCurrCb, 'Should render 只看本级 checkbox');
      assert.equal(onlyCurrCb.checked, false, '只看本级 checkbox should be unchecked by default');
      act(() => { onlyCurrCb.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      assert.equal(onlyCurrCb.checked, true);
      act(() => { onlyCurrCb.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      assert.ok(view.container.textContent?.includes('条数据') || view.container.textContent?.includes('items total'));
      const addMemBtn = view.container.querySelector('[data-testid="dept-add-member-btn"]');
      assert.ok(addMemBtn, 'Should render Add Member button on Members tab');
      act(() => { addMemBtn.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      assert.ok(document.body.textContent?.includes('添加部门直属成员'));
      const cancelAddMem = Array.from(document.querySelectorAll('div[role="dialog"] button')).find((b) => b.textContent === '取消');
      if (cancelAddMem) act(() => { cancelAddMem.click(); });
    }

    // Delete Department
    const deleteBtn = Array.from(view.container.querySelectorAll('button')).find((b) => b.textContent?.includes('删除'));
    if (deleteBtn) {
      await act(async () => {
        deleteBtn.click();
        await new Promise((r) => setTimeout(r, 30));
      });
    }

    view.unmount();
  }

  // 2. UserGroupManagePage full interactive workflows
  {
    let throwGroupSave = false;
    let throwAddMember = false;
    let throwSaveRoles = false;

    apiClient.get = async (url) => {
      if (url.includes('/org/groups') && !url.includes('/members') && !url.includes('/roles')) {
        return [
          {
            id: 'grp_test',
            code: 'DEV_GRP',
            name: '研发中台组',
            description: '中台研发小组',
            isActive: true,
            memberCount: 2,
            roleCount: 1,
          },
          {
            id: 'grp_disabled',
            code: 'DIS_GRP',
            name: '停用组',
            description: '已停用的小组',
            isActive: false,
            memberCount: 0,
            roleCount: 0,
          },
        ];
      }
      if (url.includes('/members')) {
        return [{ memberId: 'm1', name: '张三' }];
      }
      if (url.includes('/roles')) {
        return [{ roleId: 'r1', roleName: '研发人员' }];
      }
      if (url === '/roles') {
        return [
          { id: 'r1', name: '研发人员', code: 'DEV' },
          { id: 'r2', name: '测试专员', code: 'QA' },
        ];
      }
      return [];
    };

    apiClient.post = async (url, data) => {
      if (throwGroupSave) throw new Error('Group Save Error');
      if (throwAddMember) throw new Error('Add Member Error');
      return { id: 'grp_new', ...data };
    };
    apiClient.put = async (url, data) => {
      if (throwGroupSave) throw new Error('Group Update Error');
      if (throwSaveRoles) throw new Error('Group Save Roles Error');
      return { success: true };
    };
    apiClient.delete = async (url) => {
      return { success: true };
    };

    const view = render(React.createElement(UserGroupManagePage));

    await act(async () => {
      await new Promise((r) => setTimeout(r, 60));
    });

    // 1. Open Create Group Dialog & validation
    const createBtn = Array.from(view.container.querySelectorAll('button')).find((b) => b.textContent?.includes('新建用户组'));
    if (createBtn) {
      act(() => {
        createBtn.click();
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });

      // Submit empty code -> validation alert
      let saveBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('确定保存') || b.textContent?.includes('保存'));
      if (saveBtn) {
        await act(async () => {
          saveBtn.click();
          await new Promise((r) => setTimeout(r, 20));
        });
      }

      // Enter code, submit empty name -> validation alert
      const codeInput = document.getElementById('group-code');
      const nameInput = document.getElementById('group-name');
      if (codeInput) {
        act(() => {
          codeInput.value = 'G_NEW';
          codeInput.dispatchEvent(new Event('input', { bubbles: true }));
          codeInput.dispatchEvent(new Event('change', { bubbles: true }));
        });
      }
      if (saveBtn) {
        await act(async () => {
          saveBtn.click();
          await new Promise((r) => setTimeout(r, 20));
        });
      }

      // Enter name, submit error then success
      if (nameInput) {
        act(() => {
          nameInput.value = '新组名称';
          nameInput.dispatchEvent(new Event('input', { bubbles: true }));
          nameInput.dispatchEvent(new Event('change', { bubbles: true }));
        });
      }
      throwGroupSave = true;
      if (saveBtn) {
        await act(async () => {
          saveBtn.click();
          await new Promise((r) => setTimeout(r, 20));
        });
      }

      throwGroupSave = false;
      saveBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('确定保存') || b.textContent?.includes('保存'));
      if (saveBtn) {
        await act(async () => {
          saveBtn.click();
          await new Promise((r) => setTimeout(r, 30));
        });
      }
    }

    // 2. Open Edit Group Dialog
    const editBtn = Array.from(view.container.querySelectorAll('button')).find((b) => b.textContent?.includes('编辑'));
    if (editBtn) {
      act(() => {
        editBtn.click();
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });

      const saveBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('确定保存') || b.textContent?.includes('保存'));
      if (saveBtn) {
        await act(async () => {
          saveBtn.click();
          await new Promise((r) => setTimeout(r, 30));
        });
      }
    }

    // 3. Open Members Dialog & Remove Member
    const membersBtn = Array.from(view.container.querySelectorAll('button')).find((b) => b.textContent?.includes('成员'));
    if (membersBtn) {
      act(() => {
        membersBtn.click();
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });

      // Remove member button
      const removeMemBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('移出'));
      if (removeMemBtn) {
        await act(async () => {
          removeMemBtn.click();
          await new Promise((r) => setTimeout(r, 30));
        });
      }

      // Close members dialog
      const doneBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('完成'));
      if (doneBtn) {
        act(() => {
          doneBtn.click();
        });
      }
    }

    // 4. Open Roles Dialog & Toggle & Save
    const rolesBtn = Array.from(view.container.querySelectorAll('button')).find((b) => b.textContent?.includes('角色'));
    if (rolesBtn) {
      act(() => {
        rolesBtn.click();
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });

      // Role search
      const roleSearchInput = Array.from(document.querySelectorAll('input')).find((inp) =>
        inp.placeholder?.includes('搜索角色名称'),
      );
      if (roleSearchInput) {
        act(() => {
          roleSearchInput.value = '测试';
          roleSearchInput.dispatchEvent(new Event('input', { bubbles: true }));
          roleSearchInput.dispatchEvent(new Event('change', { bubbles: true }));
        });
        await act(async () => {
          await new Promise((r) => setTimeout(r, 20));
        });
      }

      // Toggle checkbox
      const check = document.querySelector('input[type="checkbox"]');
      if (check) {
        act(() => {
          check.click();
        });
      }

      // Save roles error then success
      throwSaveRoles = true;
      let saveRolesBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('保存分配'));
      if (saveRolesBtn) {
        await act(async () => {
          saveRolesBtn.click();
          await new Promise((r) => setTimeout(r, 20));
        });
      }

      throwSaveRoles = false;
      saveRolesBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('保存分配'));
      if (saveRolesBtn) {
        await act(async () => {
          saveRolesBtn.click();
          await new Promise((r) => setTimeout(r, 30));
        });
      }
    }

    // 5. Delete group
    const delBtn = Array.from(view.container.querySelectorAll('button')).find((b) => b.title?.includes('删除该用户组') || b.textContent?.includes('删除'));
    if (delBtn) {
      await act(async () => {
        delBtn.click();
        await new Promise((r) => setTimeout(r, 30));
      });
    }

    view.unmount();
  }

  // 3. Org Identity Picker Extensions (editRule, openCcModal, summarize)
  {
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      const u = typeof url === 'string' ? url : url.toString();
      if (u.includes('/org/departments/options')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ data: { items: [{ id: 'd1', name: '研发部', code: 'DEV' }] } }),
        };
      }
      if (u.includes('/org/groups')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ data: [{ id: 'g1', name: '架构组', code: 'ARCH' }] }),
        };
      }
      if (u.includes('/roles')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ data: [{ id: 'r1', name: '超管角色', code: 'ADMIN' }] }),
        };
      }
      if (u.includes('/members')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ data: [{ id: 'u1', name: '王五', code: 'W5' }] }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    };

    const cap = createOrgIdentityPickerCapability({
      signal: new AbortController().signal,
      sessionId: 'sess_1',
      tenantId: 't1',
      generation: 1,
    });

    // A: admin.users editRule
    const usersExt = cap.assignmentUIExtensions.find((e) => e.source === 'admin.users');
    const userRulePromise = usersExt.editRule({
      rule: {
        ruleId: 'r_users',
        source: 'admin.users',
        sourceVersion: 1,
        config: { userIds: ['u1'] },
      },
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 60));
    });
    const confirmUserBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('确定'));
    if (confirmUserBtn) {
      act(() => {
        confirmUserBtn.click();
      });
    }
    const userRes = await userRulePromise;
    assert.equal(userRes.action, 'confirm');

    // B: admin.role editRule
    const roleExt = cap.assignmentUIExtensions.find((e) => e.source === 'admin.role');
    const roleRulePromise = roleExt.editRule({
      rule: {
        ruleId: 'r_role',
        source: 'admin.role',
        sourceVersion: 1,
        config: { roleId: 'r1' },
      },
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 60));
    });
    const confirmRoleBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('确定'));
    if (confirmRoleBtn) {
      act(() => {
        confirmRoleBtn.click();
      });
    }
    const roleRes = await roleRulePromise;
    assert.equal(roleRes.action, 'confirm');

    // C: admin.group editRule
    const grpExt = cap.assignmentUIExtensions.find((e) => e.source === 'admin.group');
    const grpRulePromise = grpExt.editRule({
      rule: {
        ruleId: 'r_grp',
        source: 'admin.group',
        sourceVersion: 1,
        config: { groupId: 'g1' },
      },
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 60));
    });
    const confirmGrpBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('确定'));
    if (confirmGrpBtn) {
      act(() => {
        confirmGrpBtn.click();
      });
    }
    const grpRes = await grpRulePromise;
    assert.equal(grpRes.action, 'confirm');

    // D: ccEditor editRule -> opens OrgCcConfigModal
    const ccPromise = cap.ccEditor.editRule({
      elementId: 'userTask_1',
      elementName: '主管审批',
      rule: {
        source: 'admin.cc',
        version: 1,
        config: {
          includeStarter: true,
          includeStarterDeptHeads: true,
          roleIds: ['r1'],
          roleNames: ['超管角色'],
          userIds: ['u1'],
          userNames: ['王五'],
          includeSelf: true,
        },
      },
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 60));
    });

    // Summarize cc rule variations
    assert.ok(cap.ccEditor.summarize({ source: 'admin.cc', version: 1, config: {} }).includes('未配置收件人'));
    assert.ok(cap.ccEditor.summarize({ source: 'admin.cc', version: 1, config: { roleIds: ['r1'] } }).includes('角色(1个)'));
    assert.ok(cap.ccEditor.summarize({ source: 'admin.cc', version: 1, config: { userIds: ['u1'] } }).includes('成员(1人)'));

    // Confirm CC Modal
    const ccSaveBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('确认保存'));
    if (ccSaveBtn) {
      act(() => {
        ccSaveBtn.click();
      });
    }
    const ccRes = await ccPromise;
    assert.equal(ccRes.action, 'confirm');

    cap.dispose();
    globalThis.fetch = origFetch;
  }

  window.confirm = origConfirm;
  window.alert = origAlert;
  apiClient.get = origGet;
  apiClient.post = origPost;
  apiClient.put = origPut;
  apiClient.delete = origDelete;

  console.log('  ✓ SUITE 10: 部门、用户组、身份选择器与抄送模态全交互流程断言通过');
}

// ==============================================================================
// SUITE 11: 100% Branch & Statement Perfection
// ==============================================================================
console.log('>>> [SUITE 11] Exhaustive 100% Perfection for Plugins/Org');

{
  // 1. Helpers & Default Pool
  const oldHost = process.env.DB_HOST;
  const oldPort = process.env.DB_PORT;
  const oldUser = process.env.DB_APP_USER;
  const oldPw = process.env.DB_APP_PASSWORD;
  const oldDb = process.env.DB_NAME;

  delete process.env.DB_HOST;
  delete process.env.DB_PORT;
  delete process.env.DB_APP_USER;
  delete process.env.DB_APP_PASSWORD;
  delete process.env.DB_NAME;
  const poolDefault = createOrgDefaultPool();
  assert.ok(poolDefault);

  process.env.DB_HOST = '127.0.0.1';
  process.env.DB_PORT = '5433';
  process.env.DB_APP_USER = 'u_test';
  process.env.DB_APP_PASSWORD = 'p_test';
  process.env.DB_NAME = 'db_test';
  const poolCustom = createOrgDefaultPool();
  assert.ok(poolCustom);

  // Restore env
  if (oldHost) process.env.DB_HOST = oldHost; else delete process.env.DB_HOST;
  if (oldPort) process.env.DB_PORT = oldPort; else delete process.env.DB_PORT;
  if (oldUser) process.env.DB_APP_USER = oldUser; else delete process.env.DB_APP_USER;
  if (oldPw) process.env.DB_APP_PASSWORD = oldPw; else delete process.env.DB_APP_PASSWORD;
  if (oldDb) process.env.DB_NAME = oldDb; else delete process.env.DB_NAME;

  // OrgModule register with pool and without pool
  const regWithPool = OrgModule.register({ pool: poolCustom });
  assert.equal(regWithPool.module, OrgModule);
  const regWithoutPool = OrgModule.register();
  assert.equal(regWithoutPool.module, OrgModule);

  // toRows, stripRolePrefix, mapDepartmentRow
  assert.deepEqual(toRows([1, 2]), [1, 2]);
  assert.deepEqual(toRows({ rows: [3, 4] }), [3, 4]);
  assert.deepEqual(toRows(null), []);
  assert.deepEqual(toRows(undefined), []);

  assert.equal(stripRolePrefix(undefined), '');
  assert.equal(stripRolePrefix(null), '');
  assert.equal(stripRolePrefix('   '), '');
  assert.equal(stripRolePrefix('role:admin'), 'admin');
  assert.equal(stripRolePrefix('plain_role'), 'plain_role');

  assert.equal(mapDepartmentRow(null), null);
  assert.equal(mapDepartmentRow(undefined), undefined);

  // index.ts onSaveEntityExtensions with undefined operatorPermissions & isSuperAdmin
  await assert.rejects(async () => {
    await orgBackendPlugin.onSaveEntityExtensions('member', {
      tenantId: 't1',
      entityId: 'm1',
      data: { org_affiliations: { affiliations: [] } },
      store: { delete: async () => {} },
      operatorPermissions: undefined,
      isSuperAdmin: undefined,
    });
  }, /缺少管理部门架构与成员任职的必要权限/);

  // 2. Service Rollback Rejections
  const mockRollbackRejectPool = {
    connect: async () => ({
      query: async (sql) => {
        if (sql.includes('BEGIN') || sql.includes('set_config')) return { rows: [] };
        if (sql.includes('ROLLBACK')) throw new Error('rollback fail');
        throw new Error('query fail');
      },
      release: () => {},
    }),
  };

  const orgRoleSvcFail = new OrgRoleService(mockRollbackRejectPool);
  await assert.rejects(async () => {
    await orgRoleSvcFail.resolveAdditionalRoleIds('m1', 't1');
  }, /query fail/);

  const memberExtFail = new MemberExtensionListener(mockRollbackRejectPool);
  await assert.rejects(async () => {
    await memberExtFail.getMemberAffiliations('t1', 'm1');
  }, /query fail/);

  const roleResolverFail = new RoleMembershipResolver(mockRollbackRejectPool);
  await assert.rejects(async () => {
    await roleResolverFail.resolveRoleMembers('r1', 't1');
  }, /query fail/);

  const deptSvcFail = new DepartmentService(mockRollbackRejectPool);
  await assert.rejects(async () => {
    await deptSvcFail.list('t1');
  }, /query fail/);

  const groupSvcFail = new UserGroupService(mockRollbackRejectPool);
  await assert.rejects(async () => {
    await groupSvcFail.list('t1');
  }, /query fail/);

  // 3. OrgRoleService dept with path null & empty segments
  {
    const clientNullPath = {
      query: async (sql) => {
        if (sql.includes('admin_user_groups ug')) return { rows: [] };
        if (sql.includes('admin_member_departments md') && sql.includes('JOIN admin_departments d')) {
          return { rows: [{ id: 'd1', path: null }, { id: 'd2', path: '///' }] };
        }
        return { rows: [] };
      },
      release: () => {},
    };
    const svc = new OrgRoleService({ connect: async () => clientNullPath });
    const res = await svc.resolveAdditionalRoleIds('m1', 't1');
    assert.deepEqual(res, []);
  }

  // 4. MemberExtensionListener remaining branches
  {
    const client = {
      query: async (sql, params) => {
        if (sql.includes('SELECT id, path FROM admin_departments')) {
          return { rows: [{ id: 'd1', path: '/d1/' }] };
        }
        if (sql.includes('admin_department_roles dr')) {
          return { rows: [{ roleId: 'r_alt' }] };
        }
        if (sql.includes('SELECT DISTINCT r.id, r.is_super_admin FROM admin_roles')) {
          return { rows: [{ id: 'r_alt', is_super_admin: false }] };
        }
        if (sql.includes('SELECT DISTINCT permission FROM admin_role_permissions')) {
          return { rows: [{ permission: 'custom:perm' }] };
        }
        if (sql.includes('SELECT md.member_id') && sql.includes('JOIN admin_departments d')) {
          return { rows: [{ member_id: 'unknown_m', dept_id: 'd1', dept_name: 'D1', is_primary: true }] };
        }
        return { rows: [] };
      },
      release: () => {},
    };
    const listener = new MemberExtensionListener({ connect: async () => client });

    // payload with affiliations undefined -> returns early
    await listener.saveMemberAffiliations(client, 't1', 'm1', {}, ['*'], true);

    // items without primaryDeptId and without explicit isPrimary -> picks items[0]
    await listener.saveMemberAffiliations(
      client,
      't1',
      'm1',
      { affiliations: [{ deptId: 'd1', isPrimary: false }] },
      ['*'],
      true,
    );

    // non-superAdmin without wildcard and without required permission -> throws FORBIDDEN
    await assert.rejects(async () => {
      await listener.saveMemberAffiliations(
        client,
        't1',
        'm1',
        { affiliations: [{ deptId: 'd1', isPrimary: true }] },
        ['org:department:manage'], // doesn't have custom:perm
        false,
      );
    }, /严禁授予超出自身有效持有范围的权限/);

    // getAffiliationsBatch with row not matching input memberIds
    const batchRes = await listener.getAffiliationsBatch('t1', ['m_input']);
    assert.deepEqual(batchRes['m_input'], { primaryDeptId: null, primaryDeptName: null, affiliations: [] });
  }

  // 5. RoleMembershipResolver branches
  {
    const client = {
      query: async (sql, params) => {
        if (sql.includes('SELECT id, status FROM admin_roles')) {
          return { rows: [{ id: 'r1', status: 'active' }] };
        }
        if (sql.includes('FROM admin_role_assignments ra')) {
          return { rows: [] };
        }
        if (sql.includes('FROM admin_user_group_roles ugr')) {
          return { rows: [] };
        }
        if (sql.includes('FROM admin_department_roles dr')) {
          return { rows: [{ dept_id: 'd1', path: '///' }] };
        }
        if (sql.includes('SELECT id, path, is_active FROM admin_departments WHERE tenant_id = $1')) {
          return { rows: [{ id: 'd1', path: '///', is_active: true }] };
        }
        if (sql.includes('SELECT id, path, head_member_id, is_active FROM admin_departments')) {
          return { rows: [{ id: 'd_child', path: '/d_parent/d_child/', head_member_id: null, is_active: true }] };
        }
        if (sql.includes('SELECT id, head_member_id, is_active FROM admin_departments WHERE tenant_id = $1 AND id = ANY')) {
          return { rows: [{ id: 'd_parent', head_member_id: null, is_active: true }] };
        }
        if (sql.includes('primary_dept_id FROM admin_memberships')) {
          return { rows: [{ primary_dept_id: null }] };
        }
        if (sql.includes('SELECT dept_id FROM admin_member_departments')) {
          return { rows: [{ dept_id: null }, { dept_id: 'd1' }, { dept_id: 'd2' }] };
        }
        if (sql.includes('CASE') && sql.includes('THEN d.head_member_id')) {
          return {
            rows: [
              { id: 'd1', name: 'Dept 1', head: 'm_same_head' },
              { id: 'd2', name: 'Dept 2', head: 'm_same_head' },
            ],
          };
        }
        return { rows: [] };
      },
      release: () => {},
    };

    const resolver = new RoleMembershipResolver({ connect: async () => client });

    // resolveRoleMembers with empty segs path
    const rm = await resolver.resolveRoleMembers('r1', 't1');
    assert.deepEqual(rm, []);

    // resolveDeptMembers with empty deptIds and empty segs path
    assert.deepEqual(await resolver.resolveDeptMembers([], 't1'), []);
    assert.deepEqual(await resolver.resolveDeptMembers(['d1'], 't1'), []);

    // resolveLeaderMember with parent having null head_member_id
    const leader = await resolver.resolveLeaderMember('d_child', 't1', { recursiveUp: true });
    assert.equal(leader, null);

    // resolveStarterDeptHeads with null dept_id in mdRes and duplicate head in deptRes
    const sHeads = await resolver.resolveStarterDeptHeads('m1', 't1');
    assert.deepEqual(sHeads.headMemberIds, ['m_same_head']);

    // isMemberInDept
    assert.equal(await resolver.isMemberInDept('m1', [], 't1'), false);

    // loadMemberOrgHierarchy
    const hier = await resolver.loadMemberOrgHierarchy('m1', 't1');
    assert.ok(hier);
  }

  // 6. DepartmentService & UserGroupService branches
  {
    const client = {
      query: async (sql, params) => {
        if (sql.includes('SELECT id, path FROM admin_departments WHERE tenant_id = $1 AND id = $2')) {
          return { rows: [{ id: 'd1', path: '/d1/' }] };
        }
        if (sql.includes('SELECT id FROM admin_memberships WHERE tenant_id = $1 AND id = $2')) {
          return { rows: [{ id: params ? (params[1] || 'm1') : 'm1' }] };
        }
        if (sql.includes('FROM admin_department_roles dr') && sql.includes('JOIN admin_roles r')) {
          return { rows: [{ dept_id: 'd1', role_id: 'r_super', is_super_admin: true }] };
        }
        if (sql.includes('SELECT * FROM admin_user_groups WHERE tenant_id = $1 AND id = $2 FOR UPDATE')) {
          return { rows: [{ id: 'g1', code: 'GRP1', is_active: false }] };
        }
        if (sql.includes('FROM admin_user_group_roles ugr') && sql.includes('JOIN admin_roles r')) {
          return { rows: [{ role_id: 'r_normal', is_super_admin: false }] };
        }
        if (sql.includes('SELECT DISTINCT permission FROM admin_role_permissions')) {
          return { rows: [{ permission: 'org:group:manage' }] };
        }
        if (sql.includes('UPDATE admin_user_groups')) {
          return { rows: [{ id: 'g1', code: 'GRP1', is_active: true }] };
        }
        if (sql.includes('SELECT id FROM admin_user_groups WHERE tenant_id = $1 AND id = $2')) {
          return { rows: [{ id: 'g1', is_active: true }] };
        }
        if (sql.includes('SELECT id, is_super_admin FROM admin_roles WHERE tenant_id = $1 AND id = ANY')) {
          return { rows: [{ id: 'r_normal', is_super_admin: false }] };
        }
        return { rows: [] };
      },
      release: () => {},
    };

    const mockPermSvc = {
      validateGrantablePermissions: (opPerms, isSuper, perms) => {},
    };

    const deptSvc = new DepartmentService({ connect: async () => client }, mockPermSvc);

    // addMember: dept has super admin role and operator is not super admin -> throws PRIVILEGE_ESCALATION_DENIED
    await assert.rejects(async () => {
      await deptSvc.addMember('t1', 'd1', 'm1', undefined, undefined, { isSuperAdmin: false, permissions: [] });
    }, /禁止将成员加入包含超级管理员角色的部门/);

    const groupSvc = new UserGroupService({ connect: async () => client }, mockPermSvc);

    // update: reactivate group with normal operator and normal roles
    const upRes = await groupSvc.update('t1', 'g1', { isActive: true }, { isSuperAdmin: false, permissions: ['org:group:manage'] });
    assert.equal(upRes.id, 'g1');

    // addMember: with normal operator and normal roles
    const addMemRes = await groupSvc.addMember('t1', 'g1', 'm1', { isSuperAdmin: false, permissions: ['org:group:manage'] });
    assert.equal(addMemRes.success, true);

    // setRoles: with normal operator and normal roles
    await groupSvc.setRoles('t1', 'g1', ['r_normal'], { isSuperAdmin: false, permissions: ['org:group:manage'] });

    // Additional edge branches for DeptService and GroupService:
    let collisionDeptCode = false;
    let collisionGrpCode = false;
    let countEmpty = false;
    let childEmpty = false;
    let existEmpty = false;
    let otherEmpty = false;

    const clientDeep = {
      query: async (sql, params) => {
        if (sql.includes('count(*) as total FROM admin_departments')) {
          if (countEmpty) return { rows: [] };
          return { rows: [{ total: '0' }] };
        }
        if (sql.includes('SELECT id FROM admin_departments WHERE tenant_id = $1 AND code = $2 AND id != $3')) {
          if (collisionDeptCode) return { rows: [{ id: 'd_collision' }] };
          return { rows: [] };
        }
        if (sql.includes('SELECT id FROM admin_user_groups WHERE tenant_id = $1 AND code = $2 AND id != $3')) {
          if (collisionGrpCode) return { rows: [{ id: 'g_collision' }] };
          return { rows: [] };
        }
        if (sql.includes('FROM admin_departments WHERE tenant_id = $1 AND id = $2')) {
          return { rows: [{ id: 'd1', code: 'D1', name: 'Dept 1', path: '/d1/', parent_id: null, is_active: true }] };
        }
        if (sql.includes('FROM admin_departments WHERE tenant_id = $1 AND id = ANY')) {
          return { rows: [{ id: 'd1' }] };
        }
        if (sql.includes('DELETE FROM admin_departments')) {
          return { rows: [{ id: 'd1' }] };
        }
        if (sql.includes('UPDATE admin_departments')) {
          const hId = (params && params[2] !== undefined) ? params[2] : null;
          return { rows: [{ id: 'd1', code: 'D1', name: 'Dept 1 Updated', head_member_id: hId, headMemberId: hId }] };
        }
        if (sql.includes('INSERT INTO admin_departments')) {
          const hId = (params && params[6]) || null;
          return { rows: [{ id: 'd_new', headMemberId: hId, head_member_id: hId }] };
        }
        if (sql.includes('SELECT name FROM admin_memberships WHERE tenant_id = $1 AND id = $2')) {
          if (params && params[1] === 'm_ghost') return { rows: [] };
          return { rows: [{ name: '张主管' }] };
        }
        if (sql.includes('SELECT count(*) as cnt FROM admin_departments WHERE tenant_id = $1 AND parent_id = $2')) {
          if (childEmpty) return { rows: [] };
          return { rows: [{ cnt: '0' }] };
        }
        if (sql.includes('SELECT member_id FROM admin_member_departments WHERE tenant_id = $1 AND dept_id = $2')) {
          return { rows: [] };
        }
        if (sql.includes('SELECT is_primary FROM admin_member_departments WHERE tenant_id = $1 AND member_id = $2 AND dept_id = $3') ||
            sql.includes('SELECT id, is_primary FROM admin_member_departments WHERE tenant_id = $1 AND member_id = $2 AND dept_id = $3')) {
          if (params && params[1] === 'm_existing') return { rows: [{ is_primary: true }] };
          return { rows: [] };
        }
        if (sql.includes('SELECT count(*) as cnt FROM admin_member_departments WHERE tenant_id = $1 AND member_id = $2 AND dept_id != $3')) {
          if (otherEmpty) return { rows: [] };
          return { rows: [{ cnt: '0' }] };
        }
        if (sql.includes('SELECT count(*) as cnt FROM admin_member_departments WHERE tenant_id = $1 AND member_id = $2')) {
          if (existEmpty) return { rows: [] };
          return { rows: [{ cnt: '1' }] };
        }
        if (sql.includes('SELECT id FROM admin_memberships WHERE tenant_id = $1 AND id = $2')) {
          return { rows: [{ id: params ? (params[1] || 'm1') : 'm1' }] };
        }
        if (sql.includes('SELECT id, is_active FROM admin_departments WHERE tenant_id = $1')) {
          return { rows: [{ id: 'd1', is_active: true }] };
        }
        if (sql.includes('FROM admin_department_roles dr')) {
          return { rows: [{ dept_id: 'd1', role_id: 'r_inher', is_super_admin: false }] };
        }
        if (sql.includes('SELECT id, path, is_active FROM admin_departments WHERE tenant_id = $1 AND (path LIKE $2') ||
            sql.includes('SELECT id, path FROM admin_departments WHERE tenant_id = $1 AND path LIKE $2')) {
          return { rows: [{ id: 'd1', path: '/d1/', is_active: true }] };
        }
        if (sql.includes('FROM admin_user_groups WHERE tenant_id = $1 AND id = $2')) {
          return { rows: [{ id: 'g1', code: 'GRP1', name: 'Group 1', is_active: true }] };
        }
        if (sql.includes('UPDATE admin_user_groups')) {
          return { rows: [{ id: 'g1', code: 'GRP1', name: 'Group 1' }] };
        }
        if (sql.includes('SELECT id, is_super_admin FROM admin_roles WHERE tenant_id = $1 AND id = ANY')) {
          return { rows: [{ id: 'r_normal', is_super_admin: false }] };
        }
        if (sql.includes('SELECT DISTINCT permission FROM admin_role_permissions WHERE tenant_id = $1 AND role_id = ANY')) {
          return { rows: [{ permission: 'perm_normal' }] };
        }
        return { rows: [] };
      },
      release: () => {},
    };

    const deptSvcDeep = new DepartmentService({ connect: async () => clientDeep }, mockPermSvc);
    const grpSvcDeep = new UserGroupService({ connect: async () => clientDeep }, mockPermSvc);

    // 1) listOptions with total = 0 & countEmpty (b17[1]@L183)
    countEmpty = true;
    const listRes = await deptSvcDeep.listOptions('t1', { page: 1, pageSize: 10, search: 'kw' });
    assert.equal(listRes.total, 0);
    countEmpty = false;

    // 2) update with dto.code === existing.code
    const upDeptSameCode = await deptSvcDeep.update('t1', 'd1', { code: 'D1', name: 'Dept 1' }, { operatorMemberId: 'op1' });
    assert.ok(upDeptSameCode);

    // 2b) update with code collision (b37[1]@L345)
    collisionDeptCode = true;
    await assert.rejects(async () => {
      await deptSvcDeep.update('t1', 'd1', { code: 'NEW_CODE' }, { operatorMemberId: 'op1' });
    }, /已被占用/);
    collisionDeptCode = false;

    // 2c) update without collision (b37[1]@L345 false branch)
    const upDeptFree = await deptSvcDeep.update('t1', 'd1', { code: 'NEW_FREE_CODE' }, { operatorMemberId: 'op1' });
    assert.ok(upDeptFree);

    // 2d) update with headMemberId ghost (b53[1]@L415 false branch) and headMemberId found (true branch)
    const upDeptHeadGhost = await deptSvcDeep.update('t1', 'd1', { headMemberId: 'm_ghost' }, { operatorMemberId: 'op1' });
    assert.equal(upDeptHeadGhost.headMemberName, null);
    const upDeptHeadFound = await deptSvcDeep.update('t1', 'd1', { headMemberId: 'm1' }, { operatorMemberId: 'op1' });
    assert.equal(upDeptHeadFound.headMemberName, '张主管');

    // 3) create with headMemberId and membership found (b53[1]@L415)
    const createHeadFound = await deptSvcDeep.create('t1', { name: 'D_Head', code: 'DH', headMemberId: 'm1' }, { operatorMemberId: 'op1' });
    assert.equal(createHeadFound.headMemberName, '张主管');

    // 3b) create with headMemberId but membership not found
    const createHeadGhost = await deptSvcDeep.create('t1', { name: 'D_Ghost', code: 'DG', headMemberId: 'm_ghost' }, { operatorMemberId: 'op1' });
    assert.ok(createHeadGhost);

    // 4) move with role already in beforeRoles (b63[1]@L529)
    await deptSvcDeep.move('t1', 'd1', undefined, undefined, { operatorMemberId: 'op1' });

    // 5) delete with childEmpty (b70[1]@L591)
    childEmpty = true;
    await deptSvcDeep.delete('t1', 'd1', { operatorMemberId: 'op1' });
    childEmpty = false;

    // 6) addMember with currentAff existing and isPrimary true (b83[0]@L747 true branch)
    const addMemPri = await deptSvcDeep.addMember('t1', 'd1', 'm_existing', 'Engineer', true, { isSuperAdmin: true, permissions: ['*'] });
    assert.equal(addMemPri.success, true);

    // 6b) addMember with currentAff existing and isPrimary undefined (b83[0]@L747 false branch)
    const addMemCurr = await deptSvcDeep.addMember('t1', 'd1', 'm_existing', 'Engineer', undefined, { isSuperAdmin: true, permissions: ['*'] });
    assert.equal(addMemCurr.success, true);

    // 7) addMember with existEmpty (b84[1]@L753)
    existEmpty = true;
    const addMemNotFirst = await deptSvcDeep.addMember('t1', 'd1', 'm_new', false, undefined, { isSuperAdmin: true, permissions: ['*'] });
    assert.equal(addMemNotFirst.success, true);
    existEmpty = false;

    // 8) removeMember with otherEmpty (b92[1]@L803)
    otherEmpty = true;
    const remMem = await deptSvcDeep.removeMember('t1', 'd1', 'm_existing');
    assert.equal(remMem.success, true);
    otherEmpty = false;

    // 9) group update with dto.code === existing.code
    const upGrpSameCode = await grpSvcDeep.update('t1', 'g1', { code: 'GRP1' }, { isSuperAdmin: true, permissions: ['*'] });
    assert.ok(upGrpSameCode);

    // 9b) group update with code collision (b112[1]@L1029)
    collisionGrpCode = true;
    await assert.rejects(async () => {
      await grpSvcDeep.update('t1', 'g1', { code: 'NEW_GRP_CODE' }, { isSuperAdmin: true, permissions: ['*'] });
    }, /已被占用/);
    collisionGrpCode = false;

    // 9c) group update without collision (b112[1]@L1029 false branch)
    const upGrpFree = await grpSvcDeep.update('t1', 'g1', { code: 'NEW_FREE_GRP' }, { isSuperAdmin: true, permissions: ['*'] });
    assert.ok(upGrpFree);

    // 10) setRoles with operator lacking isSuperAdmin property (operator.isSuperAdmin ?? false)
    await grpSvcDeep.setRoles('t1', 'g1', ['r_normal'], { permissions: ['*'] });
  }

  // 7. OrgController saveMemberAffiliations branches
  {
    const client = {
      query: async (sql, params) => {
        if (sql.includes('pg_advisory_xact_lock_shared')) return { rows: [] };
        if (sql.includes('SELECT id, path FROM admin_departments WHERE tenant_id = $1 AND id = ANY')) {
          return { rows: [{ id: 'd1', path: '/d1/' }] };
        }
        if (sql.includes('SELECT id FROM admin_departments WHERE tenant_id = $1 AND id = ANY') && sql.includes('FOR UPDATE')) {
          return { rows: [{ id: 'd1' }] };
        }
        if (sql.includes('SELECT id FROM admin_memberships WHERE tenant_id = $1 AND id = $2')) {
          return { rows: [{ id: params ? (params[1] || 'm1') : 'm1' }] };
        }
        return { rows: [] };
      },
      release: () => {},
    };

    const listener = new MemberExtensionListener({ connect: async () => client });
    const ctrl = new OrgController(null, null, listener);

    // Save with duplicate deptId in affiliations, no primaryDeptId, and falsy deptId
    // Mock saveMemberAffiliations on listener to avoid strict dept check failure
    const origSave = listener.saveMemberAffiliations;
    listener.saveMemberAffiliations = async () => {};

    const res = await ctrl.saveMemberAffiliations(
      { tenantId: 't1', id: 'op1', isSuperAdmin: true, permissions: ['*'] },
      'm1',
      {
        primaryDeptId: null,
        affiliations: [
          { deptId: 'd1', isPrimary: true },
          { deptId: 'd1', isPrimary: false },
          { deptId: '', isPrimary: false },
        ],
      },
    );
    assert.equal(res.success, true);

    const resNullAff = await ctrl.saveMemberAffiliations(
      { tenantId: 't1', id: 'op1', isSuperAdmin: true, permissions: ['*'] },
      'm1',
      { primaryDeptId: null, affiliations: null },
    );
    assert.equal(resNullAff.success, true);

    listener.saveMemberAffiliations = origSave;
  }

  console.log('  ✓ SUITE 11: 服务端全部剩余分支与边缘用例断言通过');
}

// ==============================================================================
// SUITE 12: Client Components & Identity Picker 100% Perfection
// ==============================================================================
console.log('>>> [SUITE 12] Client Components & Identity Picker 100% Perfection');

{
  const origGet = apiClient.get;
  const origPost = apiClient.post;
  const origPut = apiClient.put;
  const origDelete = apiClient.delete;
  const origConfirm = window.confirm;
  const origAlert = window.alert;
  window.alert = () => {};
  window.confirm = () => true;
  const origFetch = globalThis.fetch;

  function setInputValue(input, value) {
    if (!input) return;
    const setter =
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set ||
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')?.set;
    if (setter) {
      setter.call(input, value);
    } else {
      input.value = value;
    }
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function setSelectValue(select, value) {
    if (!select) return;
    const setter =
      Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')?.set ||
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(select), 'value')?.set;
    if (setter) {
      setter.call(select, value);
    } else {
      select.value = value;
    }
    select.dispatchEvent(new Event('change', { bubbles: true }));
  }

  // --------------------------------------------------------------------------
  // 1. MemberAffiliationDetailBlock (100%)
  // --------------------------------------------------------------------------
  {
    // A: Context empty
    const vEmpty = render(React.createElement(MemberAffiliationDetailBlock, { context: {} }));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    vEmpty.unmount();

    // B: Normal + res without memberId (covers b3[1]@L26)
    let blockReturnOther = false;
    apiClient.get = async (url) => {
      if (url.includes('/org/members/affiliations-batch')) {
        if (blockReturnOther) return { m_other_id: { affiliations: [] } };
        return {
          m_block: {
            primaryDeptName: '技术部',
            affiliations: [
              { deptId: '', deptName: '兼岗无ID', isPrimary: false },
              { deptId: 'd_pri', deptName: '主技术部', isPrimary: true },
            ],
          },
          m_null_aff: {
            primaryDeptName: null,
            affiliations: null,
          },
        };
      }
      return {};
    };

    const vBlock = render(
      React.createElement(MemberAffiliationDetailBlock, { context: { entityId: 'm_block' } }),
    );
    const vBlockNull = render(
      React.createElement(MemberAffiliationDetailBlock, { context: { entityId: 'm_null_aff' } }),
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });

    // Events: non-matching, matching, and empty detail
    act(() => {
      window.dispatchEvent(new CustomEvent('admin:org:invalidate', { detail: { memberId: 'diff_id' } }));
    });
    act(() => {
      window.dispatchEvent(new CustomEvent('admin:org:invalidate', { detail: { memberId: 'm_block' } }));
    });
    act(() => {
      window.dispatchEvent(new CustomEvent('admin:org:invalidate', { detail: {} }));
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });

    // b3[1]@L26: res without memberId
    blockReturnOther = true;
    act(() => {
      window.dispatchEvent(new CustomEvent('admin:org:invalidate', { detail: { memberId: 'm_block' } }));
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    blockReturnOther = false;

    vBlock.unmount();
    vBlockNull.unmount();
  }

  // --------------------------------------------------------------------------
  // 2. MemberDeptColumn (100%)
  // --------------------------------------------------------------------------
  {
    // A: No row or row without id
    const vNoId = render(React.createElement(MemberDeptColumn, { row: null }));
    const vEmptyRow = render(React.createElement(MemberDeptColumn, { row: {} }));
    vNoId.unmount();
    vEmptyRow.unmount();

    // B: Secondary only / None / ExtraCount = 0 / ExtraCount > 0 / null affiliations
    apiClient.get = async (url) => {
      return {
        m_sec_only: {
          primaryDeptName: null,
          affiliations: [{ deptId: 'd2', deptName: '兼任组', isPrimary: false }],
        },
        m_empty_aff: {
          primaryDeptName: null,
          affiliations: [],
        },
        m_null_affs: {
          primaryDeptName: '总裁办',
          affiliations: null,
        },
        m_single_pri: {
          primaryDeptName: '财务部',
          affiliations: [{ deptId: 'd1', deptName: '财务部', isPrimary: true }],
        },
        m_multi: {
          primaryDeptName: '技术中心',
          affiliations: [
            { deptId: 'd1', deptName: '技术中心', isPrimary: true },
            { deptId: 'd2', deptName: '前端组', isPrimary: false },
          ],
        },
      };
    };

    const vSec = render(React.createElement(MemberDeptColumn, { row: { id: 'm_sec_only' } }));
    const vEmptyAff = render(React.createElement(MemberDeptColumn, { row: { id: 'm_empty_aff' } }));
    const vNullAffs = render(React.createElement(MemberDeptColumn, { row: { id: 'm_null_affs' } }));
    const vSingle = render(React.createElement(MemberDeptColumn, { row: { id: 'm_single_pri' } }));
    const vMulti = render(React.createElement(MemberDeptColumn, { row: { id: 'm_multi' } }));
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });

    // Cache invalidation functions
    invalidateMemberDeptCache('other_m');
    invalidateMemberDeptCache('m_multi');
    invalidateMemberDeptCache();

    // Test unmount before invalidate listener runs
    const vTemp = render(React.createElement(MemberDeptColumn, { row: { id: 'm_temp' } }));
    vTemp.unmount();
    invalidateMemberDeptCache('m_temp');

    // Test expired cache (Date.now() > entry.expireAt)
    setCachedAffiliation('m_exp_test', { primaryDeptName: '过期部', affiliations: [] }, Date.now() - 1000);
    assert.equal(getCachedAffiliation('m_exp_test'), undefined);
    assert.equal(getCachedAffiliation('non_existent'), undefined);

    // Test default expireAt arg (branch b3[0]@L44)
    setCachedAffiliation('m_default', { primaryDeptName: '默认部', affiliations: [] });
    assert.ok(getCachedAffiliation('m_default'));

    // Test apiClient.get returning null (covers if (res) false branch)
    apiClient.get = async () => null;
    const vNullRes = render(React.createElement(MemberDeptColumn, { row: { id: 'm_null_res' } }));
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    vNullRes.unmount();

    vSec.unmount();
    vEmptyAff.unmount();
    vNullAffs.unmount();
    vSingle.unmount();
    vMulti.unmount();
  }

  // --------------------------------------------------------------------------
  // 3. MemberAffiliationField (100%)
  // --------------------------------------------------------------------------
  {
    let probeMode = 'text'; // 'text', 'exists_false', 'disabled', 'dict', '404_resp', '404_status', '404_code', '500', 'null_items', 'no_depts'

    apiClient.get = async (url) => {
      if (url.includes('/org/departments/options')) {
        if (probeMode === 'null_items') return {};
        if (probeMode === 'no_depts') return { items: [] };
        return {
          items: [
            { id: 'd1', name: '研发部' },
            { id: 'd2', name: '运营部' },
          ],
        };
      }
      if (url.includes('/dict/types/active/org_position')) {
        if (probeMode === '404_resp') {
          const err = new Error('Not found');
          err.response = { status: 404 };
          throw err;
        }
        if (probeMode === '404_status') {
          const err = new Error('Not found');
          err.status = 404;
          throw err;
        }
        if (probeMode === '404_code') {
          const err = new Error('Not found');
          err.code = 'NOT_FOUND';
          throw err;
        }
        if (probeMode === '500') {
          throw new Error('Dict fail');
        }
        if (probeMode === '500_no_msg') {
          const err = new Error();
          err.message = '';
          throw err;
        }
        if (probeMode === 'exists_false') {
          return { exists: false };
        }
        if (probeMode === 'disabled') {
          return { exists: true, isEnabled: false };
        }
        if (probeMode === 'dict' || probeMode === 'dict_null_items') {
          return { exists: true, isEnabled: true };
        }
        if (probeMode === 'text') {
          return { exists: false };
        }
        return { notFound: true };
      }
      if (url.includes('/dict/consume/org_position')) {
        if (probeMode === 'dict_null_items') return {};
        return { items: [{ value: 'p1', label: '首席架构师' }] };
      }
      return {};
    };

    // A: 404 response variants
    for (const m of ['404_resp', '404_status', '404_code', 'exists_false']) {
      probeMode = m;
      const v = render(React.createElement(MemberAffiliationField, { value: undefined }));
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      v.unmount();
    }

    // B: 500 error & retry button & close alert
    probeMode = '500';
    const vErr = render(React.createElement(MemberAffiliationField, { value: undefined }));
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    const alertCloseBtn = vErr.container.querySelector('div[role="alert"] button');
    if (alertCloseBtn) act(() => { alertCloseBtn.click(); });
    const retryBtn = vErr.container.querySelector('button[title="重试探活"]');
    if (retryBtn) {
      probeMode = 'text';
      act(() => { retryBtn.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    }
    vErr.unmount();

    // 500 error without message
    probeMode = '500_no_msg';
    const vErrNoMsg = render(React.createElement(MemberAffiliationField, { value: undefined }));
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    vErrNoMsg.unmount();

    // Dict mode with null items
    probeMode = 'dict_null_items';
    const vDictNullItems = render(React.createElement(MemberAffiliationField, { value: undefined }));
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    vDictNullItems.unmount();

    // C: null items & no depts
    probeMode = 'null_items';
    const vNull = render(React.createElement(MemberAffiliationField, { value: undefined }));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    vNull.unmount();

    probeMode = 'no_depts';
    const vNoDepts = render(React.createElement(MemberAffiliationField, { value: undefined }));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    const emptyBtn = vNoDepts.container.querySelector('button');
    if (emptyBtn) act(() => { emptyBtn.click(); });
    vNoDepts.unmount();

    // D: Full interactive flow (text mode & dict mode)
    probeMode = 'text';
    let fieldVal = { primaryDeptId: null, affiliations: [] };
    const vMain = render(
      React.createElement(MemberAffiliationField, {
        value: fieldVal,
        onChange: (v) => { fieldVal = v; },
        disabled: false,
      }),
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });

    // Click to add first affiliation
    let addBtn = vMain.container.querySelector('button');
    if (addBtn) act(() => { addBtn.click(); });

    // Re-render with 1 affiliation
    vMain.rerender(
      React.createElement(MemberAffiliationField, {
        value: fieldVal,
        onChange: (v) => { fieldVal = v; },
        disabled: false,
      }),
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });

    // Click "+ 添加兼岗部门"
    const addSub = Array.from(vMain.container.querySelectorAll('button')).find((b) => b.textContent?.includes('添加兼岗部门'));
    if (addSub) act(() => { addSub.click(); });

    // Re-render with 2 affiliations
    vMain.rerender(
      React.createElement(MemberAffiliationField, {
        value: fieldVal,
        onChange: (v) => { fieldVal = v; },
        disabled: false,
      }),
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });

    // Click "+ 添加兼岗部门" again (all depts occupied -> fallback to departments[0])
    const addThird = Array.from(vMain.container.querySelectorAll('button')).find((b) => b.textContent?.includes('添加兼岗部门'));
    if (addThird) act(() => { addThird.click(); });

    // Inputs & Selects change
    const inputs = vMain.container.querySelectorAll('input');
    if (inputs.length > 0) {
      act(() => { setInputValue(inputs[0], '技术主管'); });
    }
    if (inputs.length > 1) {
      act(() => { setInputValue(inputs[1], '助理'); });
    }
    const selects = vMain.container.querySelectorAll('select');
    if (selects.length > 0) {
      act(() => { setSelectValue(selects[0], 'd2'); });
    }
    if (selects.length > 1) {
      act(() => { setSelectValue(selects[1], 'd1'); });
    }

    // Set primary on second affiliation
    const setPriBtn = Array.from(vMain.container.querySelectorAll('button')).find((b) => b.textContent === '设为主');
    if (setPriBtn) act(() => { setPriBtn.click(); });

    // Re-render after set primary
    vMain.rerender(
      React.createElement(MemberAffiliationField, {
        value: fieldVal,
        onChange: (v) => { fieldVal = v; },
      }),
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    vMain.unmount();

    // Dedicated test: Remove primary affiliation when nextList.length > 0 (lines 124, 125)
    let removeVal = {
      primaryDeptId: 'd1',
      affiliations: [
        { deptId: 'd1', isPrimary: true, position: 'pos1' },
        { deptId: 'd2', isPrimary: false, position: 'pos2' },
      ],
    };
    const vRemoveTest = render(React.createElement(MemberAffiliationField, {
      value: removeVal,
      onChange: (v) => { removeVal = v; },
    }));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    const delBtns0 = vRemoveTest.container.querySelectorAll('button[title="移除该条部门记录"]');
    if (delBtns0.length > 1) {
      act(() => { delBtns0[1].click(); });
    } else if (delBtns0.length > 0) {
      act(() => { delBtns0[0].click(); });
    }
    assert.equal(removeVal.primaryDeptId, 'd2');
    assert.equal(removeVal.affiliations[0].isPrimary, true);

    // Remove remaining item -> tests nextList.length === 0 (line 127)
    vRemoveTest.rerender(React.createElement(MemberAffiliationField, {
      value: removeVal,
      onChange: (v) => { removeVal = v; },
    }));
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    const delBtnsRemaining = vRemoveTest.container.querySelectorAll('button[title="移除该条部门记录"]');
    if (delBtnsRemaining.length > 0) {
      act(() => { delBtnsRemaining[0].click(); });
    }
    assert.equal(removeVal.primaryDeptId, null);
    assert.equal(removeVal.affiliations.length, 0);

    // Test removing secondary item -> tests item.isPrimary === false branch
    let removeSecVal = {
      primaryDeptId: 'd1',
      affiliations: [
        { deptId: 'd1', isPrimary: true, position: 'pos1' },
        { deptId: 'd2', isPrimary: false, position: 'pos2' },
      ],
    };
    vRemoveTest.rerender(React.createElement(MemberAffiliationField, {
      value: removeSecVal,
      onChange: (v) => { removeSecVal = v; },
    }));
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    const delBtnsSec = vRemoveTest.container.querySelectorAll('button[title="移除该条部门记录"]');
    if (delBtnsSec.length > 2) {
      act(() => { delBtnsSec[2].click(); });
    }
    assert.equal(removeSecVal.primaryDeptId, 'd1');
    assert.equal(removeSecVal.affiliations.length, 1);
    vRemoveTest.unmount();

    // E: Error mode with affiliations rendered (with and without position)
    probeMode = '500';
    const vErrWithAff = render(React.createElement(MemberAffiliationField, {
      value: { primaryDeptId: 'd1', affiliations: [{ deptId: 'd1', isPrimary: true, position: '架构师' }] },
    }));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    vErrWithAff.unmount();

    const vErrWithAffNoPos = render(React.createElement(MemberAffiliationField, {
      value: { primaryDeptId: 'd1', affiliations: [{ deptId: 'd1', isPrimary: true, position: '' }] },
    }));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    vErrWithAffNoPos.unmount();

    // F: Disabled mode & Dict mode (with and without position for b30)
    probeMode = 'disabled';
    const vDis = render(React.createElement(MemberAffiliationField, { value: { affiliations: [{ deptId: 'd1', isPrimary: true, position: 'pos' }] }, disabled: true }));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    vDis.unmount();

    const vDisEmptyPos = render(React.createElement(MemberAffiliationField, { value: { affiliations: [{ deptId: 'd1', isPrimary: true, position: '' }] }, disabled: true }));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    vDisEmptyPos.unmount();

    probeMode = 'dict';
    let dictVal = { primaryDeptId: 'd1', affiliations: [{ deptId: 'd1', isPrimary: true, position: 'p1' }] };
    const vDict = render(
      React.createElement(MemberAffiliationField, {
        value: dictVal,
        onChange: (v) => { dictVal = v; },
      }),
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    const posSelect = vDict.container.querySelector('div.w-full select');
    if (posSelect) {
      act(() => { setSelectValue(posSelect, 'p1'); });
    }
    vDict.unmount();

    // Dict mode with empty position
    const vDictEmptyPos = render(
      React.createElement(MemberAffiliationField, {
        value: { primaryDeptId: 'd1', affiliations: [{ deptId: 'd1', isPrimary: true, position: '' }] },
      }),
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    vDictEmptyPos.unmount();
  }

  // --------------------------------------------------------------------------
  // 4. DeptManagePage (100%)
  // --------------------------------------------------------------------------
  {
    let shouldFail = false;
    let deptList = [
      { id: 'd_root', name: '总公司', code: 'HQ', parentId: null, parent_id: null, path: '/d_root/', sortOrder: 1, sort_order: 1, isActive: true, is_active: true, headMemberId: 'm1', headMemberName: '张总' },
      { id: 'd_sub', name: '研发部', code: 'DEV', parentId: 'd_root', parent_id: 'd_root', path: '/d_root/d_sub/', sortOrder: 2, sort_order: 2, isActive: true, is_active: true, headMemberId: null, headMemberName: null },
      { id: 'd_nohead', name: '无主管名部', code: 'NOHEAD', parentId: 'd_root', path: '/d_root/d_nohead/', sortOrder: 3, sort_order: 3, isActive: true, is_active: true, headMemberId: 'm_head_only', headMemberName: null },
      { id: 'd_empty_parent', name: '', code: '', parentId: 'd_root', path: '/d_root/d_empty_parent/', sortOrder: 4, sort_order: 4, isActive: true, is_active: true, headMemberId: null, headMemberName: null },
    ];
    let memberList = [
      { id: 'm0', name: '架构师张三', isPrimary: true, is_primary: true, position: '架构师', status: 'active' },
      { id: 'm_fallback', name: '', isPrimary: undefined, is_primary: false, position: '', status: 'other' },
      { id: '', memberId: 'm_mid', name: '', isPrimary: undefined, is_primary: true, position: null, status: 'active' },
      { id: '', memberId: '', name: '无ID名', isPrimary: false, position: null, status: 'disabled' },
      ...Array.from({ length: 25 }, (_, i) => ({
        id: 'm' + (i + 1),
        name: '成员' + (i + 1),
        isPrimary: false,
        is_primary: false,
        position: '工程师',
        status: i % 2 === 0 ? 'active' : 'disabled',
      })),
    ];
    let roleList = [
      { roleId: 'r1', roleName: '部门主管', roleCode: 'MGR' },
      { roleId: '', role_id: 'r2', role_name: '副主管', role_code: 'SUB' },
    ];
    let allRolesList = [
      { id: 'r1', name: '部门主管', code: 'MGR' },
      { id: 'r2', name: '副主管', code: 'SUB' },
      { id: 'r_super', name: '超级特权角色', code: 'SUPER', isSuperAdmin: true },
      { id: 'r_nocode', name: '无编码角色' },
    ];
    let membersAndRolesNull = false;

    apiClient.get = async (url) => {
      if (url === '/org/departments') return deptList;
      if (url.includes('/members?')) {
        return {
          items: [{ id: 'cand_1', name: '候选主管', username: 'cand1' }],
          total: 1,
        };
      }
      if (url.includes('/members')) return membersAndRolesNull ? null : memberList;
      if (url.includes('/roles') && url.includes('/org/departments/')) return membersAndRolesNull ? null : roleList;
      if (url === '/roles') return membersAndRolesNull ? null : allRolesList;
      return [];
    };

    apiClient.post = async () => {
      if (shouldFail) throw new Error('Create dept error');
      return { id: 'd_new' };
    };
    apiClient.put = async () => {
      if (shouldFail) throw new Error('Update dept error');
      return { success: true };
    };
    apiClient.delete = async () => {
      if (shouldFail) throw new Error('Delete dept error');
      return { success: true };
    };

    assert.equal(getErrMsg({ response: { data: { message: 'Api error' } } }, 'fb'), 'Api error');
    assert.equal(getErrMsg(new Error('Normal error'), 'fb'), 'Normal error');
    assert.equal(getErrMsg({}, 'fb'), 'fb');

    const vDept = render(React.createElement(DeptManagePage));
    await act(async () => { await new Promise((r) => setTimeout(r, 60)); });

    // 1. Select node d_sub with null members & roles (hits lines 156, 157, 160)
    membersAndRolesNull = true;
    let treeNodeBtns = vDept.container.querySelectorAll('button');
    let subNodeBtn = Array.from(treeNodeBtns).find((b) => b.textContent?.includes('研发部'));
    if (subNodeBtn) act(() => { subNodeBtn.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    membersAndRolesNull = false;

    // Select node d_nohead (headMemberName is null, hits line 494)
    treeNodeBtns = vDept.container.querySelectorAll('button');
    let noHeadNodeBtn = Array.from(treeNodeBtns).find((b) => b.textContent?.includes('无主管名部'));
    if (noHeadNodeBtn) act(() => { noHeadNodeBtn.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });

    // Edit d_nohead (selectedDept.headMemberId is truthy, hits lines 521, 802, 321)
    let editNoHeadBtn = Array.from(vDept.container.querySelectorAll('button')).find((b) => b.textContent?.includes('编辑'));
    if (editNoHeadBtn) {
      act(() => { editNoHeadBtn.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      let saveBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('确定保存'));
      if (saveBtn) await act(async () => { saveBtn.click(); await new Promise((r) => setTimeout(r, 30)); });
    }

    // Select node d_empty_parent (empty name and code, hits lines 752, 754)
    treeNodeBtns = vDept.container.querySelectorAll('button');
    let emptyParentNodeBtn = Array.from(treeNodeBtns).find((b) => b.textContent?.includes('[]'));
    if (emptyParentNodeBtn) act(() => { emptyParentNodeBtn.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });

    let addSubEmptyBtn = Array.from(vDept.container.querySelectorAll('button')).find((b) => b.textContent?.includes('添加子部门'));
    if (addSubEmptyBtn) {
      act(() => { addSubEmptyBtn.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      let cancelBtn = Array.from(document.querySelectorAll('div[role="dialog"] button')).find((b) => b.textContent === '取消');
      if (cancelBtn) act(() => { cancelBtn.click(); });
    }

    // Reselect d_root
    treeNodeBtns = vDept.container.querySelectorAll('button');
    let rootNodeBtn = Array.from(treeNodeBtns).find((b) => b.textContent?.includes('总公司'));
    if (rootNodeBtn) act(() => { rootNodeBtn.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });

    // 2. Member filters & search & pagination
    const selectFilter = vDept.container.querySelector('select');
    if (selectFilter) {
      act(() => { setSelectValue(selectFilter, 'primary'); });
      act(() => { setSelectValue(selectFilter, 'secondary'); });
      act(() => { setSelectValue(selectFilter, 'all'); });
    }
    const kwInput = vDept.container.querySelector('input[placeholder*="搜索成员"]');
    if (kwInput) {
      act(() => { setInputValue(kwInput, '架构'); });
      act(() => { setInputValue(kwInput, '张三'); });
      act(() => { setInputValue(kwInput, '未匹配'); });
      act(() => { setInputValue(kwInput, ''); });
    }
    const pageNextBtn = Array.from(vDept.container.querySelectorAll('button')).find((b) => b.textContent?.includes('下一页'));
    if (pageNextBtn) act(() => { pageNextBtn.click(); });
    const pagePrevBtn = Array.from(vDept.container.querySelectorAll('button')).find((b) => b.textContent?.includes('上一页'));
    if (pagePrevBtn) act(() => { pagePrevBtn.click(); });

    // 3. Create sub-department
    const addSubBtn = Array.from(vDept.container.querySelectorAll('button')).find((b) => b.textContent?.includes('添加子部门'));
    if (addSubBtn) {
      act(() => { addSubBtn.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      const cancelBtn = Array.from(document.querySelectorAll('div[role="dialog"] button')).find((b) => b.textContent === '取消');
      if (cancelBtn) act(() => { cancelBtn.click(); });
    }

    // 4. Create top-level department
    const createTopBtn = Array.from(vDept.container.querySelectorAll('button')).find((b) => b.textContent?.includes('新建顶级部门'));
    if (createTopBtn) {
      act(() => { createTopBtn.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });

      const codeInp = document.querySelector('#dept-code');
      const nameInp = document.querySelector('#dept-name');
      const sortInp = document.querySelector('#dept-sort');
      if (codeInp) act(() => { setInputValue(codeInp, 'TOP_1'); });
      if (nameInp) act(() => { setInputValue(nameInp, '新顶级部'); });
      if (sortInp) {
        act(() => { setInputValue(sortInp, '10'); });
        act(() => { setInputValue(sortInp, ''); }); // parseInt NaN fallback to 0
        act(() => { setInputValue(sortInp, '10'); });
      }

      shouldFail = true;
      let saveBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('确定保存'));
      if (saveBtn) await act(async () => { saveBtn.click(); await new Promise((r) => setTimeout(r, 30)); });
      const editAlertClose = document.querySelector('div[role="alert"] button');
      if (editAlertClose) act(() => { editAlertClose.click(); });

      shouldFail = false;
      saveBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('确定保存'));
      if (saveBtn) await act(async () => { saveBtn.click(); await new Promise((r) => setTimeout(r, 30)); });
    }

    // Select d_sub (which has headMemberId: null, covering lines 520 and 320 right sides)
    treeNodeBtns = vDept.container.querySelectorAll('button');
    subNodeBtn = Array.from(treeNodeBtns).find((b) => b.textContent?.includes('研发部'));
    if (subNodeBtn) act(() => { subNodeBtn.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });

    // 5. Edit department
    const editBtn = Array.from(vDept.container.querySelectorAll('button')).find((b) => b.textContent?.includes('编辑'));
    if (editBtn) {
      act(() => { editBtn.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });

      const nameInp = document.querySelector('#dept-name');
      if (nameInp) act(() => { setInputValue(nameInp, '改名部'); });

      // Select candidate in MemberSelect for dept-head (hits line 791 val truthy)
      const headInp = document.querySelector('input[placeholder*="选择部门主管"]');
      if (headInp) {
        const headContainer = headInp.closest('div.relative')?.querySelector('div');
        await act(async () => {
          headContainer?.click();
          headInp.focus();
          headInp.value = '候选';
          headInp.dispatchEvent(new Event('input', { bubbles: true }));
          headInp.dispatchEvent(new Event('change', { bubbles: true }));
        });
        await act(async () => { await new Promise((r) => setTimeout(r, 350)); });
        const candOption = Array.from(document.querySelectorAll('div')).filter((el) => el.textContent === '候选主管')[0];
        if (candOption) {
          await act(async () => {
            candOption.click();
            await new Promise((r) => setTimeout(r, 50));
          });
        }
      }

      // Clear head selection (hits line 791 val falsy)
      const clearHeadBtn = document.querySelector('button[title="清空选择"]');
      if (clearHeadBtn) act(() => { clearHeadBtn.click(); });

      const closeDialogBtn = Array.from(document.querySelectorAll('button')).find((b) => b.querySelector('span.sr-only') || b.textContent?.includes('Close'));
      if (closeDialogBtn) {
        act(() => { closeDialogBtn.click(); });
        await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
        act(() => { editBtn.click(); });
        await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      }

      shouldFail = true;
      let saveBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('确定保存'));
      if (saveBtn) await act(async () => { saveBtn.click(); await new Promise((r) => setTimeout(r, 30)); });
      const editAlertClose = document.querySelector('div[role="alert"] button');
      if (editAlertClose) act(() => { editAlertClose.click(); });

      shouldFail = false;
      saveBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('确定保存'));
      if (saveBtn) await act(async () => { saveBtn.click(); await new Promise((r) => setTimeout(r, 30)); });
    }

    // 6. Roles tab & assign roles
    const rolesTabBtn = Array.from(vDept.container.querySelectorAll('button')).find((b) => b.textContent?.includes('部门继承角色'));
    if (rolesTabBtn) {
      act(() => { rolesTabBtn.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });

      const assignBtn = Array.from(vDept.container.querySelectorAll('button')).find((b) => b.textContent?.includes('分配角色'));
      if (assignBtn) {
        act(() => { assignBtn.click(); });
        await act(async () => { await new Promise((r) => setTimeout(r, 30)); });

        const roleDialog = Array.from(document.querySelectorAll('div[role="dialog"]')).find((d) => d.textContent?.includes('为部门绑定继承角色'));
        if (roleDialog) {
          const searchInp = roleDialog.querySelector('input[placeholder*="搜索角色"]');
          if (searchInp) {
            act(() => { setInputValue(searchInp, '主管'); });
            act(() => { setInputValue(searchInp, 'SUPER'); });
            act(() => { setInputValue(searchInp, '未找到'); });
            act(() => { setInputValue(searchInp, ''); });
          }

          const chks = roleDialog.querySelectorAll('input[type="checkbox"]');
          if (chks.length > 1) {
            await act(async () => { chks[1].click(); await new Promise((r) => setTimeout(r, 20)); });
            await act(async () => { chks[1].click(); await new Promise((r) => setTimeout(r, 20)); });
          } else if (chks.length > 0) {
            await act(async () => { chks[0].click(); await new Promise((r) => setTimeout(r, 20)); });
            await act(async () => { chks[0].click(); await new Promise((r) => setTimeout(r, 20)); });
          }

          shouldFail = true;
          let saveRolesBtn = Array.from(roleDialog.querySelectorAll('button')).find((b) => b.textContent?.includes('保存绑定'));
          if (saveRolesBtn) await act(async () => { saveRolesBtn.click(); await new Promise((r) => setTimeout(r, 30)); });
          const rolesAlertClose = roleDialog.querySelector('button[aria-label="关闭提示"]') || roleDialog.querySelector('div[role="alert"] button');
          if (rolesAlertClose) act(() => { rolesAlertClose.click(); });

          const cancelRolesBtn = Array.from(roleDialog.querySelectorAll('button')).find((b) => b.textContent?.trim() === '取消');
          if (cancelRolesBtn) act(() => { cancelRolesBtn.click(); });

          // Re-open roles dialog and succeed
          act(() => { assignBtn.click(); });
          await act(async () => { await new Promise((r) => setTimeout(r, 30)); });

          shouldFail = false;
          const roleDialog2 = Array.from(document.querySelectorAll('div[role="dialog"]')).find((d) => d.textContent?.includes('为部门绑定继承角色'));
          saveRolesBtn = Array.from(roleDialog2?.querySelectorAll('button') || []).find((b) => b.textContent?.includes('保存绑定'));
          if (saveRolesBtn) await act(async () => { saveRolesBtn.click(); await new Promise((r) => setTimeout(r, 30)); });
        }
      }
    }

    // 7. Move department
    const moveBtn = Array.from(vDept.container.querySelectorAll('button')).find((b) => b.textContent?.includes('移动'));
    if (moveBtn) {
      act(() => { moveBtn.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });

      const moveSelect = document.querySelector('div[role="dialog"] select');
      if (moveSelect) {
        act(() => { setSelectValue(moveSelect, 'd_sub'); });
      }

      shouldFail = true;
      let confirmMoveBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('确认移动'));
      if (confirmMoveBtn) await act(async () => { confirmMoveBtn.click(); await new Promise((r) => setTimeout(r, 30)); });
      const moveAlertClose = document.querySelector('div[role="alert"] button');
      if (moveAlertClose) act(() => { moveAlertClose.click(); });

      const cancelMoveBtn = Array.from(document.querySelectorAll('div[role="dialog"] button')).find((b) => b.textContent === '取消');
      if (cancelMoveBtn) act(() => { cancelMoveBtn.click(); });

      // Re-open move dialog and succeed
      act(() => { moveBtn.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      confirmMoveBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('确认移动'));
      shouldFail = false;
      if (confirmMoveBtn) await act(async () => { confirmMoveBtn.click(); await new Promise((r) => setTimeout(r, 30)); });
    }

    // 8. Delete department
    const delBtn = Array.from(vDept.container.querySelectorAll('button')).find((b) => b.textContent?.includes('删除'));
    if (delBtn) {
      window.confirm = () => false;
      act(() => { delBtn.click(); });

      window.confirm = () => true;
      shouldFail = true;
      await act(async () => { delBtn.click(); await new Promise((r) => setTimeout(r, 30)); });

      shouldFail = false;
      await act(async () => { delBtn.click(); await new Promise((r) => setTimeout(r, 30)); });
    }

    vDept.unmount();

    // Direct test of fetchDepartments resolution logic (line 139 branches)
    // Case 1: preferredDeptId not in res, but res has items -> returns res[0]
    deptList = [{ id: 'd_first', name: 'First', code: 'FST', sortOrder: 1, isActive: true }];
    const vFallbackDept = render(React.createElement(DeptManagePage));
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    const moveBtnFallback = Array.from(vFallbackDept.container.querySelectorAll('button')).find((b) => b.textContent?.includes('移动'));
    if (moveBtnFallback) {
      act(() => { moveBtnFallback.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      const confirmBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('确认移动'));
      deptList = [{ id: 'd_second', name: 'Second', code: 'SND', sortOrder: 1, isActive: true }];
      if (confirmBtn) await act(async () => { confirmBtn.click(); await new Promise((r) => setTimeout(r, 30)); });
    }
    vFallbackDept.unmount();

    // Case 2: res is empty -> returns null
    deptList = [{ id: 'd_tmp', name: 'Tmp', code: 'TMP', sortOrder: 1, isActive: true }];
    const vEmptyFallbackDept = render(React.createElement(DeptManagePage));
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    const moveBtnEmpty = Array.from(vEmptyFallbackDept.container.querySelectorAll('button')).find((b) => b.textContent?.includes('移动'));
    if (moveBtnEmpty) {
      act(() => { moveBtnEmpty.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      const confirmBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('确认移动'));
      deptList = [];
      if (confirmBtn) await act(async () => { confirmBtn.click(); await new Promise((r) => setTimeout(r, 30)); });
    }
    vEmptyFallbackDept.unmount();

    // B: Empty departments state
    deptList = [];
    const vEmptyDept = render(React.createElement(DeptManagePage));
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    vEmptyDept.unmount();

    // C: Null apiGet responses (covers non-array branches)
    apiClient.get = async (url) => {
      if (url === '/org/departments') return null;
      if (url.includes('/members')) return null;
      if (url.includes('/roles') && url.includes('/org/departments/')) return null;
      if (url === '/roles') return null;
      return null;
    };
    const vNullDept = render(React.createElement(DeptManagePage));
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    vNullDept.unmount();

    // D: Empty roles tab state
    roleList = [];
    deptList = [
      { id: 'd_root', name: '总公司', code: 'HQ', parentId: null, parent_id: null, path: '/d_root/', sortOrder: 1, sort_order: 1, isActive: true, is_active: true, headMemberId: 'm1', headMemberName: '张总' },
    ];
    apiClient.get = async (url) => {
      if (url === '/org/departments') return deptList;
      if (url.includes('/roles')) return [];
      return [];
    };
    const vEmptyRoles = render(React.createElement(DeptManagePage));
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    const rTab = Array.from(vEmptyRoles.container.querySelectorAll('button')).find((b) => b.textContent?.includes('部门继承角色'));
    if (rTab) act(() => { rTab.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    vEmptyRoles.unmount();
  }

  // --------------------------------------------------------------------------
  // 5. UserGroupManagePage (100%)
  // --------------------------------------------------------------------------
  {
    let shouldFail = false;
    let grpList = [
      ...Array.from({ length: 25 }, (_, i) => ({
        id: 'g' + i,
        code: 'GRP' + i,
        name: '研发组' + i,
        description: i === 0 ? 'desc' : null,
        isActive: i % 2 === 0,
        is_active: i % 2 === 0,
        memberCount: i === 1 ? null : i,
        roleCount: i === 1 ? null : 1,
      })),
      { id: 'g_nodesc', code: 'NODESC', name: '无描述组', description: null, isActive: true, memberCount: null, roleCount: null },
    ];
    let grpMembers = [
      { memberId: 'm1', name: null },
      { memberId: 'm2', name: '李四' },
    ];
    let grpRoles = [{ roleId: 'r1', roleName: '架构师' }];
    let allRoles = [{ id: 'r1', name: '架构师', code: 'ARCH' }];

    let batchAddMemNull = false;
    apiClient.get = async (url) => {
      if (url.includes('/org/groups') && !url.includes('/members') && !url.includes('/roles')) return grpList;
      if (url.includes('/members') && !url.includes('?')) {
        if (batchAddMemNull) {
          batchAddMemNull = false;
          return null;
        }
        return grpMembers;
      }
      if (url.includes('/members?')) {
        return {
          items: [{ id: 'cand_1', name: '候选员工', username: 'cand1' }],
          total: 1,
        };
      }
      if (url.includes('/roles') && url.includes('/org/groups/')) return grpRoles;
      if (url === '/roles') return allRoles;
      return [];
    };

    apiClient.post = async () => {
      if (shouldFail) throw {};
      return { id: 'g_new' };
    };
    apiClient.put = async () => {
      if (shouldFail) throw {};
      return { success: true };
    };
    apiClient.delete = async () => {
      if (shouldFail) throw {};
      return { success: true };
    };

    const vGrp = render(React.createElement(UserGroupManagePage));
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });

    // Search input & filter & pagination
    const filterSelect = vGrp.container.querySelector('select');
    if (filterSelect) {
      act(() => { setSelectValue(filterSelect, 'active'); });
      act(() => { setSelectValue(filterSelect, 'disabled'); });
      act(() => { setSelectValue(filterSelect, 'all'); });
    }
    const grpNext = Array.from(vGrp.container.querySelectorAll('button')).find((b) => b.textContent?.includes('下一页'));
    if (grpNext) act(() => { grpNext.click(); });
    const grpPrev = Array.from(vGrp.container.querySelectorAll('button')).find((b) => b.textContent?.includes('上一页'));
    if (grpPrev) act(() => { grpPrev.click(); });

    const grpSearchInp = vGrp.container.querySelector('input[placeholder*="搜索用户组"]');
    if (grpSearchInp) {
      act(() => { setInputValue(grpSearchInp, '研发'); });
      act(() => { setInputValue(grpSearchInp, '未匹配'); });
      act(() => { setInputValue(grpSearchInp, ''); });
    }

    // Create group (validation & submit)
    const createBtn = Array.from(vGrp.container.querySelectorAll('button')).find((b) => b.textContent?.includes('新建用户组'));
    if (createBtn) {
      act(() => { createBtn.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });

      let confirmCreate = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('确定创建'));
      if (confirmCreate) act(() => { confirmCreate.click(); }); // empty code

      const codeInp = document.querySelector('#grp-code');
      if (codeInp) act(() => { setInputValue(codeInp, 'G_NEW'); });
      if (confirmCreate) act(() => { confirmCreate.click(); }); // empty name

      const nameInp = document.querySelector('#grp-name');
      if (nameInp) act(() => { setInputValue(nameInp, '新组'); });
      const descInp = document.querySelector('#grp-desc');
      if (descInp) act(() => { setInputValue(descInp, '新组描述'); });
      const activeChk = document.querySelector('#grp-active');
      if (activeChk) act(() => { activeChk.click(); });

      shouldFail = true;
      if (confirmCreate) await act(async () => { confirmCreate.click(); await new Promise((r) => setTimeout(r, 20)); });
      const createAlertClose = document.querySelector('div[role="alert"] button');
      if (createAlertClose) act(() => { createAlertClose.click(); });

      // Cancel creation
      const cancelCreate = Array.from(document.querySelectorAll('div[role="dialog"] button')).find((b) => b.textContent === '取消');
      if (cancelCreate) act(() => { cancelCreate.click(); });

      // Re-open create to succeed
      act(() => { createBtn.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      const codeInp2 = document.querySelector('#grp-code');
      const nameInp2 = document.querySelector('#grp-name');
      if (codeInp2) act(() => { setInputValue(codeInp2, 'G_NEW'); });
      if (nameInp2) act(() => { setInputValue(nameInp2, '新组'); });

      shouldFail = false;
      confirmCreate = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('确定创建'));
      if (confirmCreate) await act(async () => { confirmCreate.click(); await new Promise((r) => setTimeout(r, 20)); });
    }

    // Edit group
    const allEditBtns = Array.from(vGrp.container.querySelectorAll('button')).filter((b) => b.textContent?.includes('编辑'));
    const editBtn = allEditBtns[0];
    if (editBtn) {
      act(() => { editBtn.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });

      let saveBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('保存修改'));
      shouldFail = true;
      if (saveBtn) await act(async () => { saveBtn.click(); await new Promise((r) => setTimeout(r, 20)); });
      const editAlertClose = document.querySelector('div[role="alert"] button');
      if (editAlertClose) act(() => { editAlertClose.click(); });
      const editCancel = Array.from(document.querySelectorAll('div[role="dialog"] button')).find((b) => b.textContent === '取消');
      if (editCancel) act(() => { editCancel.click(); });

      // Re-open edit modal to succeed
      act(() => { editBtn.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });

      shouldFail = false;
      saveBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('保存修改'));
      if (saveBtn) await act(async () => { saveBtn.click(); await new Promise((r) => setTimeout(r, 20)); });
    }

    if (allEditBtns.length > 1) {
      act(() => { allEditBtns[1].click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      const editCancel2 = Array.from(document.querySelectorAll('div[role="dialog"] button')).find((b) => b.textContent === '取消');
      if (editCancel2) act(() => { editCancel2.click(); });
    }

    // Delete group
    const delBtn = Array.from(vGrp.container.querySelectorAll('button')).find((b) => b.title?.includes('删除该用户组'));
    if (delBtn) {
      window.confirm = () => false;
      act(() => { delBtn.click(); });

      window.confirm = () => true;
      shouldFail = true;
      await act(async () => { delBtn.click(); await new Promise((r) => setTimeout(r, 20)); });

      shouldFail = false;
      await act(async () => { delBtn.click(); await new Promise((r) => setTimeout(r, 20)); });
    }

    // Members modal
    const memBtn = Array.from(vGrp.container.querySelectorAll('button')).find((b) => b.textContent?.includes('成员'));
    if (memBtn) {
      act(() => { memBtn.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });

      // Add candidate member via MemberSelect
      const candInp = document.querySelector('input[placeholder*="搜索候选成员"]');
      if (candInp) {
        const parentContainer = candInp.closest('div.relative')?.querySelector('div');
        await act(async () => {
          parentContainer?.click();
          candInp.focus();
          candInp.value = '候选';
          candInp.dispatchEvent(new Event('input', { bubbles: true }));
          candInp.dispatchEvent(new Event('change', { bubbles: true }));
        });
        await act(async () => { await new Promise((r) => setTimeout(r, 350)); });
        const candOption = Array.from(document.querySelectorAll('div')).filter((el) => el.textContent === '候选员工')[0];
        if (candOption) {
          await act(async () => {
            candOption.click();
            await new Promise((r) => setTimeout(r, 50));
          });
        }
      }

      const addBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('添加'));
      if (addBtn) {
        shouldFail = true;
        await act(async () => { addBtn.click(); await new Promise((r) => setTimeout(r, 30)); });
        const alertClose = document.querySelector('div[role="alert"] button');
        if (alertClose) act(() => { alertClose.click(); });

        // Add with array response (covers b11[0] and keeps members for remBtn)
        shouldFail = false;
        await act(async () => { addBtn.click(); await new Promise((r) => setTimeout(r, 30)); });
      }

      const remBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('移出') || b.title === '从该组移除');
      if (remBtn) {
        shouldFail = true;
        await act(async () => { remBtn.click(); await new Promise((r) => setTimeout(r, 20)); });
        const memAlertClose = document.querySelector('div[role="alert"] button');
        if (memAlertClose) act(() => { memAlertClose.click(); });

        shouldFail = false;
        await act(async () => { remBtn.click(); await new Promise((r) => setTimeout(r, 20)); });
      }

      // Add with null response (covers b11[1])
      if (candInp) {
        const parentContainer = candInp.closest('div.relative')?.querySelector('div');
        await act(async () => {
          parentContainer?.click();
          candInp.focus();
          candInp.value = '候选';
          candInp.dispatchEvent(new Event('input', { bubbles: true }));
          candInp.dispatchEvent(new Event('change', { bubbles: true }));
        });
        await act(async () => { await new Promise((r) => setTimeout(r, 350)); });
        const candOption = Array.from(document.querySelectorAll('div')).filter((el) => el.textContent === '候选员工')[0];
        if (candOption) {
          await act(async () => {
            candOption.click();
            await new Promise((r) => setTimeout(r, 50));
          });
        }
      }
      if (addBtn) {
        batchAddMemNull = true;
        await act(async () => { addBtn.click(); await new Promise((r) => setTimeout(r, 30)); });
      }

      const closeMem = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === '完成');
      if (closeMem) act(() => { closeMem.click(); });
    }

    // Roles modal
    const rolesBtn = Array.from(vGrp.container.querySelectorAll('button')).find((b) => b.textContent?.includes('角色'));
    if (rolesBtn) {
      act(() => { rolesBtn.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });

      const roleSearchInp = document.querySelector('input[placeholder*="搜索角色"]');
      if (roleSearchInp) {
        act(() => { setInputValue(roleSearchInp, 'ARCH'); });
        act(() => { setInputValue(roleSearchInp, '未匹配'); });
        act(() => { setInputValue(roleSearchInp, ''); });
      }

      const chk = document.querySelector('input[type="checkbox"]');
      if (chk) {
        act(() => { chk.click(); });
        act(() => { chk.click(); });
      }

      shouldFail = true;
      let saveRolesBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('保存分配'));
      if (saveRolesBtn) await act(async () => { saveRolesBtn.click(); await new Promise((r) => setTimeout(r, 20)); });
      const rolesAlertClose = document.querySelector('div[role="alert"] button');
      if (rolesAlertClose) act(() => { rolesAlertClose.click(); });

      const cancelRoles = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === '取消');
      if (cancelRoles) act(() => { cancelRoles.click(); });

      // Re-open roles modal and succeed
      act(() => { rolesBtn.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });

      shouldFail = false;
      saveRolesBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('保存分配'));
      if (saveRolesBtn) await act(async () => { saveRolesBtn.click(); await new Promise((r) => setTimeout(r, 20)); });
    }

    // Test error branches for handleOpenMembers & handleOpenRoles
    apiClient.get = async (url) => {
      if (url.includes('/members') || url.includes('/roles')) throw new Error('Network error');
      return [];
    };
    const memBtn2 = Array.from(vGrp.container.querySelectorAll('button')).find((b) => b.textContent?.includes('成员'));
    if (memBtn2) {
      await act(async () => { memBtn2.click(); await new Promise((r) => setTimeout(r, 20)); });
    }
    const rolesBtn2 = Array.from(vGrp.container.querySelectorAll('button')).find((b) => b.textContent?.includes('角色'));
    if (rolesBtn2) {
      await act(async () => { rolesBtn2.click(); await new Promise((r) => setTimeout(r, 20)); });
    }

    // Test handleOpenMembers & handleOpenRoles returning null
    apiClient.get = async (url) => {
      if (url.includes('/org/groups') && !url.includes('/members') && !url.includes('/roles')) return grpList;
      return null;
    };
    if (memBtn2) {
      await act(async () => { memBtn2.click(); await new Promise((r) => setTimeout(r, 20)); });
    }
    if (rolesBtn2) {
      await act(async () => { rolesBtn2.click(); await new Promise((r) => setTimeout(r, 20)); });
    }

    vGrp.unmount();

    // Test fetch groups failure (catch branch line 97)
    apiClient.get = async (url) => {
      if (url.includes('/org/groups')) throw new Error('Fetch groups fail');
      return [];
    };
    const vFailGrp = render(React.createElement(UserGroupManagePage));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    vFailGrp.unmount();

    // Test null responses (covers data is not array line 95)
    apiClient.get = async (url) => null;
    const vNullGrp = render(React.createElement(UserGroupManagePage));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    vNullGrp.unmount();
  }

  // --------------------------------------------------------------------------
  // 6. org-identity-picker (100%)
  // --------------------------------------------------------------------------
  {
    let fetchFailMode = '';

    globalThis.fetch = async (url, opts) => {
      const u = typeof url === 'string' ? url : url.toString();
      if (fetchFailMode === 'throw_no_msg') {
        throw {};
      }
      if (fetchFailMode === 'abort') {
        const err = new Error('The operation was aborted');
        err.name = 'AbortError';
        throw err;
      }
      if (fetchFailMode === 'throw') {
        throw new Error('Network error');
      }
      if (fetchFailMode === 'bad_json') {
        return { ok: true, status: 200, json: async () => { throw new Error('Bad json'); } };
      }
      if (fetchFailMode === 'not_ok') {
        return { ok: false, status: 500, json: async () => ({}) };
      }

      if (u.includes('/members')) {
        if (fetchFailMode === '403') return { ok: false, status: 403, json: async () => ({}) };
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: [
              { id: 'u1', username: 'w5', name: '王五' },
              { id: 'u2', nickname: 'nick_z4', displayName: '赵六' },
              { id: 'u3' },
              { id: 'u_empty', username: '', name: '', nickname: '', displayName: '', code: '' },
            ],
          }),
        };
      }
      if (u.includes('/org/departments/options')) {
        if (fetchFailMode === '403') return { ok: false, status: 403, json: async () => ({}) };
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: {
              items: [
                { id: 'd1', name: '研发部', code: 'DEV' },
                { id: 'd2', name: '无编码部' },
              ],
            },
          }),
        };
      }
      if (u.includes('/org/groups')) {
        if (fetchFailMode === '403') return { ok: false, status: 403, json: async () => ({}) };
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: {
              list: [
                { id: 'g1', name: '架构组', code: 'ARCH' },
                { id: 'g2', name: '无编码组' },
              ],
            },
          }),
        };
      }
      if (u.includes('/roles')) {
        if (fetchFailMode === '403') return { ok: false, status: 403, json: async () => ({}) };
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: {
              rows: [
                { id: 'r1', name: '超管角色', code: 'ADMIN' },
                { id: 'r2', name: '无编码角色' },
                { id: 'r_empty', name: '', code: '' },
              ],
            },
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    };

    // Direct unit tests for exported helpers: fetchScopedJson, extractList, loadIdentityOptionsByType, toIdentityEntry
    assert.deepEqual(extractList([1, 2]), [1, 2]);
    assert.deepEqual(extractList({ items: [3] }), [3]);
    assert.deepEqual(extractList({ list: [4] }), [4]);
    assert.deepEqual(extractList({ rows: [5] }), [5]);
    assert.deepEqual(extractList(null), []);

    // toIdentityEntry exhaustive branches
    assert.equal(toIdentityEntry({ id: '1', name: 'N' }, 'user').label, 'N');
    assert.equal(toIdentityEntry({ id: '2', nickname: 'Nick' }, 'user').label, 'Nick');
    assert.equal(toIdentityEntry({ id: '3', username: 'usr', name: 'N' }, 'user').label, 'N (usr)');
    assert.equal(toIdentityEntry({ id: '4', displayName: 'Disp' }, 'user').label, 'Disp');
    assert.equal(toIdentityEntry({ id: '5', code: 'C', name: 'N' }, 'role').label, 'N (C)');
    assert.equal(toIdentityEntry({ id: '6', code: 'C' }, 'role').label, 'C (C)');
    assert.equal(toIdentityEntry({ id: '7' }, 'user').label, '7');

    // getEntryDisplayName & toNamedList unit tests
    assert.equal(getEntryDisplayName({ name: 'N' }), 'N');
    assert.equal(getEntryDisplayName({ label: 'L' }), 'L');
    assert.equal(getEntryDisplayName({ id: 'I' }), 'I');
    assert.equal(getEntryDisplayName(null, 'FB'), 'FB');
    assert.deepEqual(toNamedList(['r1'], ['R1']), [{ id: 'r1', name: 'R1' }]);
    assert.deepEqual(toNamedList(['r1'], []), [{ id: 'r1', name: 'r1' }]);
    assert.deepEqual(toNamedList(null, null), []);

    const testAc = new AbortController();
    await fetchScopedJson('/test_ok', testAc.signal);

    // Test with token via localStorage (getAccessToken source: admin2_accessToken)
    localStorage.setItem('admin2_accessToken', 'test_token');
    await fetchScopedJson('/test_with_token', testAc.signal);
    localStorage.removeItem('admin2_accessToken');

    fetchFailMode = 'bad_json';
    const badJsonRes = await fetchScopedJson('/test_bad_json', testAc.signal);
    assert.equal(badJsonRes.data, null);
    fetchFailMode = '';

    const abortedAc = new AbortController();
    abortedAc.abort();
    assert.deepEqual(await loadIdentityOptionsByType('user', abortedAc.signal), { items: [] });

    // Test throw without message (hits line 228 fallback)
    fetchFailMode = 'throw_no_msg';
    const resThrowNoMsg = await loadIdentityOptionsByType('user', new AbortController().signal);
    assert.equal(resThrowNoMsg.error, '加载组织数据异常');
    fetchFailMode = '';

    // Test loadIdentityOptionsByType for all types with 403, 500, throw, abort
    for (const tp of ['user', 'dept', 'group', 'role']) {
      fetchFailMode = '403';
      const res403 = await loadIdentityOptionsByType(tp, new AbortController().signal);
      assert.ok(res403.permissionError);

      fetchFailMode = 'not_ok';
      const res500 = await loadIdentityOptionsByType(tp, new AbortController().signal);
      assert.ok(res500.error);

      fetchFailMode = 'throw';
      const resThrow = await loadIdentityOptionsByType(tp, new AbortController().signal);
      assert.ok(resThrow.error);

      fetchFailMode = 'abort';
      const resAbort = await loadIdentityOptionsByType(tp, new AbortController().signal);
      assert.deepEqual(resAbort, { items: [] });

      fetchFailMode = '';
      const resOk = await loadIdentityOptionsByType(tp, new AbortController().signal);
      assert.ok(resOk.items.length > 0);
    }
    assert.deepEqual(await loadIdentityOptionsByType('unknown_type', new AbortController().signal), { items: [] });

    // Test OrgIdentityPickerModal with empty allowedTypes (hits line 253 allowedTypes[0] || 'user')
    const vEmptyTypesModal = render(React.createElement(OrgIdentityPickerModal, {
      title: 'Empty Types',
      allowedTypes: [],
      multiple: true,
      initialSelected: [],
      scopeSignal: new AbortController().signal,
      onConfirm: () => {},
      onCancel: () => {},
    }));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    vEmptyTypesModal.unmount();

    // Test OrgIdentityPickerModal directly with pre-aborted signal & unknown type & alert error
    let modalCanceled = false;
    const vAbortedModal = render(React.createElement(OrgIdentityPickerModal, {
      title: 'Title',
      allowedTypes: ['custom_tp', 'user'],
      multiple: true,
      initialSelected: [],
      scopeSignal: abortedAc.signal,
      onConfirm: () => {},
      onCancel: () => { modalCanceled = true; },
    }));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    assert.ok(modalCanceled);
    vAbortedModal.unmount();

    fetchFailMode = 'not_ok';
    const vAlertModal = render(React.createElement(OrgIdentityPickerModal, {
      title: 'Error Title',
      allowedTypes: ['user', 'dept'],
      multiple: true,
      initialSelected: [],
      scopeSignal: new AbortController().signal,
      onConfirm: () => {},
      onCancel: () => {},
    }));
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    assert.ok(vAlertModal.container.querySelector('div[role="alert"]'));
    vAlertModal.unmount();

    // Test 403 permission error in OrgIdentityPickerModal
    fetchFailMode = '403';
    const v403Modal = render(React.createElement(OrgIdentityPickerModal, {
      title: 'Perm Title',
      allowedTypes: ['user'],
      multiple: true,
      initialSelected: [],
      scopeSignal: new AbortController().signal,
      onConfirm: () => {},
      onCancel: () => {},
    }));
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    assert.ok(v403Modal.container.querySelector('div[role="alert"]'));
    v403Modal.unmount();
    fetchFailMode = '';

    // Test fast abort in OrgIdentityPickerModal
    const fastAc = new AbortController();
    const vFastModal = render(React.createElement(OrgIdentityPickerModal, {
      title: 'Fast Abort',
      allowedTypes: ['user'],
      multiple: true,
      initialSelected: [],
      scopeSignal: fastAc.signal,
      onConfirm: () => {},
      onCancel: () => {},
    }));
    fastAc.abort();
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    vFastModal.unmount();

    // Test OrgCcConfigModal directly with pre-aborted signal & pick null callbacks
    let ccModalCanceled = false;
    const vAbortedCc = render(React.createElement(OrgCcConfigModal, {
      elementId: 'e1',
      initialConfig: {},
      scopeSignal: abortedAc.signal,
      onPickRoles: async () => null,
      onPickUsers: async () => null,
      onConfirm: () => {},
      onCancel: () => { ccModalCanceled = true; },
    }));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    assert.ok(ccModalCanceled);
    vAbortedCc.unmount();

    const vPickNull = render(React.createElement(OrgCcConfigModal, {
      elementId: 'e2',
      initialConfig: { includeStarter: true, includeStarterDeptHeads: true, includeSelf: true },
      scopeSignal: new AbortController().signal,
      onPickRoles: async () => null,
      onPickUsers: async () => null,
      onConfirm: () => {},
      onCancel: () => {},
    }));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    const pickRBtn = Array.from(vPickNull.container.querySelectorAll('button')).find((b) => b.textContent?.includes('选择角色'));
    if (pickRBtn) await act(async () => { pickRBtn.click(); await new Promise((r) => setTimeout(r, 20)); });
    const pickUBtn = Array.from(vPickNull.container.querySelectorAll('button')).find((b) => b.textContent?.includes('选择成员'));
    if (pickUBtn) await act(async () => { pickUBtn.click(); await new Promise((r) => setTimeout(r, 20)); });
    vPickNull.unmount();

    // Test live abort while OrgIdentityPickerModal is mounted
    const liveAc = new AbortController();
    let liveModalCanceled = false;
    const vLiveModal = render(React.createElement(OrgIdentityPickerModal, {
      title: 'Live',
      allowedTypes: ['user'],
      multiple: true,
      initialSelected: [],
      scopeSignal: liveAc.signal,
      onConfirm: () => {},
      onCancel: () => { liveModalCanceled = true; },
    }));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    liveAc.abort('live-abort');
    assert.ok(liveModalCanceled);
    vLiveModal.unmount();

    // Test live abort and × remove tag buttons while OrgCcConfigModal is mounted
    const liveCcAc = new AbortController();
    let liveCcCanceled = false;
    const vLiveCc = render(React.createElement(OrgCcConfigModal, {
      elementId: 'live_e',
      initialConfig: {
        roleIds: ['r1', 'r2'],
        roleNames: ['角色1', '角色2'],
        userIds: ['u1', 'u2'],
        userNames: ['用户1', '用户2'],
      },
      scopeSignal: liveCcAc.signal,
      onPickRoles: async () => null,
      onPickUsers: async () => null,
      onConfirm: () => {},
      onCancel: () => { liveCcCanceled = true; },
    }));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    const removeRoleBtns = Array.from(vLiveCc.container.querySelectorAll('button')).filter((b) => b.textContent === '×');
    removeRoleBtns.forEach((b) => act(() => { b.click(); }));
    liveCcAc.abort('live-cc-abort');
    assert.ok(liveCcCanceled);
    vLiveCc.unmount();

    // Test cap.dispose() while modal and ccModal are in flight (lines 677, 685, 686, 770, 1021)
    const capDisModal = createOrgIdentityPickerCapability({
      signal: new AbortController().signal,
      sessionId: 'sess_dis',
      tenantId: 't1',
      generation: 1,
    });
    const pModalInFlight = capDisModal.starterPicker.openPicker();
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    capDisModal.dispose();
    capDisModal.dispose(); // hits if (disposed) return;
    assert.equal(await pModalInFlight, null);

    const capDisCc = createOrgIdentityPickerCapability({
      signal: new AbortController().signal,
      sessionId: 'sess_dis_cc',
      tenantId: 't1',
      generation: 1,
    });
    const pCcInFlight = capDisCc.ccEditor.editRule({ elementId: 'e_dis', rule: { source: 'admin.cc', version: 1, config: {} } });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    capDisCc.dispose();
    assert.equal((await pCcInFlight).action, 'cancel');

    // Test resolveNames with in-flight dispose
    const capDisResolve = createOrgIdentityPickerCapability({
      signal: new AbortController().signal,
      sessionId: 'sess_dis_res',
      tenantId: 't1',
      generation: 1,
    });
    const pResolveMid = capDisResolve.starterPicker.resolveNames([{ type: 'user', id: 'u1' }]);
    capDisResolve.dispose();
    const resDis = await pResolveMid;
    assert.deepEqual(resDis, [{ id: 'u1', type: 'user', name: 'u1' }]);

    // A: Test errors in fetchScopedJson & loadIdentityOptionsByType for all types
    for (const mode of ['abort', 'throw', 'bad_json', 'not_ok', '403']) {
      fetchFailMode = mode;
      const c = createOrgIdentityPickerCapability({
        signal: new AbortController().signal,
        sessionId: 'sess_err',
        tenantId: 't1',
        generation: 1,
      });
      for (const tp of ['user', 'dept', 'group', 'role']) {
        const res = await c.starterPicker.resolveNames([{ type: tp, id: `${tp}1` }]);
        assert.ok(res);
      }
      c.dispose();
    }
    fetchFailMode = '';

    // B: Capability with pre-aborted signal
    const preAborted = new AbortController();
    preAborted.abort('pre-abort');
    const capPre = createOrgIdentityPickerCapability({
      signal: preAborted.signal,
      sessionId: 'sess_pre',
      tenantId: 't1',
      generation: 1,
    });
    assert.equal(await capPre.starterPicker.openPicker(), null);
    assert.deepEqual(await capPre.starterPicker.resolveNames([{ type: 'user', id: 'u1' }]), [{ id: 'u1', type: 'user', name: 'u1' }]);
    assert.equal(await capPre.ccEditor.editRule({ elementId: 'elem', rule: { source: 'admin.cc', version: 1, config: {} } }).then(r => r.action), 'cancel');

    // C: Main Capability
    const parentAc = new AbortController();
    const cap = createOrgIdentityPickerCapability({
      signal: parentAc.signal,
      sessionId: 'sess_main',
      tenantId: 't1',
      generation: 1,
    });

    // Resolve names for all types & empty
    assert.deepEqual(await cap.starterPicker.resolveNames([]), []);
    const resolved = await cap.starterPicker.resolveNames([
      { type: 'user', id: 'u1' },
      { type: 'user', id: 'u2' },
      { type: 'dept', id: 'd1' },
      { type: 'group', id: 'g1' },
      { type: 'role', id: 'r1' },
      { type: 'unknown', id: 'x1' },
      { type: '', id: 'u_notype' },
    ]);
    assert.equal(resolved.length, 7);

    // Default openPicker options (covers defaults.allowedTypes fallback)
    const pDefaultOpts = cap.starterPicker.openPicker({});
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    const cancelDefault = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === '关闭' || b.textContent === '取消');
    if (cancelDefault) act(() => { cancelDefault.click(); });
    await pDefaultOpts;

    // Multi-select picker with tab switching, search, and toggle
    const multiPromise = cap.starterPicker.openPicker({
      allowedTypes: ['user', 'dept', 'group', 'role'],
      multiple: true,
      initialSelected: [{ type: 'user', id: 'u1', name: '王五' }],
      title: '多类型选择',
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });

    for (const tab of ['部门', '用户组', '角色', '成员']) {
      const tabBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes(tab));
      if (tabBtn) {
        act(() => { tabBtn.click(); });
        await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      }
    }

    const searchInp = document.querySelector('div[role="dialog"] input[type="text"]');
    if (searchInp) {
      act(() => { setInputValue(searchInp, 'DEV'); });
      await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
      act(() => { setInputValue(searchInp, 'NOT_FOUND'); });
      await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
      act(() => { setInputValue(searchInp, 'u_empty'); });
      await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
      act(() => { setInputValue(searchInp, ''); });
      await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    }

    const itemLabel = document.querySelector('div[role="dialog"] label input[type="checkbox"]');
    if (itemLabel) {
      act(() => { itemLabel.click(); });
      act(() => { itemLabel.click(); });
    }

    const okBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('确定'));
    if (okBtn) act(() => { okBtn.click(); });
    await multiPromise;

    // Single-select picker with cancel
    const singlePromise = cap.reassignPicker.openPicker({ type: 'user', multiple: false });
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    const radio = document.querySelector('div[role="dialog"] label input[type="radio"]');
    if (radio) act(() => { radio.click(); });
    const cancelModal = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === '关闭' || b.textContent === '取消');
    if (cancelModal) act(() => { cancelModal.click(); });
    await singlePromise;

    // External abort signal on openPicker
    const extAc = new AbortController();
    const abortPickPromise = cap.starterPicker.openPicker({}, extAc.signal);
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    extAc.abort('user-canceled');
    assert.equal(await abortPickPromise, null);

    // CC Editor full interaction
    const ccPromise = cap.ccEditor.editRule({
      elementId: 'userTask_cc_1',
      elementName: '抄送节点',
      rule: {
        source: 'admin.cc',
        version: 1,
        config: {
          roleIds: ['r1'],
          roleNames: ['超管角色'],
          userIds: ['u1'],
          userNames: ['王五'],
        },
      },
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });

    // Pick roles in CC
    const pickRolesBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('选择角色'));
    if (pickRolesBtn) {
      act(() => { pickRolesBtn.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
      const innerOk = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('确定'));
      if (innerOk) act(() => { innerOk.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    }

    // Pick users in CC
    const pickUsersBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('选择成员'));
    if (pickUsersBtn) {
      act(() => { pickUsersBtn.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
      const innerOk = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('确定'));
      if (innerOk) act(() => { innerOk.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    }

    // Checkboxes toggle
    document.querySelectorAll('div[role="dialog"] input[type="checkbox"]').forEach((c) => act(() => { c.click(); }));

    // Confirm CC
    const saveCcBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('确认保存'));
    if (saveCcBtn) act(() => { saveCcBtn.click(); });
    const ccRes = await ccPromise;
    assert.equal(ccRes.action, 'confirm');

    // Confirm empty CC (covers undefined config fields)
    const emptyCcPromise = cap.ccEditor.editRule({
      elementId: 'userTask_empty_cc',
      rule: { source: 'admin.cc', version: 1, config: {} },
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    const emptySaveBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('确认保存'));
    if (emptySaveBtn) act(() => { emptySaveBtn.click(); });
    const emptyCcRes = await emptyCcPromise;
    assert.equal(emptyCcRes.action, 'confirm');

    // Cancel CC
    const cancelCcPromise = cap.ccEditor.editRule({
      elementId: 'userTask_cc_2',
      rule: { source: 'admin.cc', version: 1, config: {} },
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    const ccClose = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === '关闭' || b.textContent === '取消');
    if (ccClose) act(() => { ccClose.click(); });
    assert.equal((await cancelCcPromise).action, 'cancel');

    // Cancel sub-pickers inside CC editor modal (lines 1043, 1059)
    const cancelSubPickCc = cap.ccEditor.editRule({
      elementId: 'userTask_cc_sub_cancel',
      rule: { source: 'admin.cc', version: 1, config: {} },
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    const pickR = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('选择角色'));
    if (pickR) {
      act(() => { pickR.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      const pickerModal = document.querySelector('div[data-admin2-org-picker]');
      const cancelInner = Array.from(pickerModal?.querySelectorAll('button') || []).find((b) => b.textContent === '取消');
      if (cancelInner) act(() => { cancelInner.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    }
    const pickU = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('选择成员'));
    if (pickU) {
      act(() => { pickU.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      const pickerModal = document.querySelector('div[data-admin2-org-picker]');
      const cancelInner = Array.from(pickerModal?.querySelectorAll('button') || []).find((b) => b.textContent === '取消');
      if (cancelInner) act(() => { cancelInner.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    }
    const closeCcModal = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === '关闭' || b.textContent === '取消');
    if (closeCcModal) act(() => { closeCcModal.click(); });
    await cancelSubPickCc;

    // Null rule and null config tests (lines 1003, 1051)
    const pNullRule = cap.ccEditor.editRule({
      elementId: 'userTask_null_rule',
      rule: null,
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    const cancelNullRule = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === '关闭' || b.textContent === '取消');
    if (cancelNullRule) act(() => { cancelNullRule.click(); });
    await pNullRule;

    assert.equal(cap.ccEditor.summarize({ source: 'admin.cc', version: 1, config: null }), '(未配置收件人)');

    // Summarize & editRule extensions
    for (const ext of cap.assignmentUIExtensions) {
      assert.ok(await ext.summarize({ ruleId: 'r', source: ext.source, sourceVersion: 1, config: {} }));
    }

    const uExt = cap.assignmentUIExtensions.find((e) => e.source === 'admin.users');
    if (uExt?.editRule) {
      const p = uExt.editRule({ rule: { ruleId: 'u', source: 'admin.users', sourceVersion: 1, config: { userIds: ['u1'] } } });
      await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
      const ok = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('确定'));
      if (ok) act(() => { ok.click(); });
      await p;

      // Cancel editRule
      const pCancel = uExt.editRule({ rule: { ruleId: 'u_cancel', source: 'admin.users', sourceVersion: 1, config: {} } });
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      const cancelBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === '取消' || b.textContent === '关闭');
      if (cancelBtn) act(() => { cancelBtn.click(); });
      assert.equal((await pCancel).action, 'cancel');
    }
    assert.equal(await uExt.summarize({ ruleId: 'u', source: 'admin.users', sourceVersion: 1, config: { userIds: ['u1'], userNames: ['王五'] } }), '指定成员：王五');
    assert.ok((await uExt.summarize({ ruleId: 'u', source: 'admin.users', sourceVersion: 1, config: { userIds: ['u1'] } })).includes('王五'));

    const rExt = cap.assignmentUIExtensions.find((e) => e.source === 'admin.role');
    if (rExt?.editRule) {
      const p = rExt.editRule({ rule: { ruleId: 'r', source: 'admin.role', sourceVersion: 1, config: { roleId: 'r1' } } });
      await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
      const ok = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('确定'));
      if (ok) act(() => { ok.click(); });
      await p;

      // Cancel editRule
      const pCancel = rExt.editRule({ rule: { ruleId: 'r_cancel', source: 'admin.role', sourceVersion: 1, config: {} } });
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      const cancelBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === '取消' || b.textContent === '关闭');
      if (cancelBtn) act(() => { cancelBtn.click(); });
      assert.equal((await pCancel).action, 'cancel');
    }
    assert.equal(await rExt.summarize({ ruleId: 'r', source: 'admin.role', sourceVersion: 1, config: { roleId: 'r1', roleName: '超管' } }), '角色：超管');
    assert.ok((await rExt.summarize({ ruleId: 'r', source: 'admin.role', sourceVersion: 1, config: { roleId: 'r1' } })).includes('超管'));

    const gExt = cap.assignmentUIExtensions.find((e) => e.source === 'admin.group');
    if (gExt?.editRule) {
      const p = gExt.editRule({ rule: { ruleId: 'g', source: 'admin.group', sourceVersion: 1, config: { groupId: 'g1' } } });
      await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
      const ok = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('确定'));
      if (ok) act(() => { ok.click(); });
      await p;

      // Cancel editRule
      const pCancel = gExt.editRule({ rule: { ruleId: 'g_cancel', source: 'admin.group', sourceVersion: 1, config: {} } });
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      const cancelBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === '取消' || b.textContent === '关闭');
      if (cancelBtn) act(() => { cancelBtn.click(); });
      assert.equal((await pCancel).action, 'cancel');
    }
    assert.equal(await gExt.summarize({ ruleId: 'g', source: 'admin.group', sourceVersion: 1, config: { groupId: 'g1', groupName: '架构组' } }), '用户组：架构组');
    assert.ok((await gExt.summarize({ ruleId: 'g', source: 'admin.group', sourceVersion: 1, config: { groupId: 'g1' } })).includes('架构组'));

    // Test summarize fallback when resolveNames fails (lines 887, 932, 977)
    fetchFailMode = 'throw';
    assert.ok(await uExt.summarize({ ruleId: 'u', source: 'admin.users', sourceVersion: 1, config: { userIds: ['u1'] } }));
    assert.ok(await rExt.summarize({ ruleId: 'r', source: 'admin.role', sourceVersion: 1, config: { roleId: 'r1' } }));
    assert.ok(await gExt.summarize({ ruleId: 'g', source: 'admin.group', sourceVersion: 1, config: { groupId: 'g1' } }));
    fetchFailMode = '';

    // Summarize CC
    assert.equal(cap.ccEditor.summarize({ source: 'admin.cc', version: 1, config: {} }), '(未配置收件人)');
    assert.ok(cap.ccEditor.summarize({ source: 'admin.cc', version: 1, config: { includeStarter: true } }).includes('发起人'));
    assert.ok(cap.ccEditor.summarize({ source: 'admin.cc', version: 1, config: { includeStarterDeptHeads: true } }).includes('主管'));
    assert.ok(cap.ccEditor.summarize({ source: 'admin.cc', version: 1, config: { roleNames: ['角色A'] } }).includes('角色: 角色A'));
    assert.ok(cap.ccEditor.summarize({ source: 'admin.cc', version: 1, config: { roleIds: ['r1', 'r2'] } }).includes('角色(2个)'));
    assert.ok(cap.ccEditor.summarize({ source: 'admin.cc', version: 1, config: { userNames: ['张三'] } }).includes('成员: 张三'));
    assert.ok(cap.ccEditor.summarize({ source: 'admin.cc', version: 1, config: { userIds: ['u1', 'u2'] } }).includes('成员(2人)'));
    assert.ok(cap.ccEditor.summarize({ source: 'admin.cc', version: 1, config: { includeStarter: true, includeSelf: true } }).includes('含操作人'));

    // Parent abort triggers dispose
    parentAc.abort('done');
    assert.equal(await cap.starterPicker.openPicker(), null);
  }

  window.confirm = origConfirm;
  window.alert = origAlert;
  apiClient.get = origGet;
  apiClient.post = origPost;
  apiClient.put = origPut;
  apiClient.delete = origDelete;
  globalThis.fetch = origFetch;

  console.log('  ✓ SUITE 12: 前端组件与身份选择器全交互断言通过');
}

// ==============================================================================
// SUITE 13: Multi-Language (zh / en / ja) Rendering Verification
// ==============================================================================
console.log('>>> [SUITE 13] Multi-Language (en + ja) Rendering for DeptManagePage & UserGroupManagePage');

{
  const origGet = apiClient.get;
  apiClient.get = async (url) => {
    if (url === '/org/departments') {
      return [
        {
          id: 'd_i18n',
          name: 'Engineering',
          code: 'ENG',
          path: '/d_i18n/',
          parentId: null,
          sortOrder: 1,
          isActive: true,
        },
      ];
    }
    if (url.includes('/org/groups')) {
      return [
        {
          id: 'g_i18n',
          code: 'GRP_1',
          name: 'Core Group',
          description: 'Core',
          isActive: true,
          memberCount: 1,
          roleCount: 1,
        },
      ];
    }
    return [];
  };

  let deptView;
  let groupView;
  try {
    deptView = render(React.createElement(DeptManagePage));
    groupView = render(React.createElement(UserGroupManagePage));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 40));
    });

    // Switch to English
    await act(async () => {
      await i18n.changeLanguage('en');
    });
    assert.ok(deptView.container.textContent?.includes('Department Management'));
    assert.ok(deptView.container.textContent?.includes('New Top Dept'));
    assert.ok(deptView.container.textContent?.includes('Organization Tree'));
    assert.ok(groupView.container.textContent?.includes('User Group Management'));
    assert.ok(groupView.container.textContent?.includes('New User Group'));

    // Switch to Japanese
    await act(async () => {
      await i18n.changeLanguage('ja');
    });
    assert.ok(deptView.container.textContent?.includes('部門管理'));
    assert.ok(deptView.container.textContent?.includes('最上位部門を作成'));
    assert.ok(deptView.container.textContent?.includes('組織ツリー'));
    assert.ok(groupView.container.textContent?.includes('ユーザーグループ管理'));
    assert.ok(groupView.container.textContent?.includes('新規グループ作成'));
  } finally {
    await act(async () => {
      await i18n.changeLanguage('zh');
    });
    if (deptView) deptView.unmount();
    if (groupView) groupView.unmount();
    apiClient.get = origGet;
  }

  console.log('  ✓ SUITE 13: 多语言 (en + ja -> zh) 切换渲染断言通过');
}
