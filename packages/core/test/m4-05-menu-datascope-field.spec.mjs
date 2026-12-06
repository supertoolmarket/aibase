import 'reflect-metadata';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MenuLayoutService } from '../dist/auth/menu-layout.service.js';
import {
  DATA_SCOPE,
  interpolate,
  mergeDataScopes,
  normalizeDataScope,
  resolveDataScope,
} from '../dist/auth/data-scope.js';
import { DataScopeService } from '../dist/auth/data-scope.service.js';
import { PermissionService, mergeFieldModes } from '../dist/auth/permission.service.js';
import { PermissionRegistry } from '../dist/auth/permission-registry.js';
import { KernelSpiRegistry } from '../dist/auth/kernel-spi.registry.js';
import { MembersService } from '../dist/auth/members.service.js';
import { runWithSecurityContext } from '../dist/database/internal-security-context.js';

function makeMockDb(selectQueue = []) {
  let sIdx = 0;
  const inserts = [];
  const deletes = [];

  const nextSelect = () => selectQueue[sIdx++] ?? [];

  const makeThenable = (fn) => {
    const obj = {
      where: () => obj,
      innerJoin: () => obj,
      leftJoin: () => obj,
      orderBy: () => obj,
      limit: () => Promise.resolve(fn()),
      then: (resolve, reject) => Promise.resolve(fn()).then(resolve, reject),
    };
    return obj;
  };

  const db = {
    inserts,
    deletes,
    select: () => ({
      from: () => makeThenable(nextSelect),
    }),
    insert: () => ({
      values: (vals) => {
        inserts.push(vals);
        return {
          returning: () => Promise.resolve([]),
          then: (resolve, reject) => Promise.resolve(undefined).then(resolve, reject),
        };
      },
    }),
    delete: () => ({
      where: (w) => {
        deletes.push(w);
        return Promise.resolve(undefined);
      },
    }),
    transaction: async (fn) => fn(db),
  };

  return db;
}

describe('M4-05 租户菜单布局、DataScope 与字段三态权限', () => {
  describe('1. MenuLayoutService 租户菜单布局服务', () => {
    it('无覆盖行时返回空 overrides 与空 disabledCodes', async () => {
      const db = makeMockDb([[]]);
      const svc = new MenuLayoutService(db);
      const res = await svc.getLayoutForTenant('tnt_demo');
      assert.deepEqual(res, { overrides: [], disabledCodes: [] });
    });

    it('saveLayout 事务执行 DELETE + INSERT 并返回最新快照；resetLayout 清空租户布局', async () => {
      const savedRows = [
        { menuCode: 'system_roles', parentCode: 'system', groupCode: null, sortOrder: 10, disabled: false },
        { menuCode: 'system_sessions', parentCode: 'system', groupCode: null, sortOrder: 20, disabled: true },
      ];
      const db = makeMockDb([savedRows]);
      const svc = new MenuLayoutService(db);
      const res = await svc.saveLayout(
        'tnt_demo',
        {
          items: [
            { menuCode: 'system_roles', parentCode: 'system', sortOrder: 10, disabled: false },
            { menuCode: 'system_sessions', parentCode: 'system', sortOrder: 20, disabled: true },
          ],
        },
        'un_admin',
      );
      assert.equal(db.deletes.length, 1);
      assert.equal(db.inserts.length, 1);
      assert.equal(db.inserts[0].length, 2);
      assert.deepEqual(res.disabledCodes, ['system_sessions']);

      const resetRes = await svc.resetLayout('tnt_demo');
      assert.equal(resetRes.reset, true);
      assert.deepEqual(resetRes.overrides, []);
      assert.equal(db.deletes.length, 2);
    });

    it('受保护菜单 system / system_menu_layout 禁止隐藏停用（抛 400 BAD_REQUEST）', async () => {
      const db = makeMockDb();
      const svc = new MenuLayoutService(db);
      for (const protectedCode of ['system', 'system_menu_layout']) {
        await assert.rejects(
          () =>
            svc.saveLayout('tnt_demo', {
              items: [{ menuCode: protectedCode, sortOrder: 10, disabled: true }],
            }),
          (err) => err.code === 'BAD_REQUEST' && err.httpStatus === 400,
        );
      }
    });
  });

  describe('2. DataScope 纯函数与 DataScopeService 安全降级', () => {
    it('mergeDataScopes 按最宽合并并兼容 dept_child 别名', () => {
      assert.equal(mergeDataScopes([]), DATA_SCOPE.self);
      assert.equal(mergeDataScopes(['self', 'dept']), DATA_SCOPE.dept);
      assert.equal(mergeDataScopes(['self', 'dept_child']), DATA_SCOPE.dept_and_sub);
      assert.equal(mergeDataScopes(['dept', 'all', 'self']), DATA_SCOPE.all);
      assert.equal(normalizeDataScope('dept_child'), DATA_SCOPE.dept_and_sub);
    });

    it('interpolate 支持嵌套对象/数组的 $member.* 变量插值', () => {
      const ctx = {
        memberId: 'un_1',
        tenantId: 'tnt_demo',
        deptIds: ['d1'],
        deptAndChildIds: ['d1', 'd2'],
      };
      const out = interpolate(
        { ownerId: '$member.id', nested: { depts: '$member.deptAndChildIds' }, arr: ['$member.tenantId'] },
        ctx,
      );
      assert.deepEqual(out, {
        ownerId: 'un_1',
        nested: { depts: ['d1', 'd2'] },
        arr: ['tnt_demo'],
      });
    });

    it('resolveDataScope 解析 5 种数据范围', () => {
      const ctx = {
        memberId: 'un_1',
        tenantId: 'tnt_demo',
        deptIds: ['d1'],
        deptAndChildIds: ['d1', 'd2'],
      };
      assert.deepEqual(resolveDataScope('all', ctx), {});
      assert.deepEqual(resolveDataScope('dept_and_sub', ctx), { deptId: { $in: ['d1', 'd2'] } });
      assert.deepEqual(resolveDataScope('dept', ctx), { deptId: { $in: ['d1'] } });
      assert.deepEqual(resolveDataScope('self', ctx), { ownerId: 'un_1' });
      assert.deepEqual(resolveDataScope('custom', ctx, { owner: '$member.id' }), { owner: 'un_1' });
    });

    it('DataScopeService 无 Org 插件时 dept/dept_and_sub 安全回退为 self；有插件时解析部门成员', async () => {
      const permMock = {
        getMemberPermissions: async () => ({
          roles: [],
          permissions: [],
          isSuperAdmin: false,
          dataScope: DATA_SCOPE.dept_and_sub,
          fieldModes: {},
        }),
      };

      const noOrgSvc = new DataScopeService(permMock, new KernelSpiRegistry());
      const fallback = await noOrgSvc.resolveMemberScope('un_self', 'tnt_demo');
      assert.equal(fallback.scope, DATA_SCOPE.self);
      assert.deepEqual(fallback.visibleMemberIds, ['un_self']);

      const spiWithOrg = new KernelSpiRegistry();
      spiWithOrg.registerOrgContext({
        loadMemberOrgHierarchy: async () => ({
          deptIds: ['dept_1'],
          deptAndChildIds: ['dept_1', 'dept_2'],
          deptAndAncestorIds: ['dept_1'],
          groupIds: [],
        }),
        resolveMemberIdsByDepts: async () => ['un_colleague'],
      });
      const orgSvc = new DataScopeService(permMock, spiWithOrg);
      const resolved = await orgSvc.resolveMemberScope('un_self', 'tnt_demo');
      assert.equal(resolved.scope, DATA_SCOPE.dept_and_sub);
      assert.deepEqual(resolved.visibleMemberIds, ['un_self', 'un_colleague']);
    });
  });

  describe('3. FieldMode 三态合并、PermissionService 与 MembersService 行/列脱敏落地', () => {
    it('mergeFieldModes 严格按 editable > readonly > hidden 合并', () => {
      assert.equal(mergeFieldModes(['hidden', 'readonly']), 'readonly');
      assert.equal(mergeFieldModes(['hidden', 'editable']), 'editable');
      assert.equal(mergeFieldModes(['hidden', 'hidden']), 'hidden');
    });

    it('PermissionService 计算多角色 dataScope/fieldModes，getMyPermissions 正确透出 fieldMode', async () => {
      const registry = new PermissionRegistry();
      const db = makeMockDb([
        [{ id: 'un_1', status: 'active', accountId: 'acct_1', isPlatformOperator: false }],
        [{ roleId: 'role_a', code: 'r_a', name: 'A', isSuperAdmin: false, status: 'active' }],
        [
          { id: 'role_a', code: 'r_a', name: 'A', isSuperAdmin: false, status: 'active', dataScope: 'self' },
          { id: 'role_b', code: 'r_b', name: 'B', isSuperAdmin: false, status: 'active', dataScope: 'dept' },
        ],
        [
          { permission: 'sys:member:list', fieldMode: null },
          { permission: 'field:member:identifier', fieldMode: 'hidden' },
          { permission: 'field:member:name', fieldMode: 'readonly' },
        ],
      ]);
      const permSvc = new PermissionService(db, undefined, registry);
      const computed = await permSvc.getMemberPermissions('un_1', 'tnt_demo');
      assert.equal(computed.dataScope, 'dept');
      assert.equal(computed.fieldModes['field:member:identifier'], 'hidden');
      assert.equal(computed.fieldModes['field:member:name'], 'readonly');

      const db2 = makeMockDb([
        [{ id: 'un_1', status: 'active', accountId: 'acct_1', isPlatformOperator: false }],
        [{ roleId: 'role_a', code: 'r_a', name: 'A', isSuperAdmin: false, status: 'active' }],
        [{ id: 'role_a', code: 'r_a', name: 'A', isSuperAdmin: false, status: 'active', dataScope: 'self' }],
        [
          { permission: 'sys:member:list', fieldMode: null },
          { permission: 'field:member:identifier', fieldMode: 'hidden' },
          { permission: 'field:member:name', fieldMode: 'readonly' },
        ],
      ]);
      const permSvc2 = new PermissionService(db2, undefined, registry);
      const myPerms = await permSvc2.getMyPermissions('un_1', 'tnt_demo', false);
      const identPerm = myPerms.find((p) => p.code === 'field:member:identifier');
      const namePerm = myPerms.find((p) => p.code === 'field:member:name');
      assert.equal(identPerm?.type, 'field');
      assert.equal(identPerm?.fieldMode, 'hidden');
      assert.equal(namePerm?.fieldMode, 'readonly');
    });

    it('MembersService.listMembers 对 hidden 字段在后端响应中直接置为 null，并受 DataScope 行级过滤', async () => {
      const db = makeMockDb([
        [{ id: 'un_1' }], // resolveOperatorContext membership lookup
        [
          {
            id: 'un_1',
            accountId: 'acct_1',
            tenantId: 'tnt_demo',
            username: 'zhangsan',
            name: '张三',
            nickname: null,
            status: 'active',
            createdAt: '2026-11-20T00:00:00.000Z',
            accountDisplayName: '张三',
            accountAvatar: null,
          },
        ],
        [], // roleAssignments
        [{ accountId: 'acct_1', value: '13800000002' }], // identities
      ]);
      const permMock = {
        getMemberPermissions: async () => ({
          roles: [],
          permissions: ['sys:member:list', 'field:member:identifier', 'field:member:name'],
          isSuperAdmin: false,
          dataScope: DATA_SCOPE.self,
          fieldModes: {
            'field:member:identifier': 'hidden',
            'field:member:name': 'readonly',
          },
        }),
        checkPermission: () => true,
      };
      const dataScopeMock = {
        resolveMemberScope: async () => ({
          scope: DATA_SCOPE.self,
          deptIds: [],
          deptAndChildIds: [],
          visibleMemberIds: ['un_1'],
        }),
      };

      const membersSvc = new MembersService(db, {}, permMock, undefined, dataScopeMock);
      const res = await runWithSecurityContext(
        { accountId: 'acct_1', tenantId: 'tnt_demo', membershipId: 'un_1', isPlatformOperator: false },
        () => membersSvc.listMembers('tnt_demo', {}, { accountId: 'acct_1', tenantId: 'tnt_demo', membershipId: 'un_1', isPlatformOperator: false, tokenType: 'access' }),
      );
      assert.equal(res.items.length, 1);
      assert.equal(res.items[0].name, '张三');
      assert.equal(res.items[0].identifier, null);
    });

    it('MembersService.getMember 与 updateMember 拦截范围外成员 (403)，且只读/隐藏字段不被覆盖', async () => {
      const dbOutOfScope = makeMockDb([[{ id: 'un_1' }]]);
      const permMock = {
        getMemberPermissions: async () => ({
          roles: [],
          permissions: ['sys:member:list', 'sys:member:update'],
          isSuperAdmin: false,
          dataScope: DATA_SCOPE.self,
          fieldModes: {
            'field:member:name': 'readonly',
            'field:member:status': 'hidden',
          },
        }),
        checkPermission: () => true,
      };
      const dataScopeMock = {
        resolveMemberScope: async () => ({
          scope: DATA_SCOPE.self,
          deptIds: [],
          deptAndChildIds: [],
          visibleMemberIds: ['un_1'],
        }),
      };
      const membersSvc = new MembersService(dbOutOfScope, {}, permMock, undefined, dataScopeMock);
      const opCtx = {
        accountId: 'acct_1',
        tenantId: 'tnt_demo',
        membershipId: 'un_1',
        isPlatformOperator: false,
        tokenType: 'access',
      };

      await assert.rejects(
        () =>
          runWithSecurityContext(
            { accountId: 'acct_1', tenantId: 'tnt_demo', membershipId: 'un_1', isPlatformOperator: false },
            () => membersSvc.getMember('tnt_demo', 'un_other', opCtx),
          ),
        (err) => err.code === 'FORBIDDEN' && err.httpStatus === 403,
      );

      await assert.rejects(
        () =>
          runWithSecurityContext(
            { accountId: 'acct_1', tenantId: 'tnt_demo', membershipId: 'un_1', isPlatformOperator: false },
            () => membersSvc.updateMemberStatus('tnt_demo', 'un_1', 'disabled', opCtx),
          ),
        (err) => err.code === 'FORBIDDEN' && err.httpStatus === 403,
      );

      // updateMember 当 field:member:name 为 readonly 时忽略 dto.name，传给 SQL 的 $1 为 null
      const executedSqls = [];
      const mockPool = {
        connect: async () => ({
          query: async (sql, params) => {
            executedSqls.push({ sql, params });
            if (sql.includes('FOR UPDATE')) {
              return { rows: [{ id: 'un_1', account_id: 'acct_1', name: '原姓名', nickname: null, status: 'active' }] };
            }
            return { rows: [] };
          },
          release: () => {},
        }),
      };
      const dbForUpdate = makeMockDb([[{ id: 'un_1' }]]);
      const svcUpdate = new MembersService(dbForUpdate, mockPool, permMock, undefined, dataScopeMock);
      await runWithSecurityContext(
        { accountId: 'acct_1', tenantId: 'tnt_demo', membershipId: 'un_1', isPlatformOperator: false },
        () => svcUpdate.updateMember('tnt_demo', 'un_1', { name: '', nickname: '新昵称' }, opCtx),
      );
      const updateNameCall = executedSqls.find((c) => c.sql.includes('UPDATE admin_memberships'));
      assert.ok(updateNameCall);
      assert.equal(updateNameCall.params[0], null);
      assert.equal(updateNameCall.params[1], '新昵称');
    });
  });
});
