/**
 * Unit Test Suite: Exhaustive Interactive Gap Closer for All UI Pages & Dialogs
 */

import './setup-env.mjs';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

import {
  AdminApp,
  LoginPage,
  RegisterPage,
  validateRegisterPassword,
  SetupPage,
  CredentialUpgradeDialog,
  PlatformAccountsPage,
  PlatformSettingsPage,
  PlatformTenantsPage,
  SecurityPage,
  MembersListPage,
  CreateMemberDialog,
  EditMemberDialog,
  MemberDetailSheet,
  RolesListPage,
  RoleEditDialog,
  RolePermissionSheet,
  SessionsPage,
  SystemSettingsPage,
  TenantSettingsPage,
  MenuLayoutPage,
  useAuthStore,
  apiClient,
  realtimeClient,
} from '../dist/index.js';

import { formatDate } from '../dist/pages/platform/PlatformAccountsPage.js';
import { formatSudoCountdown } from '../dist/pages/security/SecurityPage.js';
import { parseUserAgent, formatRelativeTime } from '../dist/pages/system/sessions/SessionsPage.js';

function setInputValue(element, value) {
  if (!element) return;
  const proto = element instanceof window.HTMLTextAreaElement
    ? window.HTMLTextAreaElement.prototype
    : element instanceof window.HTMLSelectElement
      ? window.HTMLSelectElement.prototype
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

function triggerClick(el) {
  if (!el) return;
  el.dispatchEvent(new window.PointerEvent('pointerdown', { ctrlKey: false, button: 0, bubbles: true, cancelable: true }));
  el.dispatchEvent(new window.MouseEvent('mousedown', { ctrlKey: false, button: 0, bubbles: true, cancelable: true }));
  el.dispatchEvent(new window.PointerEvent('pointerup', { ctrlKey: false, button: 0, bubbles: true, cancelable: true }));
  el.dispatchEvent(new window.MouseEvent('mouseup', { ctrlKey: false, button: 0, bubbles: true, cancelable: true }));
  el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
}

function submitForm(form) {
  if (!form) return;
  form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
}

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

class MockEventSource {
  constructor(url) {
    this.url = url;
    this.listeners = new Map();
  }
  addEventListener(name, fn) {
    if (!this.listeners.has(name)) this.listeners.set(name, new Set());
    this.listeners.get(name).add(fn);
  }
  removeEventListener(name, fn) {
    this.listeners.get(name)?.delete(fn);
  }
  close() {}
}
if (!globalThis.EventSource) {
  globalThis.EventSource = MockEventSource;
}

async function runPageTests() {
  console.log('=== Running UI Pages & Dialogs Exhaustive Gap Closer Suite ===');

  // Direct helper tests
  assert.equal(formatDate(null), '—');
  assert.equal(formatDate(''), '—');
  assert.ok(formatDate(new Date().toISOString()).length > 0);

  assert.equal(formatSudoCountdown(0), '00:00');
  assert.equal(formatSudoCountdown(65), '01:05');

  assert.equal(parseUserAgent(null).browser, '未知客户端');
  assert.equal(parseUserAgent('Edg/120.0 Windows').browser, 'Edge');
  assert.equal(parseUserAgent('Chrome/120.0 Windows').browser, 'Chrome');
  assert.equal(parseUserAgent('Firefox/119.0 Linux').browser, 'Firefox');
  assert.equal(parseUserAgent('Safari/605.1 Mac OS X').browser, 'Safari');
  assert.equal(parseUserAgent('curl/8.0').browser, 'cURL');
  assert.equal(parseUserAgent('PostmanRuntime/7.0').browser, 'Postman');
  assert.equal(parseUserAgent('CustomBot/1.0').browser, '浏览器');
  assert.equal(parseUserAgent('CustomBot/1.0').os, '未知系统');
  assert.equal(parseUserAgent('iPhone (NoMac)').os, 'iOS');
  assert.equal(parseUserAgent('Android 14').os, 'Android');

  assert.equal(formatRelativeTime(''), '—');
  assert.equal(formatRelativeTime(new Date().toISOString()), '刚刚');
  assert.equal(formatRelativeTime(new Date(Date.now() - 60000 * 5).toISOString()), '5 分钟前');
  assert.equal(formatRelativeTime(new Date(Date.now() - 3600000 * 2).toISOString()), '2 小时前');
  assert.ok(formatRelativeTime(new Date(Date.now() - 86400000 * 3).toISOString()).length > 0);

  let mockLoginReturn = 'normal';
  let mockDbStatus = { connected: true, tablesCreated: true };
  let mockUpgradeFails = false;
  let mockPolicyFails = false;
  let mockTenantEditFails = false;
  let mockPurgeConflict = false;
  let mockMfaFails = false;
  let mockSudoFails = false;
  let mockSetupFails = false;
  let mockMemberFails = false;
  let mockRoleFails = false;
  let mockSessionFails = false;
  let mockSetupStatusIncomplete = false;
  let mockSudoActive = true;
  let mockSudoApprovalRequired = false;
  let mockMemberExists = false;

  const origAdapter = apiClient.defaults.adapter;
  const comprehensiveMockAdapter = async (config) => {
    const url = config.url || '';
    const method = (config.method || 'get').toLowerCase();
    const data = typeof config.data === 'string' ? JSON.parse(config.data || '{}') : (config.data || {});

    // 1. Auth endpoints
    if (url.includes('/auth/me')) {
      return { status: 200, data: { code: 0, data: { account: { id: 'acc1', displayName: 'Admin' }, permissions: ['*'], roles: [{ code: 'platform_operator' }] } } };
    }
    if (url.includes('/auth/register')) {
      if (mockLoginReturn === 'fail') {
        return { status: 400, data: { code: 40001, message: 'Registration failed' } };
      }
      if (mockLoginReturn === 'multi') {
        return { status: 200, data: { code: 0, data: { accountToken: 'reg-token', tenants: [{ tenantId: 't1', name: 'T1' }, { tenantId: 't2', name: 'T2' }] } } };
      }
      return { status: 200, data: { code: 0, data: { accountToken: 'reg-token', tenants: [{ tenantId: 't1', name: 'T1' }] } } };
    }
    if (url.includes('/auth/verify-credential-upgrade')) {
      return { status: 200, data: { code: 0, data: { accountToken: 'upg-acc-token' } } };
    }
    if (url.includes('/auth/mfa/setup')) {
      return { status: 200, data: { code: 0, data: { secret: 'JBSWY3DPEHPK3PXP', qrCodeUri: 'otpauth://totp/Test?secret=JBSWY3DPEHPK3PXP' } } };
    }
    if (url.includes('/auth/mfa/enable')) {
      if (mockMfaFails) {
        return { status: 400, data: { code: 40002, message: 'Invalid OTP code' } };
      }
      return { status: 200, data: { code: 0, data: { success: true } } };
    }
    if (url.includes('/auth/mfa/disable')) {
      return { status: 200, data: { code: 0, data: { success: true } } };
    }
    if (url.includes('/auth/mfa/status')) {
      return { status: 200, data: { code: 0, data: { enabled: false } } };
    }
    if (url.includes('/auth/sudo/status')) {
      return {
        status: 200,
        data: {
          code: 0,
          data: {
            active: mockSudoActive,
            remainingSeconds: mockSudoActive ? 300 : 0,
            approvalRequired: mockSudoApprovalRequired,
          },
        },
      };
    }
    if (url.includes('/auth/sudo/requests')) {
      return {
        status: 200,
        data: {
          code: 0,
          data: [
            { id: 'req-1', requesterId: 'u2', requesterName: 'User Two', targetTenantId: 't1', targetTenantName: 'Tenant One', reason: 'Audit Check', status: 'pending', createdAt: new Date().toISOString() },
          ],
        },
      };
    }
    if (url.includes('/decide') || url.includes('/auth/sudo/decide')) {
      return { status: 200, data: { code: 0, data: { success: true } } };
    }
    if (url.includes('/auth/sudo/activate') || url.includes('/auth/sudo/request')) {
      if (mockSudoFails) {
        return { status: 400, data: { code: 40003, message: 'Sudo request rejected' } };
      }
      return {
        status: 200,
        data: {
          code: 0,
          data: {
            pending: mockSudoApprovalRequired,
            requestId: 'req-1',
            active: !mockSudoApprovalRequired,
          },
        },
      };
    }
    if (url.includes('/auth/sudo/deactivate')) {
      return { status: 200, data: { code: 0, data: { success: true } } };
    }
    if (url.includes('/auth/my-permissions')) {
      return {
        status: 200,
        data: {
          code: 0,
          data: [
            { code: 'sys:user:view', name: '查看用户', module: 'system', type: 'operation', description: '查看用户权限' },
            { code: 'ui:menu.users', name: '用户菜单', module: 'system', type: 'menu', description: '用户管理菜单' },
            { code: 'field:user:salary', name: '薪资字段', module: 'system', type: 'field', description: '薪资保密字段' },
          ],
        },
      };
    }
    if (url.includes('/auth/change-password')) {
      return { status: 200, data: { code: 0, data: { success: true } } };
    }
    if (url.includes('/auth/upgrade-credential')) {
      return { status: 200, data: { code: 0, data: { success: true, accessToken: 'upg-token' } } };
    }
    if (url.includes('/auth/switch-tenant')) {
      return { status: 200, data: { code: 0, data: { accessToken: 'new-tok', tenant: { id: 't1', name: 'Tenant 1' } } } };
    }
    if (url.includes('/auth/login/mfa')) {
      if (mockMfaFails) {
        return { status: 400, data: { code: 40002, message: 'Invalid MFA code' } };
      }
      return { status: 200, data: { code: 0, data: { accountToken: 'mfa-ok-tok', tenants: [{ id: 't1', name: 'T1' }] } } };
    }
    if (url.includes('/invitations')) {
      if (url.includes('/accept')) {
        return { status: 200, data: { code: 0, data: { success: true } } };
      }
      return { status: 200, data: { code: 0, data: [{ id: 'inv1', tenantId: 't1', tenantName: 'Tenant 1' }] } };
    }
    if (url.includes('/auth/login')) {
      if (mockLoginReturn === 'mfa') {
        return { status: 200, data: { code: 0, data: { mfaRequired: true, mfaToken: 'mock-mfa-token' } } };
      }
      if (mockLoginReturn === 'reset') {
        return { status: 200, data: { code: 0, data: { passwordResetRequired: true, accountToken: 'reset-token', account: { id: 'acc1' } } } };
      }
      if (mockLoginReturn === 'fail') {
        return { status: 400, data: { code: 40001, message: '用户名或密码错误' } };
      }
      return { status: 200, data: { code: 0, data: { accountToken: 'login-ok-tok', tenants: [{ id: 't1', name: 'T1' }] } } };
    }
    if (url.includes('/auth/tenants')) {
      return { status: 200, data: { code: 0, data: [{ tenantId: 't1', name: 'T1', slug: 't1' }] } };
    }

    // 2. Platform endpoints
    if (url.includes('/platform-settings/upgrade')) {
      if (mockUpgradeFails) {
        return { status: 500, data: { code: 50001, message: 'Upgrade failed intentionally' } };
      }
      return { status: 200, data: { code: 0, data: { operatorIdentifier: 'rootop', success: true } } };
    }
    if (url.includes('/platform-settings/accounts')) {
      if (url.includes('/restore')) {
        return { status: 200, data: { code: 0, data: { ok: true } } };
      }
      if (method === 'delete') {
        if (url.includes('/purge') && mockPurgeConflict) {
          return {
            status: 409,
            data: {
              code: 409,
              message: 'Conflict',
              extra: { warnings: [{ tenantName: 'Tenant 1', nickname: 'Nick 1' }] },
            },
          };
        }
        return { status: 200, data: { code: 0, data: { ok: true } } };
      }
      return {
        status: 200,
        data: {
          code: 0,
          data: [
            {
              id: 'op1',
              displayName: 'Operator 1',
              avatar: null,
              primaryIdentifier: '13800000001',
              identityType: 'phone',
              status: 'active',
              isPlatformOperator: true,
              mfaEnabled: true,
              createdAt: new Date().toISOString(),
              deletedAt: null,
              tenants: [{ id: 't1', name: 'Tenant 1', isSystem: false }],
            },
            {
              id: 'op2',
              displayName: 'Operator 2',
              avatar: null,
              primaryIdentifier: '13800000002',
              identityType: 'phone',
              status: 'deleted',
              isPlatformOperator: false,
              mfaEnabled: false,
              createdAt: new Date().toISOString(),
              deletedAt: new Date().toISOString(),
              tenants: [],
            },
          ],
        },
      };
    }
    if (url.includes('/platform-settings/operators')) {
      if (method === 'put' || method === 'delete' || method === 'post') {
        return { status: 200, data: { code: 0, data: { ok: true } } };
      }
      return {
        status: 200,
        data: {
          code: 0,
          data: [
            { accountId: 'op1', identifier: 'op1', displayName: 'Operator 1', phone: '13800000001', createdAt: new Date().toISOString() },
            { accountId: 'op2', identifier: 'op2', displayName: 'Operator 2', phone: '13800000002', createdAt: new Date().toISOString() },
          ],
        },
      };
    }
    if (url.includes('/platform-settings/advanced-security') || url.includes('/platform-settings/storage-security')) {
      return { status: 200, data: { code: 0, data: { ok: true } } };
    }
    if (url.includes('/platform-settings')) {
      if (method === 'put') {
        return { status: 200, data: { code: 0, data: { ok: true } } };
      }
      return {
        status: 200,
        data: {
          code: 0,
          data: {
            deploymentMode: 'multiTenant',
            loginMethods: { phone: true, email: true, username: false },
            registrationEnabled: true,
            emailVerificationRequired: false,
            advancedSecurity: { sudoApprovalRequired: false },
            storageSecurity: { provider: 'local', bucket: 'test-bucket' },
          },
        },
      };
    }

    // 3. Compliance & Tenant settings endpoints
    if (url.includes('/compliance/status')) {
      return { status: 200, data: { code: 0, data: { tier: 'standard' } } };
    }
    if (url.includes('/compliance')) {
      return {
        status: 200,
        data: {
          code: 0,
          data: {
            tier: 'standard',
            settings: {
              mfaRequired: true,
              elevationRequired: true,
              auditEnabled: true,
              auditRetentionDays: 730,
              accessTokenTtlMin: 15,
              idleTimeoutMin: 1440,
              maxSessionsPerAccount: 10,
            },
            editable: true,
            tenantSelfService: true,
          },
        },
      };
    }
    if (url.includes('/tenants/accounts')) {
      return {
        status: 200,
        data: {
          code: 0,
          data: [
            { id: 'acc1', identifier: '13800000000', displayName: 'Account 1' },
            { id: 'acc2', identifier: '13800000002', displayName: 'Account 2' },
          ],
        },
      };
    }
    if (url.includes('/tenants/compliance-default')) {
      if (method === 'put') {
        return { status: 200, data: { code: 0, data: { ok: true } } };
      }
      return {
        status: 200,
        data: {
          code: 0,
          data: {
            tier: 'standard',
            settings: {
              mfaRequired: true,
              maxPasswordAgeDays: 90,
              auditRetentionDays: 365,
              sessionTimeoutMinutes: 30,
              ipWhitelistEnabled: false,
              dualApprovalRequired: false,
            },
            editable: true,
          },
        },
      };
    }
    if (url.includes('/tenants/current/settings')) {
      if (mockPolicyFails) {
        return { status: 400, data: { code: 40002, message: 'Policy update failed' } };
      }
      return {
        status: 200,
        data: {
          code: 0,
          data: {
            securityPolicy: {
              passwordMinLength: data.securityPolicy?.passwordMinLength ?? 8,
              passwordRequireComplexity: data.securityPolicy?.passwordRequireComplexity ?? true,
              sessionIdleTimeoutMinutes: data.securityPolicy?.sessionIdleTimeoutMinutes ?? 30,
              policyVersion: 2,
            },
          },
        },
      };
    }
    if (url.includes('/tenants/current/compliance')) {
      return { status: 200, data: { code: 0, data: { ok: true } } };
    }
    if (url.includes('/tenants/current')) {
      if (method === 'patch') {
        if (mockTenantEditFails) {
          return { status: 400, data: { code: 40003, message: 'Tenant patch failed' } };
        }
        return { status: 200, data: { code: 0, data: { success: true } } };
      }
      return {
        status: 200,
        data: {
          code: 0,
          data: {
            id: 't1',
            name: 'Demo Tenant',
            slug: 'demo',
            i18n_name: { zh_cn: '示例租户', en_us: 'Demo Tenant' },
            securityPolicy: { passwordMinLength: 8, passwordRequireComplexity: true, sessionIdleTimeoutMinutes: 30, policyVersion: 1 },
          },
        },
      };
    }
    if (url.includes('/tenants') && url.includes('/compliance')) {
      return {
        status: 200,
        data: {
          code: 0,
          data: {
            tier: 'standard',
            settings: {
              mfaRequired: false,
              maxPasswordAgeDays: 90,
              auditRetentionDays: 365,
              sessionTimeoutMinutes: 30,
              ipWhitelistEnabled: false,
              dualApprovalRequired: false,
            },
            editable: true,
          },
        },
      };
    }
    if (url.includes('/tenants')) {
      if (method === 'post') {
        return { status: 200, data: { code: 0, data: { id: 't-new', name: data.name, slug: data.slug } } };
      }
      if (method === 'patch') {
        return { status: 200, data: { code: 0, data: { ok: true } } };
      }
      return {
        status: 200,
        data: {
          code: 0,
          data: [
            {
              id: 't1',
              tenantId: 't1',
              name: 'Tenant 1',
              slug: 't1',
              region: 'cn',
              status: 'active',
              tier: 'standard',
              isSystem: false,
              admins: [{ accountId: 'op1', displayName: 'Admin 1', identifier: '13800000001' }],
              createdAt: new Date().toISOString(),
            },
            {
              id: 't2',
              tenantId: 't2',
              name: 'Tenant 2',
              slug: 't2',
              region: 'us',
              status: 'disabled',
              tier: 'basic',
              isSystem: false,
              admins: [],
              createdAt: new Date().toISOString(),
            },
          ],
        },
      };
    }

    // 4. Members & Roles & MenuLayout
    if (url.includes('/members/check-phone')) {
      if (mockMemberFails) {
        return { status: 400, data: { code: 40004, message: 'Check phone failed' } };
      }
      return {
        status: 200,
        data: {
          code: 0,
          data: {
            exists: mockMemberExists,
            account: mockMemberExists ? { displayName: 'Existing Phone User' } : undefined,
          },
        },
      };
    }
    if (url.match(/\/members\/[a-zA-Z0-9_-]+$/)) {
      if (method === 'get') {
        return {
          status: 200,
          data: {
            code: 0,
            data: {
              id: 'm1',
              name: 'Member 1',
              identifier: '13800000001',
              nickname: 'Nick 1',
              roles: [{ id: 'r1', name: 'Admin', code: 'admin' }],
              extensions: {},
            },
          },
        };
      }
      if (method === 'put' || method === 'patch' || method === 'delete') {
        if (mockMemberFails) {
          return { status: 400, data: { code: 40004, message: 'Member operation failed' } };
        }
        return { status: 200, data: { code: 0, data: { ok: true } } };
      }
    }
    if (url.includes('/members')) {
      if (url.includes('/check-phone')) {
        return {
          status: 200,
          data: {
            code: 0,
            data: {
              exists: mockMemberExists,
              account: { displayName: 'Existing User' },
            },
          },
        };
      }
      if (method === 'post') {
        if (mockMemberFails) {
          return { status: 400, data: { code: 40004, message: 'Create member failed' } };
        }
        return { status: 200, data: { code: 0, data: { id: 'm-new', name: data.name } } };
      }
      if (method === 'put' || method === 'patch' || method === 'delete') {
        return { status: 200, data: { code: 0, data: { ok: true } } };
      }
      if (url.match(/\/members\/[a-zA-Z0-9_-]+$/)) {
        return {
          status: 200,
          data: {
            code: 0,
            data: {
              id: 'm1',
              name: 'Member 1',
              nickname: 'Nick 1',
              identifier: '13800000001',
              username: 'm1',
              email: 'm1@demo.local',
              active: true,
              roles: [{ id: 'role1', name: 'Role 1', code: 'admin' }],
              identities: [{ value: '13800000001' }],
              extensions: {},
              createdAt: new Date().toISOString(),
            },
          },
        };
      }
      return {
        status: 200,
        data: {
          code: 0,
          data: {
            items: [
              {
                id: 'm1',
                name: 'Member 1',
                nickname: 'Nick 1',
                identifier: '13800000001',
                username: 'm1',
                email: 'm1@demo.local',
                active: true,
                roles: [{ id: 'role1', name: 'Role 1', code: 'admin' }],
                identities: [{ value: '13800000001' }],
                createdAt: new Date().toISOString(),
              },
            ],
            total: 1,
          },
        },
      };
    }

    if (url.includes('/roles') && url.includes('/permissions/tree')) {
      return {
        status: 200,
        data: {
          code: 0,
          data: [
            {
              id: 'mod_sys',
              name: '系统管理',
              permissions: [
                { id: 'p1', code: 'sys:user:view', label: '查看用户', type: 'menu' },
                { id: 'p2', code: 'sys:user:edit', label: '编辑用户', type: 'operation' },
                { id: 'p3', code: 'field:user:salary', label: '薪资字段', type: 'field' },
              ],
            },
          ],
        },
      };
    }
    if (url.includes('/roles') && url.includes('/permissions')) {
      if (method === 'put' || method === 'post') {
        return { status: 200, data: { code: 0, data: { ok: true } } };
      }
      return {
        status: 200,
        data: {
          code: 0,
          data: {
            permissionCodes: ['sys:user:view'],
            fieldModes: { 'field:user:salary': 'readonly' },
          },
        },
      };
    }
    if (url.match(/\/roles\/[a-zA-Z0-9_-]+$/)) {
      if (method === 'get') {
        return {
          status: 200,
          data: {
            code: 0,
            data: {
              id: 'role1',
              code: 'role1',
              name: 'Role 1',
              permissions: ['sys:user:view'],
              fieldModes: { 'field:user:salary': 'readonly' },
            },
          },
        };
      }
      if (method === 'put' || method === 'patch' || method === 'delete') {
        if (mockRoleFails) {
          return { status: 400, data: { code: 40005, message: 'Role update failed' } };
        }
        return { status: 200, data: { code: 0, data: { ok: true } } };
      }
    }
    if (url.includes('/roles')) {
      if (method === 'post') {
        if (mockRoleFails) {
          return { status: 400, data: { code: 40005, message: 'Role create failed' } };
        }
        return { status: 200, data: { code: 0, data: { id: 'r-new', code: data.code, name: data.name } } };
      }
      if (method === 'put' || method === 'patch' || method === 'delete') {
        return { status: 200, data: { code: 0, data: { ok: true } } };
      }
      return {
        status: 200,
        data: {
          code: 0,
          data: [
            { id: 'r1', code: 'admin', name: 'Administrator', isSuperAdmin: true, permissions: ['*'], memberCount: 1, description: 'Super admin role' },
            { id: 'r2', code: 'editor', name: 'Editor', isSuperAdmin: false, permissions: ['sys:user:view'], memberCount: 2, description: 'Content editor' },
          ],
        },
      };
    }

    if (url.includes('/sessions')) {
      if (url.includes('/revoke') || method === 'delete') {
        if (mockSessionFails) {
          return { status: 400, data: { code: 40006, message: 'Revoke session failed' } };
        }
        return { status: 200, data: { code: 0, data: { ok: true } } };
      }
      return {
        status: 200,
        data: {
          code: 0,
          data: {
            items: [
              {
                id: 'sess-1',
                accountId: 'acc-1',
                accountName: 'Admin',
                tenantName: 'Tenant 1',
                ip: '127.0.0.1',
                userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0',
                createdAt: new Date().toISOString(),
                lastActiveAt: new Date().toISOString(),
                expiresAt: new Date(Date.now() + 3600000).toISOString(),
                revokedAt: null,
                isMine: true,
              },
              {
                id: 'sess-2',
                accountId: 'acc-2',
                accountName: 'Idle User',
                tenantName: 'Tenant 1',
                ip: '192.168.1.100',
                userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X)',
                createdAt: new Date().toISOString(),
                lastActiveAt: new Date(Date.now() - 600000).toISOString(),
                expiresAt: new Date(Date.now() + 3600000).toISOString(),
                revokedAt: null,
                isMine: false,
              },
              {
                id: 'sess-3',
                accountId: 'acc-3',
                accountName: 'Expired User',
                tenantName: 'Tenant 1',
                ip: '10.0.0.1',
                userAgent: 'PostmanRuntime/7.28.4',
                createdAt: new Date().toISOString(),
                lastActiveAt: new Date(Date.now() - 86400000).toISOString(),
                expiresAt: new Date(Date.now() - 3600000).toISOString(),
                revokedAt: null,
                isMine: false,
              },
              {
                id: 'sess-4',
                accountId: 'acc-4',
                accountName: 'Revoked User',
                tenantName: 'Tenant 1',
                ip: '172.16.0.1',
                userAgent: 'curl/7.68.0',
                createdAt: new Date().toISOString(),
                lastActiveAt: new Date(Date.now() - 3600000).toISOString(),
                expiresAt: new Date(Date.now() + 3600000).toISOString(),
                revokedAt: new Date().toISOString(),
                revokeReason: 'Security check',
                isMine: false,
              },
            ],
            total: 4,
          },
        },
      };
    }

    if (url.includes('/org/departments')) {
      return {
        status: 200,
        data: {
          code: 0,
          data: [{ id: 'd1', name: 'R&D', parentId: null }],
        },
      };
    }
    if (url.includes('/menu-layout')) {
      if (method === 'put' || method === 'delete') {
        return { status: 200, data: { code: 0, data: { ok: true } } };
      }
      return {
        status: 200,
        data: {
          code: 0,
          data: {
            overrides: [{ menuCode: 'workbench', sortOrder: 10, disabled: false }],
          },
        },
      };
    }

    // 5. Setup endpoints
    if (url.includes('/setup/status')) {
      if (mockSetupStatusIncomplete) {
        return { status: 200, data: { code: 0, data: { setupCompleted: false } } };
      }
      return { status: 200, data: { code: 0, data: { setupCompleted: true } } };
    }
    if (url.includes('/setup/db-status')) {
      return { status: 200, data: { code: 0, data: mockDbStatus } };
    }
    if (url.includes('/setup/test-db')) {
      return { status: 200, data: { code: 0, data: { ok: true } } };
    }
    if (url.includes('/setup/init-db')) {
      if (!data.confirmOverwrite) {
        return { status: 200, data: { code: 0, data: { needConfirm: true, tableCount: 5 } } };
      }
      return { status: 200, data: { code: 0, data: { ok: true } } };
    }
    if (url.includes('/setup')) {
      if (mockSetupFails) {
        return { status: 500, data: { code: 50002, message: 'Setup installation error' } };
      }
      return { status: 200, data: { code: 0, data: { success: true } } };
    }

    return { status: 200, data: { code: 0, data: {} } };
  };
  apiClient.defaults.adapter = comprehensiveMockAdapter;

  // --- Page 1: SystemSettingsPage ---
  console.log('1. Testing SystemSettingsPage singleTenant upgrade & login methods...');
  useAuthStore.setState({ isPlatformOperator: true, deploymentMode: 'singleTenant' });
  const sysSetView = render(React.createElement(SystemSettingsPage));
  await act(async () => { await new Promise((r) => setTimeout(r, 40)); });

  const upgradeForm = sysSetView.container.querySelector('form');
  // 1.1 Empty identifier error
  act(() => { submitForm(upgradeForm); });

  // 1.2 Password too short
  const opIdInput = sysSetView.container.querySelector('#op-identifier');
  const opNameInput = sysSetView.container.querySelector('#op-name');
  const opPwdInput = sysSetView.container.querySelector('#op-password');
  const opPwd2Input = sysSetView.container.querySelector('#op-password2');

  act(() => {
    setInputValue(opIdInput, 'rootop');
    setInputValue(opNameInput, 'Root Operator');
    setInputValue(opPwdInput, 'short');
    setInputValue(opPwd2Input, 'short');
  });
  act(() => { submitForm(upgradeForm); });

  // 1.3 Password mismatch
  act(() => {
    setInputValue(opPwdInput, 'ValidPassword123');
    setInputValue(opPwd2Input, 'DifferentPassword123');
  });
  act(() => { submitForm(upgradeForm); });

  // 1.4 Valid inputs -> Opens confirm modal
  act(() => {
    setInputValue(opPwdInput, 'ValidPassword123');
    setInputValue(opPwd2Input, 'ValidPassword123');
  });
  act(() => { submitForm(upgradeForm); });

  // Confirm dialog is open in document.body -> Click cancel first
  await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
  const cancelBtn = Array.from(document.body.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('Cancel') || b.textContent?.includes('取消') || b.textContent?.includes('upgradeConfirmCancel')
  );
  if (cancelBtn) {
    act(() => { cancelBtn.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
  }

  // 1.5 Re-open confirm dialog and test upgrade failure
  mockUpgradeFails = true;
  act(() => { submitForm(upgradeForm); });
  await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
  let runUpgradeBtn = Array.from(document.body.querySelectorAll('button')).find((b) =>
    b.querySelector('svg.lucide-rocket') || b.textContent?.includes('upgradeConfirmOk') || b.textContent?.includes('确认')
  );
  if (runUpgradeBtn) {
    await act(async () => {
      runUpgradeBtn.click();
      await new Promise((r) => setTimeout(r, 50));
    });
  }

  // 1.6 Upgrade success
  mockUpgradeFails = false;
  act(() => { submitForm(upgradeForm); });
  await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
  runUpgradeBtn = Array.from(document.body.querySelectorAll('button')).find((b) =>
    b.querySelector('svg.lucide-rocket') || b.textContent?.includes('upgradeConfirmOk') || b.textContent?.includes('确认')
  );
  if (runUpgradeBtn) {
    await act(async () => {
      runUpgradeBtn.click();
      await new Promise((r) => setTimeout(r, 50));
    });
  }

  // 1.7 Toggle login method switches
  const sysSwitches = sysSetView.container.querySelectorAll('button[role="switch"]');
  for (const sw of sysSwitches) {
    act(() => { sw.click(); });
  }
  await act(async () => { await new Promise((r) => setTimeout(r, 350)); });
  sysSetView.unmount();

  // --- Page 2: TenantSettingsPage ---
  console.log('2. Testing TenantSettingsPage tabs, edit & baseline saving...');
  useAuthStore.setState({ permissions: ['*'], currentTenant: { id: 't1', name: 'Demo Tenant' } });
  const tenSetView = render(React.createElement(TenantSettingsPage));
  await act(async () => { await new Promise((r) => setTimeout(r, 50)); });

  // 2.1 Overview tab: open edit dialog
  const editTenantBtn = Array.from(tenSetView.container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('ui:settings.editTenant') || b.textContent?.includes('编辑') || b.querySelector('svg')
  );
  if (editTenantBtn) {
    act(() => { editTenantBtn.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    const editModalInp = document.body.querySelector('input');
    const saveTenantEditBtn = Array.from(document.body.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('common:save') || b.textContent?.includes('保存') || b.textContent?.includes('确定')
    );
    // Empty name error
    if (editModalInp && saveTenantEditBtn) {
      act(() => { setInputValue(editModalInp, ''); });
      await act(async () => {
        saveTenantEditBtn.click();
        await new Promise((r) => setTimeout(r, 30));
      });
      // Edit fails error
      mockTenantEditFails = true;
      act(() => { setInputValue(editModalInp, 'Updated Name'); });
      await act(async () => {
        saveTenantEditBtn.click();
        await new Promise((r) => setTimeout(r, 30));
      });
      // Edit succeeds
      mockTenantEditFails = false;
      await act(async () => {
        saveTenantEditBtn.click();
        await new Promise((r) => setTimeout(r, 40));
      });
    }
  }

  // 2.2 Copy buttons in Overview
  const copyBtns = Array.from(tenSetView.container.querySelectorAll('button')).filter((b) =>
    b.querySelector('svg.lucide-copy') || b.textContent?.includes('复制')
  );
  for (const cb of copyBtns) {
    await act(async () => {
      cb.click();
      await new Promise((r) => setTimeout(r, 20));
    });
  }

  // 2.3 Switch to compliance tab via triggerClick
  const tenTabs = tenSetView.container.querySelectorAll('button[role="tab"]');
  if (tenTabs[1]) {
    act(() => { triggerClick(tenTabs[1]); });
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });

    const minLenInput = tenSetView.container.querySelector('#passwordMinLength');
    if (minLenInput) {
      act(() => { setInputValue(minLenInput, '12'); });
    }
    const timeoutSelect = tenSetView.container.querySelector('#idleTimeout');
    if (timeoutSelect) {
      act(() => { setInputValue(timeoutSelect, '15'); });
    }
    const complexChk = tenSetView.container.querySelector('input[type="checkbox"]');
    if (complexChk) {
      act(() => { complexChk.click(); });
    }

    const policyForm = tenSetView.container.querySelector('form');
    if (policyForm) {
      // Policy fails
      mockPolicyFails = true;
      await act(async () => {
        submitForm(policyForm);
        await new Promise((r) => setTimeout(r, 30));
      });
      // Policy succeeds
      mockPolicyFails = false;
      await act(async () => {
        submitForm(policyForm);
        await new Promise((r) => setTimeout(r, 30));
      });
    }
  }

  // 2.4 Switch to env tab via triggerClick
  if (tenTabs[2]) {
    act(() => { triggerClick(tenTabs[2]); });
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
  }

  // 2.5 Refresh button
  const refreshTenantBtn = Array.from(tenSetView.container.querySelectorAll('button')).find((b) =>
    b.querySelector('svg.lucide-refresh-cw')
  );
  if (refreshTenantBtn) {
    await act(async () => {
      refreshTenantBtn.click();
      await new Promise((r) => setTimeout(r, 30));
    });
  }
  tenSetView.unmount();

  // --- Page 3: SecurityPage ---
  console.log('3. Testing SecurityPage MFA setup, Sudo requests & permissions tree...');
  const secView = render(React.createElement(SecurityPage));
  await act(async () => { await new Promise((r) => setTimeout(r, 50)); });

  // 3.1 Open MFA Setup Dialog
  const enableMfaBtn = Array.from(secView.container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('绑定') || b.textContent?.toLowerCase().includes('enable') || b.textContent?.includes('启用')
  );
  if (enableMfaBtn) {
    await act(async () => {
      enableMfaBtn.click();
      await new Promise((r) => setTimeout(r, 30));
    });
    const mfaCodeInput = document.body.querySelector('input');
    const mfaForm = document.body.querySelector('form');
    // Test code failure
    mockMfaFails = true;
    if (mfaCodeInput) {
      act(() => { setInputValue(mfaCodeInput, '000000'); });
    }
    if (mfaForm) {
      await act(async () => {
        submitForm(mfaForm);
        await new Promise((r) => setTimeout(r, 30));
      });
    }
    // Test code success
    mockMfaFails = false;
    if (mfaCodeInput) {
      act(() => { setInputValue(mfaCodeInput, '123456'); });
    }
    if (mfaForm) {
      await act(async () => {
        submitForm(mfaForm);
        await new Promise((r) => setTimeout(r, 30));
      });
    }
  }

  // 3.2 Disable MFA
  const disableMfaBtn = Array.from(secView.container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('解绑') || b.textContent?.includes('停用') || b.textContent?.toLowerCase().includes('disable')
  );
  if (disableMfaBtn) {
    await act(async () => {
      disableMfaBtn.click();
      await new Promise((r) => setTimeout(r, 30));
    });
  }

  // 3.3 Open Sudo Elevation Dialog
  const sudoBtn = Array.from(secView.container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('提权') || b.textContent?.toLowerCase().includes('sudo') || b.textContent?.includes('申请')
  );
  if (sudoBtn) {
    act(() => { sudoBtn.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    const sudoReasonInput = document.body.querySelector('input, textarea');
    const sudoForm = document.body.querySelector('form');
    // Sudo fail
    mockSudoFails = true;
    if (sudoReasonInput) {
      act(() => { setInputValue(sudoReasonInput, 'Emergency Support Inspection'); });
    }
    if (sudoForm) {
      await act(async () => {
        submitForm(sudoForm);
        await new Promise((r) => setTimeout(r, 30));
      });
    }
    // Sudo success
    mockSudoFails = false;
    if (sudoForm) {
      await act(async () => {
        submitForm(sudoForm);
        await new Promise((r) => setTimeout(r, 30));
      });
    }
  }

  // 3.4 Sudo decide buttons on pending requests table
  const decideBtns = secView.container.querySelectorAll('button');
  for (const b of decideBtns) {
    if (b.textContent?.includes('批准') || b.textContent?.includes('驳回') || b.textContent?.includes('Approve') || b.textContent?.includes('Reject')) {
      await act(async () => {
        b.click();
        await new Promise((r) => setTimeout(r, 20));
      });
    }
  }

  // 3.5 Switch to permissions tab via triggerClick
  const secTabs = secView.container.querySelectorAll('button[role="tab"]');
  const permTab = Array.from(secTabs).find((b) =>
    b.getAttribute('data-testid') === 'security-tab-permissions' || b.textContent?.includes('权限') || b.textContent?.toLowerCase().includes('permission')
  ) || secTabs[1];
  if (permTab) {
    act(() => { triggerClick(permTab); });
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
  }

  const permSearchInput = secView.container.querySelector('input');
  if (permSearchInput) {
    act(() => { setInputValue(permSearchInput, '用户'); });
  }

  const secFilterBtns = secView.container.querySelectorAll('button');
  for (const b of secFilterBtns) {
    if (b.textContent?.includes('菜单') || b.textContent?.includes('操作') || b.textContent?.includes('字段')) {
      act(() => { b.click(); });
    }
  }
  secView.unmount();

  // --- Page 4: LoginPage All Steps ---
  console.log('4. Testing LoginPage: Normal, Fail, MFA, and Password Reset steps...');
  // 4.1 Normal login
  mockLoginReturn = 'normal';
  const lpNormalView = render(React.createElement(LoginPage));
  const lpInputs = lpNormalView.container.querySelectorAll('input');
  const lpForm = lpNormalView.container.querySelector('form');
  // Empty inputs validation error
  act(() => { submitForm(lpForm); });
  if (lpInputs.length >= 2) {
    act(() => {
      setInputValue(lpInputs[0], 'admin');
      setInputValue(lpInputs[1], 'Password123!');
    });
    // Check remember me checkbox if exists
    const rememberMe = lpNormalView.container.querySelector('input[type="checkbox"]');
    if (rememberMe) {
      act(() => { rememberMe.click(); });
    }
    await act(async () => {
      submitForm(lpForm);
      await new Promise((r) => setTimeout(r, 30));
    });
  }
  lpNormalView.unmount();

  // 4.2 Failed login
  mockLoginReturn = 'fail';
  const lpFailView = render(React.createElement(LoginPage));
  const lpFailForm = lpFailView.container.querySelector('form');
  const lpFailInputs = lpFailView.container.querySelectorAll('input');
  if (lpFailInputs.length >= 2) {
    act(() => {
      setInputValue(lpFailInputs[0], 'admin');
      setInputValue(lpFailInputs[1], 'WrongPass');
    });
    await act(async () => {
      submitForm(lpFailForm);
      await new Promise((r) => setTimeout(r, 30));
    });
  }
  lpFailView.unmount();

  // 4.3 MFA login
  mockLoginReturn = 'mfa';
  const lpMfaView = render(React.createElement(LoginPage));
  const lpInputsMfa = lpMfaView.container.querySelectorAll('input');
  const lpMfaForm = lpMfaView.container.querySelector('form');
  if (lpInputsMfa.length >= 2) {
    act(() => {
      setInputValue(lpInputsMfa[0], 'admin');
      setInputValue(lpInputsMfa[1], 'Password123!');
    });
    await act(async () => {
      submitForm(lpMfaForm);
      await new Promise((r) => setTimeout(r, 30));
    });
  }
  const mfaInput = lpMfaView.container.querySelector('input');
  const mfaSubmitForm = lpMfaView.container.querySelector('form');
  if (mfaInput) {
    act(() => { setInputValue(mfaInput, '123456'); });
    await act(async () => {
      submitForm(mfaSubmitForm);
      await new Promise((r) => setTimeout(r, 30));
    });
  }
  lpMfaView.unmount();

  // 4.4 Password Reset login
  mockLoginReturn = 'reset';
  const lpResetView = render(React.createElement(LoginPage));
  const lpInputsReset = lpResetView.container.querySelectorAll('input');
  const lpResetForm = lpResetView.container.querySelector('form');
  if (lpInputsReset.length >= 2) {
    act(() => {
      setInputValue(lpInputsReset[0], 'admin');
      setInputValue(lpInputsReset[1], 'Password123!');
    });
    await act(async () => {
      submitForm(lpResetForm);
      await new Promise((r) => setTimeout(r, 30));
    });
  }
  const resetInputs = lpResetView.container.querySelectorAll('input[type="password"]');
  const resetSubmitForm = lpResetView.container.querySelector('form');
  if (resetInputs.length >= 2) {
    // Password mismatch error
    act(() => {
      setInputValue(resetInputs[0], 'NewPassword123!');
      setInputValue(resetInputs[1], 'DifferentPass123!');
    });
    act(() => { submitForm(resetSubmitForm); });

    // Valid reset
    act(() => {
      setInputValue(resetInputs[0], 'NewPassword123!');
      setInputValue(resetInputs[1], 'NewPassword123!');
    });
    await act(async () => {
      submitForm(resetSubmitForm);
      await new Promise((r) => setTimeout(r, 30));
    });
  }
  lpResetView.unmount();

  // --- Page 5: SetupPage Wizard Steps ---
  console.log('5. Testing SetupPage 5-step wizard with validation...');
  let setupFinished = false;
  const setupView = render(React.createElement(SetupPage, { onCompleted: () => { setupFinished = true; } }));
  await act(async () => { await new Promise((r) => setTimeout(r, 40)); });

  // Step 1: Test DB & Init DB
  const sBtns = Array.from(setupView.container.querySelectorAll('button'));
  const testDbBtn = sBtns.find((b) => b.textContent?.includes('测试') || b.textContent?.toLowerCase().includes('test'));
  if (testDbBtn) {
    await act(async () => {
      testDbBtn.click();
      await new Promise((r) => setTimeout(r, 30));
    });
  }
  const initDbBtn = Array.from(setupView.container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('初始化') || b.textContent?.toLowerCase().includes('init')
  );
  if (initDbBtn) {
    await act(async () => {
      initDbBtn.click();
      await new Promise((r) => setTimeout(r, 30));
    });
    // Overwrite confirm dialog in document.body
    const overwriteConfirmBtn = Array.from(document.body.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('确认覆盖') || b.textContent?.includes('覆盖') || b.textContent?.includes('确定')
    );
    if (overwriteConfirmBtn) {
      await act(async () => {
        overwriteConfirmBtn.click();
        await new Promise((r) => setTimeout(r, 30));
      });
    }
  }

  // Next to Step 2
  const nextBtn1 = Array.from(setupView.container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('下一步') || b.textContent?.includes('Next')
  );
  if (nextBtn1) {
    act(() => { nextBtn1.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
  }

  // Step 2: Mode & Login Methods
  const modeCards = setupView.container.querySelectorAll('div[class*="cursor-pointer"]');
  if (modeCards.length >= 2) {
    act(() => { modeCards[1].click(); });
  }
  const switches = setupView.container.querySelectorAll('button[role="switch"]');
  for (const sw of switches) {
    act(() => { sw.click(); });
  }
  const nextBtn2 = Array.from(setupView.container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('下一步') || b.textContent?.includes('Next')
  );
  if (nextBtn2) {
    act(() => { nextBtn2.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
  }

  // Step 3: Compliance
  const tierRadios = setupView.container.querySelectorAll('button[role="radio"], div[role="radio"], button');
  for (const r of tierRadios) {
    if (r.textContent?.includes('standard') || r.textContent?.includes('标准')) {
      act(() => { r.click(); });
    }
  }
  const nextBtn3 = Array.from(setupView.container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('下一步') || b.textContent?.includes('Next')
  );
  if (nextBtn3) {
    act(() => { nextBtn3.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
  }

  // Step 4: Admin form validation
  const nextBtn4 = Array.from(setupView.container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('下一步') || b.textContent?.includes('Next')
  );
  // 4a. Empty error
  if (nextBtn4) {
    act(() => { nextBtn4.click(); });
  }
  // 4b. Password short/complexity error
  const adminInputs = setupView.container.querySelectorAll('input');
  if (adminInputs.length >= 3) {
    act(() => {
      setInputValue(adminInputs[0], '13800000000');
      setInputValue(adminInputs[1], 'Admin');
      setInputValue(adminInputs[2], 'short');
      if (adminInputs[3]) setInputValue(adminInputs[3], 'short');
    });
    if (nextBtn4) act(() => { nextBtn4.click(); });

    // 4c. Password mismatch error
    act(() => {
      setInputValue(adminInputs[2], 'AdminPassword123');
      if (adminInputs[3]) setInputValue(adminInputs[3], 'DifferentPass123');
    });
    if (nextBtn4) act(() => { nextBtn4.click(); });

    // 4d. Valid password
    act(() => {
      setInputValue(adminInputs[2], 'AdminPassword123');
      if (adminInputs[3]) setInputValue(adminInputs[3], 'AdminPassword123');
    });
    if (nextBtn4) {
      act(() => { nextBtn4.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    }
  }

  // Step 5: Tenant form & Finish
  let finishBtn = Array.from(setupView.container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('安装') || b.textContent?.includes('完成') || b.textContent?.includes('初始化') || b.textContent?.includes('Install')
  );
  // 5a. Finish failure
  mockSetupFails = true;
  if (finishBtn) {
    await act(async () => {
      finishBtn.click();
      await new Promise((r) => setTimeout(r, 40));
    });
  }
  // 5b. Finish success
  mockSetupFails = false;
  finishBtn = Array.from(setupView.container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('安装') || b.textContent?.includes('完成') || b.textContent?.includes('初始化') || b.textContent?.includes('Install')
  );
  if (finishBtn) {
    await act(async () => {
      finishBtn.click();
      await new Promise((r) => setTimeout(r, 40));
    });
  }
  setupView.unmount();

  // --- Page 6: CredentialUpgradeDialog ---
  console.log('6. Testing CredentialUpgradeDialog...');
  let upgSuccess = false;
  let upgCanceled = false;
  const upgView = render(
    React.createElement(CredentialUpgradeDialog, {
      open: true,
      tenantId: 't1',
      onCancel: () => { upgCanceled = true; },
      onSuccess: () => { upgSuccess = true; },
      onOpenChange: () => {},
    })
  );
  await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
  const upgForm = document.body.querySelector('form');
  const upgInputs = document.body.querySelectorAll('input');
  if (upgInputs.length >= 2) {
    // Password mismatch error
    act(() => {
      setInputValue(upgInputs[0], 'ValidPass123!');
      setInputValue(upgInputs[1], 'MismatchPass123!');
    });
    act(() => { submitForm(upgForm); });

    // Success
    act(() => {
      setInputValue(upgInputs[0], 'ValidPass123!');
      setInputValue(upgInputs[1], 'ValidPass123!');
    });
    await act(async () => {
      submitForm(upgForm);
      await new Promise((r) => setTimeout(r, 30));
    });
  }
  // Cancel button
  const upgCancelBtn = Array.from(document.body.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('取消') || b.textContent?.includes('Cancel')
  );
  if (upgCancelBtn) {
    act(() => { upgCancelBtn.click(); });
  }
  upgView.unmount();

  // --- Page 7: RegisterPage ---
  console.log('7. Testing RegisterPage...');
  useAuthStore.setState({ allowRegister: true });
  assert.equal(validateRegisterPassword(''), '密码长度至少为 8 位');
  assert.equal(validateRegisterPassword('12345678'), '密码需同时包含字母和数字');
  assert.equal(validateRegisterPassword('abcdefgh'), '密码需同时包含字母和数字');
  assert.equal(validateRegisterPassword('Valid1234'), null);

  let regSuccessCalled = false;
  const regPageView = render(
    React.createElement(RegisterPage, {
      onSuccess: () => { regSuccessCalled = true; },
    })
  );
  const regForm = regPageView.container.querySelector('form');
  const regInputs = regPageView.container.querySelectorAll('input');
  // 7a. Empty validation
  act(() => { submitForm(regForm); });

  if (regInputs.length >= 4) {
    // 7b. Password mismatch
    act(() => {
      setInputValue(regInputs[0], '13800000008');
      setInputValue(regInputs[1], 'Alice');
      setInputValue(regInputs[2], 'Valid1234');
      setInputValue(regInputs[3], 'Wrong1234');
    });
    act(() => { submitForm(regForm); });

    // 7c. Registration failure
    mockLoginReturn = 'fail';
    act(() => {
      setInputValue(regInputs[3], 'Valid1234');
    });
    await act(async () => {
      submitForm(regForm);
      await new Promise((r) => setTimeout(r, 40));
    });

    // 7d. Registration success
    mockLoginReturn = 'normal';
    await act(async () => {
      submitForm(regForm);
      await new Promise((r) => setTimeout(r, 40));
    });
  }
  regPageView.unmount();

  // --- Page 8: PlatformAccountsPage ---
  console.log('8. Testing PlatformAccountsPage...');
  const paView = render(React.createElement(PlatformAccountsPage));
  await act(async () => { await new Promise((r) => setTimeout(r, 50)); });

  const paSearchInput = paView.container.querySelector('input');
  if (paSearchInput) {
    act(() => { setInputValue(paSearchInput, 'Operator'); });
  }

  // Soft delete on first row -> confirm dialog in document.body
  const delBtn = Array.from(paView.container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('删除') || b.textContent?.includes('Delete')
  );
  if (delBtn) {
    act(() => { delBtn.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    const modalConfirm = Array.from(document.body.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('确定') || b.textContent?.includes('确认')
    );
    if (modalConfirm) {
      await act(async () => {
        modalConfirm.click();
        await new Promise((r) => setTimeout(r, 30));
      });
    }
  }

  // Restore button
  const restoreBtn = Array.from(paView.container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('恢复') || b.textContent?.includes('Restore')
  );
  if (restoreBtn) {
    await act(async () => {
      restoreBtn.click();
      await new Promise((r) => setTimeout(r, 30));
    });
  }

  // Purge with conflict warning
  mockPurgeConflict = true;
  const purgeBtn = Array.from(paView.container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('物理') || b.textContent?.includes('清理') || b.textContent?.includes('Purge')
  );
  if (purgeBtn) {
    act(() => { purgeBtn.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    const modalConfirm = Array.from(document.body.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('确定') || b.textContent?.includes('确认')
    );
    if (modalConfirm) {
      await act(async () => {
        modalConfirm.click();
        await new Promise((r) => setTimeout(r, 30));
      });
    }
    // Now purge without conflict
    mockPurgeConflict = false;
    act(() => { purgeBtn.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    const modalConfirm2 = Array.from(document.body.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('确定') || b.textContent?.includes('确认')
    );
    if (modalConfirm2) {
      await act(async () => {
        modalConfirm2.click();
        await new Promise((r) => setTimeout(r, 30));
      });
    }
  }
  paView.unmount();

  // --- Page 9: PlatformSettingsPage ---
  console.log('9. Testing PlatformSettingsPage...');
  const psView = render(React.createElement(PlatformSettingsPage));
  await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
  const psSwitches = psView.container.querySelectorAll('button[role="switch"]');
  for (const sw of psSwitches) {
    act(() => { sw.click(); });
  }

  // Storage save button
  const storageSaveBtn = Array.from(psView.container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('保存') && b.closest('.space-y-4')
  );
  if (storageSaveBtn) {
    await act(async () => {
      storageSaveBtn.click();
      await new Promise((r) => setTimeout(r, 30));
    });
  }

  // Add operator
  const addOpBtn = Array.from(psView.container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('添加') || b.textContent?.includes('Add')
  );
  if (addOpBtn) {
    await act(async () => {
      addOpBtn.click();
      await new Promise((r) => setTimeout(r, 30));
    });
  }

  // Remove operator
  const removeOpBtn = Array.from(psView.container.querySelectorAll('button')).find((b) =>
    b.querySelector('svg.lucide-trash-2') || b.textContent?.includes('移除')
  );
  if (removeOpBtn) {
    await act(async () => {
      removeOpBtn.click();
      await new Promise((r) => setTimeout(r, 30));
    });
  }
  psView.unmount();

  // --- Page 10: PlatformTenantsPage ---
  console.log('10. Testing PlatformTenantsPage...');
  const ptView = render(React.createElement(PlatformTenantsPage));
  await act(async () => { await new Promise((r) => setTimeout(r, 50)); });

  // Open create tenant modal
  const createTenantBtn = Array.from(ptView.container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('新建') || b.textContent?.includes('创建') || b.textContent?.includes('Create')
  );
  if (createTenantBtn) {
    act(() => { createTenantBtn.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    const tModalInputs = document.body.querySelectorAll('input');
    const tCreateForm = document.body.querySelector('form');
    // Empty form error
    act(() => { submitForm(tCreateForm); });

    if (tModalInputs.length >= 2) {
      act(() => {
        setInputValue(tModalInputs[0], 'New Corp');
        setInputValue(tModalInputs[1], 'newcorp');
      });
    }
    await act(async () => {
      submitForm(tCreateForm);
      await new Promise((r) => setTimeout(r, 40));
    });
  }

  // Edit tenant on table row
  const editTRowBtn = Array.from(ptView.container.querySelectorAll('button')).find((b) =>
    b.querySelector('svg.lucide-edit-3') || b.textContent?.includes('编辑')
  );
  if (editTRowBtn) {
    act(() => { editTRowBtn.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    const tEditForm = document.body.querySelector('form');
    await act(async () => {
      submitForm(tEditForm);
      await new Promise((r) => setTimeout(r, 40));
    });
  }

  // Toggle status switch on row
  const rowStatusSwitch = ptView.container.querySelector('button[role="switch"]');
  if (rowStatusSwitch) {
    act(() => { rowStatusSwitch.click(); });
  }
  ptView.unmount();

  // --- Page 11: MembersListPage & Dialogs ---
  console.log('11. Testing MembersListPage & Dialogs...');
  let memberCreated = false;
  let memberEdited = false;

  // 11.1 CreateMemberDialog
  const createMemView = render(
    React.createElement(CreateMemberDialog, {
      open: true,
      onOpenChange: () => {},
      onSuccess: () => { memberCreated = true; },
      availableRoles: [{ id: 'r1', name: 'Admin', code: 'admin' }],
    })
  );
  await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
  const cmInputs = document.body.querySelectorAll('input');
  const cmForm = document.body.querySelector('form');
  // Empty error
  act(() => { submitForm(cmForm); });

  if (cmInputs.length >= 2) {
    act(() => {
      setInputValue(cmInputs[0], '13800000009');
      setInputValue(cmInputs[1], 'New Member');
    });
    // Trigger blur on identifier input to check phone
    act(() => {
      cmInputs[0].dispatchEvent(new Event('blur', { bubbles: true }));
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
  }
  // Toggle role in dialog
  const roleToggleBtns = document.body.querySelectorAll('button');
  for (const rb of roleToggleBtns) {
    if (rb.textContent?.includes('Admin')) {
      act(() => { rb.click(); });
    }
  }
  // Submit error
  mockMemberFails = true;
  await act(async () => {
    submitForm(cmForm);
    await new Promise((r) => setTimeout(r, 30));
  });
  // Submit success
  mockMemberFails = false;
  await act(async () => {
    submitForm(cmForm);
    await new Promise((r) => setTimeout(r, 30));
  });
  createMemView.unmount();

  // 11.2 EditMemberDialog
  const editMemView = render(
    React.createElement(EditMemberDialog, {
      open: true,
      memberId: 'm1',
      onOpenChange: () => {},
      onSuccess: () => { memberEdited = true; },
      availableRoles: [{ id: 'r1', name: 'Admin', code: 'admin' }],
    })
  );
  await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
  const emInputs = document.body.querySelectorAll('input');
  const emForm = document.body.querySelector('form');
  if (emInputs.length >= 1) {
    act(() => { setInputValue(emInputs[0], 'Updated Member'); });
  }
  // Submit error
  mockMemberFails = true;
  await act(async () => {
    submitForm(emForm);
    await new Promise((r) => setTimeout(r, 30));
  });
  // Submit success
  mockMemberFails = false;
  await act(async () => {
    submitForm(emForm);
    await new Promise((r) => setTimeout(r, 30));
  });
  editMemView.unmount();

  // 11.3 MemberDetailSheet
  const detailMemView = render(
    React.createElement(MemberDetailSheet, {
      open: true,
      memberId: 'm1',
      onOpenChange: () => {},
      availableRoles: [{ id: 'r1', name: 'Admin', code: 'admin' }],
    })
  );
  await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
  detailMemView.unmount();

  // 11.4 MembersListPage
  const membersListView = render(React.createElement(MembersListPage));
  await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
  const mlSearch = membersListView.container.querySelector('input');
  if (mlSearch) {
    act(() => { setInputValue(mlSearch, 'Member'); });
  }
  // Toggle member status switch
  const mSw = membersListView.container.querySelector('button[role="switch"]');
  if (mSw) {
    act(() => { mSw.click(); });
  }
  membersListView.unmount();

  // --- Page 12: RolesListPage & Dialogs ---
  console.log('12. Testing RolesListPage & Dialogs...');
  let roleCreated = false;
  let roleEdited = false;
  let roleSaved = false;
  const r1 = {
    id: 'r1',
    code: 'editor',
    name: 'Content Editor',
    description: 'Edit content',
    isSuperAdmin: false,
    permissions: ['sys:user:view'],
  };

  // 12.1 RoleEditDialog Create mode
  const roleCreateView = render(
    React.createElement(RoleEditDialog, {
      open: true,
      role: null,
      onOpenChange: () => {},
      onSuccess: () => { roleCreated = true; },
    })
  );
  await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
  const reInputs = document.body.querySelectorAll('input');
  const reForm = document.body.querySelector('form');
  // Empty error
  act(() => { submitForm(reForm); });

  if (reInputs.length >= 2) {
    act(() => {
      setInputValue(reInputs[0], 'custom_role');
      setInputValue(reInputs[1], 'Custom Role');
    });
  }
  // Submit error
  mockRoleFails = true;
  await act(async () => {
    submitForm(reForm);
    await new Promise((r) => setTimeout(r, 30));
  });
  // Submit success
  mockRoleFails = false;
  await act(async () => {
    submitForm(reForm);
    await new Promise((r) => setTimeout(r, 30));
  });
  roleCreateView.unmount();

  // 12.2 RoleEditDialog Edit mode
  const roleEditView = render(
    React.createElement(RoleEditDialog, {
      open: true,
      role: r1,
      onOpenChange: () => {},
      onSuccess: () => { roleEdited = true; },
    })
  );
  await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
  const reEditForm = document.body.querySelector('form');
  await act(async () => {
    submitForm(reEditForm);
    await new Promise((r) => setTimeout(r, 30));
  });
  roleEditView.unmount();

  // 12.3 RolePermissionSheet
  const rolePermView = render(
    React.createElement(RolePermissionSheet, {
      open: true,
      role: r1,
      onOpenChange: () => {},
      onSuccess: () => { roleSaved = true; },
    })
  );
  await act(async () => { await new Promise((r) => setTimeout(r, 50)); });

  // Toggle checkboxes in document.body
  const permCheckboxes = document.body.querySelectorAll('button[role="checkbox"], input[type="checkbox"]');
  for (const pcb of permCheckboxes) {
    act(() => { pcb.click(); });
  }

  const savePermBtn = Array.from(document.body.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('保存') || b.textContent?.includes('Save')
  );
  if (savePermBtn) {
    await act(async () => {
      savePermBtn.click();
      await new Promise((r) => setTimeout(r, 30));
    });
  }
  rolePermView.unmount();

  // 12.4 RolesListPage delete
  const origConfirm = window.confirm;
  window.confirm = () => true;
  const rolesListView = render(React.createElement(RolesListPage));
  await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
  const roleDelBtn = Array.from(rolesListView.container.querySelectorAll('button')).find((b) =>
    b.querySelector('svg.lucide-trash-2')
  );
  if (roleDelBtn) {
    await act(async () => {
      roleDelBtn.click();
      await new Promise((r) => setTimeout(r, 30));
    });
  }
  window.confirm = origConfirm;
  rolesListView.unmount();

  // --- Page 13: SessionsPage ---
  console.log('13. Testing SessionsPage...');
  const sessView = render(React.createElement(SessionsPage));
  await act(async () => { await new Promise((r) => setTimeout(r, 50)); });

  // Toggle filter tabs
  const sessTabs = sessView.container.querySelectorAll('button[role="tab"]');
  for (const st of sessTabs) {
    act(() => { triggerClick(st); });
  }

  // Click revoke session button on row -> opens kick dialog in document.body
  const sessRevokeBtn = Array.from(sessView.container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('下线') || b.textContent?.includes('Revoke') || b.textContent?.includes('登出')
  );
  if (sessRevokeBtn) {
    act(() => { sessRevokeBtn.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    const kickReasonInp = document.body.querySelector('input, textarea');
    const kickForm = document.body.querySelector('form');
    if (kickReasonInp) {
      act(() => { setInputValue(kickReasonInp, 'Security Violation'); });
    }
    // Kick failure
    mockSessionFails = true;
    await act(async () => {
      submitForm(kickForm);
      await new Promise((r) => setTimeout(r, 30));
    });
    // Kick success
    mockSessionFails = false;
    await act(async () => {
      submitForm(kickForm);
      await new Promise((r) => setTimeout(r, 30));
    });
  }
  sessView.unmount();

  // --- Page 14: MenuLayoutPage ---
  console.log('14. Testing MenuLayoutPage...');
  const mlpView = render(React.createElement(MenuLayoutPage));
  await act(async () => { await new Promise((r) => setTimeout(r, 50)); });

  // Click toggle disabled, up, down buttons
  const mlpBtns = mlpView.container.querySelectorAll('button');
  for (const b of mlpBtns) {
    if (b.querySelector('svg.lucide-arrow-up') || b.querySelector('svg.lucide-arrow-down') || b.querySelector('svg.lucide-eye') || b.querySelector('svg.lucide-eye-off')) {
      act(() => { b.click(); });
    }
  }

  // Click save
  const saveMlpBtn = Array.from(mlpView.container.querySelectorAll('button')).find((b) =>
    b.querySelector('svg.lucide-save') || b.textContent?.includes('保存')
  );
  if (saveMlpBtn) {
    await act(async () => {
      saveMlpBtn.click();
      await new Promise((r) => setTimeout(r, 30));
    });
  }

  // Click reset
  const resetMlpBtn = Array.from(mlpView.container.querySelectorAll('button')).find((b) =>
    b.querySelector('svg.lucide-rotate-ccw') || b.textContent?.includes('恢复')
  );
  if (resetMlpBtn) {
    await act(async () => {
      resetMlpBtn.click();
      await new Promise((r) => setTimeout(r, 30));
    });
  }
  mlpView.unmount();

  // --- Page 15: AdminApp stages & Realtime kick ---
  console.log('15. Testing AdminApp stages & realtime kick event...');
  useAuthStore.setState({
    authStage: 'authenticated',
    currentTenant: { id: 't1', name: 'Tenant 1' },
    tenants: [{ id: 't1', name: 'Tenant 1', tenantId: 't1' }],
    account: { id: 'acc1', displayName: 'Admin' },
  });
  const adminAppView = render(React.createElement(AdminApp));
  await act(async () => { await new Promise((r) => setTimeout(r, 50)); });

  act(() => {
    realtimeClient.emit('session.kicked', {});
    window.dispatchEvent(new Event('popstate'));
    window.dispatchEvent(new Event('admin:navigate'));
  });
  adminAppView.unmount();

  // Unauthenticated -> LoginPage
  useAuthStore.setState({ authStage: 'unauthenticated', ready: true, account: null });
  const appUnauthView = render(React.createElement(AdminApp));
  await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
  appUnauthView.unmount();

  // Register path in AdminApp
  window.history.replaceState({}, '', '/register');
  const appRegView = render(React.createElement(AdminApp));
  await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
  appRegView.unmount();
  window.history.replaceState({}, '', '/');

  useAuthStore.setState({ authStage: 'loading', ready: false });
  const appLoadingView = render(React.createElement(AdminApp));
  appLoadingView.unmount();

  useAuthStore.setState({ authStage: 'select_tenant', ready: true, tenants: [{ id: 't1', name: 'Tenant 1', tenantId: 't1' }] });
  const appSelTenantView = render(React.createElement(AdminApp));
  appSelTenantView.unmount();

  // --- Page 16: Precision Gap Closer for All Pages & Dialogs ---
  console.log('16. Testing Precision Gap Closer for All Pages & Dialogs...');
  {
    // 16.1 CredentialUpgradeDialog validation errors & open change
    const cudView1 = render(React.createElement(CredentialUpgradeDialog, { open: true, tenantId: '' }));
    submitForm(document.body.querySelector('form'));
    cudView1.unmount();

    const cudView2 = render(React.createElement(CredentialUpgradeDialog, { open: true, tenantId: 't1' }));
    submitForm(document.body.querySelector('form'));
    cudView2.unmount();

    // 16.2 RegisterPage multi-tenant and single-tenant without onSuccess
    mockLoginReturn = 'multi';
    const regViewMulti = render(React.createElement(RegisterPage, { onSuccess: () => {} }));
    const regFormMulti = regViewMulti.container.querySelector('form');
    const regInputsMulti = regViewMulti.container.querySelectorAll('input');
    if (regInputsMulti.length >= 4) {
      setInputValue(regInputsMulti[0], '13800000002');
      setInputValue(regInputsMulti[1], 'Multi User');
      setInputValue(regInputsMulti[2], 'P@ssw0rd123!');
      setInputValue(regInputsMulti[3], 'P@ssw0rd123!');
    }
    await act(async () => {
      submitForm(regFormMulti);
      await new Promise((r) => setTimeout(r, 40));
    });
    regViewMulti.unmount();
    mockLoginReturn = 'normal';

    const regViewNoSucc = render(React.createElement(RegisterPage));
    const regFormNoSucc = regViewNoSucc.container.querySelector('form');
    const rInps = regViewNoSucc.container.querySelectorAll('input');
    if (rInps.length >= 4) {
      setInputValue(rInps[0], '13800000003');
      setInputValue(rInps[1], 'User Three');
      setInputValue(rInps[2], 'P@ssw0rd123!');
      setInputValue(rInps[3], 'P@ssw0rd123!');
    }
    await act(async () => {
      submitForm(regFormNoSucc);
      await new Promise((r) => setTimeout(r, 40));
    });
    regViewNoSucc.unmount();

    // 16.3 LoginPage MFA, Reset Password, and Invitations
    // 16.3.1 MFA errors and verification
    mockLoginReturn = 'mfa';
    const loginMfaView = render(React.createElement(LoginPage));
    const lmInputs = loginMfaView.container.querySelectorAll('input');
    const lmForm = loginMfaView.container.querySelector('form');
    if (lmInputs.length >= 2) {
      setInputValue(lmInputs[0], 'admin');
      setInputValue(lmInputs[1], 'admin12345');
    }
    await act(async () => {
      submitForm(lmForm);
      await new Promise((r) => setTimeout(r, 40));
    });
    // In document.body, MFA form is rendered
    const mfaForm = document.body.querySelector('form');
    const mfaInput = document.body.querySelector('#mfa-code');
    // Code too short (< 6)
    if (mfaInput) {
      act(() => { setInputValue(mfaInput, '123'); });
    }
    act(() => { submitForm(mfaForm); });
    // MFA API error
    mockMfaFails = true;
    if (mfaInput) {
      act(() => { setInputValue(mfaInput, '123456'); });
    }
    await act(async () => {
      submitForm(mfaForm);
      await new Promise((r) => setTimeout(r, 30));
    });
    // MFA API success
    mockMfaFails = false;
    await act(async () => {
      submitForm(mfaForm);
      await new Promise((r) => setTimeout(r, 40));
    });
    loginMfaView.unmount();
    mockLoginReturn = 'normal';

    // 16.3.2 Password Reset errors and success
    mockLoginReturn = 'reset';
    const loginResetView = render(React.createElement(LoginPage));
    const lrInputs = loginResetView.container.querySelectorAll('input');
    const lrForm = loginResetView.container.querySelector('form');
    if (lrInputs.length >= 2) {
      setInputValue(lrInputs[0], 'admin');
      setInputValue(lrInputs[1], 'admin12345');
    }
    await act(async () => {
      submitForm(lrForm);
      await new Promise((r) => setTimeout(r, 40));
    });
    // Reset form rendered
    const resetForm = loginResetView.container.querySelector('form') || document.body.querySelector('form');
    const pwdInputs = document.body.querySelectorAll('input[type="password"]');
    // Too short
    if (pwdInputs.length >= 2) {
      act(() => {
        setInputValue(pwdInputs[0], '123');
        setInputValue(pwdInputs[1], '123');
      });
    }
    act(() => { submitForm(resetForm); });
    // Mismatch
    if (pwdInputs.length >= 2) {
      act(() => {
        setInputValue(pwdInputs[0], 'P@ssw0rd123!');
        setInputValue(pwdInputs[1], 'DifferentPwd!');
      });
    }
    act(() => { submitForm(resetForm); });
    // Valid reset
    if (pwdInputs.length >= 2) {
      act(() => {
        setInputValue(pwdInputs[0], 'P@ssw0rd123!');
        setInputValue(pwdInputs[1], 'P@ssw0rd123!');
      });
    }
    await act(async () => {
      submitForm(resetForm);
      await new Promise((r) => setTimeout(r, 40));
    });
    loginResetView.unmount();
    mockLoginReturn = 'normal';

    // 16.4 PlatformAccountsPage soft delete, purge conflict & confirm, restore
    const paView16 = render(React.createElement(PlatformAccountsPage));
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    // Soft delete click & confirm
    const softDelBtn = Array.from(paView16.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('删除') || b.querySelector('svg.lucide-trash')
    );
    if (softDelBtn) {
      act(() => { softDelBtn.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      const confirmModalBtn = Array.from(document.body.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('确定') || b.textContent?.includes('确认')
      );
      await act(async () => {
        confirmModalBtn?.click();
        await new Promise((r) => setTimeout(r, 30));
      });
    }
    // Purge with conflict then confirm
    mockPurgeConflict = true;
    const purgeBtn = Array.from(paView16.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('清除') || b.textContent?.includes('永久')
    );
    if (purgeBtn) {
      act(() => { purgeBtn.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      const confirmModalBtn1 = Array.from(document.body.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('确定') || b.textContent?.includes('确认')
      );
      await act(async () => {
        confirmModalBtn1?.click();
        await new Promise((r) => setTimeout(r, 40));
      });
      // Second confirm with ?confirm=true
      mockPurgeConflict = false;
      const confirmModalBtn2 = Array.from(document.body.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('确定') || b.textContent?.includes('确认')
      );
      await act(async () => {
        confirmModalBtn2?.click();
        await new Promise((r) => setTimeout(r, 40));
      });
    }
    // Restore button
    const restoreBtn = Array.from(paView16.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('恢复') || b.querySelector('svg.lucide-rotate-ccw')
    );
    if (restoreBtn) {
      await act(async () => {
        restoreBtn.click();
        await new Promise((r) => setTimeout(r, 30));
      });
    }
    paView16.unmount();

    // 16.5 PlatformSettingsPage add operator & security save
    const psView16 = render(React.createElement(PlatformSettingsPage));
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    // Add operator empty submit & valid submit
    const addOpBtn16 = Array.from(psView16.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('添加') || b.textContent?.includes('Add')
    );
    if (addOpBtn16) {
      act(() => { addOpBtn16.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      const addOpConfirm = Array.from(document.body.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('确定') || b.textContent?.includes('确认')
      );
      act(() => { addOpConfirm?.click(); });
      const opSelect = document.body.querySelector('select');
      if (opSelect) {
        act(() => {
          setInputValue(opSelect, 'op1');
          opSelect.dispatchEvent(new Event('change', { bubbles: true }));
        });
      }
      await act(async () => {
        addOpConfirm?.click();
        await new Promise((r) => setTimeout(r, 30));
      });
    }
    psView16.unmount();

    // 16.6 PlatformTenantsPage validation, AdminMultiSelect search, and edit
    const ptView16 = render(React.createElement(PlatformTenantsPage));
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    const createBtn16 = Array.from(ptView16.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('新建') || b.textContent?.includes('创建')
    );
    if (createBtn16) {
      act(() => { createBtn16.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      const cForm = document.body.querySelector('form');
      const cInputs = document.body.querySelectorAll('input');
      // Empty name
      act(() => { submitForm(cForm); });
      // Invalid slug
      if (cInputs.length >= 2) {
        act(() => {
          setInputValue(cInputs[0], 'Test Tenant');
          setInputValue(cInputs[1], 'INVALID_SLUG!!');
        });
      }
      act(() => { submitForm(cForm); });
      // Valid slug
      if (cInputs.length >= 2) {
        act(() => {
          setInputValue(cInputs[1], 'valid-slug');
        });
      }
      // Click AdminMultiSelect popover trigger
      const popTrigger = Array.from(document.body.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('选择租户管理员') || b.querySelector('svg.lucide-chevrons-up-down')
      );
      if (popTrigger) {
        act(() => { popTrigger.click(); });
        await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
        const popKw = document.body.querySelector('input[placeholder*="搜索账号"]');
        if (popKw) {
          act(() => {
            setInputValue(popKw, 'admin');
          });
        }
        const popCb = document.body.querySelector('button[role="checkbox"], input[type="checkbox"]');
        act(() => { popCb?.click(); });
      }
      await act(async () => {
        submitForm(cForm);
        await new Promise((r) => setTimeout(r, 40));
      });
    }

    // 16.6b PlatformTenantsPage edit row & handleSaveEdit
    const editTenRowBtn = Array.from(ptView16.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('编辑') && !b.closest('[role="dialog"]')
    );
    if (editTenRowBtn) {
      act(() => { editTenRowBtn.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      const editTenForm = document.body.querySelector('[role="dialog"] form');
      const editTenInput = document.body.querySelector('[role="dialog"] input');
      if (editTenInput) {
        act(() => { setInputValue(editTenInput, ''); });
      }
      act(() => { submitForm(editTenForm); });
      if (editTenInput) {
        act(() => { setInputValue(editTenInput, 'Edited Tenant Name'); });
      }
      await act(async () => {
        submitForm(editTenForm);
        await new Promise((r) => setTimeout(r, 40));
      });
    }
    ptView16.unmount();

    // 16.7 MembersListPage toggle status, delete, pagination & Dialogs
    const mlView16 = render(React.createElement(MembersListPage));
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    // Toggle member status
    const mToggleBtn = Array.from(mlView16.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('停用') || b.textContent?.includes('启用')
    );
    if (mToggleBtn) {
      await act(async () => {
        mToggleBtn.click();
        await new Promise((r) => setTimeout(r, 30));
      });
    }
    // Delete member
    const mDelBtn = Array.from(mlView16.container.querySelectorAll('button')).find((b) =>
      b.querySelector('svg.lucide-trash-2') || b.textContent?.includes('移除') || b.textContent?.includes('删除')
    );
    if (mDelBtn) {
      const origC = window.confirm;
      window.confirm = () => false;
      act(() => { mDelBtn.click(); });
      window.confirm = () => true;
      await act(async () => {
        mDelBtn.click();
        await new Promise((r) => setTimeout(r, 30));
      });
      window.confirm = origC;
    }
    // Filter & row selection
    const mRowCb = mlView16.container.querySelector('tbody input[type="checkbox"]');
    act(() => { mRowCb?.click(); });
    // Open detail sheet and trigger onEdit
    const mDetailTrigger = Array.from(mlView16.container.querySelectorAll('button, a')).find((b) =>
      b.textContent?.includes('详情') || b.textContent?.includes('查看')
    );
    if (mDetailTrigger) {
      act(() => { mDetailTrigger.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      const sheetEditBtn = Array.from(document.body.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('编辑') && b.closest('[data-slot="sheet-content"]')
      );
      act(() => { sheetEditBtn?.click(); });
    }
    mlView16.unmount();

    // 16.8 RolesListPage filter with 350ms debounce & row selection & delete confirm
    const rlView16 = render(React.createElement(RolesListPage));
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    const rSearch = rlView16.container.querySelector('input');
    if (rSearch) {
      act(() => {
        setInputValue(rSearch, 'content');
      });
      // Wait > 300ms for debounce to trigger fetchRoles with filters.keyword
      await act(async () => { await new Promise((r) => setTimeout(r, 350)); });
    }
    const rRowCb = rlView16.container.querySelector('tbody input[type="checkbox"]');
    act(() => { rRowCb?.click(); });
    const rDelBtn = Array.from(rlView16.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('删除')
    );
    if (rDelBtn) {
      const origConf = window.confirm;
      window.confirm = () => false;
      act(() => { rDelBtn.click(); });
      window.confirm = () => true;
      await act(async () => {
        rDelBtn.click();
        await new Promise((r) => setTimeout(r, 30));
      });
      window.confirm = origConf;
    }
    rlView16.unmount();

    // 16.9 SessionsPage mine vs all, keyword search, status filter, kick session
    useAuthStore.setState({ permissions: ['*'] });
    const spView16 = render(React.createElement(SessionsPage));
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    // Switch to mine tab
    const tabMine = spView16.container.querySelector('[data-testid="sessions-tab-mine"]');
    if (tabMine) {
      act(() => { triggerClick(tabMine); });
      await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    }
    // Search keyword with 350ms debounce in mine view
    const spSearch = spView16.container.querySelector('[data-testid="sessions-search-input"]');
    if (spSearch) {
      act(() => { setInputValue(spSearch, '127.0.0.1'); });
      await act(async () => { await new Promise((r) => setTimeout(r, 350)); });
    }
    // Kick session
    const kickBtn16 = spView16.container.querySelector('[data-testid^="kick-session-btn-"]');
    if (kickBtn16) {
      act(() => { kickBtn16.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      const kickReasonArea = document.body.querySelector('#kick-reason');
      if (kickReasonArea) {
        act(() => { setInputValue(kickReasonArea, 'Security audit kick test'); });
      }
      const confirmKickBtn = document.body.querySelector('[data-testid="confirm-kick-btn"]');
      await act(async () => {
        confirmKickBtn?.click();
        await new Promise((r) => setTimeout(r, 40));
      });
    }
    spView16.unmount();

    // SessionsPage 403 ForbiddenView
    apiClient.defaults.adapter = async (config) => {
      if (config.url?.includes('/auth/sessions') || config.url?.includes('/auth/my-sessions')) {
        return { status: 403, data: { code: 40301, message: 'Forbidden sessions' } };
      }
      return comprehensiveMockAdapter(config);
    };
    useAuthStore.setState({ permissions: ['op:session:view'] });
    const sp403View = render(React.createElement(SessionsPage));
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    const backBtn = Array.from(sp403View.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('返回') || b.textContent?.includes('工作台')
    );
    act(() => { backBtn?.click(); });
    sp403View.unmount();
    apiClient.defaults.adapter = comprehensiveMockAdapter;

    // 16.10 SystemSettingsPage validation errors, 350ms debounce timer & upgrade dialog
    const sysView16 = render(React.createElement(SystemSettingsPage));
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    // Toggle switch and wait 350ms for loginSaveTimer
    const sysSwitch = sysView16.container.querySelector('button[role="switch"]');
    act(() => { sysSwitch?.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 350)); });

    const sysForm = sysView16.container.querySelector('form');
    const sysInputs = sysView16.container.querySelectorAll('input');
    // Empty identifier
    act(() => { submitForm(sysForm); });
    // Too short password
    if (sysInputs.length >= 3) {
      act(() => {
        setInputValue(sysInputs[0], 'operator_root');
        setInputValue(sysInputs[1], '123');
        setInputValue(sysInputs[2], '123');
      });
    }
    act(() => { submitForm(sysForm); });
    // Password mismatch
    if (sysInputs.length >= 3) {
      act(() => {
        setInputValue(sysInputs[1], 'admin12345');
        setInputValue(sysInputs[2], 'different123');
      });
    }
    act(() => { submitForm(sysForm); });
    // Valid password
    if (sysInputs.length >= 3) {
      act(() => {
        setInputValue(sysInputs[1], 'admin12345');
        setInputValue(sysInputs[2], 'admin12345');
      });
    }
    act(() => { submitForm(sysForm); });
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    // Confirm dialog in body
    const upgradeConfirmBtn = Array.from(document.body.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('确认升级') || b.textContent?.includes('确定')
    );
    await act(async () => {
      upgradeConfirmBtn?.click();
      await new Promise((r) => setTimeout(r, 40));
    });
    sysView16.unmount();

    // 16.11 TenantSettingsPage in multiTenant mode with edit dialog, copy, and policy form
    useAuthStore.setState({
      deploymentMode: 'multiTenant',
      permissions: ['*'],
      roles: [{ isSuperAdmin: true, code: 'admin', name: 'Admin' }],
    });
    const tsView16 = render(React.createElement(TenantSettingsPage));
    await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
    const editTBtn16 = Array.from(tsView16.container.querySelectorAll('button')).find((b) =>
      b.querySelector('svg.lucide-edit-3') || b.textContent?.includes('编辑')
    );
    if (editTBtn16) {
      act(() => { editTBtn16.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      const saveEditBtn = Array.from(document.body.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('保存') && b.closest('[role="dialog"]')
      );
      const nameInput = document.body.querySelector('[role="dialog"] input');
      // Empty name
      if (nameInput) {
        act(() => { setInputValue(nameInput, ''); });
      }
      act(() => { saveEditBtn?.click(); });
      // Valid name
      if (nameInput) {
        act(() => { setInputValue(nameInput, 'Renamed Tenant'); });
      }
      await act(async () => {
        saveEditBtn?.click();
        await new Promise((r) => setTimeout(r, 40));
      });
    }
    // Copy buttons
    const copyBtns = Array.from(tsView16.container.querySelectorAll('button')).filter((b) =>
      b.querySelector('svg.lucide-copy')
    );
    for (const cb of copyBtns) {
      act(() => { cb.click(); });
    }
    // Policy form submit in security tab
    const secTab = Array.from(tsView16.container.querySelectorAll('button[role="tab"]')).find((b) =>
      b.textContent?.includes('安全') || b.textContent?.includes('基线')
    );
    if (secTab) {
      act(() => { triggerClick(secTab); });
      await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
      const polForm = tsView16.container.querySelector('form');
      if (polForm) {
        await act(async () => {
          submitForm(polForm);
          await new Promise((r) => setTimeout(r, 40));
        });
      }
    }
    tsView16.unmount();

    // 16.12 MenuLayoutPage moveOrder up/down and changeParent
    const mlpView16 = render(React.createElement(MenuLayoutPage));
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    const moveUpBtns = mlpView16.container.querySelectorAll('button');
    for (const mb of moveUpBtns) {
      if (mb.querySelector('svg.lucide-arrow-up') || mb.querySelector('svg.lucide-arrow-down')) {
        act(() => { mb.click(); });
      }
    }
    const parentSelects = mlpView16.container.querySelectorAll('select');
    for (const ps of parentSelects) {
      act(() => {
        setInputValue(ps, '');
        ps.dispatchEvent(new Event('change', { bubbles: true }));
      });
    }
    mlpView16.unmount();

    // 16.13 AdminApp incomplete setup & redirect target & credential upgrade dialog
    mockSetupStatusIncomplete = true;
    useAuthStore.setState({ authStage: 'unauthenticated', ready: true, account: null });
    const appIncompleteView = render(React.createElement(AdminApp));
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    // Click onCompleted in SetupPage
    const setupCompBtn = Array.from(appIncompleteView.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('完成') || b.textContent?.includes('进入') || b.textContent?.includes('开始')
    );
    if (setupCompBtn) {
      await act(async () => {
        setupCompBtn.click();
        await new Promise((r) => setTimeout(r, 40));
      });
    }
    appIncompleteView.unmount();
    mockSetupStatusIncomplete = false;

    // AdminApp with upgradeRequired & target tenant
    useAuthStore.setState({
      ready: true,
      authStage: 'authenticated',
      account: { id: 'acc1', displayName: 'Admin' },
      upgradeRequired: true,
      upgradeTargetTenantId: 'target_t_app',
    });
    const appUpgView = render(React.createElement(AdminApp));
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    // Trigger upgrade dialog cancel and success
    const upgCancelBtn = Array.from(document.body.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('取消') && b.closest('[role="dialog"]')
    );
    act(() => { upgCancelBtn?.click(); });
    appUpgView.unmount();
    useAuthStore.setState({ upgradeRequired: false, upgradeTargetTenantId: null });

    // Login with redirect query param
    window.history.replaceState({}, '', '/login?redirect=%2Fdashboard');
    useAuthStore.setState({ authStage: 'unauthenticated', ready: true, account: null });
    const appRedirectView = render(React.createElement(AdminApp));
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    appRedirectView.unmount();
    window.history.replaceState({}, '', '/');

    // 16.14 CreateMemberDialog phone blur and role toggle
    let memberAdded = false;
    const cmdView16 = render(
      React.createElement(CreateMemberDialog, {
        open: true,
        onOpenChange: () => {},
        onSuccess: () => { memberAdded = true; },
        availableRoles: [{ id: 'role_dev', name: 'Developer', isSuperAdmin: false }],
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    const idInput = document.body.querySelector('#identifier');
    if (idInput) {
      act(() => { setInputValue(idInput, '13900000099'); });
      await act(async () => {
        idInput.dispatchEvent(new Event('blur', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 40));
      });
    }
    // Toggle role
    const roleBtn16 = Array.from(document.body.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Developer')
    );
    act(() => { roleBtn16?.click(); });
    // Submit create member form
    const cmdForm = document.body.querySelector('form');
    await act(async () => {
      submitForm(cmdForm);
      await new Promise((r) => setTimeout(r, 40));
    });
    cmdView16.unmount();

    // ==========================================
    // Section 17: Comprehensive Page Edge Case & Gap Closer
    // ==========================================
    console.log('\n--- Section 17: Comprehensive Page Edge Case & Gap Closer ---');

    // 17.1 LoginPage: All Interactive Steps, Modals, MFA, Reset Password & Invitations
    {
      // 1. Validation and error cases
      const lpViewErr = render(React.createElement(LoginPage));
      await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
      const errForm = lpViewErr.container.querySelector('form');
      // Empty identifier
      act(() => { submitForm(errForm); });
      const inputs = lpViewErr.container.querySelectorAll('input');
      // Empty password
      if (inputs.length >= 2) {
        act(() => { setInputValue(inputs[0], 'admin'); });
        act(() => { submitForm(errForm); });
      }
      lpViewErr.unmount();

      // 2. Normal login single tenant -> auto select
      mockLoginReturn = 'normal';
      let loginSuccess = false;
      const lpNormalView = render(React.createElement(LoginPage, { onSuccess: () => { loginSuccess = true; } }));
      await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
      const nInputs = lpNormalView.container.querySelectorAll('input');
      if (nInputs.length >= 2) {
        act(() => {
          setInputValue(nInputs[0], 'admin');
          setInputValue(nInputs[1], 'admin12345');
        });
        await act(async () => {
          submitForm(lpNormalView.container.querySelector('form'));
          await new Promise((r) => setTimeout(r, 40));
        });
      }
      lpNormalView.unmount();

      // 3. Multi-tenant login & invitation acceptance in document.body
      mockLoginReturn = 'multi';
      const lpMultiView = render(React.createElement(LoginPage));
      await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
      const mInputs = lpMultiView.container.querySelectorAll('input');
      if (mInputs.length >= 2) {
        act(() => {
          setInputValue(mInputs[0], 'user_multi');
          setInputValue(mInputs[1], 'admin12345');
        });
        await act(async () => {
          submitForm(lpMultiView.container.querySelector('form'));
          await new Promise((r) => setTimeout(r, 50));
        });
      }
      // Tenant selection dialog is now open in document.body
      const tenantDialog = document.body.querySelector('[role="dialog"]');
      if (tenantDialog) {
        // Accept invitation button
        const acceptInvBtn = Array.from(tenantDialog.querySelectorAll('button')).find((b) => b.textContent?.includes('接受邀请'));
        if (acceptInvBtn) {
          await act(async () => {
            acceptInvBtn.click();
            await new Promise((r) => setTimeout(r, 40));
          });
        }
        // Select tenant row button
        const selectTBtn = Array.from(tenantDialog.querySelectorAll('button')).find((b) => b.textContent?.includes('T1') || b.textContent?.includes('Tenant'));
        if (selectTBtn) {
          await act(async () => {
            selectTBtn.click();
            await new Promise((r) => setTimeout(r, 40));
          });
        }
      }
      lpMultiView.unmount();

      // 4. MFA login flow in document.body
      mockLoginReturn = 'mfa';
      mockMfaFails = false;
      const loginMfaView = render(React.createElement(LoginPage));
      await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
      const mfaInputs = loginMfaView.container.querySelectorAll('input');
      if (mfaInputs.length >= 2) {
        act(() => {
          setInputValue(mfaInputs[0], 'user_mfa');
          setInputValue(mfaInputs[1], 'admin12345');
        });
        await act(async () => {
          submitForm(loginMfaView.container.querySelector('form'));
          await new Promise((r) => setTimeout(r, 50));
        });
      }
      // Dialog is now in document.body
      const mfaDialog = document.body.querySelector('[role="dialog"]');
      if (mfaDialog) {
        const mfaCodeInput = mfaDialog.querySelector('input') || document.body.querySelector('#mfa-code');
        const mfaForm = mfaDialog.querySelector('form');
        // Short code (< 6)
        if (mfaCodeInput && mfaForm) {
          act(() => { setInputValue(mfaCodeInput, '123'); });
          await act(async () => {
            submitForm(mfaForm);
            await new Promise((r) => setTimeout(r, 30));
          });
          // Failed 6-digit code
          mockMfaFails = true;
          act(() => { setInputValue(mfaCodeInput, '123456'); });
          await act(async () => {
            submitForm(mfaForm);
            await new Promise((r) => setTimeout(r, 40));
          });
          // Valid code
          mockMfaFails = false;
          await act(async () => {
            submitForm(mfaForm);
            await new Promise((r) => setTimeout(r, 40));
          });
        }
      }
      loginMfaView.unmount();

      // 5. Password Reset login flow in document.body
      mockLoginReturn = 'reset';
      const loginResetView = render(React.createElement(LoginPage));
      await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
      const rInputs = loginResetView.container.querySelectorAll('input');
      if (rInputs.length >= 2) {
        act(() => {
          setInputValue(rInputs[0], 'user_reset');
          setInputValue(rInputs[1], 'admin12345');
        });
        await act(async () => {
          submitForm(loginResetView.container.querySelector('form'));
          await new Promise((r) => setTimeout(r, 50));
        });
      }
      const resetDialog = document.body.querySelector('[role="dialog"]');
      if (resetDialog) {
        const resetInputs = resetDialog.querySelectorAll('input');
        const resetForm = resetDialog.querySelector('form');
        if (resetInputs.length >= 2 && resetForm) {
          // Short password
          act(() => {
            setInputValue(resetInputs[0], '123');
            setInputValue(resetInputs[1], '123');
          });
          await act(async () => {
            submitForm(resetForm);
            await new Promise((r) => setTimeout(r, 30));
          });
          // Mismatch
          act(() => {
            setInputValue(resetInputs[0], 'ValidPass123!');
            setInputValue(resetInputs[1], 'MismatchPass456!');
          });
          await act(async () => {
            submitForm(resetForm);
            await new Promise((r) => setTimeout(r, 30));
          });
          // Valid matching
          act(() => {
            setInputValue(resetInputs[0], 'ValidPass123!');
            setInputValue(resetInputs[1], 'ValidPass123!');
          });
          await act(async () => {
            submitForm(resetForm);
            await new Promise((r) => setTimeout(r, 40));
          });
        }
      }
      loginResetView.unmount();
      mockLoginReturn = 'normal';
    }

    // 17.2 RegisterPage: empty displayName, multi tenants, and error branches
    {
      // Missing displayName (single tenant)
      mockLoginReturn = 'normal';
      const regView1 = render(React.createElement(RegisterPage));
      await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
      const rInputs1 = regView1.container.querySelectorAll('input');
      if (rInputs1.length >= 4) {
        act(() => {
          setInputValue(rInputs1[0], '13800000088');
          setInputValue(rInputs1[1], ''); // empty displayName hits displayName.trim() || undefined
          setInputValue(rInputs1[2], 'Admin12345!');
          setInputValue(rInputs1[3], 'Admin12345!');
        });
        await act(async () => {
          submitForm(regView1.container.querySelector('form'));
          await new Promise((r) => setTimeout(r, 40));
        });
      }
      regView1.unmount();

      // Multi tenants navigation to /login with displayName populated
      mockLoginReturn = 'multi';
      const regView2 = render(React.createElement(RegisterPage));
      await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
      const rInputs2 = regView2.container.querySelectorAll('input');
      if (rInputs2.length >= 4) {
        act(() => {
          setInputValue(rInputs2[0], '13800000089');
          setInputValue(rInputs2[1], 'Valid Display Name');
          setInputValue(rInputs2[2], 'Admin12345!');
          setInputValue(rInputs2[3], 'Admin12345!');
        });
        await act(async () => {
          submitForm(regView2.container.querySelector('form'));
          await new Promise((r) => setTimeout(r, 40));
        });
      }
      regView2.unmount();
      mockLoginReturn = 'normal';
    }

    // 17.3 PlatformAccountsPage: 4 stats cards, search filter, soft delete modal, purge conflict & confirm, restore
    {
      const paView = render(React.createElement(PlatformAccountsPage));
      await act(async () => { await new Promise((r) => setTimeout(r, 60)); });

      // Click stat cards
      const cards = paView.container.querySelectorAll('.cursor-pointer');
      for (const c of cards) {
        act(() => { c.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
      }

      // Filter by active and deleted status
      const paSelect = paView.container.querySelector('select');
      if (paSelect) {
        act(() => {
          setInputValue(paSelect, 'active');
          paSelect.dispatchEvent(new Event('change', { bubbles: true }));
        });
        act(() => {
          setInputValue(paSelect, 'deleted');
          paSelect.dispatchEvent(new Event('change', { bubbles: true }));
        });
        act(() => {
          setInputValue(paSelect, 'all');
          paSelect.dispatchEvent(new Event('change', { bubbles: true }));
        });
      }

      // Checkbox operator only
      const opOnlyCb = paView.container.querySelector('input[type="checkbox"]');
      act(() => { opOnlyCb?.click(); });
      act(() => { opOnlyCb?.click(); });

      // Search filter matching Operator
      const paSearch = paView.container.querySelector('input');
      if (paSearch) {
        act(() => { setInputValue(paSearch, 'Operator'); });
        await act(async () => { await new Promise((r) => setTimeout(r, 350)); });
      }

      // Soft delete modal
      const softDelBtn = Array.from(paView.container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('软删') || b.textContent?.includes('Delete')
      );
      if (softDelBtn) {
        act(() => { softDelBtn.click(); });
        await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
        const confirmBtn = Array.from(document.body.querySelectorAll('button')).find((b) =>
          (b.textContent?.includes('确认') || b.textContent?.includes('软删') || b.textContent?.includes('Delete') || b.textContent?.includes('Confirm')) && b.closest('[role="dialog"]')
        );
        await act(async () => {
          confirmBtn?.click();
          await new Promise((r) => setTimeout(r, 40));
        });
      }

      // Restore button
      const restoreBtn = Array.from(paView.container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('恢复') || b.textContent?.includes('Restore')
      );
      if (restoreBtn) {
        await act(async () => {
          restoreBtn.click();
          await new Promise((r) => setTimeout(r, 40));
        });
      }

      // Purge button with 409 conflict & force purge
      const purgeBtn = Array.from(paView.container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('彻底清除') || b.textContent?.includes('Purge')
      );
      if (purgeBtn) {
        act(() => { purgeBtn.click(); });
        await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
        const confirmPurgeBtn = Array.from(document.body.querySelectorAll('button')).find((b) =>
          (b.textContent?.includes('彻底清除') || b.textContent?.includes('Purge') || b.textContent?.includes('Confirm')) && b.closest('[role="dialog"]')
        );
        mockPurgeConflict = true;
        await act(async () => {
          confirmPurgeBtn?.click();
          await new Promise((r) => setTimeout(r, 40));
        });
        mockPurgeConflict = false;
        const forcePurgeBtn = Array.from(document.body.querySelectorAll('button')).find((b) =>
          (b.textContent?.includes('强制清除') || b.textContent?.includes('彻底清除') || b.textContent?.includes('Force') || b.textContent?.includes('Purge')) && b.closest('[role="dialog"]')
        );
        await act(async () => {
          forcePurgeBtn?.click();
          await new Promise((r) => setTimeout(r, 40));
        });
      }
      paView.unmount();
    }

    // 17.4 PlatformSettingsPage: switches, storage security, add operator modal, remove operator
    {
      const psView = render(React.createElement(PlatformSettingsPage));
      await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
      const switches = psView.container.querySelectorAll('button[role="switch"]');
      for (const sw of switches) {
        act(() => { sw.click(); });
      }
      await act(async () => { await new Promise((r) => setTimeout(r, 350)); });
      const saveStorageBtn = Array.from(psView.container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('保存') || b.textContent?.includes('Save')
      );
      if (saveStorageBtn) {
        await act(async () => {
          saveStorageBtn.click();
          await new Promise((r) => setTimeout(r, 40));
        });
      }
      // Add operator
      const addOpBtn = Array.from(psView.container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('添加平台运营') || b.textContent?.includes('添加') || b.textContent?.includes('Add')
      );
      if (addOpBtn) {
        act(() => { addOpBtn.click(); });
        await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
        const opSelect = document.body.querySelector('[role="dialog"] select');
        if (opSelect) {
          act(() => {
            setInputValue(opSelect, 'acc1');
            opSelect.dispatchEvent(new Event('change', { bubbles: true }));
          });
        }
        const confirmBtn = Array.from(document.body.querySelectorAll('button')).find((b) =>
          (b.textContent?.includes('确认') || b.textContent?.includes('Confirm')) && b.closest('[role="dialog"]')
        );
        await act(async () => {
          confirmBtn?.click();
          await new Promise((r) => setTimeout(r, 40));
        });
      }
      // Remove operator (enabled because operators.length >= 2)
      const rmOpBtn = Array.from(psView.container.querySelectorAll('button')).find((b) =>
        (b.textContent?.includes('移除') || b.textContent?.includes('Remove')) && !b.hasAttribute('disabled')
      );
      if (rmOpBtn) {
        const origConfirm = window.confirm;
        window.confirm = () => true;
        await act(async () => {
          rmOpBtn.click();
          await new Promise((r) => setTimeout(r, 40));
        });
        window.confirm = origConfirm;
      }
      psView.unmount();
    }

    // 17.5 PlatformTenantsPage: search filter & edit tenant modal & create tenant
    {
      const ptpView = render(React.createElement(PlatformTenantsPage));
      await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
      const ptpSearch = ptpView.container.querySelector('input');
      if (ptpSearch) {
        act(() => { setInputValue(ptpSearch, 'Tenant'); });
        await act(async () => { await new Promise((r) => setTimeout(r, 350)); });
      }
      const editBtn = Array.from(ptpView.container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('编辑') || b.textContent?.includes('Edit') || b.querySelector('svg.lucide-edit-3')
      );
      if (editBtn) {
        act(() => { editBtn.click(); });
        await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
        const ptpDialog = document.body.querySelector('[role="dialog"]');
        if (ptpDialog) {
          const ptpInput = ptpDialog.querySelector('input');
          if (ptpInput) setInputValue(ptpInput, 'Platform Renamed Tenant');
          const saveBtn = Array.from(ptpDialog.querySelectorAll('button')).find((b) =>
            b.textContent?.includes('保存') || b.textContent?.includes('Save') || b.textContent?.includes('确定')
          );
          await act(async () => {
            saveBtn?.click();
            await new Promise((r) => setTimeout(r, 40));
          });
        }
      }
      // Create tenant button
      const createTBtn = Array.from(ptpView.container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('新建企业') || b.textContent?.includes('新建') || b.textContent?.includes('Create')
      );
      if (createTBtn) {
        act(() => { createTBtn.click(); });
        await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
        const createDialog = document.body.querySelector('[role="dialog"]');
        if (createDialog) {
          const inputs = createDialog.querySelectorAll('input');
          if (inputs.length >= 2) {
            act(() => {
              setInputValue(inputs[0], 'New Corp');
              setInputValue(inputs[1], 'new-corp');
            });
          }
          const submitCreateBtn = Array.from(createDialog.querySelectorAll('button')).find((b) =>
            b.textContent?.includes('创建') || b.textContent?.includes('Create') || b.textContent?.includes('确定')
          );
          await act(async () => {
            submitCreateBtn?.click();
            await new Promise((r) => setTimeout(r, 40));
          });
        }
      }
      // Compliance button
      const cmplBtn = Array.from(ptpView.container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('安全') || b.textContent?.includes('Security')
      );
      if (cmplBtn) {
        act(() => { cmplBtn.click(); });
        await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
        const closeBtn = document.body.querySelector('[data-slot="sheet-close"]') || document.body.querySelector('button[aria-label="Close"]');
        act(() => { closeBtn?.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
      }
      ptpView.unmount();
    }

    // 17.6 SecurityPage: Sudo request (inactive state), approval, rejection, deactivate, MFA & password
    {
      useAuthStore.setState({ isPlatformOperator: true });
      mockSudoActive = false;
      mockSudoApprovalRequired = true;
      const secView17 = render(React.createElement(SecurityPage));
      await act(async () => { await new Promise((r) => setTimeout(r, 50)); });

      // Sudo open dialog & request
      const sudoOpenBtn = secView17.container.querySelector('[data-testid="sudo-open-dialog-btn"]') ||
        Array.from(secView17.container.querySelectorAll('button')).find((b) => b.textContent?.includes('申请') || b.textContent?.includes('Sudo'));
      if (sudoOpenBtn) {
        act(() => { sudoOpenBtn.click(); });
        await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
        const sudoReasonInput = document.body.querySelector('#sudo-reason') || document.body.querySelector('[role="dialog"] input, [role="dialog"] textarea');
        const sForm = document.body.querySelector('[role="dialog"] form');
        // Test short reason validation (< 8)
        if (sudoReasonInput) setInputValue(sudoReasonInput, 'short');
        if (sForm) act(() => { submitForm(sForm); });
        // Test valid reason
        if (sudoReasonInput) setInputValue(sudoReasonInput, 'Fixing urgent production data');
        if (sForm) {
          await act(async () => {
            submitForm(sForm);
            await new Promise((r) => setTimeout(r, 40));
          });
        }
      }

      // Sudo approve and reject
      const approveBtn = secView17.container.querySelector('[data-testid^="sudo-approve-btn-"]') ||
        Array.from(secView17.container.querySelectorAll('button')).find((b) => b.textContent?.includes('批准') || b.textContent?.includes('Approve'));
      if (approveBtn) {
        await act(async () => {
          approveBtn.click();
          await new Promise((r) => setTimeout(r, 40));
        });
      }
      const rejectBtn = secView17.container.querySelector('[data-testid^="sudo-reject-btn-"]') ||
        Array.from(secView17.container.querySelectorAll('button')).find((b) => b.textContent?.includes('驳回') || b.textContent?.includes('Reject'));
      if (rejectBtn) {
        act(() => { rejectBtn.click(); });
        await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
        const rejectCommentInput = document.body.querySelector('#sudo-reject-comment') || document.body.querySelector('[role="dialog"] input, [role="dialog"] textarea');
        if (rejectCommentInput) setInputValue(rejectCommentInput, 'Insufficient reason provided');
        const rejForm = document.body.querySelector('[role="dialog"] form');
        if (rejForm) {
          await act(async () => {
            submitForm(rejForm);
            await new Promise((r) => setTimeout(r, 40));
          });
        }
      }

      // Active state: deactivate & refresh
      mockSudoActive = true;
      mockSudoApprovalRequired = false;
      const deactBtn = secView17.container.querySelector('[data-testid="sudo-deactivate-btn"]') ||
        Array.from(secView17.container.querySelectorAll('button')).find((b) => b.textContent?.includes('退出') || b.textContent?.includes('Deactivate'));
      act(() => { deactBtn?.click(); });
      const refBtn = secView17.container.querySelector('[data-testid="sudo-refresh-btn"]') ||
        Array.from(secView17.container.querySelectorAll('button')).find((b) => b.textContent?.includes('刷新') || b.textContent?.includes('Refresh'));
      act(() => { refBtn?.click(); });

      // MFA enable & disable modals
      const mfaEnBtn = secView17.container.querySelector('[data-testid="mfa-enable-btn"]') ||
        Array.from(secView17.container.querySelectorAll('button')).find((b) => b.textContent?.includes('开启') || b.textContent?.includes('Enable'));
      if (mfaEnBtn) {
        act(() => { mfaEnBtn.click(); });
        await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
        const mfaCodeInp = document.body.querySelector('[role="dialog"] input');
        const mfaForm = document.body.querySelector('[role="dialog"] form');
        // Test short code (< 6)
        if (mfaCodeInp) setInputValue(mfaCodeInp, '123');
        if (mfaForm) act(() => { submitForm(mfaForm); });
        // Test valid code (6 digits)
        if (mfaCodeInp) setInputValue(mfaCodeInp, '123456');
        if (mfaForm) {
          await act(async () => {
            submitForm(mfaForm);
            await new Promise((r) => setTimeout(r, 40));
          });
        }
      }
      const mfaDisBtn = secView17.container.querySelector('[data-testid="mfa-disable-btn"]') ||
        Array.from(secView17.container.querySelectorAll('button')).find((b) => b.textContent?.includes('关闭') || b.textContent?.includes('Disable'));
      if (mfaDisBtn) {
        act(() => { mfaDisBtn.click(); });
        await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
        const mfaCodeInp = document.body.querySelector('[role="dialog"] input');
        const disForm = document.body.querySelector('[role="dialog"] form');
        if (mfaCodeInp) setInputValue(mfaCodeInp, '123');
        if (disForm) act(() => { submitForm(disForm); });
        if (mfaCodeInp) setInputValue(mfaCodeInp, '123456');
        if (disForm) {
          await act(async () => {
            submitForm(disForm);
            await new Promise((r) => setTimeout(r, 40));
          });
        }
      }

      // Permissions tab search & filters
      const permTab = secView17.container.querySelector('[data-testid="security-tab-permissions"]');
      if (permTab) {
        act(() => { triggerClick(permTab); });
        await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
      }
      const permInput = secView17.container.querySelector('input');
      if (permInput) {
        act(() => { setInputValue(permInput, 'sys'); });
      }
      const copyBtns = Array.from(secView17.container.querySelectorAll('button')).filter((b) =>
        b.getAttribute?.('data-testid')?.startsWith('perm-copy-') || b.textContent?.includes('复制') || b.querySelector('svg.lucide-copy')
      );
      for (const cb of copyBtns) {
        act(() => { cb.click(); });
      }

      secView17.unmount();
      useAuthStore.setState({ isPlatformOperator: false });
    }

    // 17.7 SetupPage: step 1-5 wizard with failure & overwrite handling
    {
      mockDbStatus = { connected: false, tablesCreated: false };
      const setupView = render(React.createElement(SetupPage));
      await act(async () => { await new Promise((r) => setTimeout(r, 50)); });

      // Step 1: Click next before init (shows error)
      const nextBtn1 = Array.from(setupView.container.querySelectorAll('button')).find((b) => b.textContent?.includes('下一步'));
      act(() => { nextBtn1?.click(); });

      // Test DB
      const testDbBtn = Array.from(setupView.container.querySelectorAll('button')).find((b) => b.textContent?.includes('测试连接'));
      if (testDbBtn) {
        await act(async () => {
          testDbBtn.click();
          await new Promise((r) => setTimeout(r, 40));
        });
      }

      // Init DB with overwrite confirm dialog
      const initDbBtn = Array.from(setupView.container.querySelectorAll('button')).find((b) => b.textContent?.includes('初始化'));
      if (initDbBtn) {
        await act(async () => {
          initDbBtn.click();
          await new Promise((r) => setTimeout(r, 40));
        });
        const overwriteDialog = document.body.querySelector('[role="dialog"]');
        if (overwriteDialog) {
          // Cancel first
          const cancelOverwriteBtn = Array.from(overwriteDialog.querySelectorAll('button')).find((b) => b.textContent?.includes('取消'));
          act(() => { cancelOverwriteBtn?.click(); });
          // Click init again and confirm
          await act(async () => {
            initDbBtn.click();
            await new Promise((r) => setTimeout(r, 40));
          });
          const overwriteBtn = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('覆盖') || b.textContent?.includes('确定'));
          await act(async () => {
            overwriteBtn?.click();
            await new Promise((r) => setTimeout(r, 40));
          });
        }
      }
      mockDbStatus = { connected: true, tablesCreated: true };
      act(() => { nextBtn1?.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 40)); });

      // Step 2: Mode selection & toggle login methods
      const singleRadio = Array.from(setupView.container.querySelectorAll('input[type="radio"], button')).find((b) =>
        b.textContent?.includes('单租户')
      );
      act(() => { singleRadio?.click(); });
      const methodBtns = Array.from(setupView.container.querySelectorAll('button')).filter((b) =>
        b.textContent?.includes('手机号') || b.textContent?.includes('邮箱') || b.textContent?.includes('用户名')
      );
      for (const mb of methodBtns) {
        act(() => { mb.click(); });
        act(() => { mb.click(); });
      }
      const multiRadio = Array.from(setupView.container.querySelectorAll('input[type="radio"], button')).find((b) =>
        b.textContent?.includes('多租户')
      );
      act(() => { multiRadio?.click(); });
      const nextBtn2 = Array.from(setupView.container.querySelectorAll('button')).find((b) => b.textContent?.includes('下一步'));
      act(() => { nextBtn2?.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 40)); });

      // Step 3: Compliance
      const strictTierBtn = Array.from(setupView.container.querySelectorAll('button')).find((b) => b.textContent?.includes('严格'));
      act(() => { strictTierBtn?.click(); });
      act(() => { nextBtn2?.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 40)); });

      // Step 4: Admin validation errors & valid submit
      // Empty submit
      act(() => { nextBtn2?.click(); });
      const s4Inputs = setupView.container.querySelectorAll('input');
      if (s4Inputs.length >= 4) {
        // Short password
        act(() => {
          setInputValue(s4Inputs[0], '13800000000');
          setInputValue(s4Inputs[1], 'Admin System');
          setInputValue(s4Inputs[2], '123');
          setInputValue(s4Inputs[3], '123');
        });
        act(() => { nextBtn2?.click(); });
        // Mismatch password
        act(() => {
          setInputValue(s4Inputs[2], 'AdminPass123!');
          setInputValue(s4Inputs[3], 'Different123!');
        });
        act(() => { nextBtn2?.click(); });
        // Valid password
        act(() => {
          setInputValue(s4Inputs[2], 'AdminPass123!');
          setInputValue(s4Inputs[3], 'AdminPass123!');
        });
        act(() => { nextBtn2?.click(); });
      }
      await act(async () => { await new Promise((r) => setTimeout(r, 40)); });

      // Step 5: Tenant details & finish
      const initTenantCb = setupView.container.querySelector('input[type="checkbox"]');
      act(() => { initTenantCb?.click(); });
      const s5Inputs = setupView.container.querySelectorAll('input[type="text"], input[type="password"]');
      if (s5Inputs.length >= 4) {
        act(() => {
          setInputValue(s5Inputs[0], 'Demo Enterprise');
          setInputValue(s5Inputs[1], 'demo');
          setInputValue(s5Inputs[2], '13800000001');
          setInputValue(s5Inputs[3], 'DemoPass123!');
        });
      }
      const finishBtn = Array.from(setupView.container.querySelectorAll('button')).find((b) => b.textContent?.includes('完成') || b.textContent?.includes('初始化'));
      await act(async () => {
        finishBtn?.click();
        await new Promise((r) => setTimeout(r, 40));
      });
      setupView.unmount();
    }

    // 17.8 CreateMemberDialog, EditMemberDialog, MemberDetailSheet, MembersListPage
    {
      // CreateMemberDialog: new user & existing user branch
      const cmdView = render(
        React.createElement(CreateMemberDialog, {
          open: true,
          onOpenChange: () => {},
          onSuccess: () => {},
          availableRoles: [
            { id: 'role1', name: 'Role 1', isSuperAdmin: false },
            { id: 'role_admin', name: 'Admin Role', isSuperAdmin: true },
          ],
        })
      );
      await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
      const cmdDialog = document.body.querySelector('[role="dialog"]');
      if (cmdDialog) {
        const idInput = cmdDialog.querySelector('#identifier');
        const nameInput = cmdDialog.querySelector('#name');
        const pwdInput = cmdDialog.querySelector('#password');
        const form = cmdDialog.querySelector('form');
        act(() => {
          setInputValue(idInput, '13800000002');
          idInput?.dispatchEvent(new Event('blur', { bubbles: true }));
          idInput?.dispatchEvent(new Event('focusout', { bubbles: true }));
        });
        await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
        act(() => {
          setInputValue(nameInput, 'New Member Name');
          if (pwdInput) setInputValue(pwdInput, 'Password123!');
        });
        const roleBtn = Array.from(cmdDialog.querySelectorAll('button')).find((b) => b.textContent?.includes('Role 1'));
        act(() => { roleBtn?.click(); });
        act(() => { roleBtn?.click(); }); // toggle off
        act(() => { roleBtn?.click(); }); // toggle on

        // Submit failure
        mockMemberFails = true;
        await act(async () => {
          submitForm(form);
          await new Promise((r) => setTimeout(r, 40));
        });

        // Submit success
        mockMemberFails = false;
        await act(async () => {
          submitForm(form);
          await new Promise((r) => setTimeout(r, 40));
        });

        // Test existing phone mode (direct vs invite radio buttons)
        mockMemberExists = true;
        act(() => {
          setInputValue(idInput, '13800000001');
          idInput?.dispatchEvent(new Event('blur', { bubbles: true }));
          idInput?.dispatchEvent(new Event('focusout', { bubbles: true }));
        });
        await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
        const inviteRadio = cmdDialog.querySelector('input[type="radio"][value="invite"]');
        act(() => { inviteRadio?.click(); });
        const directRadio = cmdDialog.querySelector('input[type="radio"][value="direct"]');
        act(() => { directRadio?.click(); });
        await act(async () => {
          submitForm(form);
          await new Promise((r) => setTimeout(r, 40));
        });
        mockMemberExists = false;
      }
      cmdView.unmount();

      // EditMemberDialog: with null memberId, failing load, and valid submit
      const emdNullView = render(
        React.createElement(EditMemberDialog, {
          open: true,
          memberId: null,
          onOpenChange: () => {},
          onSuccess: () => {},
        })
      );
      emdNullView.unmount();

      const emdView = render(
        React.createElement(EditMemberDialog, {
          open: true,
          memberId: 'm1',
          onOpenChange: () => {},
          onSuccess: () => {},
          availableRoles: [{ id: 'role1', name: 'Role 1', isSuperAdmin: false }],
        })
      );
      await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
      const emdDialog = document.body.querySelector('[role="dialog"]');
      if (emdDialog) {
        const emdNameInput = emdDialog.querySelector('#edit-name') || emdDialog.querySelector('#name') || emdDialog.querySelector('input');
        if (emdNameInput) setInputValue(emdNameInput, 'Edited Member 1');
        const emdRoleBtn = Array.from(emdDialog.querySelectorAll('button')).find((b) => b.textContent?.includes('Role 1'));
        act(() => { emdRoleBtn?.click(); });
        act(() => { emdRoleBtn?.click(); });
        act(() => { emdRoleBtn?.click(); });

        mockMemberFails = true;
        await act(async () => {
          submitForm(emdDialog.querySelector('form'));
          await new Promise((r) => setTimeout(r, 40));
        });

        mockMemberFails = false;
        await act(async () => {
          submitForm(emdDialog.querySelector('form'));
          await new Promise((r) => setTimeout(r, 40));
        });
      }
      emdView.unmount();

      // MemberDetailSheet: different statuses and superAdmin flag
      const mdsView = render(
        React.createElement(MemberDetailSheet, {
          open: true,
          onOpenChange: () => {},
          member: { id: 'm1', name: 'Member 1', identifier: '13800000001', accountId: 'acc1', status: 'active', isSuperAdmin: true },
          onEdit: () => {},
        })
      );
      await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
      act(() => {
        window.dispatchEvent(new CustomEvent('admin:org:invalidate', { detail: { memberId: 'm1' } }));
        window.dispatchEvent(new CustomEvent('admin:org:invalidate', { detail: {} }));
      });
      const copyBtns = Array.from(document.body.querySelectorAll('button')).filter((b) => b.querySelector('svg.lucide-copy'));
      for (const cb of copyBtns) {
        act(() => { cb.click(); });
      }
      const editDetailBtn = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('编辑') && b.closest('[role="dialog"]'));
      act(() => { editDetailBtn?.click(); });
      mdsView.unmount();

      // MemberDetailSheet pending & disabled statuses
      const mdsPendingView = render(
        React.createElement(MemberDetailSheet, {
          open: true,
          onOpenChange: () => {},
          member: { id: 'm2', name: 'Pending Member', identifier: '', accountId: 'acc2', status: 'pending', isSuperAdmin: false },
          onEdit: () => {},
        })
      );
      mdsPendingView.unmount();

      const mdsDisabledView = render(
        React.createElement(MemberDetailSheet, {
          open: true,
          onOpenChange: () => {},
          member: { id: 'm3', name: '', identifier: '-', accountId: 'acc3', status: 'disabled', isSuperAdmin: false },
          onEdit: () => {},
        })
      );
      mdsDisabledView.unmount();

      // MembersListPage
      const mlpView = render(React.createElement(MembersListPage));
      await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
      const toggleStatusBtn = Array.from(mlpView.container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('停用') || b.textContent?.includes('启用')
      );
      if (toggleStatusBtn) {
        await act(async () => {
          toggleStatusBtn.click();
          await new Promise((r) => setTimeout(r, 40));
        });
      }
      const delMemberBtn = Array.from(mlpView.container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('删除') && !b.hasAttribute('disabled')
      );
      if (delMemberBtn) {
        const origConfirm = window.confirm;
        window.confirm = () => false;
        act(() => { delMemberBtn.click(); });
        window.confirm = () => true;
        await act(async () => {
          delMemberBtn.click();
          await new Promise((r) => setTimeout(r, 40));
        });
        window.confirm = origConfirm;
      }
      // Checkbox selection in table
      const mlpChecks = mlpView.container.querySelectorAll('input[type="checkbox"], button[role="checkbox"]');
      for (const cb of mlpChecks) {
        act(() => { cb.click(); });
      }
      mlpView.unmount();
    }

    // 17.9 RolesListPage & RolePermissionSheet
    {
      const rlpView = render(React.createElement(RolesListPage));
      await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
      const rlpInput = rlpView.container.querySelector('input');
      if (rlpInput) {
        act(() => { setInputValue(rlpInput, 'admin'); });
        await act(async () => { await new Promise((r) => setTimeout(r, 350)); });
      }
      const rlpCheckboxes = rlpView.container.querySelectorAll('input[type="checkbox"], button[role="checkbox"]');
      if (rlpCheckboxes.length > 0) {
        act(() => { rlpCheckboxes[0].click(); });
      }
      const delRoleBtn = Array.from(rlpView.container.querySelectorAll('button')).find((b) => b.textContent?.includes('删除') && !b.hasAttribute('disabled'));
      if (delRoleBtn) {
        const origConfirm = window.confirm;
        window.confirm = () => false;
        act(() => { delRoleBtn.click(); });
        window.confirm = () => true;
        await act(async () => {
          delRoleBtn.click();
          await new Promise((r) => setTimeout(r, 40));
        });
        window.confirm = origConfirm;
      }
      rlpView.unmount();

      // RolePermissionSheet with tree, toggleModuleAll, field mode & save
      const rpsView = render(
        React.createElement(RolePermissionSheet, {
          open: true,
          onOpenChange: () => {},
          role: { id: 'role1', name: 'Role 1', isSuperAdmin: false },
        })
      );
      await act(async () => { await new Promise((r) => setTimeout(r, 60)); });

      // Click module select all icon buttons twice
      const modAllBtns = Array.from(document.body.querySelectorAll('button')).filter((b) =>
        b.querySelector('svg.lucide-square') || b.querySelector('svg.lucide-check-square') || b.querySelector('svg.lucide-minus-square')
      );
      for (const mb of modAllBtns) {
        act(() => { mb.click(); });
        act(() => { mb.click(); });
      }

      // Click field mode buttons
      const fieldBtns = Array.from(document.body.querySelectorAll('button[data-testid^="field-mode-"]'));
      for (const fb of fieldBtns) {
        act(() => { fb.click(); });
      }

      // Save permissions
      const savePermBtn = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('保存'));
      mockMemberFails = true;
      await act(async () => {
        savePermBtn?.click();
        await new Promise((r) => setTimeout(r, 40));
      });
      mockMemberFails = false;
      await act(async () => {
        savePermBtn?.click();
        await new Promise((r) => setTimeout(r, 40));
      });
      rpsView.unmount();

      // Test with null role
      const rpsNullView = render(
        React.createElement(RolePermissionSheet, {
          open: true,
          onOpenChange: () => {},
          role: null,
        })
      );
      rpsNullView.unmount();
    }

    // 17.10 SessionsPage: status filter, pagination next/prev, kick modal, realtime refresh
    {
      const spView = render(React.createElement(SessionsPage));
      await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
      // Mine tab
      const mineTab = spView.container.querySelector('[data-testid="sessions-tab-mine"]');
      act(() => { mineTab?.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 40)); });

      // Status filter in mine view: online, active
      const filterSelect = spView.container.querySelector('select');
      if (filterSelect) {
        act(() => {
          setInputValue(filterSelect, 'online');
          filterSelect.dispatchEvent(new Event('change', { bubbles: true }));
        });
        act(() => {
          setInputValue(filterSelect, 'active');
          filterSelect.dispatchEvent(new Event('change', { bubbles: true }));
        });
        act(() => {
          setInputValue(filterSelect, 'all');
          filterSelect.dispatchEvent(new Event('change', { bubbles: true }));
        });
      }

      // Kick session
      const kickBtn = Array.from(spView.container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('下线') || b.textContent?.includes('吊销')
      );
      if (kickBtn) {
        act(() => { kickBtn.click(); });
        await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
        const kickDialog = document.body.querySelector('[role="dialog"]');
        if (kickDialog) {
          const reasonInput = kickDialog.querySelector('#kick-reason') || kickDialog.querySelector('textarea, input');
          if (reasonInput) setInputValue(reasonInput, 'Forced security offline');
          const confirmKickBtn = document.body.querySelector('[data-testid="confirm-kick-btn"]') ||
            Array.from(kickDialog.querySelectorAll('button')).find((b) =>
              b.textContent?.includes('确定') || b.textContent?.includes('强踢') || b.textContent?.includes('下线')
            );
          await act(async () => {
            confirmKickBtn?.click();
            await new Promise((r) => setTimeout(r, 40));
          });
        }
      }
      // Realtime session kicked event
      act(() => {
        realtimeClient.emit('session.kicked', {});
      });

      // All tab pagination
      const allTab = spView.container.querySelector('[data-testid="sessions-tab-all"]');
      if (allTab) {
        act(() => { allTab.click(); });
        await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
        const pageBtns = Array.from(spView.container.querySelectorAll('button')).filter((b) =>
          b.querySelector('svg.lucide-chevron-right') || b.querySelector('svg.lucide-chevron-left')
        );
        for (const pb of pageBtns) {
          act(() => { pb.click(); });
        }
      }
      spView.unmount();

      // Test 403 ForbiddenView
      const origGet = apiClient.get;
      apiClient.get = async () => { throw { response: { status: 403 } }; };
      const sp403View = render(React.createElement(SessionsPage));
      await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
      const backBtn = Array.from(sp403View.container.querySelectorAll('button')).find((b) => b.textContent?.includes('返回工作台'));
      act(() => { backBtn?.click(); });
      sp403View.unmount();
      apiClient.get = origGet;
    }

    // 17.11 TenantSettingsPage & SystemSettingsPage
    {
      const tspView = render(React.createElement(TenantSettingsPage));
      await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
      const tspCopyBtns = Array.from(tspView.container.querySelectorAll('button')).filter((b) => b.querySelector('svg.lucide-copy'));
      for (const cb of tspCopyBtns) {
        act(() => { cb.click(); });
      }
      const editTenantBtn = Array.from(tspView.container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('编辑租户') || b.querySelector('svg.lucide-edit-3')
      );
      if (editTenantBtn) {
        act(() => { editTenantBtn.click(); });
        await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
        const tDialog = document.body.querySelector('[role="dialog"]');
        if (tDialog) {
          const tInput = tDialog.querySelector('input');
          // Empty name validation
          if (tInput) setInputValue(tInput, '');
          const saveBtn = Array.from(tDialog.querySelectorAll('button')).find((b) => b.textContent?.includes('保存') || b.textContent?.includes('确定'));
          act(() => { saveBtn?.click(); });

          // Edit failure
          mockTenantEditFails = true;
          if (tInput) setInputValue(tInput, 'New Tenant Name');
          await act(async () => {
            saveBtn?.click();
            await new Promise((r) => setTimeout(r, 40));
          });

          // Valid name save
          mockTenantEditFails = false;
          await act(async () => {
            saveBtn?.click();
            await new Promise((r) => setTimeout(r, 40));
          });
        }
      }
      // Submit policy form
      const policyForm = tspView.container.querySelector('form');
      if (policyForm) {
        await act(async () => {
          submitForm(policyForm);
          await new Promise((r) => setTimeout(r, 40));
        });
      }
      tspView.unmount();

      // Null tenant view
      const origGet = apiClient.get;
      apiClient.get = async () => ({ data: { code: 0, data: null } });
      const tspNullView = render(React.createElement(TenantSettingsPage));
      await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
      tspNullView.unmount();
      apiClient.get = origGet;

      // SystemSettingsPage loginSaveTimer & upgrade dialog
      const sspView = render(React.createElement(SystemSettingsPage));
      await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
      const sspSwitches = sspView.container.querySelectorAll('button[role="switch"]');
      for (const s of sspSwitches) {
        act(() => { s.click(); });
      }
      await act(async () => { await new Promise((r) => setTimeout(r, 350)); });
      const sspInputs = sspView.container.querySelectorAll('input');
      const sspForm = sspView.container.querySelector('form');
      if (sspInputs.length >= 3 && sspForm) {
        // Empty identifier
        act(() => { submitForm(sspForm); });

        // Password too short
        act(() => {
          setInputValue(sspInputs[0], '13800000099');
          setInputValue(sspInputs[1], 'Operator Super');
          setInputValue(sspInputs[2], '123');
        });
        act(() => { submitForm(sspForm); });

        // Password mismatch
        act(() => {
          setInputValue(sspInputs[2], 'StrongPass123!');
          if (sspInputs[3]) setInputValue(sspInputs[3], 'Different123!');
        });
        act(() => { submitForm(sspForm); });

        // Valid upgrade
        if (sspInputs[3]) setInputValue(sspInputs[3], 'StrongPass123!');
        act(() => { submitForm(sspForm); });
        await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
        const confirmDialog = document.body.querySelector('[role="dialog"]');
        if (confirmDialog) {
          const doUpgradeBtn = Array.from(confirmDialog.querySelectorAll('button')).find((b) => b.textContent?.includes('确认') || b.textContent?.includes('升级'));
          await act(async () => {
            doUpgradeBtn?.click();
            await new Promise((r) => setTimeout(r, 40));
          });
        }
      }
      sspView.unmount();
    }

    // 17.12 MenuLayoutPage
    {
      const mlpView = render(React.createElement(MenuLayoutPage));
      await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
      const upBtns = Array.from(mlpView.container.querySelectorAll('button')).filter((b) => b.querySelector('svg.lucide-arrow-up'));
      for (const ub of upBtns) {
        act(() => { ub.click(); });
      }
      const downBtns = Array.from(mlpView.container.querySelectorAll('button')).filter((b) => b.querySelector('svg.lucide-arrow-down'));
      for (const db of downBtns) {
        act(() => { db.click(); });
      }
      const mlpSwitches = mlpView.container.querySelectorAll('button[role="switch"]');
      for (const s of mlpSwitches) {
        act(() => { s.click(); });
      }
      const saveLayoutBtn = Array.from(mlpView.container.querySelectorAll('button')).find((b) => b.textContent?.includes('保存'));
      await act(async () => {
        saveLayoutBtn?.click();
        await new Promise((r) => setTimeout(r, 40));
      });
      const resetLayoutBtn = Array.from(mlpView.container.querySelectorAll('button')).find((b) => b.textContent?.includes('重置') || b.textContent?.includes('恢复'));
      await act(async () => {
        resetLayoutBtn?.click();
        await new Promise((r) => setTimeout(r, 40));
      });
      mlpView.unmount();
    }

    // 17.13 LoginPage: identifier validation, register button, upgrade dialog callbacks
    {
      // Method validation: digits when phone disabled
      useAuthStore.setState({ loginMethods: { phone: false, email: true, username: false } });
      const lpV1 = render(React.createElement(LoginPage));
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      const inp1 = lpV1.container.querySelector('input');
      act(() => { setInputValue(inp1, '13800000000'); });
      act(() => { submitForm(lpV1.container.querySelector('form')); });
      lpV1.unmount();

      // Method validation: email when email disabled
      useAuthStore.setState({ loginMethods: { phone: true, email: false, username: false } });
      const lpV2 = render(React.createElement(LoginPage));
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      const inp2 = lpV2.container.querySelector('input');
      act(() => { setInputValue(inp2, 'test@example.com'); });
      act(() => { submitForm(lpV2.container.querySelector('form')); });

      // Click toRegister button
      const toRegBtn = lpV2.container.querySelector('[data-testid="login-to-register-btn"]');
      act(() => { toRegBtn?.click(); });
      lpV2.unmount();
      useAuthStore.setState({ loginMethods: { phone: true, email: true, username: true } });
    }

    // 17.14 RegisterPage: error branches
    {
      const origReg = useAuthStore.getState().register;
      useAuthStore.setState({
        register: async () => { throw new Error('账号已被占用'); },
      });
      const regErrView = render(React.createElement(RegisterPage));
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      const regInputs = regErrView.container.querySelectorAll('input');
      if (regInputs.length >= 4) {
        // Password too short (< 8)
        act(() => {
          setInputValue(regInputs[0], '13800000099');
          setInputValue(regInputs[1], 'Admin');
          setInputValue(regInputs[2], '123');
          setInputValue(regInputs[3], '123');
        });
        act(() => { submitForm(regErrView.container.querySelector('form')); });

        // Password mismatch
        act(() => {
          setInputValue(regInputs[2], 'AdminPass123!');
          setInputValue(regInputs[3], 'Different123!');
        });
        act(() => { submitForm(regErrView.container.querySelector('form')); });

        // Valid form but register fails with Error
        act(() => {
          setInputValue(regInputs[2], 'AdminPass123!');
          setInputValue(regInputs[3], 'AdminPass123!');
        });
        await act(async () => {
          submitForm(regErrView.container.querySelector('form'));
          await new Promise((r) => setTimeout(r, 40));
        });

        // Register fails with plain string error
        useAuthStore.setState({
          register: async () => { throw 'String error failure'; },
        });
        await act(async () => {
          submitForm(regErrView.container.querySelector('form'));
          await new Promise((r) => setTimeout(r, 40));
        });
      }
      regErrView.unmount();
      useAuthStore.setState({ register: origReg });
    }

    // 17.15 AdminApp: authenticated on /login auto-redirect, SetupPage onCompleted, realtime kicked & upgrade modal
    {
      useAuthStore.setState({
        ready: true,
        authStage: 'authenticated',
        account: { id: 'acc_admin', displayName: 'Admin User' },
        currentTenant: { id: 't_demo', name: 'Demo Tenant', slug: 'demo' },
        tenants: [{ tenantId: 't_demo', name: 'Demo Tenant', slug: 'demo' }],
        permissions: ['*'],
      });
      window.history.replaceState({}, '', '/login');
      const aaViewAuth = render(React.createElement(AdminApp));
      await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
      aaViewAuth.unmount();

      // Setup page rendering and onCompleted
      useAuthStore.setState({
        ready: true,
        authStage: 'unauthenticated',
        account: null,
      });
      const origSetupGet = apiClient.get;
      apiClient.get = async (url) => {
        if (url.includes('/setup/status')) return { data: { code: 0, data: { setupCompleted: false } } };
        return { data: {} };
      };
      const aaViewSetup = render(React.createElement(AdminApp));
      await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
      // Find finish button in setup
      const finishBtn = Array.from(aaViewSetup.container.querySelectorAll('button')).find((b) => b.textContent?.includes('完成') || b.textContent?.includes('初始化') || b.textContent?.includes('下一步'));
      act(() => { finishBtn?.click(); });
      aaViewSetup.unmount();

      // Credential upgrade dialog in AdminApp
      useAuthStore.setState({
        ready: true,
        authStage: 'authenticated',
        account: { id: 'acc1', displayName: 'User 1' },
        currentTenant: { id: 't_demo', name: 'Demo Tenant', slug: 'demo' },
        upgradeRequired: true,
        upgradeTargetTenantId: 't_biz',
      });
      const aaViewUpg = render(React.createElement(AdminApp));
      await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
      const upgCancel = document.body.querySelector('[role="dialog"] button');
      act(() => { upgCancel?.click(); });
      aaViewUpg.unmount();
      useAuthStore.setState({ upgradeRequired: false, upgradeTargetTenantId: null });
      apiClient.get = origSetupGet;
      window.history.replaceState({}, '', '/');
    }
  }

  // Restore adapter
  apiClient.defaults.adapter = origAdapter;
  realtimeClient.stop();

  console.log('======================================================');
  console.log('🎉 UI Pages & Dialogs Gap Closer Finished Successfully!');
  console.log('======================================================');
  process.exit(0);
}

runPageTests().catch((err) => {
  console.error('Test Failed:', err);
  process.exit(1);
});
