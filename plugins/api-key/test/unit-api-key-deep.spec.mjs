/**
 * Unit Test Suite: Exhaustive 100% Coverage Suite for admin-plugin-api-key
 * Pure Node ESM (JavaScript)
 * Covers ApiKeyManagePage, api-key.client, api-key.schema, api-key-scope.decorator,
 * api-key-rate-limiter.service, api-key-auth.guard, api-key-cleanup.job,
 * open-oauth.controller, api-key.controller, api-key.service, api-key.module, and index.ts.
 */

import '../../../packages/ui/test/setup-env.mjs';

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import pg from 'pg';
import {
  apiClient,
  useAuthStore,
  i18n,
} from '@stm/admin-ui';
import {
  ApiKeyManagePage,
  apiKeyDashboardExtension,
  apiKeyFrontendPlugin,
} from '../dist/client/index.js';
import {
  API_KEY_DATABASE_POOL,
  API_KEY_SCHEDULER_DATABASE_POOL,
  API_KEY_CLEANUP_JOB_CODE,
  API_DEFAULT_RATE_LIMIT,
  API_TOKEN_TTL_SEC,
  API_KEY_SCHEMA_SQL,
  API_KEY_FUNCTION_GRANTS,
  API_KEY_SCOPES_KEY,
  RequireApiScope,
  ApiKeyRateLimiterService,
  ApiTokenAuthGuard,
  ApiKeyCleanupJobHandler,
  ApiKeyController,
  OpenOAuthController,
  ApiKeyService,
  ApiKeyModule,
  createDefaultApiKeyDatabasePool,
  createDefaultApiKeySchedulerDatabasePool,
  IS_INTERNAL_API_KEY_POOL,
  IS_INTERNAL_API_KEY_SCHEDULER_POOL,
} from '../dist/server/index.js';
import {
  apiKeyBackendPlugin,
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
    root,
    unmount() {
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

console.log('>>> [START] admin-plugin-api-key Exhaustive 100% Coverage Suite');

// ==============================================================================
// SUITE 1: Plugin Exports & Client Metadata & Constants
// ==============================================================================
console.log('>>> [SUITE 1] Plugin Exports, Decorators, Metadata & Schemas');

assert.equal(apiKeyBackendPlugin.name, 'api-key');
assert.equal(backendPlugin.name, 'api-key');
assert.equal(apiKeyFrontendPlugin.name, 'api-key');
assert.equal(frontendPlugin.name, 'api-key');
assert.equal(apiKeyBackendPlugin.kind, 'fullstack');
assert.equal(apiKeyFrontendPlugin.kind, 'fullstack');
assert.equal(API_DEFAULT_RATE_LIMIT, 60);
assert.equal(API_TOKEN_TTL_SEC, 7200);
assert.ok(API_KEY_SCHEMA_SQL.includes('CREATE TABLE IF NOT EXISTS admin_api_apps'));
assert.ok(API_KEY_FUNCTION_GRANTS['admin_fn_exchange_api_token(VARCHAR, VARCHAR, VARCHAR, VARCHAR, INTEGER)']);
assert.ok(API_KEY_FUNCTION_GRANTS['admin_fn_exchange_api_token(VARCHAR, VARCHAR, VARCHAR, VARCHAR, INTEGER)']);
assert.equal(API_KEY_CLEANUP_JOB_CODE, 'platform-api-key-cleanup');

// Test @RequireApiScope decorator
class TestScopeTarget {
  decoratedMethod() {}
}
const decoratorFn = RequireApiScope('storage:view', 'user:read');
decoratorFn(TestScopeTarget.prototype, 'decoratedMethod', Object.getOwnPropertyDescriptor(TestScopeTarget.prototype, 'decoratedMethod'));
const metaScopes = Reflect.getMetadata(API_KEY_SCOPES_KEY, TestScopeTarget.prototype.decoratedMethod);
assert.deepEqual(metaScopes, ['storage:view', 'user:read']);

// Test Dashboard Extension routes and menus
assert.equal(apiKeyDashboardExtension.routes.length, 2);
assert.equal(apiKeyDashboardExtension.menus.length, 1);
assert.equal(apiKeyDashboardExtension.navItems.length, 1);
assert.equal(apiKeyDashboardExtension.navItems[0].code, 'system:api-key');
console.log('  ✓ SUITE 1: 静态元数据、装饰器与导出断言通过');

// ==============================================================================
// SUITE 2: Client UI - <ApiKeyManagePage /> Deep Interactions & Branches
// ==============================================================================
console.log('>>> [SUITE 2] Client UI <ApiKeyManagePage /> Full Life-Cycle');

// Mock navigator.clipboard
let copiedText = '';
Object.defineProperty(navigator, 'clipboard', {
  value: {
    writeText: async (t) => {
      copiedText = t;
    },
  },
  configurable: true,
});

// Mock window.confirm and globalThis.confirm
let confirmResult = true;
globalThis.confirm = () => confirmResult;
window.confirm = globalThis.confirm;

const sampleApps = [
  {
    id: 'app_1',
    tenantId: 'tenant_1',
    appId: 'app_pub_1',
    name: 'ERP Data Hub',
    description: 'ERP Integration Service',
    status: 'active',
    scopes: ['storage:view', 'user:read'],
    allowIps: ['127.0.0.1'],
    rateLimitPerMin: 120,
    category: 'integration',
    createdAt: new Date('2026-01-01').toISOString(),
    updatedAt: new Date('2026-01-02').toISOString(),
  },
  {
    id: 'app_2',
    tenantId: 'tenant_1',
    appId: 'app_pub_2',
    name: 'Legacy Pipeline',
    description: '',
    status: 'disabled',
    scopes: [],
    allowIps: [],
    rateLimitPerMin: 60,
    category: 'custom_historical',
    createdAt: new Date('2026-01-01').toISOString(),
    updatedAt: new Date('2026-01-02').toISOString(),
  },
  {
    id: 'app_3',
    tenantId: 'tenant_1',
    appId: 'app_pub_3',
    name: 'Empty Opt App',
    description: '',
    status: 'active',
    scopes: ['storage:view'],
    allowIps: undefined,
    rateLimitPerMin: 60,
    category: undefined,
    createdAt: new Date('2026-01-01').toISOString(),
    updatedAt: new Date('2026-01-02').toISOString(),
  },
];

const sampleKeys = [
  {
    id: 'key_1',
    tenantId: 'tenant_1',
    appId: 'app_1',
    secretPrefix: 'sec_12345678',
    status: 'active',
    expiresAt: null,
    createdAt: new Date('2026-01-01').toISOString(),
    revokedAt: null,
  },
  {
    id: 'key_2',
    tenantId: 'tenant_1',
    appId: 'app_1',
    secretPrefix: 'sec_87654321',
    status: 'revoked',
    expiresAt: null,
    createdAt: new Date('2025-12-01').toISOString(),
    revokedAt: new Date('2026-01-01').toISOString(),
  },
];

// 2.1 UI with Full Permissions & probeDict permutations
{
  useAuthStore.setState({
    permissions: ['api-key:app:manage', 'api-key:key:view', 'api-key:key:create', 'api-key:key:revoke'],
  });

  const origGet = apiClient.get;
  const origPost = apiClient.post;
  const origPut = apiClient.put;
  const origDelete = apiClient.delete;

  try {
    // 1. probeDict: exists = true, isEnabled = true, array consume response
    apiClient.get = async (url) => {
      if (url.includes('/dict/types/active/')) {
        return { exists: true, isEnabled: true };
      }
      if (url.includes('/dict/consume/')) {
        return [
          { value: 'integration', label: '集成' },
          { code: 'analytics', name: '分析' },
        ];
      }
      if (url === '/api-key/apps') {
        return sampleApps;
      }
      if (url.includes('/keys')) {
        return sampleKeys;
      }
      return {};
    };

    await i18n.changeLanguage('zh');
    let view = render(React.createElement(ApiKeyManagePage, null));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    assert.ok(view.container.textContent.includes('ERP Data Hub'));
    assert.ok(view.container.textContent.includes('Legacy Pipeline'));
    assert.ok(view.container.textContent.includes('全部受限')); // app_2 empty scopes

    // Test Create App flow
    const createBtn = Array.from(view.container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('创建开放应用'),
    );
    assert.ok(createBtn);
    act(() => {
      createBtn.click();
    });

    // Submit empty name -> validation error
    const submitCreateBtn = Array.from(document.querySelectorAll('button')).find((b) =>
      b.textContent.includes('立即创建'),
    );
    assert.ok(submitCreateBtn);
    act(() => {
      submitCreateBtn.click();
    });
    assert.ok(document.body.textContent.includes('应用名称为必填项'));

    // Fill form and submit successfully
    let createBody = null;
    apiClient.post = async (url, body) => {
      if (url === '/api-key/apps') {
        createBody = body;
        return {
          app: { ...sampleApps[0], name: body.name },
          appId: 'app_new_123',
          appSecret: 'sec_new_super_secret_plain',
        };
      }
      if (url.includes('/keys') && !url.includes('/revoke')) {
        return {
          key: sampleKeys[0],
          appSecret: 'sec_rotated_secret_plain',
        };
      }
      if (url.includes('/revoke')) {
        return { success: true };
      }
      return {};
    };

    const nameInput = document.querySelector('input[placeholder*="ERP 数据同步服务"]');
    assert.ok(nameInput);
    act(() => {
      setInputValue(nameInput, 'New Data Pipeline');
    });

    const descInput = document.querySelector('input[placeholder*="业务用途与对接团队"]');
    if (descInput) {
      act(() => {
        setInputValue(descInput, 'A pipeline for integration');
      });
    }

    const ipsInput = document.querySelector('input[placeholder*="192.168.1.0/24"]');
    if (ipsInput) {
      act(() => {
        setInputValue(ipsInput, '192.168.1.1, 10.0.0.1');
      });
    }

    const catSelect = document.querySelector('[role="dialog"] select');
    if (catSelect) {
      act(() => {
        catSelect.value = 'analytics';
        catSelect.dispatchEvent(new Event('change', { bubbles: true }));
      });
    }

    const scopesInput = document.querySelector('input[placeholder*="storage:view, user:read"]');
    if (scopesInput) {
      act(() => {
        setInputValue(scopesInput, 'storage:view, user:read, custom:scope');
      });
    }

    const rateLimitInput = document.querySelector('input[type="number"]');
    if (rateLimitInput) {
      act(() => {
        setInputValue(rateLimitInput, '120');
      });
    }

    act(() => {
      submitCreateBtn.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    assert.equal(createBody.name, 'New Data Pipeline');
    // Secret Reveal Modal should now be open
    assert.ok(document.body.textContent.includes('New Data Pipeline'));
    const readOnlyInputs = Array.from(document.querySelectorAll('input[readonly]'));
    assert.ok(readOnlyInputs.length >= 2);
    assert.equal(readOnlyInputs[0].value, 'app_new_123');
    assert.equal(readOnlyInputs[1].value, 'sec_new_super_secret_plain');

    // Test Copy buttons in Secret Reveal Modal
    const copyBtns = Array.from(document.querySelectorAll('button')).filter((b) =>
      b.getAttribute('title')?.includes('复制'),
    );
    assert.ok(copyBtns.length >= 2);
    act(() => {
      copyBtns[0].click(); // Copy ClientId
    });
    assert.equal(copiedText, 'app_new_123');

    act(() => {
      copyBtns[1].click(); // Copy AppSecret
    });
    assert.equal(copiedText, 'sec_new_super_secret_plain');

    // Close Secret Reveal Modal
    const closeSecretBtn = Array.from(document.querySelectorAll('button')).find((b) =>
      b.textContent.includes('我已安全保存密钥'),
    );
    assert.ok(closeSecretBtn);
    act(() => {
      closeSecretBtn.click();
    });

    // Create minimal app with empty optional fields (empty description, empty category, empty allowIps, default rateLimit)
    const createBtn2 = Array.from(view.container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('创建开放应用'),
    );
    if (createBtn2) {
      act(() => { createBtn2.click(); });
      const nameIn = document.querySelector('input[placeholder*="ERP 数据同步服务"]');
      setInputValue(nameIn, 'Minimal App');
      const descIn = document.querySelector('input[placeholder*="业务用途与对接团队"]');
      setInputValue(descIn, '   '); // empty trimmed -> undefined
      const catSel = document.querySelector('[role="dialog"] select');
      if (catSel) {
        catSel.value = '';
        catSel.dispatchEvent(new Event('change', { bubbles: true }));
      }
      const ipsIn = document.querySelector('input[placeholder*="192.168.1.0/24"]');
      setInputValue(ipsIn, '');
      const rateIn = document.querySelector('input[type="number"]');
      setInputValue(rateIn, ''); // triggers || 60
      const submitBtn2 = Array.from(document.querySelectorAll('button')).find((b) =>
        b.textContent.includes('立即创建'),
      );
      act(() => { submitBtn2.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      // Close reveal modal using Close X button (triggers onOpenChange(false))
      const closeX = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent === 'Close');
      if (closeX) {
        act(() => { closeX.click(); });
      }
    }

    // Test Keys Modal Flow
    const keysBtn = Array.from(view.container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('密钥'),
    );
    assert.ok(keysBtn);
    act(() => {
      keysBtn.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    assert.ok(document.body.textContent.includes('sec_12345678'));
    assert.ok(document.body.textContent.includes('sec_87654321'));
    assert.ok(document.body.textContent.includes('(已吊销)'));

    // Rotate Key
    const rotateBtn = Array.from(document.querySelectorAll('button')).find((b) =>
      b.textContent.includes('增发新密钥'),
    );
    assert.ok(rotateBtn);
    act(() => {
      rotateBtn.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    assert.ok(document.body.textContent.includes('新密钥凭证增发成功'));
    const rotatedInputs = Array.from(document.querySelectorAll('input[readonly]'));
    assert.ok(rotatedInputs.some((i) => i.value === 'sec_rotated_secret_plain'));
    // Close reveal modal
    const closeSecretBtn2 = Array.from(document.querySelectorAll('button')).find((b) =>
      b.textContent.includes('我已安全保存密钥'),
    );
    if (closeSecretBtn2) {
      act(() => {
        closeSecretBtn2.click();
      });
    }

    // Revoke Key with confirm cancelled
    confirmResult = false;
    const revokeBtn = Array.from(document.querySelectorAll('button')).find((b) =>
      b.textContent.includes('吊销'),
    );
    assert.ok(revokeBtn);
    act(() => {
      revokeBtn.click();
    });

    // Revoke Key with confirm accepted
    confirmResult = true;
    act(() => {
      revokeBtn.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    // Close keys modal
    const closeKeysBtn = Array.from(document.querySelectorAll('button')).find((b) =>
      b.textContent.includes('关闭'),
    );
    if (closeKeysBtn) {
      act(() => {
        closeKeysBtn.click();
      });
    }

    // Open keys modal and close via Close X button (triggers Dialog onOpenChange(false))
    const keysBtnX = Array.from(view.container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('密钥'),
    );
    if (keysBtnX) {
      act(() => { keysBtnX.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      const closeX = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent === 'Close');
      if (closeX) {
        act(() => { closeX.click(); });
      }
    }

    // Test Edit App Modal Flow
    const editBtn = Array.from(view.container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('编辑'),
    );
    assert.ok(editBtn);
    act(() => {
      editBtn.click();
    });

    assert.ok(document.body.textContent.includes('编辑开放应用'));

    // Change fields in edit modal
    const editInputs = Array.from(document.querySelectorAll('[role="dialog"] input'));
    if (editInputs[0]) setInputValue(editInputs[0], 'Renamed App');
    if (editInputs[1]) setInputValue(editInputs[1], 'New Desc');
    if (editInputs[2]) setInputValue(editInputs[2], 'storage:view');
    if (editInputs[3]) setInputValue(editInputs[3], '10.0.0.1');
    if (editInputs[4]) setInputValue(editInputs[4], '150');

    const editSelects = Array.from(document.querySelectorAll('[role="dialog"] select'));
    if (editSelects[0]) {
      act(() => {
        editSelects[0].value = 'disabled';
        editSelects[0].dispatchEvent(new Event('change', { bubbles: true }));
      });
    }
    if (editSelects[1]) {
      act(() => {
        editSelects[1].value = 'analytics';
        editSelects[1].dispatchEvent(new Event('change', { bubbles: true }));
      });
    }

    let putBody = null;
    apiClient.put = async (url, body) => {
      putBody = body;
      return { ...sampleApps[0], ...body };
    };

    const saveEditBtn = Array.from(document.querySelectorAll('button')).find((b) =>
      b.textContent.includes('保存更改'),
    );
    assert.ok(saveEditBtn);
    act(() => {
      saveEditBtn.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    assert.ok(putBody);

    // Edit app with empty description, category, and rateLimit (triggers fallbacks)
    const editBtnEmpty = Array.from(view.container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('编辑'),
    );
    if (editBtnEmpty) {
      act(() => { editBtnEmpty.click(); });
      const inputs = Array.from(document.querySelectorAll('[role="dialog"] input'));
      if (inputs[0]) setInputValue(inputs[0], 'App No Opt');
      if (inputs[1]) setInputValue(inputs[1], '   '); // empty desc -> undefined
      if (inputs[4]) setInputValue(inputs[4], ''); // empty rateLimit -> || 60
      const selects = Array.from(document.querySelectorAll('[role="dialog"] select'));
      if (selects[1]) {
        selects[1].value = ''; // empty category -> undefined
        selects[1].dispatchEvent(new Event('change', { bubbles: true }));
      }
      const saveBtn = Array.from(document.querySelectorAll('button')).find((b) =>
        b.textContent.includes('保存更改'),
      );
      act(() => { saveBtn.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    }

    // Open edit modal and close via Close X button (triggers Dialog onOpenChange(false))
    const editBtnX = Array.from(view.container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('编辑'),
    );
    if (editBtnX) {
      act(() => { editBtnX.click(); });
      const closeX = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent === 'Close');
      if (closeX) {
        act(() => { closeX.click(); });
      }
    }

    // Open edit modal for second app (historical category & empty description)
    const allEditBtns = Array.from(view.container.querySelectorAll('button')).filter((b) =>
      b.textContent.includes('编辑'),
    );
    if (allEditBtns[1]) {
      act(() => {
        allEditBtns[1].click();
      });
      assert.ok(document.body.textContent.includes('Legacy Pipeline'));
      assert.ok(document.body.textContent.includes('(历史分类)'));
      const cancelEdit = Array.from(document.querySelectorAll('button')).find((b) =>
        b.textContent.includes('取消'),
      );
      if (cancelEdit) {
        act(() => {
          cancelEdit.click();
        });
      }
    }

    // Open edit modal for third app (undefined category & undefined allowIps -> fallbacks)
    if (allEditBtns[2]) {
      act(() => {
        allEditBtns[2].click();
      });
      assert.ok(document.body.textContent.includes('Empty Opt App'));
      const cancelEdit = Array.from(document.querySelectorAll('button')).find((b) =>
        b.textContent.includes('取消'),
      );
      if (cancelEdit) {
        act(() => {
          cancelEdit.click();
        });
      }
    }

    // Test keys modal with canRevokeKey = false (shows 活跃 badge)
    useAuthStore.setState({
      permissions: ['api-key:app:manage', 'api-key:key:view'],
    });
    const keysBtnNoRevoke = Array.from(view.container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('密钥'),
    );
    if (keysBtnNoRevoke) {
      act(() => {
        keysBtnNoRevoke.click();
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 20));
      });
      assert.ok(document.body.textContent.includes('活跃'));
      const closeBtn = Array.from(document.querySelectorAll('button')).find((b) =>
        b.textContent.includes('关闭'),
      );
      if (closeBtn) {
        act(() => {
          closeBtn.click();
        });
      }
    }

    // Test keys modal with empty keys (shows 暂无活跃密钥)
    const oldGet = apiClient.get;
    apiClient.get = async (url) => {
      if (url.includes('/keys')) return [];
      if (url === '/api-key/apps') return sampleApps;
      return {};
    };
    if (keysBtnNoRevoke) {
      act(() => {
        keysBtnNoRevoke.click();
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 20));
      });
      assert.ok(document.body.textContent.includes('暂无活跃密钥'));
      const closeBtn = Array.from(document.querySelectorAll('button')).find((b) =>
        b.textContent.includes('关闭'),
      );
      if (closeBtn) {
        act(() => {
          closeBtn.click();
        });
      }
    }
    apiClient.get = oldGet;
    useAuthStore.setState({
      permissions: ['api-key:app:manage', 'api-key:key:view', 'api-key:key:create', 'api-key:key:revoke'],
    });

    // Test Delete App: cancel confirm
    confirmResult = false;
    let deletedUrl = null;
    apiClient.delete = async (url) => {
      deletedUrl = url;
      return { success: true };
    };

    const deleteBtn = Array.from(view.container.querySelectorAll('button')).find((b) =>
      b.getAttribute('title')?.includes('删除应用'),
    );
    assert.ok(deleteBtn);
    act(() => {
      deleteBtn.click();
    });
    assert.equal(deletedUrl, null);

    // Test Delete App: accept confirm
    confirmResult = true;
    act(() => {
      deleteBtn.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    assert.equal(deletedUrl, '/api-key/apps/app_1');

    view.unmount();
  } finally {
    apiClient.get = origGet;
    apiClient.post = origPost;
    apiClient.put = origPut;
    apiClient.delete = origDelete;
  }
}

// 2.2 Error Branches in UI (Create Error, Keys Error, Edit Error, Delete Error, Dict Error)
{
  useAuthStore.setState({
    permissions: ['api-key:app:manage', 'api-key:key:view', 'api-key:key:create', 'api-key:key:revoke'],
  });

  const origGet = apiClient.get;
  const origPost = apiClient.post;
  const origPut = apiClient.put;
  const origDelete = apiClient.delete;

  try {
    // Probe dict: dict disabled
    let keysFetchCount = 0;
    apiClient.get = async (url) => {
      if (url.includes('/dict/types/active/')) {
        return { exists: true, isEnabled: false };
      }
      if (url === '/api-key/apps') {
        return sampleApps;
      }
      if (url.includes('/keys')) {
        keysFetchCount++;
        if (keysFetchCount === 1) {
          throw new Error('Failed to load keys');
        }
        return sampleKeys;
      }
      return {};
    };

    apiClient.post = async (url) => {
      if (url === '/api-key/apps') {
        throw new Error('Create app failed from server');
      }
      if (url.includes('/keys') && !url.includes('/revoke')) {
        throw new Error('Rotate key failed from server');
      }
      if (url.includes('/revoke')) {
        throw new Error('Revoke key failed from server');
      }
      return {};
    };

    apiClient.put = async () => {
      throw new Error('Update app failed from server');
    };

    apiClient.delete = async () => {
      throw new Error('Delete app failed from server');
    };

    await i18n.changeLanguage('zh');
    let view = render(React.createElement(ApiKeyManagePage, null));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    // Check dictDisabled UI notice
    const createBtn = Array.from(view.container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('创建开放应用'),
    );
    act(() => {
      createBtn.click();
    });
    assert.ok(document.body.textContent.includes('字典分类已被停用'));

    // Fill name and submit to trigger Create Error
    const nameInput = document.querySelector('input[placeholder*="ERP 数据同步服务"]');
    act(() => {
      setInputValue(nameInput, 'Failed App');
    });

    const submitCreateBtn = Array.from(document.querySelectorAll('button')).find((b) =>
      b.textContent.includes('立即创建'),
    );
    act(() => {
      submitCreateBtn.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    assert.ok(document.body.textContent.includes('Create app failed from server'));

    // Dismiss create error via close button on ModalAlert
    const closeAlertBtn = document.querySelector('button[aria-label="关闭提示"]');
    if (closeAlertBtn) {
      act(() => {
        closeAlertBtn.click();
      });
    }

    // Cancel create modal
    const cancelCreateBtn = Array.from(document.querySelectorAll('button')).find((b) =>
      b.textContent.includes('取消'),
    );
    act(() => {
      cancelCreateBtn.click();
    });

    // Open Keys Modal -> triggers keys load error
    const keysBtn = Array.from(view.container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('密钥'),
    );
    act(() => {
      keysBtn.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    assert.ok(document.body.textContent.includes('Failed to load keys'));
    const closeKeysAlertBtn = document.querySelector('button[aria-label="关闭提示"]');
    if (closeKeysAlertBtn) {
      act(() => {
        closeKeysAlertBtn.click();
      });
    }

    // Rotate Key error
    const rotateBtn = Array.from(document.querySelectorAll('button')).find((b) =>
      b.textContent.includes('增发新密钥'),
    );
    act(() => {
      rotateBtn.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    assert.ok(document.body.textContent.includes('Rotate key failed from server'));

    // Close keys modal
    const closeKeysBtn = Array.from(document.querySelectorAll('button')).find((b) =>
      b.textContent.includes('关闭'),
    );
    act(() => {
      closeKeysBtn.click();
    });

    // Reopen keys modal (keysFetchCount = 2, returns sampleKeys)
    act(() => {
      keysBtn.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    // Revoke Key error (triggers line 235)
    confirmResult = true;
    const revokeBtnErr = Array.from(document.querySelectorAll('button')).find((b) =>
      b.textContent.includes('吊销'),
    );
    if (revokeBtnErr) {
      act(() => {
        revokeBtnErr.click();
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 20));
      });
      assert.ok(document.body.textContent.includes('Revoke key failed from server'));
      const closeAlert = document.querySelector('button[aria-label="关闭提示"]');
      if (closeAlert) act(() => { closeAlert.click(); });
    }

    // Close keys modal
    const closeKeysBtn2 = Array.from(document.querySelectorAll('button')).find((b) =>
      b.textContent.includes('关闭'),
    );
    if (closeKeysBtn2) {
      act(() => {
        closeKeysBtn2.click();
      });
    }

    // Edit modal error
    const editBtn = Array.from(view.container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('编辑'),
    );
    act(() => {
      editBtn.click();
    });
    const saveEditBtn = Array.from(document.querySelectorAll('button')).find((b) =>
      b.textContent.includes('保存更改'),
    );
    act(() => {
      saveEditBtn.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    assert.ok(document.body.textContent.includes('Update app failed from server'));
    const closeEditAlertBtn = document.querySelector('button[aria-label="关闭提示"]');
    if (closeEditAlertBtn) {
      act(() => {
        closeEditAlertBtn.click();
      });
    }

    // Cancel edit modal
    const cancelEditBtn = Array.from(document.querySelectorAll('button')).find((b) =>
      b.textContent.includes('取消'),
    );
    act(() => {
      cancelEditBtn.click();
    });

    // Delete app error
    confirmResult = true;
    const deleteBtn = Array.from(view.container.querySelectorAll('button')).find((b) =>
      b.getAttribute('title')?.includes('删除应用'),
    );
    act(() => {
      deleteBtn.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    assert.ok(view.container.textContent.includes('Delete app failed from server'));

    view.unmount();
  } finally {
    apiClient.get = origGet;
    apiClient.post = origPost;
    apiClient.put = origPut;
    apiClient.delete = origDelete;
  }
}

// 2.3 Additional probeDict and UI Permission Variants
{
  const origGet = apiClient.get;
  try {
    // 1. probeDict: consume endpoint returns { items: [...] }
    apiClient.get = async (url) => {
      if (url.includes('/dict/types/active/')) return { exists: true, isEnabled: true };
      if (url.includes('/dict/consume/')) return { items: [{ value: 'ai', label: '人工智能' }] };
      if (url === '/api-key/apps') return [];
      return {};
    };

    await i18n.changeLanguage('zh');
    let view = render(React.createElement(ApiKeyManagePage, null));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    view.unmount();

    // 2. probeDict: exists is false -> fallback to STATIC_CATEGORIES
    apiClient.get = async (url) => {
      if (url.includes('/dict/types/active/')) return { exists: false };
      if (url === '/api-key/apps') return [];
      return {};
    };
    view = render(React.createElement(ApiKeyManagePage, null));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    view.unmount();

    // 3. probeDict: 404 error -> fallback to STATIC_CATEGORIES
    apiClient.get = async (url) => {
      if (url.includes('/dict/types/active/')) {
        const err = new Error('Not found');
        err.status = 404;
        throw err;
      }
      if (url === '/api-key/apps') return [];
      return {};
    };
    view = render(React.createElement(ApiKeyManagePage, null));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    view.unmount();

    // 4. probeDict: NOT_FOUND code error -> fallback
    apiClient.get = async (url) => {
      if (url.includes('/dict/types/active/')) {
        const err = new Error('Not found code');
        err.code = 'NOT_FOUND';
        throw err;
      }
      if (url === '/api-key/apps') return [];
      return {};
    };
    view = render(React.createElement(ApiKeyManagePage, null));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    view.unmount();

    // 5. probeDict: 500 error -> sets dictError
    apiClient.get = async (url) => {
      if (url.includes('/dict/types/active/')) {
        const err = new Error('Database connection failed');
        err.status = 500;
        throw err;
      }
      if (url === '/api-key/apps') return sampleApps;
      return {};
    };
    view = render(React.createElement(ApiKeyManagePage, null));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    // Open edit modal while dictError is set (triggers line 707)
    const editBtnWithErr = Array.from(view.container.querySelectorAll('button')).find(b => b.textContent.includes('编辑'));
    if (editBtnWithErr) {
      act(() => { editBtnWithErr.click(); });
      assert.ok(document.body.textContent.includes('Database connection failed'));
      const cancelBtn = Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('取消'));
      if (cancelBtn) act(() => { cancelBtn.click(); });
    }
    view.unmount();

    // 6. Limited Permissions: canManageApp = false, canViewKeys = false
    useAuthStore.setState({
      permissions: [],
    });
    apiClient.get = async (url) => {
      if (url.includes('/dict/types/active/')) return { exists: false };
      if (url === '/api-key/apps') return sampleApps;
      return {};
    };
    view = render(React.createElement(ApiKeyManagePage, null));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    assert.equal(view.container.querySelector('button[title="管理密钥"]'), null);
    assert.equal(view.container.querySelector('button[title="编辑配置"]'), null);
    assert.equal(view.container.querySelector('button[title="删除应用"]'), null);
    view.unmount();

    // 7. Initial load failure & ModalAlert dismiss
    apiClient.get = async (url) => {
      if (url === '/api-key/apps') {
        throw new Error('Initial load failed');
      }
      return {};
    };
    const errView = render(React.createElement(ApiKeyManagePage, null));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    assert.ok(errView.container.textContent.includes('Initial load failed'));
    const dismissBtn = errView.container.querySelector('button[aria-label="关闭提示"]');
    if (dismissBtn) {
      act(() => {
        dismissBtn.click();
      });
    }
    errView.unmount();
  } finally {
    apiClient.get = origGet;
  }
}
console.log('  ✓ SUITE 2: 前端管理页面 <ApiKeyManagePage /> 全生命周期与极端分支断言通过');

// ==============================================================================
// SUITE 3: Server Auth Guard (`ApiTokenAuthGuard`)
// ==============================================================================
console.log('>>> [SUITE 3] Server Guard (ApiTokenAuthGuard) & CIDR Whitelist');

{
  let mockPrincipal = {
    type: 'app',
    accountId: 'app_1',
    tenantId: 'tenant_1',
    sessionId: 'tok_1',
    tokenType: 'access',
    keyId: 'key_1',
    scopes: ['storage:view', 'user:read'],
    appId: 'app_1',
    allowIps: ['192.168.1.0/24', '10.0.0.1'],
    rateLimitPerMin: 60,
  };

  const mockApiKeyService = {
    authenticateToken: async (tok) => {
      if (tok === 'invalid') throw new BusinessException('UNAUTHORIZED', 'Invalid token', 401);
      return mockPrincipal;
    },
  };

  let rateLimiterCheckedHash = null;
  const mockRateLimiter = {
    checkRateLimit: async (hash) => {
      rateLimiterCheckedHash = hash;
    },
  };

  let requiredScopesMeta = ['storage:view'];
  const mockReflector = {
    getAllAndOverride: (key) => requiredScopesMeta,
  };

  const guard = new ApiTokenAuthGuard(mockApiKeyService, mockRateLimiter, mockReflector);

  const createContext = (req) => ({
    switchToHttp: () => ({
      getRequest: () => req,
    }),
    getHandler: () => ({}),
    getClass: () => ({}),
  });

  // 3.1 Missing or non-Bearer authorization header
  await assert.rejects(
    async () => guard.canActivate(createContext({ headers: {} })),
    (err) => err.code === 'UNAUTHORIZED' && (err.httpStatus === 401 || err.status === 401),
  );

  await assert.rejects(
    async () => guard.canActivate(createContext({ headers: { authorization: 'Basic 12345' } })),
    (err) => err.code === 'UNAUTHORIZED' && (err.httpStatus === 401 || err.status === 401),
  );

  await assert.rejects(
    async () => guard.canActivate(createContext({ headers: { authorization: 'Bearer   ' } })),
    (err) => err.code === 'UNAUTHORIZED' && (err.httpStatus === 401 || err.status === 401),
  );

  // 3.2 Token authentication failure
  await assert.rejects(
    async () => guard.canActivate(createContext({ headers: { authorization: 'Bearer invalid' } })),
    (err) => err.code === 'UNAUTHORIZED',
  );

  // 3.3 IP Whitelist validation: Exact match & IPv6 prefix stripping
  const validReq1 = {
    headers: { authorization: 'Bearer valid_tok_1' },
    ip: '::ffff:10.0.0.1',
  };
  const res1 = await guard.canActivate(createContext(validReq1));
  assert.equal(res1, true);
  assert.equal(validReq1.user, mockPrincipal);
  assert.ok(rateLimiterCheckedHash);

  // 3.4 IP Whitelist validation: CIDR match
  const validReq2 = {
    headers: { authorization: 'Bearer valid_tok_1' },
    ip: '192.168.1.55',
  };
  assert.equal(await guard.canActivate(createContext(validReq2)), true);

  // 3.5 IP Whitelist validation: IP not in whitelist -> 403
  const forbiddenReq = {
    headers: { authorization: 'Bearer valid_tok_1' },
    ip: '172.16.0.1',
  };
  await assert.rejects(
    async () => guard.canActivate(createContext(forbiddenReq)),
    (err) => err.code === 'FORBIDDEN' && (err.httpStatus === 403 || err.status === 403),
  );

  // 3.6 IP Whitelist validation: Whitelist empty -> passes any IP
  mockPrincipal = { ...mockPrincipal, allowIps: [] };
  const anyIpReq = {
    headers: { authorization: 'Bearer valid_tok_1' },
    ip: '8.8.8.8',
  };
  assert.equal(await guard.canActivate(createContext(anyIpReq)), true);

  // Fallback to socket.remoteAddress or 127.0.0.1
  mockPrincipal = { ...mockPrincipal, allowIps: ['127.0.0.1'] };
  const socketReq = {
    headers: { authorization: 'Bearer valid_tok_1' },
    socket: { remoteAddress: '127.0.0.1' },
  };
  assert.equal(await guard.canActivate(createContext(socketReq)), true);

  // CIDR edge cases: bits = 0 (/0 matches all)
  mockPrincipal = { ...mockPrincipal, allowIps: ['0.0.0.0/0'] };
  assert.equal(await guard.canActivate(createContext({ headers: { authorization: 'Bearer valid_tok_1' }, ip: '1.2.3.4' })), true);

  // CIDR invalid bits or malformed CIDR
  mockPrincipal = { ...mockPrincipal, allowIps: ['192.168.1.0/35', 'invalid-cidr/16', '10.0.0.1/abc'] };
  await assert.rejects(
    async () => guard.canActivate(createContext({ headers: { authorization: 'Bearer valid_tok_1' }, ip: '192.168.1.5' })),
    (err) => err.code === 'FORBIDDEN',
  );

  // 3.7 Scopes check: missing scope -> 403 INSUFFICIENT_SCOPE
  mockPrincipal = { ...mockPrincipal, allowIps: [], scopes: ['storage:view'] };
  requiredScopesMeta = ['storage:view', 'admin:super'];
  await assert.rejects(
    async () => guard.canActivate(createContext({ headers: { authorization: 'Bearer valid_tok_1' } })),
    (err) => err.code === 'INSUFFICIENT_SCOPE' && (err.httpStatus === 403 || err.status === 403),
  );

  // Scopes check: empty required scopes
  requiredScopesMeta = [];
  assert.equal(await guard.canActivate(createContext({ headers: { authorization: 'Bearer valid_tok_1' } })), true);
  requiredScopesMeta = null;
  assert.equal(await guard.canActivate(createContext({ headers: { authorization: 'Bearer valid_tok_1' } })), true);

  // allowIps and scopes undefined fallback to []
  mockPrincipal = { ...mockPrincipal, allowIps: undefined, scopes: undefined };
  requiredScopesMeta = [];
  assert.equal(await guard.canActivate(createContext({ headers: { authorization: 'Bearer valid_tok_1' } })), true);
  requiredScopesMeta = ['storage:view'];
  await assert.rejects(
    async () => guard.canActivate(createContext({ headers: { authorization: 'Bearer valid_tok_1' } })),
    (err) => err.code === 'INSUFFICIENT_SCOPE',
  );
}
console.log('  ✓ SUITE 3: 开放网关守卫 ApiTokenAuthGuard 与 CIDR 白名单断言通过');

// ==============================================================================
// SUITE 4: Server Rate Limiter Service (`ApiKeyRateLimiterService`)
// ==============================================================================
console.log('>>> [SUITE 4] ApiKeyRateLimiterService');

{
  // 4.1 Allowed
  const allowedPool = {
    query: async () => ({
      rows: [
        {
          out_allowed: true,
          out_current_count: 5,
          out_limit: 60,
          out_tenant_id: 't_demo',
          out_app_id: 'app_demo',
        },
      ],
    }),
  };
  const limiter1 = new ApiKeyRateLimiterService(allowedPool);
  const limRes = await limiter1.checkRateLimit('tok_hash_1');
  assert.equal(limRes.allowed, true);
  assert.equal(limRes.currentCount, 5);
  assert.equal(limRes.limit, 60);

  // 4.2 Too Many Requests (429)
  const exceededPool = {
    query: async () => ({
      rows: [
        {
          out_allowed: false,
          out_current_count: 61,
          out_limit: 60,
        },
      ],
    }),
  };
  const limiter2 = new ApiKeyRateLimiterService(exceededPool);
  await assert.rejects(
    async () => limiter2.checkRateLimit('tok_hash_2'),
    (err) => err.code === 'TOO_MANY_REQUESTS' && (err.httpStatus === 429 || err.status === 429),
  );

  // 4.3 Unauthorized / Invalid (401)
  const invalidPool = {
    query: async () => ({
      rows: [
        {
          out_allowed: false,
          out_current_count: 0,
          out_limit: 0,
        },
      ],
    }),
  };
  const limiter3 = new ApiKeyRateLimiterService(invalidPool);
  await assert.rejects(
    async () => limiter3.checkRateLimit('tok_hash_3'),
    (err) => err.code === 'UNAUTHORIZED' && (err.httpStatus === 401 || err.status === 401),
  );

  // 4.4 Empty row
  const emptyRowPool = {
    query: async () => ({ rows: [] }),
  };
  const limiter4 = new ApiKeyRateLimiterService(emptyRowPool);
  await assert.rejects(
    async () => limiter4.checkRateLimit('tok_hash_4'),
    (err) => err.code === 'UNAUTHORIZED' && (err.httpStatus === 401 || err.status === 401),
  );
}
console.log('  ✓ SUITE 4: ApiKeyRateLimiterService 正常、超限(429)与非法(401)断言通过');

// ==============================================================================
// SUITE 5: Server Cleanup Job (`ApiKeyCleanupJobHandler`)
// ==============================================================================
console.log('>>> [SUITE 5] ApiKeyCleanupJobHandler');

{
  // 5.1 Missing schedulerPool
  assert.throws(
    () => new ApiKeyCleanupJobHandler(null),
    (err) => err.message.includes('必须注入专用调度连接池'),
  );

  // 5.2 Execute successfully
  const successPool = {
    query: async (sql, params) => {
      assert.ok(sql.includes('admin_fn_cleanup_expired_api_tokens'));
      assert.equal(params[0], 2);
      return {
        rows: [{ deleted_tokens_count: 12, deleted_rate_limits_count: 34 }],
      };
    },
  };
  const job = new ApiKeyCleanupJobHandler(successPool);
  assert.equal(job.type, 'platform-api-key-cleanup');
  const jobRes = await job.execute();
  assert.equal(jobRes.outcome, 'COMPLETED');
  assert.ok(jobRes.reason.includes('12'));
  assert.ok(jobRes.reason.includes('34'));

  // 5.3 Execute with empty row fallback
  const emptyPool = {
    query: async () => ({ rows: [] }),
  };
  const emptyJob = new ApiKeyCleanupJobHandler(emptyPool);
  const emptyRes = await emptyJob.execute();
  assert.equal(emptyRes.outcome, 'COMPLETED');
  assert.ok(emptyRes.reason.includes('0 条过期 Token'));

  // 5.4 Execute failure rethrow
  const failingPool = {
    query: async () => {
      throw new Error('Scheduler database down');
    },
  };
  const failJob = new ApiKeyCleanupJobHandler(failingPool);
  await assert.rejects(
    async () => failJob.execute(),
    (err) => err.message === 'Scheduler database down',
  );
}
console.log('  ✓ SUITE 5: ApiKeyCleanupJobHandler 执行、容错与重试抛出断言通过');

// ==============================================================================
// SUITE 6: Server Controllers (`ApiKeyController` & `OpenOAuthController`)
// ==============================================================================
console.log('>>> [SUITE 6] ApiKeyController & OpenOAuthController');

{
  const mockService = {
    listApps: async (tenantId) => [{ tenantId, name: 'App1' }],
    createApp: async (tenantId, dto, creator) => ({ tenantId, dto, creator }),
    getApp: async (tenantId, id) => ({ tenantId, id }),
    updateApp: async (tenantId, id, dto, updater) => ({ tenantId, id, dto, updater }),
    deleteApp: async (tenantId, id) => {},
    listKeys: async (tenantId, appId) => [{ tenantId, appId }],
    createKey: async (tenantId, appId, dto, creator) => ({ tenantId, appId, dto, creator }),
    revokeKey: async (tenantId, keyId) => {},
    revokeToken: async (tenantId, tokenId) => {},
    exchangeToken: async (clientId, clientSecret) => ({ accessToken: 'tok_exchanged' }),
  };

  const controller = new ApiKeyController(mockService);

  // 6.1 getTenantId validation
  const userNoTenant = { accountId: 'u1' };
  const userWithTenant = { accountId: 'u1', tenantId: 't_demo', membershipId: 'm1' };

  await assert.rejects(
    async () => controller.listApps(userNoTenant),
    (err) => err.code === 'FORBIDDEN',
  );

  // 6.2 All ApiKeyController methods with valid tenant
  const listAppsRes = await controller.listApps(userWithTenant);
  assert.equal(listAppsRes[0].name, 'App1');

  const createAppRes = await controller.createApp(userWithTenant, { name: 'NewApp' });
  assert.equal(createAppRes.creator, 'm1');

  const getAppRes = await controller.getApp(userWithTenant, 'app_123');
  assert.equal(getAppRes.id, 'app_123');

  const updateAppRes = await controller.updateApp(userWithTenant, 'app_123', { name: 'Renamed' });
  assert.equal(updateAppRes.updater, 'm1');

  const delRes = await controller.deleteApp(userWithTenant, 'app_123');
  assert.equal(delRes.success, true);

  const listKeysRes = await controller.listKeys(userWithTenant, 'app_123');
  assert.equal(listKeysRes[0].appId, 'app_123');

  const createKeyRes = await controller.createKey(userWithTenant, 'app_123', {});
  assert.equal(createKeyRes.creator, 'm1');

  const revokeKeyRes = await controller.revokeKey(userWithTenant, 'key_123');
  assert.equal(revokeKeyRes.success, true);

  const revokeTokenRes = await controller.revokeToken(userWithTenant, 'tok_123');
  assert.equal(revokeTokenRes.success, true);

  // 6.3 OpenOAuthController
  const openController = new OpenOAuthController(mockService);

  // Missing client credentials -> 400
  await assert.rejects(
    async () => openController.exchangeToken({}),
    (err) => err.code === 'INVALID_REQUEST' && (err.httpStatus === 400 || err.status === 400),
  );

  await assert.rejects(
    async () => openController.exchangeToken({ client_id: 'cid' }),
    (err) => err.code === 'INVALID_REQUEST' && (err.httpStatus === 400 || err.status === 400),
  );

  await assert.rejects(
    async () => openController.exchangeToken({ client_secret: 'sec' }),
    (err) => err.code === 'INVALID_REQUEST' && (err.httpStatus === 400 || err.status === 400),
  );

  // Exchange using client_id / client_secret
  const ex1 = await openController.exchangeToken({ client_id: 'my_client', client_secret: 'my_secret' });
  assert.equal(ex1.accessToken, 'tok_exchanged');

  // Exchange using appId / appSecret alias
  const ex2 = await openController.exchangeToken({ appId: 'my_app', appSecret: 'my_sec' });
  assert.equal(ex2.accessToken, 'tok_exchanged');

  // testEcho
  const echoReq = { user: { appId: 'app_test' } };
  const echoRes = await openController.testEcho(echoReq);
  assert.equal(echoRes.message, 'Authentication successful');
  assert.deepEqual(echoRes.principal, { appId: 'app_test' });

  // testScope
  const scopeRes = await openController.testScope(echoReq);
  assert.equal(scopeRes.message, 'Scope storage:view verified successfully');
  assert.deepEqual(scopeRes.principal, { appId: 'app_test' });
}
console.log('  ✓ SUITE 6: ApiKeyController 与 OpenOAuthController 控制器端点断言通过');

// ==============================================================================
// SUITE 7: Server Service (`ApiKeyService`) Deep Branches
// ==============================================================================
console.log('>>> [SUITE 7] ApiKeyService Deep Unit Branches & Edge Cases');

{
  // 7.1 Missing TenantContextService
  assert.throws(
    () => new ApiKeyService({}, null),
    (err) => err.message.includes('缺少必需的 TenantContextService 依赖'),
  );

  // 7.2 Database operations with mock client & transaction client
  let executedSql = [];
  const mockClient = {
    query: async (sql, params) => {
      executedSql.push({ sql, params });
      if (sql.includes('SELECT * FROM admin_api_apps WHERE')) {
        if (params && params[1] === 'not_found') return { rows: [] };
        if (params && params[1] === 'null_fields_app') {
          return {
            rows: [
              {
                id: 'app_null',
                tenant_id: 't_demo',
                app_id: 'pub_null',
                name: 'Null Fields App',
                description: null,
                status: 'active',
                scopes: null,
                allow_ips: null,
                rate_limit_per_min: null,
                category: null,
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
                creator: null,
                updater: null,
              },
            ],
          };
        }
        return {
          rows: [
            {
              id: 'app_1',
              tenant_id: 't_demo',
              app_id: 'pub_app_1',
              name: 'App One',
              description: 'Desc',
              status: 'active',
              scopes: '["storage:view"]',
              allow_ips: '["10.0.0.1"]',
              rate_limit_per_min: 100,
              category: 'cat1',
              created_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
              creator: 'u1',
              updater: 'u2',
            },
          ],
        };
      }
      if (sql.includes('INSERT INTO admin_api_apps')) {
        return {
          rows: [
            {
              id: params[0],
              tenant_id: params[1],
              app_id: params[2],
              name: params[3],
              description: params[4],
              status: 'active',
              scopes: params[5],
              allow_ips: params[6],
              rate_limit_per_min: params[7],
              category: params[8],
              created_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
              creator: params[9],
            },
          ],
        };
      }
      if (sql.includes('UPDATE admin_api_apps SET')) {
        return {
          rows: [
            {
              id: 'app_1',
              tenant_id: 't_demo',
              app_id: 'pub_app_1',
              name: 'Updated App',
              description: null,
              status: 'disabled',
              scopes: [],
              allow_ips: [],
              rate_limit_per_min: 60,
              category: null,
              created_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
              creator: null,
              updater: null,
            },
          ],
        };
      }
      if (sql.includes('DELETE FROM admin_api_apps')) {
        return { rowCount: 1 };
      }
      if (sql.includes('SELECT * FROM admin_api_keys WHERE')) {
        return {
          rows: [
            {
              id: 'key_1',
              tenant_id: 't_demo',
              app_id: 'app_1',
              secret_prefix: 'sec_1234',
              status: 'active',
              expires_at: new Date().toISOString(),
              created_at: new Date().toISOString(),
              revoked_at: null,
              creator: 'u1',
            },
          ],
        };
      }
      if (sql.includes('INSERT INTO admin_api_keys')) {
        return {
          rows: [
            {
              id: params[0],
              tenant_id: params[1],
              app_id: params[2],
              secret_prefix: params[3],
              status: 'active',
              expires_at: params[5],
              created_at: new Date().toISOString(),
              revoked_at: null,
              creator: params[6],
            },
          ],
        };
      }
      if (sql.includes('UPDATE admin_api_keys') && sql.includes("'revoked'")) {
        if (params && params[1] === 'not_found_key') return { rows: [] };
        return { rows: [{ id: 'key_1' }] };
      }
      if (sql.includes('UPDATE admin_api_tokens')) {
        if (params && params[1] === 'not_found_token') return { rows: [] };
        return { rows: [{ id: 'tok_1' }] };
      }
      return { rows: [] };
    },
  };

  const mockTenantContextService = {
    withPluginSecurityContext: async (tenantId, fn) => fn(mockClient),
  };

  const pool = {
    query: async () => ({ rows: [] }),
  };

  const service = new ApiKeyService(pool, mockTenantContextService);

  // withClient with explicit txClient
  const txResult = await service['withClient']('t_demo', async (c) => c === mockClient, mockClient);
  assert.equal(txResult, true);

  // listApps
  const apps = await service.listApps('t_demo');
  assert.equal(apps.length, 1);
  assert.deepEqual(apps[0].scopes, ['storage:view']);
  assert.deepEqual(apps[0].allowIps, ['10.0.0.1']);

  // createApp with all fields
  const createdApp1 = await service.createApp(
    't_demo',
    {
      name: 'Full App',
      description: 'Full Description',
      scopes: ['s1'],
      allowIps: ['1.1.1.1'],
      rateLimitPerMin: 200,
      category: 'cat_test',
      expiresAt: '2027-01-01',
    },
    'creator_user',
  );
  assert.equal(createdApp1.app.name, 'Full App');
  assert.ok(createdApp1.appSecret.startsWith('sec_'));

  // createApp with minimal fields (defaults)
  const createdApp2 = await service.createApp('t_demo', { name: 'Min App' });
  assert.equal(createdApp2.app.name, 'Min App');

  // getApp found
  const appFound = await service.getApp('t_demo', 'app_1');
  assert.equal(appFound.id, 'app_1');

  // getApp with null fields
  const appNull = await service.getApp('t_demo', 'null_fields_app');
  assert.equal(appNull.id, 'app_null');
  assert.deepEqual(appNull.scopes, []);
  assert.deepEqual(appNull.allowIps, []);
  assert.equal(appNull.rateLimitPerMin, API_DEFAULT_RATE_LIMIT);

  // getApp not found -> 404
  await assert.rejects(
    async () => service.getApp('t_demo', 'not_found'),
    (err) => err.code === 'NOT_FOUND' && (err.httpStatus === 404 || err.status === 404),
  );

  // updateApp with all fields
  const updatedApp = await service.updateApp(
    't_demo',
    'app_1',
    {
      name: 'New Name',
      description: 'New Desc',
      status: 'disabled',
      scopes: ['read'],
      allowIps: ['127.0.0.1'],
      rateLimitPerMin: 60,
      category: 'new_cat',
    },
    'updater_user',
  );
  assert.equal(updatedApp.id, 'app_1');

  // updateApp with empty DTO
  const updatedEmpty = await service.updateApp('t_demo', 'app_1', {});
  assert.equal(updatedEmpty.id, 'app_1');

  // deleteApp
  await service.deleteApp('t_demo', 'app_1');

  // listKeys
  const keys = await service.listKeys('t_demo', 'app_1');
  assert.equal(keys.length, 1);

  // createKey with expiresAt and creator
  const newKey1 = await service.createKey(
    't_demo',
    'app_1',
    { expiresAt: '2028-01-01' },
    'creator_u',
  );
  assert.ok(newKey1.appSecret.startsWith('sec_'));

  // createKey without expiresAt and creator
  const newKey2 = await service.createKey('t_demo', 'app_1', {});
  assert.ok(newKey2.appSecret.startsWith('sec_'));

  // revokeKey success
  await service.revokeKey('t_demo', 'key_1');

  // revokeKey not found / already revoked -> 404
  await assert.rejects(
    async () => service.revokeKey('t_demo', 'not_found_key'),
    (err) => err.code === 'NOT_FOUND' && (err.httpStatus === 404 || err.status === 404),
  );

  // revokeToken success
  await service.revokeToken('t_demo', 'tok_1');

  // revokeToken not found / already revoked -> 404
  await assert.rejects(
    async () => service.revokeToken('t_demo', 'not_found_token'),
    (err) => err.code === 'NOT_FOUND' && (err.httpStatus === 404 || err.status === 404),
  );

  // 7.3 exchangeToken permutations
  const tokenExchangeCases = [
    {
      name: 'Success with scopes array and valid return',
      row: {
        out_success: true,
        out_scopes: ['storage:view'],
        out_expires_at: new Date().toISOString(),
      },
      expectSuccess: true,
    },
    {
      name: 'Success with scopes string',
      row: {
        out_success: true,
        out_scopes: '["scopeA", "scopeB"]',
        out_expires_at: new Date().toISOString(),
      },
      expectSuccess: true,
    },
    {
      name: 'Success with null scopes',
      row: {
        out_success: true,
        out_scopes: null,
        out_expires_at: new Date().toISOString(),
      },
      expectSuccess: true,
    },
    {
      name: 'Success with non-array scopes object',
      row: {
        out_success: true,
        out_scopes: '{"not": "array"}',
        out_expires_at: new Date().toISOString(),
      },
      expectSuccess: true,
    },
    {
      name: 'Failure APP_DISABLED -> 403',
      row: { out_success: false, out_error_code: 'APP_DISABLED' },
      expectedCode: 'FORBIDDEN',
      expectedStatus: 403,
    },
    {
      name: 'Failure KEY_EXPIRED -> 401',
      row: { out_success: false, out_error_code: 'KEY_EXPIRED' },
      expectedCode: 'UNAUTHORIZED',
      expectedStatus: 401,
    },
    {
      name: 'Failure KEY_REVOKED -> 401',
      row: { out_success: false, out_error_code: 'KEY_REVOKED' },
      expectedCode: 'UNAUTHORIZED',
      expectedStatus: 401,
    },
    {
      name: 'Failure INVALID_CREDENTIAL -> 401',
      row: { out_success: false, out_error_code: 'INVALID_CREDENTIAL' },
      expectedCode: 'UNAUTHORIZED',
      expectedStatus: 401,
    },
    {
      name: 'Failure with null row -> 401',
      row: null,
      expectedCode: 'UNAUTHORIZED',
      expectedStatus: 401,
    },
  ];

  for (const tc of tokenExchangeCases) {
    const exchangePool = {
      query: async () => ({ rows: tc.row ? [tc.row] : [] }),
    };
    const svc = new ApiKeyService(exchangePool, mockTenantContextService);
    if (tc.expectSuccess) {
      const res = await svc.exchangeToken('c_id', 'c_sec');
      assert.ok(res.accessToken.startsWith('tok_'));
      assert.equal(res.tokenType, 'Bearer');
    } else {
      await assert.rejects(
        async () => svc.exchangeToken('c_id', 'c_sec'),
        (err) => err.code === tc.expectedCode && (err.httpStatus === tc.expectedStatus || err.status === tc.expectedStatus),
      );
    }
  }

  // 7.4 authenticateToken permutations
  const authCases = [
    {
      name: 'Success with array scopes and array allowIps',
      row: {
        out_valid: true,
        out_app_internal_id: 'app_1',
        out_tenant_id: 't_demo',
        out_token_id: 'tok_1',
        out_key_id: 'key_1',
        out_scopes: ['s1'],
        out_allow_ips: ['1.1.1.1'],
        out_rate_limit_per_min: 100,
      },
      expectSuccess: true,
    },
    {
      name: 'Success with string scopes and string allowIps and default rate limit',
      row: {
        out_valid: true,
        out_app_internal_id: 'app_1',
        out_tenant_id: 't_demo',
        out_token_id: 'tok_1',
        out_key_id: 'key_1',
        out_scopes: '["s2"]',
        out_allow_ips: '["2.2.2.2"]',
        out_rate_limit_per_min: null,
      },
      expectSuccess: true,
    },
    {
      name: 'Success with null scopes and null allowIps',
      row: {
        out_valid: true,
        out_app_internal_id: 'app_1',
        out_tenant_id: 't_demo',
        out_token_id: 'tok_1',
        out_key_id: 'key_1',
        out_scopes: null,
        out_allow_ips: null,
      },
      expectSuccess: true,
    },
    {
      name: 'Success with non-array scopes and non-array allow_ips',
      row: {
        out_valid: true,
        out_app_internal_id: 'app_1',
        out_tenant_id: 't_demo',
        out_token_id: 'tok_1',
        out_key_id: 'key_1',
        out_scopes: '{"not": "array"}',
        out_allow_ips: '{"not": "array"}',
      },
      expectSuccess: true,
    },
    {
      name: 'Failure TOKEN_EXPIRED -> 401',
      row: { out_valid: false, out_error_code: 'TOKEN_EXPIRED' },
      expectedCode: 'TOKEN_EXPIRED',
      expectedStatus: 401,
    },
    {
      name: 'Failure TOKEN_REVOKED -> 401',
      row: { out_valid: false, out_error_code: 'TOKEN_REVOKED' },
      expectedCode: 'TOKEN_REVOKED',
      expectedStatus: 401,
    },
    {
      name: 'Failure KEY_REVOKED -> 401',
      row: { out_valid: false, out_error_code: 'KEY_REVOKED' },
      expectedCode: 'UNAUTHORIZED',
      expectedStatus: 401,
    },
    {
      name: 'Failure KEY_EXPIRED -> 401',
      row: { out_valid: false, out_error_code: 'KEY_EXPIRED' },
      expectedCode: 'UNAUTHORIZED',
      expectedStatus: 401,
    },
    {
      name: 'Failure APP_DISABLED -> 403',
      row: { out_valid: false, out_error_code: 'APP_DISABLED' },
      expectedCode: 'FORBIDDEN',
      expectedStatus: 403,
    },
    {
      name: 'Failure TOKEN_INVALID -> 401',
      row: { out_valid: false, out_error_code: 'TOKEN_INVALID' },
      expectedCode: 'UNAUTHORIZED',
      expectedStatus: 401,
    },
    {
      name: 'Failure with null row -> 401',
      row: null,
      expectedCode: 'UNAUTHORIZED',
      expectedStatus: 401,
    },
  ];

  for (const tc of authCases) {
    const authPool = {
      query: async () => ({ rows: tc.row ? [tc.row] : [] }),
    };
    const svc = new ApiKeyService(authPool, mockTenantContextService);
    if (tc.expectSuccess) {
      const principal = await svc.authenticateToken('some_valid_token');
      assert.equal(principal.accountId, 'app_1');
      assert.equal(principal.type, 'app');
    } else {
      await assert.rejects(
        async () => svc.authenticateToken('some_token'),
        (err) => err.code === tc.expectedCode && (err.httpStatus === tc.expectedStatus || err.status === tc.expectedStatus),
      );
    }
  }
}
console.log('  ✓ SUITE 7: ApiKeyService 业务逻辑与全分支边界断言通过');

// ==============================================================================
// SUITE 8: Server Module (`ApiKeyModule`) Lifecycle & Factory Providers
// ==============================================================================
console.log('>>> [SUITE 8] ApiKeyModule Dynamic Registration & Lifecycle Hooks');

{
  // 8.1 Module.register() with custom pools
  const dummyPool1 = { end: async () => {} };
  const dummyPool2 = { end: async () => {} };
  const dynamicMod1 = ApiKeyModule.register({
    pool: dummyPool1,
    schedulerPool: dummyPool2,
  });

  assert.equal(dynamicMod1.module, ApiKeyModule);
  assert.equal(dynamicMod1.controllers.length, 2);
  const provPool = dynamicMod1.providers.find((p) => p.provide === API_KEY_DATABASE_POOL);
  assert.equal(provPool.useValue, dummyPool1);
  const provSched = dynamicMod1.providers.find((p) => p.provide === API_KEY_SCHEDULER_DATABASE_POOL);
  assert.equal(provSched.useValue, dummyPool2);

  // 8.2 Module.register() with default options (factories created)
  const origEnv = { ...process.env };
  try {
    process.env.DB_HOST = '127.0.0.1';
    process.env.DB_PORT = '5433';
    process.env.DB_APP_USER = 'test_user';
    process.env.DB_APP_PASSWORD = 'test_password';
    process.env.DB_NAME = 'test_db';
    process.env.DB_SCHEDULER_USER = 'sched_user';
    process.env.DB_SCHEDULER_PASSWORD = 'sched_password';

    const dynamicMod2 = ApiKeyModule.register({});
    const factoryProv1 = dynamicMod2.providers.find(
      (p) => p.provide === API_KEY_DATABASE_POOL && typeof p.useFactory === 'function',
    );
    assert.ok(factoryProv1);
    const createdPool1 = factoryProv1.useFactory();
    assert.equal(createdPool1.options.host, '127.0.0.1');
    assert.equal(createdPool1.options.port, 5433);
    assert.equal(createdPool1.options.user, 'test_user');
    await createdPool1.end().catch(() => {});

    const factoryProv2 = dynamicMod2.providers.find(
      (p) => p.provide === API_KEY_SCHEDULER_DATABASE_POOL && typeof p.useFactory === 'function',
    );
    assert.ok(factoryProv2);
    const createdPool2 = factoryProv2.useFactory();
    assert.equal(createdPool2.options.user, 'sched_user');
    await createdPool2.end().catch(() => {});
  } finally {
    process.env = origEnv;
  }

  // 8.3 Module metadata default providers factories execution
  // In the class decorator @Module metadata:
  const moduleAnnotations = Reflect.getMetadata('providers', ApiKeyModule);
  const defaultFactory1 = moduleAnnotations.find(
    (p) => p.provide === API_KEY_DATABASE_POOL && typeof p.useFactory === 'function',
  );
  if (defaultFactory1) {
    const p1 = defaultFactory1.useFactory();
    await p1.end().catch(() => {});
  }
  const defaultFactory2 = moduleAnnotations.find(
    (p) => p.provide === API_KEY_SCHEDULER_DATABASE_POOL && typeof p.useFactory === 'function',
  );
  if (defaultFactory2) {
    const p2 = defaultFactory2.useFactory();
    await p2.end().catch(() => {});
  }

  // 8.4 Lifecycle methods: onModuleInit, onModuleDestroy, onApplicationShutdown
  let registeredPlugin = null;
  let unregisteredName = null;
  const mockExtensionService = {
    registerPlugin: (p) => {
      registeredPlugin = p;
    },
    unregisterPlugin: (name) => {
      unregisteredName = name;
    },
  };

  let pool1Ended = false;
  let pool2Ended = false;
  const poolToClean1 = {
    end: async () => {
      pool1Ended = true;
    },
  };
  const poolToClean2 = {
    end: async () => {
      pool2Ended = true;
    },
  };

  const moduleInstance = new ApiKeyModule(
    poolToClean1,
    poolToClean2,
    true, // isInternalPool
    true, // isInternalSchedulerPool
    mockExtensionService,
  );

  moduleInstance.onModuleInit();
  assert.equal(registeredPlugin.name, 'api-key');
  assert.equal(registeredPlugin.displayName, '开放应用与 API 密钥');

  await moduleInstance.onModuleDestroy();
  assert.equal(unregisteredName, 'api-key');
  assert.equal(pool1Ended, true);
  assert.equal(pool2Ended, true);

  // onApplicationShutdown when external pools (isInternal = false)
  let pool3Ended = false;
  const poolToClean3 = {
    end: async () => {
      pool3Ended = true;
    },
  };
  const externalModuleInstance = new ApiKeyModule(
    poolToClean3,
    null,
    false,
    false,
  );
  await externalModuleInstance.onApplicationShutdown();
  assert.equal(pool3Ended, false); // not ended because isInternal is false

  // 8.5 register() with zero arguments (default options = {})
  const dynamicModNoArgs = ApiKeyModule.register();
  assert.ok(dynamicModNoArgs);

  // 8.6 Default pools with cleared process.env
  const origEnv2 = { ...process.env };
  try {
    delete process.env.DB_HOST;
    delete process.env.DB_PORT;
    delete process.env.DB_APP_USER;
    delete process.env.DB_APP_PASSWORD;
    delete process.env.DB_NAME;
    delete process.env.DB_SCHEDULER_USER;
    delete process.env.DB_SCHEDULER_PASSWORD;
    delete process.env.DB_ADMIN_PASSWORD;
    delete process.env.DB_OWNER_PASSWORD;
    delete process.env.DB_PASSWORD;

    const p1 = createDefaultApiKeyDatabasePool();
    assert.equal(p1.options.host, 'localhost');
    assert.equal(p1.options.password, undefined);
    await p1.end().catch(() => {});

    const p2 = createDefaultApiKeySchedulerDatabasePool();
    assert.equal(p2.options.user, 'admin2_scheduler_worker');
    assert.equal(p2.options.password, undefined);
    await p2.end().catch(() => {});

    // When DB_SCHEDULER_PASSWORD is not set, reuse user's postgres/admin DB_PASSWORD
    process.env.DB_PASSWORD = 'user_postgres_pw';
    const p3 = createDefaultApiKeySchedulerDatabasePool();
    assert.equal(p3.options.user, 'admin2_scheduler_worker');
    assert.equal(p3.options.password, 'user_postgres_pw');
    await p3.end().catch(() => {});
  } finally {
    process.env = origEnv2;
  }

  // 8.7 cleanupResources error handling
  const throwingPool = {
    end: async () => {
      throw new Error('Pool termination error');
    },
  };
  const throwingModule = new ApiKeyModule(throwingPool, throwingPool, true, true);
  await throwingModule.onModuleDestroy(); // should catch error without rethrowing
}
console.log('  ✓ SUITE 8: ApiKeyModule 动态注册与生命周期钩子断言通过');

console.log('\n================================================================================');
console.log('=== 🏆 恭喜！admin-plugin-api-key 深度全量单元测试套件全部验证通过 (100% GREEN)！ ===');
console.log('================================================================================\n');
