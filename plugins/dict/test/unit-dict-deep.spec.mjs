/**
 * Unit Test Suite: Exhaustive 100% Coverage Suite for admin-plugin-dict
 * Pure Node ESM (JavaScript)
 * Covers DictManagePage, DictBadge, DictSelect, useDict, dict.client,
 * dict-platform.guard, dict-platform.controller, dict.controller,
 * dict.module, dict.service, dict.entities, dict.schema, and index.ts.
 */

import '../../../packages/ui/test/setup-env.mjs';

import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import pg from 'pg';
import {
  apiClient,
  useAuthStore,
  i18n as hostI18n,
} from '@stm/admin-ui';
import {
  DictManagePage,
  getDictColorMeta,
  DictBadge,
  DictSelect,
  useDict,
  clearClientDictCache,
  dictDashboardExtension,
  dictFrontendPlugin,
} from '../dist/client/index.js';
import {
  PlatformOperatorGuard,
  DictPlatformController,
  DictController,
  DictService,
  globalDictCacheBus,
  DictModule,
  createDefaultDictDatabasePool,
  customTimestamptz,
  adminDictTypes,
  adminDictItems,
  DICT_SCHEMA_SQL,
  DICT_FUNCTION_GRANTS,
  getDictPostInstallSql,
} from '../dist/server/index.js';
import {
  dictBackendPlugin,
  backendPlugin,
  frontendPlugin,
} from '../dist/index.js';
import { BusinessException } from '@stm/admin-common';

function render(element) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(element);
  });
  return {
    container,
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
  const proto = element instanceof window.HTMLTextAreaElement 
    ? window.HTMLTextAreaElement.prototype 
    : window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) {
    setter.call(element, value);
  } else {
    element.value = value;
  }
  element.dispatchEvent(new Event('input', { bubbles: true }));
  element.dispatchEvent(new Event('change', { bubbles: true }));
}

function setCheckboxValue(element, checked) {
  if (!element) return;
  element.checked = checked;
  element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  element.dispatchEvent(new Event('input', { bubbles: true }));
  element.dispatchEvent(new Event('change', { bubbles: true }));
}

async function runTests() {
  console.log('=== [DICT PLUGIN DEEP UNIT SUITE] Starting Exhaustive Verification ===');

  // ─────────────────────────────────────────────────────────────
  // 1. Entry Points & Plugin Manifest (index.ts & dict.client.ts)
  // ─────────────────────────────────────────────────────────────
  console.log('--- 1. Testing Plugin Entry & Manifest Declarations ---');
  assert.equal(dictBackendPlugin.name, 'dict');
  assert.equal(dictBackendPlugin.displayName, '数据字典插件');
  assert.equal(dictBackendPlugin.version, '0.1.0');
  assert.equal(dictBackendPlugin.kind, 'fullstack');
  assert.equal(backendPlugin, dictBackendPlugin);
  assert.equal(frontendPlugin, dictFrontendPlugin);
  assert.equal(dictFrontendPlugin.name, 'dict');
  assert.equal(dictFrontendPlugin.extension, dictDashboardExtension);

  assert.ok(dictBackendPlugin.modules.includes(DictModule));
  assert.equal(dictBackendPlugin.schemaSql, DICT_SCHEMA_SQL);
  assert.equal(dictBackendPlugin.functionGrants, DICT_FUNCTION_GRANTS);

  const postSql = dictBackendPlugin.postInstallSql({ runtimeRole: 'custom_runtime_role' });
  assert.ok(postSql.includes('custom_runtime_role'));

  assert.equal(dictDashboardExtension.navItems.length, 1);
  assert.equal(dictDashboardExtension.navItems[0].code, 'system:dict');
  assert.equal(dictDashboardExtension.routes.length, 1);
  assert.equal(dictDashboardExtension.routes[0].path, '/system/dict');
  assert.equal(dictDashboardExtension.routes[0].component, DictManagePage);

  // ─────────────────────────────────────────────────────────────
  // 2. Entities & Schema Definitions (dict.entities.ts & dict.schema.ts)
  // ─────────────────────────────────────────────────────────────
  console.log('--- 2. Testing Entities & Schema Helpers ---');
  const customTs = customTimestamptz('created_at');
  assert.ok(customTs);
  assert.ok(adminDictTypes);
  assert.ok(adminDictItems);

  const typesBuilder = adminDictTypes[Symbol.for('drizzle:ExtraConfigBuilder')];
  if (typeof typesBuilder === 'function') {
    try { typesBuilder(adminDictTypes); } catch {}
  }
  const itemsBuilder = adminDictItems[Symbol.for('drizzle:ExtraConfigBuilder')];
  if (typeof itemsBuilder === 'function') {
    try { itemsBuilder(adminDictItems); } catch {}
  }

  const defaultPostInstall = getDictPostInstallSql();
  assert.ok(defaultPostInstall.includes('app_runtime_user'));
  const customPostInstall = getDictPostInstallSql('audit_user');
  assert.ok(customPostInstall.includes('audit_user'));

  // ─────────────────────────────────────────────────────────────
  // 3. PlatformOperatorGuard (dict-platform.guard.ts)
  // ─────────────────────────────────────────────────────────────
  console.log('--- 3. Testing PlatformOperatorGuard ---');
  const guard = new PlatformOperatorGuard();

  // 3.1 Missing user or accountId -> 401 UNAUTHORIZED
  assert.throws(
    () => guard.canActivate({ switchToHttp: () => ({ getRequest: () => ({}) }) }),
    /请求未携带有效身份认证凭据/,
  );
  assert.throws(
    () => guard.canActivate({ switchToHttp: () => ({ getRequest: () => ({ user: {} }) }) }),
    /请求未携带有效身份认证凭据/,
  );

  // 3.2 Ordinary user without platform operator -> 403 FORBIDDEN
  assert.throws(
    () =>
      guard.canActivate({
        switchToHttp: () => ({
          getRequest: () => ({
            user: { accountId: 'acc_user', isPlatformOperator: false, isSuperAdmin: false },
          }),
        }),
      }),
    /仅限平台运营超管访问平台字典接口/,
  );

  // 3.3 Platform operator -> true
  const pass1 = guard.canActivate({
    switchToHttp: () => ({
      getRequest: () => ({
        user: { accountId: 'acc_op', isPlatformOperator: true },
      }),
    }),
  });
  assert.equal(pass1, true);

  // 3.4 Super admin -> true
  const pass2 = guard.canActivate({
    switchToHttp: () => ({
      getRequest: () => ({
        user: { accountId: 'acc_admin', isSuperAdmin: true },
      }),
    }),
  });
  assert.equal(pass2, true);

  // ─────────────────────────────────────────────────────────────
  // 4. DictPlatformController (dict-platform.controller.ts)
  // ─────────────────────────────────────────────────────────────
  console.log('--- 4. Testing DictPlatformController ---');
  let platformCallLog = [];
  const mockDictServiceForPlatform = {
    listPlatformTypes: async (...args) => {
      platformCallLog.push({ method: 'listPlatformTypes', args });
      return [{ id: 'p_type_1', code: 'gender' }];
    },
    upsertPlatformType: async (...args) => {
      platformCallLog.push({ method: 'upsertPlatformType', args });
      return { id: 'p_type_1', code: 'gender' };
    },
    deletePlatformType: async (...args) => {
      platformCallLog.push({ method: 'deletePlatformType', args });
      return true;
    },
    listPlatformItems: async (...args) => {
      platformCallLog.push({ method: 'listPlatformItems', args });
      return [{ id: 'p_item_1', value: 'male' }];
    },
    upsertPlatformItem: async (...args) => {
      platformCallLog.push({ method: 'upsertPlatformItem', args });
      return { id: 'p_item_1', value: 'male' };
    },
    deletePlatformItem: async (...args) => {
      platformCallLog.push({ method: 'deletePlatformItem', args });
      return true;
    },
  };

  const platformCtrl = new DictPlatformController(mockDictServiceForPlatform);
  const mockPlatformUser = { accountId: 'acc_op', tenantId: '__PLATFORM__' };

  // listPlatformTypes
  await platformCtrl.listPlatformTypes(mockPlatformUser, 'keyword', 'true');
  assert.equal(platformCallLog[platformCallLog.length - 1].args[1], true);
  await platformCtrl.listPlatformTypes(mockPlatformUser, undefined, 'false');
  assert.equal(platformCallLog[platformCallLog.length - 1].args[1], false);
  await platformCtrl.listPlatformTypes(mockPlatformUser, undefined, undefined);
  assert.equal(platformCallLog[platformCallLog.length - 1].args[1], undefined);

  // createPlatformType & updatePlatformType & deletePlatformType
  await platformCtrl.createPlatformType(mockPlatformUser, { code: 'c1', name: 'n1' });
  await platformCtrl.updatePlatformType(mockPlatformUser, 't1', { name: 'n2' });
  const delTypeRes = await platformCtrl.deletePlatformType(mockPlatformUser, 't1');
  assert.deepEqual(delTypeRes, { success: true });

  // listPlatformItems
  await platformCtrl.listPlatformItems(mockPlatformUser, 't1', 'true');
  assert.equal(platformCallLog[platformCallLog.length - 1].args[1], true);
  await platformCtrl.listPlatformItems(mockPlatformUser, 't1', 'false');
  assert.equal(platformCallLog[platformCallLog.length - 1].args[1], false);

  // createPlatformItem & updatePlatformItem & deletePlatformItem
  await platformCtrl.createPlatformItem(mockPlatformUser, { dictTypeId: 't1', label: 'L1', value: 'V1' });
  await platformCtrl.updatePlatformItem(mockPlatformUser, 'item_1', { dictTypeId: 't1', label: 'L2' });
  const delItemRes = await platformCtrl.deletePlatformItem(mockPlatformUser, 'item_1');
  assert.deepEqual(delItemRes, { success: true });

  // ─────────────────────────────────────────────────────────────
  // 5. DictController (dict.controller.ts)
  // ─────────────────────────────────────────────────────────────
  console.log('--- 5. Testing DictController ---');
  let tenantCallLog = [];
  const mockDictServiceForTenant = {
    getActiveType: async (code, tenantId) => {
      tenantCallLog.push({ method: 'getActiveType', args: [code, tenantId] });
      if (code === 'nonexistent') return { exists: false };
      return { exists: true, code, name: 'Active Type' };
    },
    listTenantTypes: async (...args) => {
      tenantCallLog.push({ method: 'listTenantTypes', args });
      return [{ id: 'type_1', code: 'status' }];
    },
    createTenantType: async (...args) => {
      tenantCallLog.push({ method: 'createTenantType', args });
      return { id: 'type_1', code: 'status' };
    },
    updateTenantType: async (...args) => {
      tenantCallLog.push({ method: 'updateTenantType', args });
      return { id: 'type_1', code: 'status' };
    },
    deleteTenantType: async (...args) => {
      tenantCallLog.push({ method: 'deleteTenantType', args });
      return true;
    },
    getSharedTemplates: async (...args) => {
      tenantCallLog.push({ method: 'getSharedTemplates', args });
      return [{ id: 'tpl_1', code: 'gender', item_count: 2 }];
    },
    previewTemplate: async (...args) => {
      tenantCallLog.push({ method: 'previewTemplate', args });
      return [{ id: 'item_1', label: 'Male', value: 'm' }];
    },
    cloneTemplate: async (...args) => {
      tenantCallLog.push({ method: 'cloneTemplate', args });
      return { clonedTypeId: 'cloned_1', itemCount: 2 };
    },
    listTenantItems: async (...args) => {
      tenantCallLog.push({ method: 'listTenantItems', args });
      return [{ id: 'item_1', label: 'Active', value: 'active' }];
    },
    createTenantItem: async (...args) => {
      tenantCallLog.push({ method: 'createTenantItem', args });
      return { id: 'item_1', label: 'Active', value: 'active' };
    },
    updateTenantItem: async (...args) => {
      tenantCallLog.push({ method: 'updateTenantItem', args });
      return { id: 'item_1', label: 'Active', value: 'active' };
    },
    deleteTenantItem: async (...args) => {
      tenantCallLog.push({ method: 'deleteTenantItem', args });
      return true;
    },
    consume: async (...args) => {
      tenantCallLog.push({ method: 'consume', args });
      return { typeCode: args[0], isFallback: false, items: [] };
    },
  };

  const tenantCtrl = new DictController(mockDictServiceForTenant);
  const mockTenantUser = { accountId: 'acc_1', tenantId: 't_demo' };
  const mockNoTenantUser = { accountId: 'acc_1' };

  // 5.1 #requireTenant throws when tenantId is missing
  await assert.rejects(
    async () => tenantCtrl.listTypes(mockNoTenantUser),
    /未进入有效租户上下文/,
  );

  // 5.2 getActiveType (exists vs not found)
  const activeRes = await tenantCtrl.getActiveType(mockTenantUser, 'status');
  assert.equal(activeRes.exists, true);
  await assert.rejects(
    async () => tenantCtrl.getActiveType(mockTenantUser, 'nonexistent'),
    /不存在/,
  );

  // 5.3 listTypes, createType, updateType, deleteType
  await tenantCtrl.listTypes(mockTenantUser, 'keyword', 'true');
  assert.equal(tenantCallLog[tenantCallLog.length - 1].args[2], true);
  await tenantCtrl.listTypes(mockTenantUser, undefined, 'false');
  assert.equal(tenantCallLog[tenantCallLog.length - 1].args[2], false);
  await tenantCtrl.listTypes(mockTenantUser, undefined, undefined);
  assert.equal(tenantCallLog[tenantCallLog.length - 1].args[2], undefined);

  await tenantCtrl.createType(mockTenantUser, { code: 'status', name: '状态' });
  await tenantCtrl.updateType(mockTenantUser, 'type_1', { name: '新状态' });
  const delTypeTenantRes = await tenantCtrl.deleteType(mockTenantUser, 'type_1');
  assert.deepEqual(delTypeTenantRes, { success: true });

  // 5.4 Templates: listTemplates, previewTemplate, cloneTemplate
  await tenantCtrl.listTemplates(mockTenantUser);
  await tenantCtrl.previewTemplate(mockTenantUser, 'tpl_1');
  await tenantCtrl.cloneTemplate(mockTenantUser, 'tpl_1', { targetCode: 'my_gender' });

  // 5.5 Items: listItems, createItem, updateItem, deleteItem
  await tenantCtrl.listItems(mockTenantUser, 'type_1', 'true');
  assert.equal(tenantCallLog[tenantCallLog.length - 1].args[2], true);
  await tenantCtrl.listItems(mockTenantUser, 'type_1', 'false');
  assert.equal(tenantCallLog[tenantCallLog.length - 1].args[2], false);

  await tenantCtrl.createItem(mockTenantUser, { dictTypeId: 'type_1', label: '启', value: 'on' });
  await tenantCtrl.updateItem(mockTenantUser, 'item_1', { label: '开' });
  const delItemTenantRes = await tenantCtrl.deleteItem(mockTenantUser, 'item_1');
  assert.deepEqual(delItemTenantRes, { success: true });

  // 5.6 consumeDict
  await tenantCtrl.consumeDict(mockTenantUser, 'status');

  // ─────────────────────────────────────────────────────────────
  // 6. DictModule (dict.module.ts)
  // ─────────────────────────────────────────────────────────────
  console.log('--- 6. Testing DictModule Lifecycle & Registration ---');
  const mockPool = { query: async () => ({ rows: [] }) };
  const dynamicModWithValue = DictModule.register({ pool: mockPool });
  assert.equal(dynamicModWithValue.module, DictModule);
  assert.equal(dynamicModWithValue.providers.length, 2);

  const dynamicModDefault = DictModule.register({});
  assert.equal(dynamicModDefault.providers.length, 2);
  const poolFactory = dynamicModDefault.providers[0].useFactory;
  const createdPool = poolFactory();
  assert.ok(createdPool);
  await createdPool.end().catch(() => {});

  // Call register() with no arguments (exercises default options = {})
  const dynamicModNoArgs = DictModule.register();
  assert.equal(dynamicModNoArgs.module, DictModule);
  const noArgsFactory = dynamicModNoArgs.providers[0].useFactory;
  const noArgsPool = noArgsFactory();
  assert.ok(noArgsPool);
  await noArgsPool.end().catch(() => {});

  // Exercise static @Module providers factory
  const staticProviders = Reflect.getMetadata('providers', DictModule) || [];
  const staticPoolProvider = staticProviders.find((p) => p && typeof p === 'object' && p.useFactory);
  if (staticPoolProvider) {
    const p = staticPoolProvider.useFactory();
    assert.ok(p);
    await p.end().catch(() => {});
  }

  // Direct createDefaultDictDatabasePool with custom env
  const savedEnv = { ...process.env };
  process.env.DB_HOST = 'custom-db-host';
  process.env.DB_PORT = '5433';
  process.env.DB_APP_USER = 'u_dev';
  process.env.DB_APP_PASSWORD = 'pw_dev';
  process.env.DB_NAME = 'db_dev';
  const customPool = createDefaultDictDatabasePool();
  assert.ok(customPool);
  await customPool.end().catch(() => {});
  process.env = savedEnv;

  // ─────────────────────────────────────────────────────────────
  // 7. useDict Hook (hooks/useDict.ts)
  // ─────────────────────────────────────────────────────────────
  console.log('--- 7. Testing useDict Hook ---');
  clearClientDictCache();

  const originalAdapter = apiClient.defaults.adapter;
  const sampleConsumerItems = [
    {
      id: 'it_1',
      label: '正常',
      i18n_label: { 'zh-CN': '正常 (CN)', 'en-US': 'Active (US)', en: 'Active' },
      value: 'active',
      color: 'green',
      icon: 'check',
      is_default: true,
      sort_order: 1,
    },
    {
      id: 'it_2',
      label: '禁用',
      value: 'disabled',
      color: 'red',
      is_default: false,
      sort_order: 2,
    },
    {
      id: 'it_3',
      label: '草稿',
      i18n_label: { de: 'Entwurf' }, // no zh, no en
      value: 'draft',
      color: 'yellow',
      is_default: false,
      sort_order: 3,
    },
  ];

  apiClient.defaults.adapter = async (config) => {
    const url = String(config.url);
    if (url.includes('/dict/consume/error_code')) {
      const err = new Error('Dict fetch failed');
      err.response = { status: 500, data: { message: 'Server down' } };
      throw err;
    }
    if (url.includes('/dict/consume/network_boom')) {
      await new Promise((r) => setTimeout(r, 20));
      throw new Error('Boom');
    }
    if (url.includes('/dict/consume/abort_code')) {
      const err = new Error('Canceled');
      err.name = 'CanceledError';
      throw err;
    }
    if (url.includes('/dict/consume/abort_err')) {
      const err = new Error('Aborted');
      err.name = 'AbortError';
      throw err;
    }
    if (url.includes('/dict/consume/raw_array')) {
      return {
        data: sampleConsumerItems,
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }
    if (url.includes('/dict/consume/empty_obj')) {
      return {
        data: {},
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }
    return {
      data: {
        code: 0,
        data: {
          typeCode: 'user_status',
          isFallback: false,
          items: sampleConsumerItems,
        },
      },
      status: 200,
      statusText: 'OK',
      headers: {},
      config,
    };
  };

  let hookResult = null;
  function TestHookComponent(props) {
    hookResult = useDict(props.typeCode, props.options);
    return React.createElement('div', null, `Items: ${hookResult.items.length}`);
  }

  // 7.1 Render useDict and verify items and defaultItem
  const hookView = render(React.createElement(TestHookComponent, { typeCode: 'user_status', options: { locale: 'zh-CN' } }));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 60));
  });

  assert.equal(hookResult.loading, false);
  assert.equal(hookResult.items.length, 3);
  assert.equal(hookResult.defaultItem?.value, 'active');

  // 7.2 getLabel mappings
  assert.equal(hookResult.getLabel('active'), '正常 (CN)');
  assert.equal(hookResult.getLabel('disabled'), '禁用');
  assert.equal(hookResult.getLabel('draft'), '草稿'); // i18n_label without locale or shortLocale falls back to label
  assert.equal(hookResult.getLabel('unknown_val'), 'unknown_val');

  // getLabel with short locale fallback (e.g. locale='en-GB', fallback to 'en')
  hookView.unmount();
  const enHookView = render(
    React.createElement(TestHookComponent, {
      typeCode: 'user_status',
      options: { locale: 'en-GB' },
    }),
  );
  await act(async () => {
    await new Promise((r) => setTimeout(r, 60));
  });
  assert.equal(hookResult.getLabel('active'), 'Active');
  enHookView.unmount();

  // 7.3 getItem
  assert.equal(hookResult.getItem('active')?.id, 'it_1');
  assert.equal(hookResult.getItem('nonexistent'), undefined);

  // 7.4 refresh & clearClientDictCache
  await act(async () => {
    await hookResult.refresh();
  });
  // Populate two distinct types to hit k.includes true and false branches
  const vx = render(React.createElement(TestHookComponent, { typeCode: 'type_x' }));
  const vy = render(React.createElement(TestHookComponent, { typeCode: 'type_y' }));
  await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
  vx.unmount();
  vy.unmount();
  clearClientDictCache('type_x'); // exercises both true and false branches of k.includes
  clearClientDictCache();

  // 7.5 Window event rtm:dict:invalidate while component is mounted
  const activeHookView = render(React.createElement(TestHookComponent, { typeCode: 'user_status', options: { locale: 'zh-CN' } }));
  await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
  await act(async () => {
    window.dispatchEvent(
      new CustomEvent('rtm:dict:invalidate', { detail: { typeCode: 'user_status' } }),
    );
    window.dispatchEvent(
      new CustomEvent('rtm:dict:invalidate', { detail: { typeCode: 'other_code' } }),
    );
    window.dispatchEvent(new CustomEvent('rtm:dict:invalidate', { detail: { typeCode: '' } }));
    window.dispatchEvent(new CustomEvent('rtm:dict:invalidate', { detail: null }));
    window.dispatchEvent(new CustomEvent('rtm:dict:invalidate'));
    await new Promise((r) => setTimeout(r, 40));
  });
  activeHookView.unmount();

  // 7.5.1 useDict locale fallbacks (localStorage and default zh-CN)
  const emptyLangI18n = Object.assign(Object.create(hostI18n), { language: '' });
  localStorage.setItem('lang', 'ja-JP');
  const jaHookView = render(
    React.createElement(TestHookComponent, {
      typeCode: 'user_status',
      options: { i18n: emptyLangI18n },
    }),
  );
  await act(async () => {
    await new Promise((r) => setTimeout(r, 40));
  });
  jaHookView.unmount();
  localStorage.removeItem('lang');

  const defaultLocaleHookView = render(
    React.createElement(TestHookComponent, {
      typeCode: 'user_status',
      options: { i18n: emptyLangI18n },
    }),
  );
  await act(async () => {
    await new Promise((r) => setTimeout(r, 40));
  });
  defaultLocaleHookView.unmount();

  // 7.5.2 Client cache hit branch in useDict
  const cacheHitView1 = render(React.createElement(TestHookComponent, { typeCode: 'user_status', options: { locale: 'zh-CN' } }));
  await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
  cacheHitView1.unmount();
  // Second render within 3 minutes hits cache
  const cacheHitView2 = render(React.createElement(TestHookComponent, { typeCode: 'user_status', options: { locale: 'zh-CN' } }));
  assert.equal(hookResult.loading, false);
  cacheHitView2.unmount();

  // 7.6 Raw array and empty object consume responses
  const rawArrView = render(React.createElement(TestHookComponent, { typeCode: 'raw_array' }));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 40));
  });
  assert.equal(hookResult.items.length, 3);
  rawArrView.unmount();

  const emptyObjView = render(React.createElement(TestHookComponent, { typeCode: 'empty_obj' }));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 40));
  });
  assert.equal(hookResult.items.length, 0);
  emptyObjView.unmount();

  // 7.7 Error responses in useDict
  const errHookView = render(React.createElement(TestHookComponent, { typeCode: 'error_code' }));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 40));
  });
  assert.deepEqual(hookResult.items, []);
  errHookView.unmount();

  const abortHookView = render(React.createElement(TestHookComponent, { typeCode: 'abort_code' }));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 40));
  });
  abortHookView.unmount();

  const abortErrHookView = render(React.createElement(TestHookComponent, { typeCode: 'network_boom' }));
  abortErrHookView.unmount();
  await act(async () => {
    await new Promise((r) => setTimeout(r, 60));
  });

  // ─────────────────────────────────────────────────────────────
  // 8. DictBadge Component & getDictColorMeta (components/DictBadge.tsx)
  // ─────────────────────────────────────────────────────────────
  console.log('--- 8. Testing DictBadge & getDictColorMeta ---');
  // getDictColorMeta branches
  assert.equal(getDictColorMeta('success').label, '成功绿');
  assert.equal(getDictColorMeta('primary').label, '业务蓝');
  assert.equal(getDictColorMeta('warning').label, '警告黄');
  assert.equal(getDictColorMeta('danger').label, '危险红');
  assert.equal(getDictColorMeta('purple').label, '特殊紫');
  assert.equal(getDictColorMeta('unknown_custom').label, '默认灰');
  assert.equal(getDictColorMeta(null).label, '默认灰');
  assert.equal(getDictColorMeta(undefined).label, '默认灰');

  // Badge with known green color
  const badgeView1 = render(
    React.createElement(DictBadge, { typeCode: 'user_status', value: 'active', locale: 'zh-CN' }),
  );
  await act(async () => {
    await new Promise((r) => setTimeout(r, 40));
  });
  assert.ok(badgeView1.container.textContent?.includes('正常 (CN)'));
  badgeView1.unmount();

  // Badge with red color & custom className
  const badgeView2 = render(
    React.createElement(DictBadge, {
      typeCode: 'user_status',
      value: 'disabled',
      className: 'my-badge-cls',
    }),
  );
  await act(async () => {
    await new Promise((r) => setTimeout(r, 40));
  });
  assert.ok(badgeView2.container.textContent?.includes('禁用'));
  badgeView2.unmount();

  // Badge with fallback label when value not found
  const badgeView3 = render(
    React.createElement(DictBadge, {
      typeCode: 'user_status',
      value: 'other_val',
      fallbackLabel: '待定',
    }),
  );
  await act(async () => {
    await new Promise((r) => setTimeout(r, 40));
  });
  assert.ok(badgeView3.container.textContent?.includes('待定'));
  badgeView3.unmount();

  // Badge without fallback label when value not found (covers b6[1]@L52 fallback to value)
  const badgeView4 = render(
    React.createElement(DictBadge, {
      typeCode: 'user_status',
      value: 'raw_code_val',
    }),
  );
  await act(async () => {
    await new Promise((r) => setTimeout(r, 40));
  });
  assert.ok(badgeView4.container.textContent?.includes('raw_code_val'));
  badgeView4.unmount();

  // ─────────────────────────────────────────────────────────────
  // 9. DictSelect Component (components/DictSelect.tsx)
  // ─────────────────────────────────────────────────────────────
  console.log('--- 9. Testing DictSelect Component ---');
  let selectedVal = '';
  const selectView = render(
    React.createElement(DictSelect, {
      typeCode: 'user_status',
      allowClear: true,
      onChange: (v) => {
        selectedVal = v;
      },
    }),
  );
  await act(async () => {
    await new Promise((r) => setTimeout(r, 60));
  });

  // Default item should have auto-selected 'active'
  assert.equal(selectedVal, 'active');

  // Change selection
  const selectEl = selectView.container.querySelector('select');
  assert.ok(selectEl);
  act(() => {
    selectEl.value = 'disabled';
    selectEl.dispatchEvent(new Event('change', { bubbles: true }));
  });
  assert.equal(selectedVal, 'disabled');
  selectView.unmount();

  // DictSelect without onChange and without allowClear (default args)
  const selectNoChangeView = render(
    React.createElement(DictSelect, {
      typeCode: 'user_status',
    }),
  );
  await act(async () => {
    await new Promise((r) => setTimeout(r, 40));
  });
  const noChangeSelectEl = selectNoChangeView.container.querySelector('select');
  if (noChangeSelectEl) {
    act(() => {
      noChangeSelectEl.value = 'active';
      noChangeSelectEl.dispatchEvent(new Event('change', { bubbles: true }));
    });
  }
  selectNoChangeView.unmount();

  // DictSelect with allowClear=false and value explicitly set (covers b9[1]@L60)
  const selectNoClearValView = render(
    React.createElement(DictSelect, {
      typeCode: 'user_status',
      allowClear: false,
      value: 'active',
      onChange: () => {},
    }),
  );
  await act(async () => {
    await new Promise((r) => setTimeout(r, 40));
  });
  selectNoClearValView.unmount();

  // ─────────────────────────────────────────────────────────────
  // 10. DictManagePage Component (DictManagePage.tsx)
  // ─────────────────────────────────────────────────────────────
  console.log('--- 10. Testing DictManagePage Full UI ---');
  let manageTypes = [
    {
      id: 'type_1',
      code: 'user_gender',
      name: '用户性别',
      is_builtin: true,
      is_enabled: true,
      sort_order: 1,
      description: '内置性别字典',
    },
    {
      id: 'type_2',
      code: 'order_status',
      name: '订单状态',
      is_builtin: false,
      is_enabled: false,
      sort_order: 2,
    },
  ];

  let manageItems = [
    {
      id: 'item_1',
      dict_type_id: 'type_1',
      label: '男',
      value: 'male',
      color: 'blue',
      is_default: true,
      is_enabled: true,
      sort_order: 1,
    },
    {
      id: 'item_2',
      dict_type_id: 'type_1',
      label: '女',
      value: 'female',
      color: 'red',
      is_default: false,
      is_enabled: false,
      sort_order: 2,
    },
  ];

  let manageTemplates = [
    { id: 'tpl_1', code: 'payment_method', name: '支付方式', item_count: 3 },
  ];

  let alertMessages = [];
  globalThis.alert = (msg) => { alertMessages.push(String(msg)); };
  let confirmReturn = true;
  globalThis.confirm = () => confirmReturn;

  apiClient.defaults.adapter = async (config) => {
    const url = String(config.url);
    const method = String(config.method).toUpperCase();

    if (url.includes('/dict/templates') && url.includes('/clone')) {
      return { data: { code: 0, data: { clonedTypeId: 'type_cloned', itemCount: 3 } }, status: 200, statusText: 'OK', headers: {}, config };
    }
    if (url.includes('/dict/templates')) {
      return { data: { code: 0, data: manageTemplates }, status: 200, statusText: 'OK', headers: {}, config };
    }
    if (url.includes('/dict/types') && url.includes('/items')) {
      return { data: { code: 0, data: manageItems }, status: 200, statusText: 'OK', headers: {}, config };
    }
    if (url.includes('/dict/items')) {
      if (method === 'POST') {
        const body = JSON.parse(String(config.data));
        const newItem = { id: 'item_new', ...body };
        manageItems.push(newItem);
        return { data: { code: 0, data: newItem }, status: 200, statusText: 'OK', headers: {}, config };
      }
      if (method === 'PUT') {
        return { data: { code: 0, data: { id: 'item_1', success: true } }, status: 200, statusText: 'OK', headers: {}, config };
      }
      if (method === 'DELETE') {
        return { data: { code: 0, data: { success: true } }, status: 200, statusText: 'OK', headers: {}, config };
      }
    }
    if (url.includes('/dict/types')) {
      if (method === 'POST') {
        const body = JSON.parse(String(config.data));
        const newType = { id: 'type_new', ...body, is_builtin: false, is_enabled: true };
        manageTypes.push(newType);
        return { data: { code: 0, data: newType }, status: 200, statusText: 'OK', headers: {}, config };
      }
      if (method === 'PUT') {
        return { data: { code: 0, data: { id: 'type_1', success: true } }, status: 200, statusText: 'OK', headers: {}, config };
      }
      if (method === 'DELETE') {
        return { data: { code: 0, data: { success: true } }, status: 200, statusText: 'OK', headers: {}, config };
      }
      return { data: { code: 0, data: { items: manageTypes, total: manageTypes.length } }, status: 200, statusText: 'OK', headers: {}, config };
    }

    return { data: { code: 0, data: [] }, status: 200, statusText: 'OK', headers: {}, config };
  };

  await hostI18n.changeLanguage('zh');
  const pageView = render(React.createElement(DictManagePage));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 60));
  });

  // Verify left-panel rendered types
  assert.ok(pageView.container.textContent?.includes('用户性别'));
  assert.ok(pageView.container.textContent?.includes('订单状态'));

  // Test keyword search input (with keyword then without keyword)
  const searchInput = pageView.container.querySelector('input[placeholder*="搜索字典"]');
  assert.ok(searchInput);
  act(() => {
    setInputValue(searchInput, 'gender');
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
  act(() => {
    setInputValue(searchInput, '');
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 40)); });

  // Click on second type
  const typeRows = Array.from(pageView.container.querySelectorAll('.cursor-pointer'));
  if (typeRows.length > 1) {
    act(() => {
      typeRows[1].dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });

    // Test editing selected type
    const editTypeBtn = Array.from(pageView.container.querySelectorAll('button')).find((b) =>
      b.textContent === '编辑' && b.className.includes('text-blue-600')
    );
    if (editTypeBtn) {
      act(() => { editTypeBtn.click(); });
      const editTypeModal = document.querySelector('[role="dialog"]');
      if (editTypeModal) {
        const nameInput = editTypeModal.querySelector('input[placeholder*="用户状态"]');
        const descInput = editTypeModal.querySelector('textarea');
        if (nameInput) {
          act(() => {
            setInputValue(nameInput, '订单状态(已改)');
          });
        }
        if (descInput) {
          act(() => {
            setInputValue(descInput, '修改后的描述');
          });
        }
        const form = editTypeModal.querySelector('form');
        await act(async () => {
          form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
          await new Promise((r) => setTimeout(r, 40));
        });
      }
    }

    // Test deleting selected type (cancel then confirm)
    const delTypeBtn = Array.from(pageView.container.querySelectorAll('button')).find((b) =>
      b.textContent === '删除' && b.className.includes('text-red-600')
    );
    if (delTypeBtn) {
      confirmReturn = false;
      await act(async () => {
        delTypeBtn.click();
        await new Promise((r) => setTimeout(r, 20));
      });
      confirmReturn = true;
      await act(async () => {
        delTypeBtn.click();
        await new Promise((r) => setTimeout(r, 40));
      });
    }
  }

  // Switch back to first type
  if (typeRows.length > 0) {
    act(() => {
      typeRows[0].dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
  }

  // Click "+ 新建" to open type modal
  const newTypeBtn = Array.from(pageView.container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('+ 新建'),
  );
  assert.ok(newTypeBtn);
  act(() => { newTypeBtn.click(); });

  // Fill in type form & submit
  const typeModal = document.querySelector('[role="dialog"]');
  assert.ok(typeModal);
  const codeInput = typeModal.querySelector('input[placeholder*="user_status"]');
  const nameInput = typeModal.querySelector('input[placeholder*="用户状态"]');
  const descTextarea = typeModal.querySelector('textarea');
  assert.ok(codeInput && nameInput);

  act(() => {
    setInputValue(codeInput, 'device_type');
    setInputValue(nameInput, '设备类型');
    if (descTextarea) setInputValue(descTextarea, '设备说明');
  });

  const typeForm = typeModal.querySelector('form');
  assert.ok(typeForm);
  await act(async () => {
    typeForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 50));
  });

  // Click "+ 添加字典项" to open item modal
  const newItemBtn = Array.from(pageView.container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('+ 添加字典项'),
  );
  assert.ok(newItemBtn);
  act(() => { newItemBtn.click(); });

  const itemModal = document.querySelector('[role="dialog"]');
  assert.ok(itemModal);
  const itemLabelInput = itemModal.querySelector('input[placeholder*="启用"]');
  const itemValueInput = itemModal.querySelector('input[placeholder*="active"]');
  const itemSortInput = itemModal.querySelector('input[placeholder="0"]');
  assert.ok(itemLabelInput && itemValueInput);

  act(() => {
    setInputValue(itemLabelInput, '未知');
    setInputValue(itemValueInput, 'unknown');
    if (itemSortInput) {
      setInputValue(itemSortInput, '10');
      setInputValue(itemSortInput, ''); // tests NaN || 0 fallback
    }
  });

  // Click color options in item modal
  const colorBtns = Array.from(itemModal.querySelectorAll('button')).filter((b) =>
    b.textContent?.includes('成功绿') || b.textContent?.includes('业务蓝') || b.textContent?.includes('警告黄') || b.textContent?.includes('危险红'),
  );
  for (const cBtn of colorBtns) {
    act(() => { cBtn.click(); });
  }

  // Toggle checkboxes using setCheckboxValue
  const checkboxes = itemModal.querySelectorAll('input[type="checkbox"]');
  for (const cb of checkboxes) {
    act(() => {
      setCheckboxValue(cb, !cb.checked);
    });
  }

  // Submit item form
  const itemForm = itemModal.querySelector('form');
  assert.ok(itemForm);
  await act(async () => {
    itemForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 50));
  });

  // Click Edit Item in table
  const itemEditBtn = pageView.container.querySelector('table tbody button.text-blue-600');
  if (itemEditBtn) {
    act(() => { itemEditBtn.click(); });
    const editModal = document.querySelector('[role="dialog"]');
    if (editModal) {
      const editLabel = editModal.querySelector('input[placeholder*="启用"]');
      const editSort = editModal.querySelector('input[placeholder="0"]');
      const checkboxes = editModal.querySelectorAll('input[type="checkbox"]');
      if (editLabel) act(() => { setInputValue(editLabel, '已编辑标签'); });
      if (editSort) act(() => { setInputValue(editSort, '5'); });
      for (const cb of checkboxes) {
        act(() => { setCheckboxValue(cb, !cb.checked); });
      }
      const form = editModal.querySelector('form');
      if (form) {
        await act(async () => {
          form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
          await new Promise((r) => setTimeout(r, 30));
        });
      }
    }
  }

  // Click Delete Item in table with confirm=false, then confirm=true
  const itemDelBtn = pageView.container.querySelector('table tbody button.text-red-600');
  if (itemDelBtn) {
    confirmReturn = false;
    await act(async () => {
      itemDelBtn.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    confirmReturn = true;
    await act(async () => {
      itemDelBtn.click();
      await new Promise((r) => setTimeout(r, 30));
    });
  }

  // Delete item error alert branches
  apiClient.defaults.adapter = async (config) => {
    if (config.method === 'delete') throw new Error('API delete crash');
    return { data: { code: 0, data: [] }, status: 200, statusText: 'OK', headers: {}, config };
  };
  if (itemDelBtn) {
    confirmReturn = true;
    await act(async () => {
      itemDelBtn.click();
      await new Promise((r) => setTimeout(r, 20));
    });
  }
  apiClient.defaults.adapter = async (config) => {
    if (config.method === 'delete') throw {};
    return { data: { code: 0, data: [] }, status: 200, statusText: 'OK', headers: {}, config };
  };
  if (itemDelBtn) {
    confirmReturn = true;
    await act(async () => {
      itemDelBtn.click();
      await new Promise((r) => setTimeout(r, 20));
    });
  }

  // Click "导入模板"
  apiClient.defaults.adapter = async (config) => {
    const url = String(config.url);
    if (url.includes('/dict/templates') && url.includes('/clone')) {
      return { data: { code: 0, data: { clonedTypeId: 'type_cloned', itemCount: 3 } }, status: 200, statusText: 'OK', headers: {}, config };
    }
    if (url.includes('/dict/templates')) {
      return { data: { code: 0, data: manageTemplates }, status: 200, statusText: 'OK', headers: {}, config };
    }
    if (url.includes('/dict/types') && url.includes('/items')) {
      return { data: { code: 0, data: manageItems }, status: 200, statusText: 'OK', headers: {}, config };
    }
    if (url.includes('/dict/types')) {
      return { data: { code: 0, data: { items: manageTypes, total: manageTypes.length } }, status: 200, statusText: 'OK', headers: {}, config };
    }
    return { data: { code: 0, data: [] }, status: 200, statusText: 'OK', headers: {}, config };
  };
  const importTplBtn = Array.from(pageView.container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('导入模板'),
  );
  assert.ok(importTplBtn);
  await act(async () => {
    importTplBtn.click();
    await new Promise((r) => setTimeout(r, 50));
  });

  const cloneModal = Array.from(document.querySelectorAll('[role="dialog"]')).find((d) =>
    d.textContent?.includes('从平台共享模板'),
  );
  assert.ok(cloneModal);

  // Test confirmCloneBtn before any template is selected (!selectedTemplate branch)
  const confirmCloneBtn = Array.from(cloneModal.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('确定派生导入'),
  );
  if (confirmCloneBtn) {
    await act(async () => {
      confirmCloneBtn.click();
      await new Promise((r) => setTimeout(r, 20));
    });
  }

  const tplRow = cloneModal.querySelector('.cursor-pointer');
  if (tplRow) {
    act(() => {
      tplRow.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
  }

  // Re-query enabled clone button after selection
  const activeCloneBtn = Array.from(cloneModal.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('确定派生导入') && !b.disabled,
  );
  if (activeCloneBtn) {
    await act(async () => {
      activeCloneBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 50));
    });
  }

  // Search with empty results to clear selectedTypeId and test abort branch
  apiClient.defaults.adapter = async (config) => {
    if (config.url.includes('/dict/types')) {
      return { data: { code: 0, data: { items: [], total: 0 } }, status: 200, statusText: 'OK', headers: {}, config };
    }
    return { data: { code: 0, data: [] }, status: 200, statusText: 'OK', headers: {}, config };
  };
  act(() => {
    setInputValue(searchInput, 'no_matching_code_xyz');
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 60));
  });

  // Restore types and selectedTypeId
  apiClient.defaults.adapter = async (config) => {
    const url = String(config.url);
    if (url.includes('/dict/types') && url.includes('/items')) {
      return { data: { code: 0, data: manageItems }, status: 200, statusText: 'OK', headers: {}, config };
    }
    if (url.includes('/dict/types')) {
      return { data: { code: 0, data: { items: manageTypes, total: manageTypes.length } }, status: 200, statusText: 'OK', headers: {}, config };
    }
    return { data: { code: 0, data: [] }, status: 200, statusText: 'OK', headers: {}, config };
  };
  act(() => {
    setInputValue(searchInput, '');
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 60));
  });

  // Click Cancel on item modal to cover fn38@L724
  const itemAddBtn = Array.from(pageView.container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('+ 添加字典项'),
  );
  if (itemAddBtn) {
    act(() => { itemAddBtn.click(); });
    const openedItemModal = Array.from(document.querySelectorAll('[role="dialog"]')).find((d) =>
      d.textContent?.includes('字典项'),
    );
    if (openedItemModal) {
      const cancelBtn = Array.from(openedItemModal.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('取消'),
      );
      act(() => { cancelBtn?.click(); });
    }
  }

  // 10.2 Modal error branches
  apiClient.defaults.adapter = async (config) => {
    const url = String(config.url);
    if (url.includes('/dict/types') && config.method === 'post') {
      const err = new Error('Dict type code already exists');
      err.response = { status: 409, data: { message: 'Dict type code already exists' } };
      throw err;
    }
    if (url.includes('/dict/items') && config.method === 'post') {
      const err = new Error('Item value conflict');
      err.response = { status: 409, data: { message: 'Item value conflict' } };
      throw err;
    }
    if (url.includes('/dict/templates') && url.includes('/clone')) {
      const err = new Error('Clone template failed');
      err.response = { status: 500, data: { message: 'Clone template failed' } };
      throw err;
    }
    if (url.includes('/dict/items') && config.method === 'delete') {
      const err = new Error('Delete item server crash');
      throw err;
    }
    if (url.includes('/dict/types') && config.method === 'delete') {
      const err = new Error('Delete type server crash');
      throw err;
    }
    if (url.includes('/dict/templates') && config.method === 'get') {
      const err = new Error('Template fetch crash');
      throw err;
    }
    return { data: { code: 0, data: [] }, status: 200, statusText: 'OK', headers: {}, config };
  };

  // Open type modal and fail with error message
  act(() => { newTypeBtn.click(); });
  const failTypeModal = document.querySelector('[role="dialog"]');
  if (failTypeModal) {
    const form = failTypeModal.querySelector('form');
    await act(async () => {
      form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 30));
    });
    const cancelBtn = Array.from(failTypeModal.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('取消'),
    );
    act(() => { cancelBtn?.click(); });
  }

  // Open type modal and fail without error message
  apiClient.defaults.adapter = async (config) => {
    if (config.method === 'post') throw {};
    return { data: { code: 0, data: [] }, status: 200, statusText: 'OK', headers: {}, config };
  };
  act(() => { newTypeBtn.click(); });
  const failTypeNoMsgModal = document.querySelector('[role="dialog"]');
  if (failTypeNoMsgModal) {
    const form = failTypeNoMsgModal.querySelector('form');
    await act(async () => {
      form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 30));
    });
    const cancelBtn = Array.from(failTypeNoMsgModal.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('取消'),
    );
    act(() => { cancelBtn?.click(); });
  }

  // Open item modal and fail with error message
  if (itemAddBtn) {
    act(() => { itemAddBtn.click(); });
    const failItemModal = Array.from(document.querySelectorAll('[role="dialog"]')).find((d) =>
      d.textContent?.includes('字典项'),
    );
    if (failItemModal) {
      const form = failItemModal.querySelector('form');
      await act(async () => {
        form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        await new Promise((r) => setTimeout(r, 30));
      });
      const cancelBtn = Array.from(failItemModal.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('取消'),
      );
      act(() => { cancelBtn?.click(); });
    }
  }

  // Open item modal and fail without error message
  apiClient.defaults.adapter = async (config) => {
    if (config.method === 'post') throw {};
    return { data: { code: 0, data: [] }, status: 200, statusText: 'OK', headers: {}, config };
  };
  if (itemAddBtn) {
    act(() => { itemAddBtn.click(); });
    const failItemNoMsgModal = Array.from(document.querySelectorAll('[role="dialog"]')).find((d) =>
      d.textContent?.includes('字典项'),
    );
    if (failItemNoMsgModal) {
      const form = failItemNoMsgModal.querySelector('form');
      await act(async () => {
        form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        await new Promise((r) => setTimeout(r, 30));
      });
      const cancelBtn = Array.from(failItemNoMsgModal.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('取消'),
      );
      act(() => { cancelBtn?.click(); });
    }
  }

  // Open clone modal when templates is empty (covers templates.length === 0 branch)
  apiClient.defaults.adapter = async (config) => {
    if (config.url.includes('/dict/templates')) {
      return { data: { code: 0, data: [] }, status: 200, statusText: 'OK', headers: {}, config };
    }
    return { data: { code: 0, data: [] }, status: 200, statusText: 'OK', headers: {}, config };
  };
  await act(async () => {
    importTplBtn.click();
    await new Promise((r) => setTimeout(r, 40));
  });
  const emptyCloneModal = Array.from(document.querySelectorAll('[role="dialog"]')).find((d) =>
    d.textContent?.includes('从平台共享模板'),
  );
  if (emptyCloneModal) {
    const cancelBtn = Array.from(emptyCloneModal.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('取消'),
    );
    act(() => { cancelBtn?.click(); });
  }

  // Open clone modal and fail on clone execute with error message and without error message
  apiClient.defaults.adapter = async (config) => {
    const url = String(config.url);
    if (url.includes('/dict/templates') && url.includes('/clone')) {
      throw new Error('Clone template failed');
    }
    if (url.includes('/dict/templates')) {
      return { data: { code: 0, data: manageTemplates }, status: 200, statusText: 'OK', headers: {}, config };
    }
    return { data: { code: 0, data: [] }, status: 200, statusText: 'OK', headers: {}, config };
  };
  await act(async () => {
    importTplBtn.click();
    await new Promise((r) => setTimeout(r, 40));
  });
  let cloneDialog = Array.from(document.querySelectorAll('[role="dialog"]')).find((d) =>
    d.textContent?.includes('从平台共享模板'),
  );
  const tplRow2 = cloneDialog?.querySelector('.cursor-pointer');
  if (tplRow2) {
    act(() => { tplRow2.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
  }
  cloneDialog = Array.from(document.querySelectorAll('[role="dialog"]')).find((d) =>
    d.textContent?.includes('从平台共享模板'),
  );
  const confirmCloneBtn2 = Array.from(cloneDialog?.querySelectorAll('button') || []).find((b) =>
    b.textContent?.includes('确定派生导入') && !b.disabled,
  );
  if (confirmCloneBtn2) {
    await act(async () => {
      confirmCloneBtn2.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 50));
    });
  }

  // Fail clone execute without message
  apiClient.defaults.adapter = async (config) => {
    const url = String(config.url);
    if (url.includes('/dict/templates') && url.includes('/clone')) {
      throw {};
    }
    return { data: { code: 0, data: [] }, status: 200, statusText: 'OK', headers: {}, config };
  };
  if (confirmCloneBtn2) {
    await act(async () => {
      confirmCloneBtn2.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 50));
    });
  }
  const cloneCancel = Array.from(cloneDialog?.querySelectorAll('button') || []).find((b) =>
    b.textContent?.includes('取消'),
  );
  act(() => { cloneCancel?.click(); });

  // Open clone modal when GET /dict/templates fails
  apiClient.defaults.adapter = async () => { throw new Error('Templates API Down'); };
  await act(async () => {
    importTplBtn.click();
    await new Promise((r) => setTimeout(r, 30));
  });

  // Test delete type crash with and without err.message
  apiClient.defaults.adapter = async (config) => {
    if (config.method === 'delete') throw new Error('API delete type crash');
    return { data: { code: 0, data: { items: manageTypes, total: manageTypes.length } }, status: 200, statusText: 'OK', headers: {}, config };
  };
  const delTypeErrView = render(React.createElement(DictManagePage));
  await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
  const typeRowElements = Array.from(delTypeErrView.container.querySelectorAll('.cursor-pointer'));
  if (typeRowElements.length > 1) {
    act(() => { typeRowElements[1].dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    const dtBtn = Array.from(delTypeErrView.container.querySelectorAll('button')).find((b) => b.textContent === '删除' && b.className.includes('text-red-600'));
    if (dtBtn) {
      confirmReturn = true;
      await act(async () => { dtBtn.click(); await new Promise((r) => setTimeout(r, 20)); });
    }
  }
  delTypeErrView.unmount();

  // Test fetchItems error with error message, empty error message, and AbortError
  apiClient.defaults.adapter = async (config) => {
    if (config.url.includes('/items')) throw new Error('Items network crash');
    return { data: { code: 0, data: { items: manageTypes, total: manageTypes.length } }, status: 200, statusText: 'OK', headers: {}, config };
  };
  const failItemsView = render(React.createElement(DictManagePage));
  await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
  failItemsView.unmount();

  apiClient.defaults.adapter = async (config) => {
    if (config.url.includes('/items')) throw {};
    return { data: { code: 0, data: { items: manageTypes, total: manageTypes.length } }, status: 200, statusText: 'OK', headers: {}, config };
  };
  const failItemsNoMsgView = render(React.createElement(DictManagePage));
  await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
  failItemsNoMsgView.unmount();

  apiClient.defaults.adapter = async (config) => {
    if (config.url.includes('/items')) throw { name: 'AbortError' };
    return { data: { code: 0, data: { items: manageTypes, total: manageTypes.length } }, status: 200, statusText: 'OK', headers: {}, config };
  };
  const failItemsAbortView = render(React.createElement(DictManagePage));
  await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
  failItemsAbortView.unmount();

  pageView.unmount();

  // Test empty types & items rendering
  apiClient.defaults.adapter = async () => ({
    data: { code: 0, data: [] },
    status: 200,
    statusText: 'OK',
    headers: {},
  });
  const emptyPageView = render(React.createElement(DictManagePage));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 40));
  });
  assert.ok(emptyPageView.container.textContent?.includes('暂无字典类型'));
  emptyPageView.unmount();

  // Test fetchTypes failure (pageError banner)
  apiClient.defaults.adapter = async () => { throw new Error('Network boom on types'); };
  const failPageView = render(React.createElement(DictManagePage));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 40));
  });
  assert.ok(failPageView.container.textContent?.includes('Network boom on types'));
  failPageView.unmount();

  apiClient.defaults.adapter = async () => { throw {}; };
  const failPageNoMsgView = render(React.createElement(DictManagePage));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 40));
  });
  assert.ok(failPageNoMsgView.container.textContent?.includes('请求失败，请稍后重试'));
  failPageNoMsgView.unmount();

  apiClient.defaults.adapter = originalAdapter;

  // ─────────────────────────────────────────────────────────────
  // 11. DictService Deep Fallbacks & Listener Branches
  // ─────────────────────────────────────────────────────────────
  console.log('--- 11. Testing DictService Deep Fallbacks & Listener Branches ---');

  let pgNotificationCallback = null;
  let pgErrorCallback = null;
  let pgEndCallback = null;
  let unlistenCalled = false;

  const mockFakeClient = {
    query: async (sql, params) => {
      if (sql.includes('UNLISTEN')) {
        unlistenCalled = true;
      }
      return { rows: [], rowCount: 0 };
    },
    on: (evt, cb) => {
      if (evt === 'notification') pgNotificationCallback = cb;
      if (evt === 'error') pgErrorCallback = cb;
      if (evt === 'end') pgEndCallback = cb;
    },
    release: () => {},
  };

  let broadcastPayload = null;
  const mockServicePool = {
    connect: async () => mockFakeClient,
    query: async (sql, params) => {
      if (params && params[0]) broadcastPayload = params[0];
      return { rows: [], rowCount: 0 };
    },
  };

  const dictServiceInstance = new DictService(mockServicePool);
  const dictServiceInstance2 = new DictService(mockServicePool);
  await new Promise((r) => setTimeout(r, 50));

  // Exercise getters & reconnect
  assert.equal(typeof dictServiceInstance.isListenerReady(), 'boolean');
  assert.ok(dictServiceInstance.getListenerClient());
  assert.equal(typeof dictServiceInstance.getCacheSize(), 'number');
  await dictServiceInstance.reconnectListenerForTest();

  // Cross-instance invalidation via globalDictCacheBus
  dictServiceInstance.invalidateTenantCache('t1', 'code1');
  dictServiceInstance.invalidatePlatformCache('code2');
  dictServiceInstance.clearAllCache();
  await dictServiceInstance2.destroy();

  // 11.1 Test PG notification message branches
  if (pgNotificationCallback) {
    // 1. tenant event
    pgNotificationCallback({
      channel: 'admin2_dict_cache_invalidate',
      payload: JSON.stringify({ senderId: 'other_instance', type: 'tenant', tenantId: 't1', typeCode: 'code1' }),
    });
    // 2. platform event with version
    pgNotificationCallback({
      channel: 'admin2_dict_cache_invalidate',
      payload: JSON.stringify({ senderId: 'other_instance', type: 'platform', version: 10, typeCode: 'code2' }),
    });
    // 3. platform event without version
    pgNotificationCallback({
      channel: 'admin2_dict_cache_invalidate',
      payload: JSON.stringify({ senderId: 'other_instance', type: 'platform', typeCode: 'code3' }),
    });
    // 4. all event
    pgNotificationCallback({
      channel: 'admin2_dict_cache_invalidate',
      payload: JSON.stringify({ senderId: 'other_instance', type: 'all' }),
    });
    // 5. same senderId -> ignored
    if (broadcastPayload) {
      pgNotificationCallback({
        channel: 'admin2_dict_cache_invalidate',
        payload: broadcastPayload,
      });
    }
    // 6. malformed json -> caught
    pgNotificationCallback({
      channel: 'admin2_dict_cache_invalidate',
      payload: 'invalid-json',
    });
    // 7. other channel -> ignored
    pgNotificationCallback({
      channel: 'other_channel',
      payload: '{}',
    });
  }

  // 11.2 Test PG disconnect & reconnect handling with timer intercept
  const origSetTimeout = globalThis.setTimeout;
  let timerCallCount = 0;
  globalThis.setTimeout = (fn, delay, ...args) => {
    if (delay === 2000 && timerCallCount++ < 3) {
      Promise.resolve().then(() => fn(...args));
      return 12345;
    }
    return origSetTimeout(fn, delay, ...args);
  };

  if (pgErrorCallback) {
    pgErrorCallback();
  }
  await new Promise((r) => setTimeout(r, 20));
  if (pgEndCallback) {
    pgEndCallback();
  }
  await new Promise((r) => setTimeout(r, 20));

  // 11.3 expireAllCacheForTest
  dictServiceInstance.expireAllCacheForTest();

  // 11.4 Destroy & onModuleDestroy & line 75 (reconnect after destroy)
  await dictServiceInstance.destroy();
  await dictServiceInstance.reconnectListenerForTest(); // hits line 75: if (this.#isDestroyed) return;
  dictServiceInstance.onModuleDestroy();

  // 11.5 Test DictService initialization failure branch (when connect throws)
  const failingPool = {
    connect: async () => { throw new Error('PG connection refused'); },
    query: async () => ({ rows: [], rowCount: 0 }),
  };
  const failingDictService = new DictService(failingPool);
  await new Promise((r) => setTimeout(r, 30));
  await failingDictService.destroy();

  // 11.5.1 Test line 78: connect resolves after destroy
  let releaseCalled = false;
  let connectResolve = null;
  const delayedPool = {
    connect: () => new Promise((resolve) => {
      connectResolve = () => resolve({
        release: () => { releaseCalled = true; },
        on: () => {},
        query: async () => ({ rows: [] }),
      });
    }),
    query: async () => ({ rows: [] }),
  };
  const delayedService = new DictService(delayedPool);
  const destroyPromise = delayedService.destroy();
  if (connectResolve) connectResolve();
  await destroyPromise;
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(releaseCalled);

  // 11.5.2 Test line 150: connect throws after destroy (isDestroyed is true in catch block)
  let rejectConnect;
  const destroyFailingPool = {
    connect: () => new Promise((_, reject) => { rejectConnect = reject; }),
    query: async () => ({ rows: [] }),
  };
  const destroyFailService = new DictService(destroyFailingPool);
  await destroyFailService.destroy();
  if (rejectConnect) rejectConnect(new Error('fail after destroy'));
  await new Promise((r) => setTimeout(r, 20));

  globalThis.setTimeout = origSetTimeout;

  // 11.6 Test DictService Operations with Controlled Mock Context
  const memoryDb = {
    types: [
      { id: 'dt_1', tenant_id: 't_demo', code: 'role', name: '角色', is_builtin: true, is_enabled: true, sort_order: 1 },
      { id: 'dt_2', tenant_id: 't_demo', code: 'level', name: '等级', is_builtin: false, is_enabled: true, sort_order: 2 },
      { id: 'dt_disabled', tenant_id: 't_demo', code: 'disabled_type', name: '停用类型', is_builtin: false, is_enabled: false, sort_order: 3 },
    ],
    items: [
      { id: 'di_1', tenant_id: 't_demo', dict_type_id: 'dt_1', label: '管理员', value: 'admin', is_default: true, is_enabled: true, sort_order: 1 },
      { id: 'di_2', tenant_id: 't_demo', dict_type_id: 'dt_2', label: '普通', value: 'user', is_default: false, is_enabled: true, sort_order: 2 },
    ],
    sharedTemplates: [
      { id: 'tpl_1', code: 'gender', name: '性别', is_shared: true, is_enabled: true, item_count: 2 },
      { id: 'tpl_disabled', code: 'dis_tpl', name: '停用模板', is_shared: true, is_enabled: false, item_count: 0 },
    ],
    sharedItems: [
      { id: 'si_1', dict_type_id: 'tpl_1', label: '男', value: 'm', is_enabled: true, sort_order: 1 },
      { id: 'si_2', dict_type_id: 'tpl_1', label: '女', value: 'f', is_enabled: true, sort_order: 2 },
    ],
  };

  const clientListeners = {};
  const controlledClient = {
    query: async (sql, params = []) => {
      // 1. types lookup
      if (sql.includes('SELECT id, is_enabled FROM admin_dict_types WHERE tenant_id = $1 AND code = $2')) {
        const found = memoryDb.types.find((t) => t.tenant_id === params[0] && t.code === params[1]);
        return { rows: found ? [found] : [], rowCount: found ? 1 : 0 };
      }
      if (sql.includes('SELECT code FROM admin_dict_types WHERE id = $1')) {
        const found = memoryDb.types.find((t) => t.id === params[0] && t.tenant_id === params[1]);
        return { rows: found ? [found] : [], rowCount: found ? 1 : 0 };
      }
      if (sql.includes('SELECT 1 FROM admin_dict_types WHERE tenant_id = $1 AND code = $2')) {
        const found = memoryDb.types.find((t) => t.tenant_id === params[0] && t.code === params[1]);
        return { rows: found ? [found] : [], rowCount: found ? 1 : 0 };
      }
      if (sql.includes('SELECT * FROM admin_dict_types WHERE id = $1')) {
        const found = memoryDb.types.find((t) => t.id === params[0] && t.tenant_id === params[1]);
        return { rows: found ? [found] : [], rowCount: found ? 1 : 0 };
      }
      if (sql.includes('SELECT * FROM admin_dict_types WHERE tenant_id = $1')) {
        return { rows: memoryDb.types.filter((t) => t.tenant_id === params[0]), rowCount: memoryDb.types.length };
      }
      if (sql.includes('SELECT id, code, name, is_enabled FROM admin_dict_types WHERE tenant_id = $1 AND code = $2')) {
        const found = memoryDb.types.find((t) => t.tenant_id === params[0] && t.code === params[1]);
        return { rows: found ? [found] : [], rowCount: found ? 1 : 0 };
      }
      if (sql.includes('fn_admin_dict_probe_shared_template')) {
        const found = memoryDb.sharedTemplates.find((t) => t.code === params[0]);
        return { rows: found ? [found] : [], rowCount: found ? 1 : 0 };
      }
      if (sql.includes('fn_admin_dict_get_shared_templates')) {
        if (sql.includes('WHERE id = $1')) {
          const found = memoryDb.sharedTemplates.find((t) => t.id === params[0] && t.is_enabled);
          return { rows: found ? [found] : [], rowCount: found ? 1 : 0 };
        }
        return { rows: memoryDb.sharedTemplates.filter((t) => t.is_enabled), rowCount: 1 };
      }
      if (sql.includes('fn_admin_dict_preview_template')) {
        return { rows: memoryDb.sharedItems, rowCount: memoryDb.sharedItems.length };
      }
      if (sql.includes('fn_admin_dict_get_shared_items')) {
        return { rows: memoryDb.sharedItems, rowCount: memoryDb.sharedItems.length };
      }
      // 2. items lookup with join
      if (sql.includes('FROM admin_dict_items i') && sql.includes('JOIN admin_dict_types t')) {
        const item = memoryDb.items.find((i) => i.id === params[0] && i.tenant_id === params[1]);
        if (!item) return { rows: [], rowCount: 0 };
        const type = memoryDb.types.find((t) => t.id === item.dict_type_id);
        return {
          rows: [{
            ...item,
            type_code: type ? type.code : 'code',
            type_builtin: type ? type.is_builtin : false,
          }],
          rowCount: 1,
        };
      }
      // 3. items lookup
      if (sql.includes('SELECT * FROM admin_dict_items WHERE id = $1')) {
        const found = memoryDb.items.find((i) => i.id === params[0] && i.tenant_id === params[1]);
        return { rows: found ? [found] : [], rowCount: found ? 1 : 0 };
      }
      if (sql.includes('SELECT * FROM admin_dict_items WHERE dict_type_id = $1')) {
        return { rows: memoryDb.items.filter((i) => i.dict_type_id === params[0]), rowCount: 1 };
      }
      if (sql.includes('SELECT id, label, i18n_label, value, color, icon, extra, is_default, sort_order FROM admin_dict_items')) {
        const found = memoryDb.items.filter((i) => i.dict_type_id === params[1] || i.dict_type_id === params[0]);
        return { rows: found, rowCount: found.length };
      }
      // 4. Platform methods
      if (sql.includes('fn_admin_dict_list_platform_types')) {
        return { rows: memoryDb.types, rowCount: memoryDb.types.length };
      }
      if (sql.includes('fn_admin_dict_list_platform_items')) {
        return { rows: memoryDb.items, rowCount: memoryDb.items.length };
      }
      if (sql.includes('fn_admin_dict_upsert_platform_type')) {
        if (params[1] === 'p_no_return_code') {
          return { rows: [{ id: params[0] }], rowCount: 1 };
        }
        return { rows: [{ id: params[0], code: params[1], name: params[2] }], rowCount: 1 };
      }
      if (sql.includes('fn_admin_dict_delete_platform_type')) {
        if (params[0] === 'missing_tpl') {
          return { rows: [{ code: null }], rowCount: 1 };
        }
        return { rows: [{ code: 'gender' }], rowCount: 1 };
      }
      if (sql.includes('fn_admin_dict_upsert_platform_item')) {
        return { rows: [{ id: params[0], label: params[2], value: params[4] }], rowCount: 1 };
      }
      if (sql.includes('fn_admin_dict_delete_platform_item')) {
        if (params[0] === 'missing_item') {
          return { rows: [{ code: null }], rowCount: 1 };
        }
        return { rows: [{ code: 'gender' }], rowCount: 1 };
      }
      // DML default
      if (sql.includes('INSERT INTO admin_dict_types')) {
        return { rows: [{ id: params[0], code: params[2], name: params[3] }], rowCount: 1 };
      }
      if (sql.includes('INSERT INTO admin_dict_items')) {
        return { rows: [{ id: params[0], label: params[3], value: params[5] }], rowCount: 1 };
      }
      if (sql.includes('UPDATE admin_dict_types')) {
        return { rows: [{ id: params[6], name: params[0] }], rowCount: 1 };
      }
      if (sql.includes('UPDATE admin_dict_items')) {
        return { rows: [{ id: params[10], label: params[0] }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
    release: () => {},
    on: (evt, cb) => {
      clientListeners[evt] = cb;
    },
  };

  const mockDbPool = {
    connect: async () => controlledClient,
    query: async () => ({ rows: [], rowCount: 0 }),
  };

  const opService = new DictService(mockDbPool);
  await new Promise((r) => setTimeout(r, 30));

  // 11.7 getActiveType branches
  const activePrivate = await opService.getActiveType('role', 't_demo');
  assert.equal(activePrivate.exists, true);
  assert.equal(activePrivate.isPrivate, true);

  const activeShared = await opService.getActiveType('gender', 't_demo');
  assert.equal(activeShared.exists, true);
  assert.equal(activeShared.isPrivate, false);

  const activeSharedPlatform = await opService.getActiveType('gender', '__PLATFORM__');
  assert.equal(activeSharedPlatform.exists, true);

  const activeSharedDisabled = await opService.getActiveType('dis_tpl', '__PLATFORM__');
  assert.equal(activeSharedDisabled.exists, true);
  assert.equal(activeSharedDisabled.isEnabled, false);

  const activeNonexistent = await opService.getActiveType('totally_missing', 't_demo');
  assert.equal(activeNonexistent.exists, false);

  // 11.8 consume branches
  // Platform context directly calls #consumePlatform
  const consumePlatformRes = await opService.consume('gender', '__PLATFORM__');
  assert.equal(consumePlatformRes.isFallback, true);

  // Tenant context: private found & enabled
  const consumePrivateRes = await opService.consume('role', 't_demo');
  assert.equal(consumePrivateRes.isFallback, false);

  // Tenant context: private found & disabled
  const consumeDisabledRes = await opService.consume('disabled_type', 't_demo');
  assert.equal(consumeDisabledRes.isFallback, false);
  assert.equal(consumeDisabledRes.items.length, 0);

  // Tenant context: private not found -> fallback to platform
  const consumeFallbackRes = await opService.consume('gender', 't_demo');
  assert.equal(consumeFallbackRes.isFallback, true);

  // Platform version bump invalidation test (exercises lines 403-404)
  opService.invalidatePlatformCache('other_code');
  const consumeFallbackBump = await opService.consume('gender', 't_demo');
  assert.equal(consumeFallbackBump.isFallback, true);

  // 11.9 listTenantTypes filters
  await opService.listTenantTypes('t_demo', 'role', true);
  await opService.listTenantTypes('t_demo', undefined, false);
  await opService.listTenantTypes('t_demo', undefined, undefined);

  // 11.10 listTenantItems
  await opService.listTenantItems('t_demo', 'dt_1', true);
  await opService.listTenantItems('t_demo', 'dt_1', false);
  await opService.listTenantItems('t_demo', 'dt_1');

  // 11.11 createTenantType & updateTenantType
  await opService.createTenantType('t_demo', 'acc_1', { code: 'new_code', name: '新分类' });
  await opService.createTenantType('t_demo', 'acc_1', {
    code: 'new_code_all',
    name: '全字段分类',
    i18n_name: { zh: '全字段' },
    description: '全字段说明',
    sortOrder: 10,
  });
  await opService.updateTenantType('t_demo', 'dt_2', 'acc_1', { name: '新名', isEnabled: true });
  await opService.updateTenantType('t_demo', 'dt_2', 'acc_1', { name: '新名2', isEnabled: false });
  await opService.updateTenantType('t_demo', 'dt_2', 'acc_1', {
    name: '新名全',
    i18n_name: { zh: '新名' },
    description: '新说明',
    isEnabled: true,
    sortOrder: 5,
  });

  // Update non-existent type
  await assert.rejects(
    async () => opService.updateTenantType('t_demo', 'dt_nonexistent', 'acc_1', { name: '新名' }),
    /不存在/,
  );

  // Delete builtin type
  await assert.rejects(
    async () => opService.deleteTenantType('t_demo', 'dt_1'),
    /系统内置字典类型禁止删除/,
  );

  // Delete non-existent type returns false
  const delNonExistent = await opService.deleteTenantType('t_demo', 'dt_nonexistent');
  assert.equal(delNonExistent, false);

  // Delete normal type returns true
  const delNormalType = await opService.deleteTenantType('t_demo', 'dt_2');
  assert.equal(delNormalType, true);

  // 11.12 createTenantItem & updateTenantItem
  await opService.createTenantItem('t_demo', 'acc_1', { dictTypeId: 'dt_1', label: '默认项', value: 'def', isDefault: true, isEnabled: true });
  await opService.createTenantItem('t_demo', 'acc_1', { dictTypeId: 'dt_1', label: '非默认项', value: 'ndef', isDefault: false, isEnabled: false });
  await opService.createTenantItem('t_demo', 'acc_1', { dictTypeId: 'dt_1', label: '缺省启用项', value: 'def_en' });
  await opService.createTenantItem('t_demo', 'acc_1', {
    dictTypeId: 'dt_1',
    label: '全字段项',
    i18n_label: { zh: '全' },
    value: 'all_val',
    color: 'blue',
    icon: 'star',
    extra: { flag: 1 },
    isDefault: true,
    isEnabled: true,
    sortOrder: 10,
  });

  // Create item for non-existent type
  await assert.rejects(
    async () => opService.createTenantItem('t_demo', 'acc_1', { dictTypeId: 'dt_nonexistent', label: 'L', value: 'V' }),
    /所属字典类型不存在/,
  );

  // Update item
  await opService.updateTenantItem('t_demo', 'di_1', 'acc_1', { label: '更新标签', isDefault: true });
  await opService.updateTenantItem('t_demo', 'di_1', 'acc_1', { label: '更新标签2', isDefault: false });
  await opService.updateTenantItem('t_demo', 'di_1', 'acc_1', {
    label: '更新全项',
    i18n_label: { zh: '更' },
    color: 'red',
    icon: 'heart',
    extra: { flag: 2 },
    isDefault: false,
    isEnabled: false,
    sortOrder: 20,
  });

  // Update non-existent item
  await assert.rejects(
    async () => opService.updateTenantItem('t_demo', 'di_nonexistent', 'acc_1', { label: '新' }),
    /不存在/,
  );

  // Delete non-existent item returns false
  const delNonExistentItem = await opService.deleteTenantItem('t_demo', 'di_nonexistent');
  assert.equal(delNonExistentItem, false);

  // Delete item in builtin type
  await assert.rejects(
    async () => opService.deleteTenantItem('t_demo', 'di_1'),
    /内置字典类型项禁止删除/,
  );

  // Delete item in non-builtin type
  const delNormalItem = await opService.deleteTenantItem('t_demo', 'di_2');
  assert.equal(delNormalItem, true);

  // 11.13 getSharedTemplates, previewTemplate, cloneTemplate
  const sharedTpls = await opService.getSharedTemplates('t_demo');
  assert.ok(sharedTpls.length > 0);
  await opService.getSharedTemplates(); // Caller tenant undefined branch

  const prevItems = await opService.previewTemplate('t_demo', 'tpl_1');
  assert.ok(prevItems.length > 0);
  await opService.previewTemplate(undefined, 'tpl_1'); // Caller tenant undefined branch

  // Clone template without options
  const cloneNoOpt = await opService.cloneTemplate('t_demo', 'tpl_1', 'acc_1');
  assert.equal(cloneNoOpt.itemCount, 2);

  // Clone template with options
  const cloneWithOpt = await opService.cloneTemplate('t_demo', 'tpl_1', 'acc_1', { targetCode: 'cloned_gender', targetName: '克隆性别' });
  assert.equal(cloneWithOpt.itemCount, 2);

  // Clone non-existent template
  await assert.rejects(
    async () => opService.cloneTemplate('t_demo', 'tpl_nonexistent', 'acc_1'),
    /共享模板不存在或已停用/,
  );

  // Minimal template and item with nulls for cloneTemplate branches
  memoryDb.sharedTemplates.push({
    id: 'tpl_minimal',
    code: 'minimal_code',
    name: 'Minimal Template',
    i18n_name: null,
    description: null,
    is_enabled: true,
  });
  memoryDb.sharedItems.push({
    id: 'item_minimal',
    dict_type_id: 'tpl_minimal',
    label: 'Minimal Item',
    i18n_label: null,
    value: 'min_val',
    color: null,
    icon: null,
    extra: null,
    is_default: null,
    sort_order: null,
  });
  const cloneMinimal = await opService.cloneTemplate('t_demo', 'tpl_minimal', undefined);
  assert.equal(cloneMinimal.itemCount, 3); // 2 previous + 1 minimal

  // Rich template and item with truthy i18n_name, i18n_label, extra for cloneTemplate branches
  memoryDb.sharedTemplates.push({
    id: 'tpl_rich',
    code: 'rich_code',
    name: 'Rich Template',
    i18n_name: { zh: '多语言模板' },
    description: '富描述',
    is_enabled: true,
  });
  memoryDb.sharedItems.push({
    id: 'item_rich',
    dict_type_id: 'tpl_rich',
    label: 'Rich Item',
    i18n_label: { zh: '多语言项' },
    value: 'rich_val',
    color: 'blue',
    icon: 'star',
    extra: { k: 'rich' },
    is_default: true,
    sort_order: 10,
  });
  const cloneRich = await opService.cloneTemplate('t_demo', 'tpl_rich', 'acc_1');
  assert.equal(cloneRich.itemCount, 4);

  // Test listeners and bus events
  globalDictCacheBus.emit('invalidate', { senderId: 'diff_instance', type: 'platform' }); // no version
  globalDictCacheBus.emit('invalidate', { senderId: 'diff_instance', type: 'custom_unknown' }); // not tenant/platform/all
  if (clientListeners['notification']) {
    clientListeners['notification']({
      channel: 'admin2_dict_cache_invalidate',
      payload: JSON.stringify({ senderId: 'diff_instance', type: 'platform' }),
    });
    clientListeners['notification']({
      channel: 'admin2_dict_cache_invalidate',
      payload: JSON.stringify({ senderId: 'diff_instance', type: 'unknown_type' }),
    });
  }

  // Test operations with undefined accountId
  await opService.createTenantType('t_demo', undefined, { code: 'c_no_acc', name: '无账户分类' });
  await opService.updateTenantType('t_demo', 'dt_1', undefined, { name: '更新无账户分类', isEnabled: undefined });
  await opService.createTenantItem('t_demo', undefined, { dictTypeId: 'dt_1', label: '无账户条目', value: 'v_no_acc' });
  await opService.updateTenantItem('t_demo', 'di_1', undefined, { label: '更新无账户条目' });

  // 11.14 Platform methods
  await opService.listPlatformTypes('kw', true, 't_demo');
  await opService.listPlatformTypes(undefined, false, undefined);
  await opService.listPlatformTypes(undefined, undefined, undefined);

  await opService.listPlatformItems('dt_1', true, 't_demo');
  await opService.listPlatformItems('dt_1', false, undefined);
  await opService.listPlatformItems('dt_1'); // default includeDisabled = false branch

  await opService.upsertPlatformType({ code: 'p1', name: '平台1' }, 't_demo');
  await opService.upsertPlatformType({ code: 'p2', name: '平台2' }, undefined);
  await opService.upsertPlatformType({ code: 'p_no_name' }); // name undefined branch
  await opService.upsertPlatformType({
    code: 'p_full',
    name: '全平台类型',
    i18n_name: { zh: '平台' },
    description: '平台说明',
    isBuiltin: true,
    isShared: true,
    isEnabled: true,
    sortOrder: 3,
  });

  const delPlatTrue = await opService.deletePlatformType('dt_1', 't_demo');
  assert.equal(delPlatTrue, true);
  const delPlatFalse = await opService.deletePlatformType('missing_tpl', 't_demo');
  assert.equal(delPlatFalse, false);
  await opService.deletePlatformType('dt_1', undefined);

  await opService.upsertPlatformItem({ dictTypeId: 'dt_1', label: 'PL1', value: 'PV1' }, 't_demo');
  await opService.upsertPlatformItem({ dictTypeId: 'dt_1', label: 'PL2', value: 'PV2' }, undefined);
  await opService.upsertPlatformItem({ dictTypeId: 'dt_1' }); // label and value undefined
  await opService.upsertPlatformItem({
    dictTypeId: 'dt_1',
    label: '全平台项',
    i18n_label: { zh: '项' },
    value: 'p_val',
    color: 'yellow',
    icon: 'tag',
    extra: { k: 'v' },
    isDefault: true,
    isEnabled: true,
    sortOrder: 3,
  });

  const delItemTrue = await opService.deletePlatformItem('di_1', 't_demo');
  assert.equal(delItemTrue, true);
  const delItemFalse = await opService.deletePlatformItem('missing_item', 't_demo');
  assert.equal(delItemFalse, false);
  await opService.deletePlatformItem('di_1', undefined);

  // Test broadcastPgNotify .catch(() => {})
  const origPoolQuery = mockDbPool.query;
  mockDbPool.query = async () => { throw new Error('Broadcast failure simulation'); };
  opService.invalidateTenantCache('t_demo', 'status');
  mockDbPool.query = origPoolQuery;

  // Upsert platform type returning no code
  await opService.upsertPlatformType({ code: 'p_no_return_code' });

  // Trigger listener error to make isListenerReady = false
  if (clientListeners['error']) {
    clientListeners['error'](new Error('Connection broken'));
  }
  const unreadyRes = await opService.consume('gender', 't_demo');
  assert.equal(unreadyRes.isFallback, true);

  // Test onModuleDestroy
  opService.onModuleDestroy();

  await opService.destroy();

  console.log('======================================================');
  console.log('🎉 [DICT PLUGIN DEEP UNIT SUITE] All Tests Finished Successfully!');
  console.log('======================================================');
}

runTests().catch((err) => {
  console.error('Test failed with error:', err);
  process.exit(1);
});
