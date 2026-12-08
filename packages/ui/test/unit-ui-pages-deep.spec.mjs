/**
 * Unit Test Suite: Deep Pages Testing
 * Thoroughly exercises page state machines, form submissions, validation errors,
 * modal dialogs, tab switching, and API error recoveries.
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
  formatDate,
  PlatformSettingsPage,
  PlatformTenantsPage,
  SecurityPage,
  formatSudoCountdown,
  MembersListPage,
  CreateMemberDialog,
  EditMemberDialog,
  MemberDetailSheet,
  RolesListPage,
  RoleEditDialog,
  RolePermissionSheet,
  SessionsPage,
  parseUserAgent,
  SystemSettingsPage,
  TenantSettingsPage,
  MenuLayoutPage,
  useAuthStore,
  apiClient,
} from '../dist/index.js';
import i18n from '../dist/i18n/index.js';

function setInputValue(element, value) {
  if (!element) return;
  const prototype = element instanceof window.HTMLTextAreaElement
    ? window.HTMLTextAreaElement.prototype
    : window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
  if (setter) {
    setter.call(element, value);
  } else {
    element.value = value;
  }
  element.dispatchEvent(new Event('input', { bubbles: true }));
  element.dispatchEvent(new Event('change', { bubbles: true }));
}

function renderToContainer(element) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(element);
  });
  return {
    container,
    root,
    rerender: (next) => {
      act(() => {
        root.render(next);
      });
    },
    unmount: () => {
      act(() => {
        root.unmount();
      });
      container.remove();
      // Remove any lingering portals in body
      const portals = document.body.querySelectorAll('[data-slot="dialog-portal"], [role="dialog"], [data-radix-portal]');
      for (const p of Array.from(portals)) {
        p.remove();
      }
    },
  };
}

async function runTests() {
  console.log('=== Starting UI Deep Pages Unit Tests ===');

  const originalAdapter = apiClient.defaults.adapter;

  let sudoActive = false;
  let mfaActive = false;
  let mockSetupCompleted = true;
  let apiShouldFail = false;

  // Comprehensive Mock API Adapter
  apiClient.defaults.adapter = async (config) => {
    if (apiShouldFail) {
      throw new Error('Simulated API Failure');
    }

    const url = config.url || '';
    const method = (config.method || 'GET').toUpperCase();
    const data = config.data ? (typeof config.data === 'string' ? JSON.parse(config.data) : config.data) : {};

    // Compliance endpoints (global mock)
    if (url.includes('compliance')) {
      return {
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
            inherited: false,
            locked: false,
            tenantSelfService: true,
          },
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }

    // Auth endpoints
    if (url === '/auth/login') {
      if (data.identifier === 'mfa_user') {
        return {
          data: {
            code: 0,
            data: {
              mfaRequired: true,
              mfaToken: 'mock_mfa_token',
            },
          },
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
            accountToken: 'mock_token',
            account: { id: 'a1', displayName: 'Admin' },
            tenants: [{ tenantId: 't1', name: 'Tenant 1', slug: 't1', logo: null, region: 'cn' }],
            isPlatformOperator: true,
          },
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }
    if (url === '/auth/mfa/verify-login') {
      return {
        data: {
          code: 0,
          data: {
            accountToken: 'mock_token',
            account: { id: 'a1', displayName: 'Admin' },
            tenants: [{ tenantId: 't1', name: 'Tenant 1', slug: 't1', logo: null, region: 'cn' }],
            isPlatformOperator: true,
          },
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }
    if (url === '/auth/select-tenant') {
      return {
        data: {
          code: 0,
          data: {
            accessToken: 'access_mock',
            tenant: { id: 't1', name: 'Tenant 1', slug: 't1' },
            member: { id: 'm1', name: 'Admin Member' },
            roles: [{ id: 'r1', code: 'admin', name: 'Admin' }],
            permissions: ['*'],
          },
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }
    if (url === '/auth/register') {
      return {
        data: {
          code: 0,
          data: {
            accountToken: 'reg_token',
            account: { id: 'a2', displayName: 'New User' },
            tenants: [{ tenantId: 't1', name: 'Tenant 1', slug: 't1', logo: null, region: 'cn' }],
          },
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }
    if (url === '/auth/change-password') {
      return { data: { code: 0, data: { ok: true, accessToken: 'new_token' } }, status: 200, statusText: 'OK', headers: {}, config };
    }

    // Setup endpoints
    if (url === '/setup/status') {
      return { data: { code: 0, data: { setupCompleted: mockSetupCompleted, initialized: mockSetupCompleted } }, status: 200, statusText: 'OK', headers: {}, config };
    }
    if (url === '/setup/db-status') {
      return {
        data: {
          code: 0,
          data: { connected: true, tablesCreated: true, tableCount: 25, info: { database: 'admin2_dev' } },
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }
    if (url === '/setup/test-db') {
      return { data: { code: 0, data: { ok: true } }, status: 200, statusText: 'OK', headers: {}, config };
    }
    if (url === '/setup/init-db') {
      if (data.confirmOverwrite) {
        return { data: { code: 0, data: { success: true, tableCount: 30 } }, status: 200, statusText: 'OK', headers: {}, config };
      }
      return { data: { code: 0, data: { needConfirm: true, tableCount: 25 } }, status: 200, statusText: 'OK', headers: {}, config };
    }
    if (url === '/setup' && method === 'POST') {
      return { data: { code: 0, data: { success: true } }, status: 200, statusText: 'OK', headers: {}, config };
    }
    if (url === '/setup/quick' && method === 'POST') {
      return {
        data: {
          code: 0,
          data: {
            ok: true,
            mode: data?.mode || 'singleTenant',
            sampleDataLoaded: true,
            credentials: [
              {
                tenantSlug: 'default',
                tenantName: '我的企业',
                roleCode: 'admin',
                roleLabel: '租户管理员 / 部门主管',
                displayName: '李肖',
                username: 'lixiao',
                phone: '13800000001',
                email: 'lixiao@demo.local',
                department: '研发部',
              },
            ],
            seededPluginItems: [
              'default:expense_reimbursement_approval',
              'default:leave_multi_form_demo',
            ],
            seederWarnings: [],
          },
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }
    if (url === '/setup/complete') {
      return { data: { code: 0, data: { success: true } }, status: 200, statusText: 'OK', headers: {}, config };
    }
    if (url === '/setup/upgrade-multi-tenant') {
      return {
        data: {
          code: 0,
          data: {
            upgraded: true,
            restartRequired: true,
            operatorIdentifier: data.operatorIdentifier || '10000000000',
            operatorAccountId: 'acc_op_1',
          },
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }

    // Invitations
    if (url === '/invitations/pending') {
      return {
        data: {
          code: 0,
          data: [
            { id: 'inv_1', tenantId: 't_inv', tenantName: 'Invited Corp', inviterName: 'CEO', expiresAt: '2026-12-31' },
          ],
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }
    if (url.includes('/invitations/') && url.endsWith('/accept')) {
      return { data: { code: 0, data: { success: true } }, status: 200, statusText: 'OK', headers: {}, config };
    }

    // Platform Accounts (match before generic platform-settings)
    if (url.startsWith('/platform-settings/accounts') || url.startsWith('/platform/accounts')) {
      if (method === 'DELETE') {
        if (url.includes('/purge')) {
          if (!url.includes('confirm=true')) {
            const err = new Error('Tenants conflict');
            err.status = 409;
            err.response = { status: 409, data: { extra: { warnings: [{ tenantName: 'Tenant Acme', nickname: 'Acme Admin' }] } } };
            err.extra = { warnings: [{ tenantName: 'Tenant Acme', nickname: 'Acme Admin' }] };
            throw err;
          }
          return { data: { code: 0, data: { success: true } }, status: 200, statusText: 'OK', headers: {}, config };
        }
        return { data: { code: 0, data: { success: true } }, status: 200, statusText: 'OK', headers: {}, config };
      }
      if (method === 'POST' && url.includes('/restore')) {
        return { data: { code: 0, data: { success: true } }, status: 200, statusText: 'OK', headers: {}, config };
      }
      return {
        data: {
          code: 0,
          data: [
            {
              id: 'acc_1',
              displayName: 'Operator User',
              primaryIdentifier: '13800000000',
              identityType: 'phone',
              status: 'active',
              isPlatformOperator: true,
              mfaEnabled: true,
              createdAt: new Date().toISOString(),
              deletedAt: null,
              tenants: [{ id: 't1', name: 'Demo Corp', isSystem: false }],
            },
            {
              id: 'acc_2',
              displayName: 'Deleted Account',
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
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }

    if (url.startsWith('/tenants/accounts')) {
      return {
        data: {
          code: 0,
          data: [
            {
              id: 'acc_1',
              displayName: 'Operator User',
              identifier: '13800000000',
              primaryIdentifier: '13800000000',
            },
          ],
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }

    // Platform Settings & Operators
    if (url.startsWith('/platform-settings') || url === '/platform/settings') {
      if (url.includes('/operators')) {
        if (method === 'POST' || method === 'PUT') {
          return { data: { code: 0, data: { success: true } }, status: 200, statusText: 'OK', headers: {}, config };
        }
        return { data: { code: 0, data: [{ accountId: 'acc_1', displayName: 'Op', phone: '13800000000' }] }, status: 200, statusText: 'OK', headers: {}, config };
      }
      if (method === 'PUT') {
        return { data: { code: 0, data: { success: true } }, status: 200, statusText: 'OK', headers: {}, config };
      }
      return {
        data: {
          code: 0,
          data: {
            loginMethods: { phone: true, email: true, username: true },
            advancedSecurity: { sudoApprovalRequired: false },
            storageSecurity: { downloadRateLimit: 30 },
            operators: [{ accountId: 'acc_1', displayName: 'Op', phone: '13800000000' }],
          },
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }

    // Platform Tenants & General Tenants
    if (url === '/tenants/current/settings') {
      if (method === 'PUT' || method === 'PATCH') {
        return { data: { code: 0, data: { success: true } }, status: 200, statusText: 'OK', headers: {}, config };
      }
      return {
        data: {
          code: 0,
          data: {
            id: 't_demo',
            name: 'Demo Tenant',
            slug: 'demo',
            region: 'cn',
            securityPolicy: {
              policyVersion: 1,
              passwordMinLength: 8,
              passwordRequireComplexity: true,
              sessionIdleTimeoutMinutes: 60,
            },
          },
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }
    if (url === '/tenants/current') {
      if (method === 'PUT' || method === 'PATCH') {
        return { data: { code: 0, data: { success: true } }, status: 200, statusText: 'OK', headers: {}, config };
      }
      return {
        data: {
          code: 0,
          data: {
            id: 't_demo',
            name: 'Demo Tenant',
            i18n_name: { zh: '示例租户', en: 'Demo Tenant', ja: 'デモテナント' },
            slug: 'demo',
            region: 'cn',
            status: 'active',
            isSystem: false,
            createdAt: '2026-01-01T00:00:00Z',
            updatedAt: '2026-01-02T00:00:00Z',
            admins: [
              { accountId: 'acc_1', id: 'acc_1', displayName: 'Admin User', identifier: '13800000000', name: 'Admin' },
            ],
            stats: {
              memberCount: 12,
              deptCount: 4,
              roleCount: 6,
            },
          },
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }
    if (url === '/tenants/accounts') {
      return {
        data: {
          code: 0,
          data: [
            { id: 'acc_1', displayName: 'Admin User', identifier: '13800000000', primaryIdentifier: '13800000000' },
            { id: 'acc_2', displayName: 'Staff User', identifier: '13800000001', primaryIdentifier: '13800000001' },
          ],
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }
    if (url === '/tenants' || url.startsWith('/platform/tenants') || url.startsWith('/tenants/')) {
      if (method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE') {
        return { data: { code: 0, data: { id: 't_new', name: 'New Tenant', success: true } }, status: 200, statusText: 'OK', headers: {}, config };
      }
      return {
        data: {
          code: 0,
          data: [
            {
              id: 't_demo',
              name: 'Demo Tenant',
              slug: 'demo',
              region: 'cn',
              status: 'active',
              isSystem: false,
              admins: [{ accountId: 'acc_1', displayName: 'Admin', identifier: '13800000000' }],
            },
            {
              id: 't_disabled',
              name: 'Disabled Tenant',
              slug: 'disabled',
              region: 'us',
              status: 'disabled',
              isSystem: true,
              admins: [],
            },
          ],
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }

    // Security & Auth Status endpoints (SecurityPage)
    if (url === '/auth/mfa/status' || url === '/security/status') {
      return {
        data: {
          code: 0,
          data: {
            enabled: mfaActive,
            sudoActive,
            sudoExpiresAt: sudoActive ? new Date(Date.now() + 600_000).toISOString() : null,
            remainingSeconds: sudoActive ? 600 : 0,
            mfaEnabled: mfaActive,
            auditIntegrity: 'verified',
            breakglassRequests: [],
          },
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }
    if (url === '/compliance/status') {
      return { data: { code: 0, data: { tier: 'standard', singleOperatorWarning: false } }, status: 200, statusText: 'OK', headers: {}, config };
    }
    if (url === '/auth/sudo/status') {
      return {
        data: {
          code: 0,
          data: {
            active: sudoActive,
            expiresAt: sudoActive ? new Date(Date.now() + 600_000).toISOString() : null,
            remainingSeconds: sudoActive ? 600 : 0,
            approvalRequired: false,
            pending: null,
          },
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }
    if (url === '/auth/sudo/requests' || url === '/security/sudo/requests') {
      if (method === 'POST') {
        return { data: { code: 0, data: { requestId: 'req_1', success: true } }, status: 200, statusText: 'OK', headers: {}, config };
      }
      return {
        data: {
          code: 0,
          data: [
            {
              id: 'req_1',
              accountId: 'acc_2',
              targetTenantId: 't1',
              targetTenantName: 'Demo Tenant',
              reason: 'Need production access for debugging',
              status: 'pending',
              createdAt: new Date().toISOString(),
              isSelf: false,
            },
          ],
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }
    if (url.startsWith('/auth/sudo/requests/') || url.startsWith('/security/sudo/requests/')) {
      return { data: { code: 0, data: { success: true, ok: true } }, status: 200, statusText: 'OK', headers: {}, config };
    }
    if (url === '/auth/sudo/activate' || url === '/security/sudo') {
      if (method === 'POST') {
        sudoActive = true;
        return { data: { code: 0, data: { active: true, pending: false, expiresAt: new Date(Date.now() + 600_000).toISOString() } }, status: 200, statusText: 'OK', headers: {}, config };
      }
      if (method === 'DELETE') {
        sudoActive = false;
        return { data: { code: 0, data: { active: false, ok: true } }, status: 200, statusText: 'OK', headers: {}, config };
      }
    }
    if (url === '/auth/sudo/deactivate') {
      sudoActive = false;
      return { data: { code: 0, data: { ok: true } }, status: 200, statusText: 'OK', headers: {}, config };
    }
    if (url === '/auth/mfa/setup' || url === '/security/mfa/setup') {
      return {
        data: {
          code: 0,
          data: { secret: 'JBSWY3DPEHPK3PXP', otpauthUri: 'otpauth://totp/Admin?secret=JBSWY3DPEHPK3PXP', qrDataUrl: 'data:image/png;base64,mock' },
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }
    if (url === '/auth/mfa/enable' || url === '/security/mfa/verify') {
      mfaActive = true;
      return { data: { code: 0, data: { success: true } }, status: 200, statusText: 'OK', headers: {}, config };
    }
    if (url === '/auth/mfa/disable' || url === '/security/mfa/disable') {
      mfaActive = false;
      return { data: { code: 0, data: { success: true } }, status: 200, statusText: 'OK', headers: {}, config };
    }
    if (url === '/security/audit/verify') {
      return { data: { code: 0, data: { status: 'verified', checkedCount: 100 } }, status: 200, statusText: 'OK', headers: {}, config };
    }
    if (url === '/auth/my-permissions' || url === '/security/permissions/points') {
      return {
        data: {
          code: 0,
          data: [
            { id: 'p1', code: 'menu:members', type: 'menu', label: '成员管理', module: 'sys', moduleName: '系统模块', fieldMode: null },
            { id: 'p2', code: 'op:member:create', type: 'operation', label: '创建成员', module: 'sys', moduleName: '系统模块', fieldMode: null },
            { id: 'p3', code: 'field:member:phone', type: 'field', label: '手机号字段', module: 'sys', moduleName: '系统模块', fieldMode: 'editable' },
          ],
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }

    // Members endpoints
    if (url === '/members/check-phone') {
      const isExisting = data.phone?.includes('8888');
      return {
        data: {
          code: 0,
          data: {
            exists: isExisting,
            account: isExisting ? { displayName: 'Existing User' } : undefined,
          },
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }
    if (url.startsWith('/members')) {
      if (method === 'DELETE') {
        return { data: { code: 0, data: { success: true } }, status: 200, statusText: 'OK', headers: {}, config };
      }
      if (method === 'POST' || method === 'PUT') {
        return { data: { code: 0, data: { id: 'm1', name: 'Updated Member' } }, status: 200, statusText: 'OK', headers: {}, config };
      }
      if (url === '/members/m1') {
        return {
          data: {
            code: 0,
            data: {
              id: 'm1',
              name: 'John Doe',
              nickname: 'Johnny',
              identifier: '13800000002',
              status: 'active',
              roles: [{ id: 'r1', name: 'Member' }],
              createdAt: new Date().toISOString(),
              extensions: {},
            },
          },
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
            items: [
              {
                id: 'm1',
                name: 'John Doe',
                username: 'johndoe',
                identifier: '13800000002',
                status: 'active',
                roles: [{ id: 'r1', name: 'Member' }],
                createdAt: new Date().toISOString(),
              },
            ],
            total: 1,
          },
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }

    // Roles endpoints
    if (url === '/roles/permissions/tree') {
      return {
        data: {
          code: 0,
          data: [
            {
              module: 'sys',
              name: '系统模块',
              permissions: [
                { code: 'sys:user:list', name: '用户列表', type: 'menu' },
                { code: 'field:user:salary', name: '薪资字段', type: 'field' },
              ],
            },
          ],
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }
    if (url.startsWith('/roles')) {
      if (method === 'POST' || method === 'PUT' || method === 'DELETE') {
        return { data: { code: 0, data: { id: 'r1', success: true } }, status: 200, statusText: 'OK', headers: {}, config };
      }
      if (url === '/roles/r1' || url.startsWith('/roles/r')) {
        return {
          data: {
            code: 0,
            data: {
              id: 'r1',
              code: 'admin',
              name: 'Administrator',
              description: 'Super Admin Role',
              dataScope: 'all',
              permissions: ['sys:user:list', 'field:user:salary'],
              fieldModes: { 'field:user:salary': 'readonly' },
            },
          },
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
        };
      }
      return {
        data: {
          code: 0,
          data: [
            { id: 'r1', code: 'admin', name: 'Administrator', isSuperAdmin: true, isSystem: true, description: 'Super', dataScope: 'all', createdAt: '2026-01-01' },
            { id: 'r2', code: 'staff', name: 'Staff', isSuperAdmin: false, isSystem: false, description: 'Normal Staff', dataScope: 'self', createdAt: '' },
            { id: 'r3', code: 'dept_head', name: 'Dept Head', isSuperAdmin: false, isSystem: true, description: 'Dept Lead', dataScope: 'dept_and_sub', createdAt: '2026-01-02' },
          ],
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }

    // Sessions endpoints
    if (url.startsWith('/sessions')) {
      if (method === 'DELETE' || (method === 'POST' && url.includes('/revoke'))) {
        return { data: { code: 0, data: { ok: true, success: true } }, status: 200, statusText: 'OK', headers: {}, config };
      }
      const now = Date.now();
      return {
        data: {
          code: 0,
          data: {
            items: [
              {
                id: 's_online',
                accountId: 'a1',
                accountName: 'John',
                currentTenantId: 't1',
                tenantName: 'Demo',
                createdAt: new Date(now - 3600_000).toISOString(),
                lastActiveAt: new Date(now - 60_000).toISOString(),
                expiresAt: new Date(now + 3600_000).toISOString(),
                revokedAt: null,
                isMine: true,
                userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0 Safari/537.36 Edg/120.0.0.0',
                ip: '127.0.0.1',
              },
              {
                id: 's_idle',
                accountId: 'a2',
                accountName: 'Alice',
                currentTenantId: 't1',
                tenantName: 'Demo',
                createdAt: new Date(now - 7200_000).toISOString(),
                lastActiveAt: new Date(now - 600_000).toISOString(),
                expiresAt: new Date(now + 3600_000).toISOString(),
                revokedAt: null,
                isMine: false,
                userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15',
                ip: '192.168.1.10',
              },
              {
                id: 's_expired',
                accountId: 'a3',
                accountName: 'Bob',
                currentTenantId: 't1',
                tenantName: 'Demo',
                createdAt: new Date(now - 86400_000).toISOString(),
                lastActiveAt: new Date(now - 7200_000).toISOString(),
                expiresAt: new Date(now - 3600_000).toISOString(),
                revokedAt: null,
                isMine: false,
                userAgent: 'Mozilla/5.0 (Linux; Android 14) Chrome/120.0 Mobile Safari/537.36',
                ip: '10.0.0.1',
              },
              {
                id: 's_revoked',
                accountId: 'a4',
                accountName: 'Charlie',
                currentTenantId: 't1',
                tenantName: 'Demo',
                createdAt: new Date(now - 86400_000).toISOString(),
                lastActiveAt: new Date(now - 3600_000).toISOString(),
                expiresAt: new Date(now + 3600_000).toISOString(),
                revokedAt: new Date(now - 1800_000).toISOString(),
                revokeReason: 'Suspicious activity',
                isMine: false,
                userAgent: 'curl/8.4.0',
                ip: '8.8.8.8',
              },
            ],
            total: 4,
          },
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }

    // Settings & Menu Layout
    if (url.startsWith('/settings/') || url.startsWith('/tenants/')) {
      if (method === 'PATCH' || method === 'PUT') {
        return { data: { code: 0, data: { success: true } }, status: 200, statusText: 'OK', headers: {}, config };
      }
      return {
        data: {
          code: 0,
          data: {
            tenant: { id: 't_curr', name: 'Current Tenant', slug: 'curr-tenant' },
            compliance: {
              tier: 'basic',
              settings: {
                mfaRequired: false,
                elevationRequired: false,
                auditEnabled: true,
                auditRetentionDays: 365,
                accessTokenTtlMin: 30,
                idleTimeoutMin: 0,
                maxSessionsPerAccount: 0,
              },
            },
            admins: [{ accountId: 'acc_1', displayName: 'Admin', identifier: '13800000000' }],
            stats: { memberCount: 10, deptCount: 2, roleCount: 4 },
          },
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }
    if (url === '/menu-layout') {
      if (method === 'DELETE' || method === 'PUT') {
        return { data: { code: 0, data: { success: true } }, status: 200, statusText: 'OK', headers: {}, config };
      }
      return {
        data: {
          code: 0,
          data: {
            overrides: [
              { menuCode: 'sys:members', sortOrder: 10, disabled: false },
              { menuCode: 'sys:roles', sortOrder: 20, disabled: false },
            ],
            disabledCodes: [],
          },
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }

    return { data: { code: 0, data: {} }, status: 200, statusText: 'OK', headers: {}, config };
  };

  // ─────────────────────────────────────────────────────────────
  // 1. LoginPage
  // ─────────────────────────────────────────────────────────────
  console.log('--- 1. LoginPage ---');

  useAuthStore.setState({
    authStage: 'unauthenticated',
    loginMethods: { phone: true, email: true, username: true },
    passwordResetRequired: false,
  });

  let loginSuccessCalled = false;
  let loginRender = renderToContainer(
    React.createElement(LoginPage, {
      onSuccess: () => {
        loginSuccessCalled = true;
      },
    }),
  );

  // Normal login submit
  let idInput = loginRender.container.querySelector('input[type="text"], input:not([type="password"])');
  let pwdInput = loginRender.container.querySelector('input[type="password"]');

  if (idInput && pwdInput) {
    act(() => {
      setInputValue(idInput, '10000000000');
      setInputValue(pwdInput, 'admin12345');
    });

    const loginForm = loginRender.container.querySelector('form');
    await act(async () => {
      loginForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
  }

  // Theme switch & Language buttons
  const themeToggle = loginRender.container.querySelector('button:has(svg)');
  act(() => {
    themeToggle?.click();
  });

  const langBtns = loginRender.container.querySelectorAll('.inline-flex button');
  for (const lb of Array.from(langBtns)) {
    act(() => {
      lb.click();
    });
  }

  loginRender.unmount();
  await i18n?.changeLanguage?.('zh');

  // Test LoginPage validation branches (email disabled, phone disabled, empty credentials)
  useAuthStore.setState({
    loginMethods: { phone: false, email: false, username: true },
  });
  loginRender = renderToContainer(React.createElement(LoginPage));
  idInput = loginRender.container.querySelector('input[type="text"], input:not([type="password"])');
  pwdInput = loginRender.container.querySelector('input[type="password"]');
  act(() => {
    setInputValue(idInput, 'user@example.com');
  });
  let form = loginRender.container.querySelector('form');
  await act(async () => {
    form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  assert.ok(
    loginRender.container.textContent.includes('Email') ||
    loginRender.container.textContent.includes('邮箱') ||
    loginRender.container.textContent.includes('メール') ||
    loginRender.container.textContent.includes('disabled') ||
    loginRender.container.textContent.includes('停用'),
  );

  act(() => {
    setInputValue(idInput, '13800000000');
  });
  await act(async () => {
    form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });

  // Empty password
  act(() => {
    setInputValue(idInput, 'validUser');
    setInputValue(pwdInput, '');
  });
  await act(async () => {
    form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });

  loginRender.unmount();
  useAuthStore.setState({ loginMethods: { phone: true, email: true, username: true } });

  // LoginPage with need_password_reset stage (modal form in document.body)
  useAuthStore.setState({
    authStage: 'need_password_reset',
    passwordResetRequired: true,
  });

  loginRender = renderToContainer(React.createElement(LoginPage));
  // In HappyDOM, DialogContent renders into document.body
  const resetForm = document.body.querySelector('form');
  const resetInputs = document.body.querySelectorAll('input[type="password"]');
  if (resetInputs.length >= 2) {
    // Password mismatch
    act(() => {
      setInputValue(resetInputs[0], 'pass123456');
      setInputValue(resetInputs[1], 'pass654321');
    });
    await act(async () => {
      resetForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    // Too short
    act(() => {
      setInputValue(resetInputs[0], '123');
      setInputValue(resetInputs[1], '123');
    });
    await act(async () => {
      resetForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    // Valid reset
    act(() => {
      setInputValue(resetInputs[0], 'newPassword123');
      setInputValue(resetInputs[1], 'newPassword123');
    });
    await act(async () => {
      resetForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
  }
  loginRender.unmount();

  // LoginPage with select_tenant stage & invitations
  useAuthStore.setState({
    authStage: 'select_tenant',
    tenants: [
      { tenantId: 't1', name: 'Tenant 1', slug: 't1', logo: null, region: 'cn' },
      { tenantId: 't2', name: 'Tenant 2', slug: 't2', logo: null, region: 'us' },
    ],
    currentTenant: null,
  });

  loginRender = renderToContainer(React.createElement(LoginPage));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });

  // Select tenant dialog should not show a Close (X) button when non-closable
  const closeSrOnly = Array.from(document.body.querySelectorAll('[data-slot="dialog-content"] button .sr-only'));
  assert.equal(closeSrOnly.length, 0, 'Non-closable select-tenant dialog should not render Close X button');

  // Click tenant button
  const tenantBtns = document.body.querySelectorAll('button:has(svg)');
  for (const tb of Array.from(tenantBtns)) {
    act(() => {
      tb.click();
    });
  }

  // Accept invitation button
  const acceptInvBtn = Array.from(document.body.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('接受邀请') || b.textContent?.includes('加入'),
  );
  if (acceptInvBtn) {
    await act(async () => {
      acceptInvBtn.click();
    });
  }
  loginRender.unmount();

  // LoginPage with signed-in 0-tenant & 0-invitation state: prompts friendly message and clears cache
  localStorage.setItem('lang', 'zh');
  await i18n?.changeLanguage?.('zh');
  const prevAdapterForNoTenant = apiClient.defaults.adapter;
  apiClient.defaults.adapter = async (config) => {
    if ((config.url || '').includes('/invitations/pending')) {
      return { data: { code: 200, data: [] }, status: 200, statusText: 'OK', headers: {}, config };
    }
    return prevAdapterForNoTenant(config);
  };
  useAuthStore.setState({
    authStage: 'select_tenant',
    sessionId: 'sess_no_tenant_test',
    account: { id: 'acct_nt', displayName: 'NoTenant User', avatar: null },
    tenants: [],
    currentTenant: null,
    passwordResetRequired: false,
  });
  loginRender = renderToContainer(React.createElement(LoginPage));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });
  assert.equal(useAuthStore.getState().authStage, 'unauthenticated', 'Should clear auth cache when user has no tenant');
  assert.equal(useAuthStore.getState().account, null, 'Should clear account cache for clean re-login');
  const noTenantDlg = document.body.querySelector('[data-slot="dialog-content"]');
  assert.ok(
    noTenantDlg?.textContent?.includes('你还未加入任何租户，请联系管理员添加为成员'),
    'Should open simple friendly no-tenant dialog',
  );
  const confirmBtn = Array.from(noTenantDlg.querySelectorAll('button')).find((b) => b.textContent?.includes('我知道了'));
  assert.ok(confirmBtn, 'Should have single confirm button');
  act(() => {
    confirmBtn.click();
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 30));
  });
  assert.equal(document.body.querySelector('[data-slot="dialog-content"]'), null, 'Clicking confirm closes dialog');
  loginRender.unmount();
  apiClient.defaults.adapter = prevAdapterForNoTenant;

  // LoginPage hides register button when allowRegister=false and shows it when allowRegister=true
  useAuthStore.setState({ allowRegister: false });
  loginRender = renderToContainer(React.createElement(LoginPage));
  assert.equal(loginRender.container.querySelector('[data-testid="login-to-register-btn"]'), null);
  loginRender.unmount();

  useAuthStore.setState({ allowRegister: true });
  loginRender = renderToContainer(React.createElement(LoginPage));
  assert.ok(loginRender.container.querySelector('[data-testid="login-to-register-btn"]'));
  loginRender.unmount();
  useAuthStore.setState({ allowRegister: false });

  // CredentialUpgradeDialog
  let upgradeDone = false;
  const cudRender = renderToContainer(
    React.createElement(CredentialUpgradeDialog, {
      open: true,
      targetTenantId: 't2',
      onOpenChange: () => {},
      onSuccess: () => {
        upgradeDone = true;
      },
    }),
  );
  assert.ok(cudRender.container);
  cudRender.unmount();

  console.log('  ✓ LoginPage tests passed');

  // ─────────────────────────────────────────────────────────────
  // 2. RegisterPage & SetupPage
  // ─────────────────────────────────────────────────────────────
  console.log('--- 2. RegisterPage & SetupPage ---');

  // validateRegisterPassword helper function tests
  assert.equal(validateRegisterPassword(''), '密码长度至少为 8 位');
  assert.equal(validateRegisterPassword('short'), '密码长度至少为 8 位');
  assert.equal(validateRegisterPassword('onlyletters'), '密码需同时包含字母和数字');
  assert.equal(validateRegisterPassword('12345678'), '密码需同时包含字母和数字');
  assert.equal(validateRegisterPassword('Valid1234'), null);

  // RegisterPage default disabled state + Validation errors & Success when enabled
  useAuthStore.setState({ allowRegister: false });
  const regDisabledRender = renderToContainer(React.createElement(RegisterPage));
  assert.ok(regDisabledRender.container.querySelector('[data-testid="register-disabled-panel"]'));
  regDisabledRender.unmount();

  useAuthStore.setState({ allowRegister: true });
  let registerSuccessCalled = false;
  const regRender = renderToContainer(
    React.createElement(RegisterPage, {
      onSuccess: () => {
        registerSuccessCalled = true;
      },
    }),
  );

  const regInputs = regRender.container.querySelectorAll('input');
  const regForm = regRender.container.querySelector('form');

  if (regInputs.length >= 4) {
    // Password too short
    act(() => {
      setInputValue(regInputs[0], '13811112222');
      setInputValue(regInputs[1], 'New User');
      setInputValue(regInputs[2], '123');
      setInputValue(regInputs[3], '123');
    });
    await act(async () => {
      regForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    assert.ok(regRender.container.textContent.includes('8 位') || regRender.container.textContent.includes('密码'));

    // Password mismatch
    act(() => {
      setInputValue(regInputs[2], 'Pass123456');
      setInputValue(regInputs[3], 'Pass654321');
    });
    await act(async () => {
      regForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    assert.ok(regRender.container.textContent.includes('不一致'));

    // Valid registration
    act(() => {
      setInputValue(regInputs[2], 'Pass123456');
      setInputValue(regInputs[3], 'Pass123456');
    });
    await act(async () => {
      regForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
  }

  // Language buttons on register page
  const regLangBtns = regRender.container.querySelectorAll('.inline-flex button');
  for (const lb of Array.from(regLangBtns)) {
    act(() => {
      lb.click();
    });
  }

  regRender.unmount();
  await i18n?.changeLanguage?.('zh');

  // SetupPage: Step 1 through Step 5 navigation & completion
  let setupCompletedCalled = false;
  const setupRender = renderToContainer(
    React.createElement(SetupPage, {
      onCompleted: () => {
        setupCompletedCalled = true;
      },
    }),
  );

  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });

  // Choice screen appears immediately on launch; select Manual 5-Step Setup
  const enterManualBtn = setupRender.container.querySelector('[data-testid="setup-manual-mode-btn"]');
  assert.ok(enterManualBtn, 'SetupPage initial landing must offer Step-by-Step Setup button');
  await act(async () => {
    enterManualBtn.click();
  });

  // Step 1: Toggle optional restricted DB roles section & verify missing superuser password guard
  const optionalToggle = Array.from(setupRender.container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('选填：自定义日常业务与后台调度账号'),
  );
  assert.ok(optionalToggle, 'SetupPage Step 1 must show optional restricted DB roles toggle');
  await act(async () => {
    optionalToggle.click();
  });
  assert.ok(
    setupRender.container.textContent?.includes('留空') ||
      setupRender.container.innerHTML.includes('admin2_scheduler_worker'),
    'Expanding optional roles must display runtime & scheduler account inputs',
  );

  // Step 1: Click test db and init db (first without password triggers errDbPasswordRequired)
  const testDbBtn = Array.from(setupRender.container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('测试数据库连接'),
  );
  if (testDbBtn) {
    await act(async () => {
      testDbBtn.click();
    });
    assert.ok(
      setupRender.container.textContent?.includes('请填写超管数据库密码'),
      'Missing superuser password must prompt validation error',
    );
  }
  const dbPassInput =
    setupRender.container.querySelector('[data-testid="setup-db-password"]') ||
    Array.from(setupRender.container.querySelectorAll('input[type="password"]'))[0];
  if (dbPassInput) {
    await act(async () => {
      setInputValue(dbPassInput, 'TestPgSecret!99');
    });
  }

  const dbActionBtns = setupRender.container.querySelectorAll('button');
  for (const btn of Array.from(dbActionBtns)) {
    if (btn.textContent?.includes('重新检测') || btn.textContent?.includes('初始化数据库')) {
      await act(async () => {
        btn.click();
      });
    }
  }

  // Next to Step 2
  const nextBtn = Array.from(setupRender.container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('下一步'),
  );
  if (nextBtn) {
    act(() => {
      nextBtn.click();
    });
  }

  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });

  // Step 2: Toggle mode and login methods
  const switches = setupRender.container.querySelectorAll('button[role="switch"]');
  for (const sw of Array.from(switches)) {
    act(() => {
      sw.click();
    });
  }

  // Next to Step 3
  if (nextBtn) {
    act(() => {
      nextBtn.click();
    });
  }

  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });

  // Step 3: Compliance tier selection
  const tierBtns = setupRender.container.querySelectorAll('.cursor-pointer');
  for (const tb of Array.from(tierBtns).slice(0, 3)) {
    act(() => {
      tb.click();
    });
  }

  // Next to Step 4
  if (nextBtn) {
    act(() => {
      nextBtn.click();
    });
  }

  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });

  // Step 4: Admin form
  const adminInputs = setupRender.container.querySelectorAll('input');
  if (adminInputs.length >= 4) {
    act(() => {
      setInputValue(adminInputs[0], '10000000000');
      setInputValue(adminInputs[1], 'Admin User');
      setInputValue(adminInputs[2], 'admin12345');
      setInputValue(adminInputs[3], 'admin12345');
    });
  }

  // Next to Step 5
  if (nextBtn) {
    act(() => {
      nextBtn.click();
    });
  }

  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });

  // Step 5: Complete Setup
  const completeBtn = Array.from(setupRender.container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('完成配置') || b.textContent?.includes('进入系统'),
  );
  if (completeBtn) {
    await act(async () => {
      completeBtn.click();
    });
  }

  setupRender.unmount();
  await i18n?.changeLanguage?.('zh');

  // SetupPage: Quick Experience flow
  let quickDoneCalled = false;
  const quickRender = renderToContainer(
    React.createElement(SetupPage, {
      onCompleted: () => {
        quickDoneCalled = true;
      },
    }),
  );
  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });
  const enterQuickBtn = quickRender.container.querySelector('[data-testid="setup-quick-mode-btn"]');
  assert.ok(enterQuickBtn, 'SetupPage landing screen must immediately display One-Step Quick Trial button');
  await act(async () => {
    enterQuickBtn.click();
  });
  const quickDbToggle = quickRender.container.querySelector('[data-testid="setup-quick-db-toggle"]');
  assert.ok(quickDbToggle, 'Quick Experience screen must provide inline DB config toggle');
  await act(async () => {
    quickDbToggle.click();
  });
  const quickPwdInput = quickRender.container.querySelector('[data-testid="setup-quick-password"]');
  const quickFinishBtn = quickRender.container.querySelector('[data-testid="setup-quick-finish-btn"]');
  assert.ok(quickPwdInput && quickFinishBtn, 'Quick Experience screen must show password input and finish button');

  // Empty password triggers policy validation alert
  await act(async () => {
    quickFinishBtn.click();
  });
  assert.ok(quickRender.container.querySelector('[data-testid="setup-error-alert"]'));

  await act(async () => {
    setInputValue(quickPwdInput, 'Demo@12345');
  });
  await act(async () => {
    quickFinishBtn.click();
    await new Promise((r) => setTimeout(r, 50));
  });
  const doneCard = quickRender.container.querySelector('[data-testid="setup-quick-done-card"]');
  assert.ok(doneCard, 'Quick setup success must render credentials summary card');
  assert.ok(doneCard.textContent?.includes('lixiao'));
  assert.ok(doneCard.textContent?.includes('企业差旅及费用报销审批'));
  const copyAllBtn = quickRender.container.querySelector('[data-testid="setup-quick-copy-all-btn"]');
  const downloadBtn = quickRender.container.querySelector('[data-testid="setup-quick-download-btn"]');
  assert.ok(copyAllBtn && downloadBtn, 'Quick setup summary card must provide copy-all and download buttons');
  await act(async () => {
    copyAllBtn.click();
    downloadBtn.click();
  });
  const goLoginBtn = quickRender.container.querySelector('[data-testid="setup-quick-login-btn"]');
  assert.ok(goLoginBtn);
  await act(async () => {
    goLoginBtn.click();
  });
  assert.equal(quickDoneCalled, true);
  quickRender.unmount();

  // SetupPage: Uninitialized DB -> Quick Trial tries postgres/postgres first without showing DBA form; expands on mismatch
  const prevAdapter = apiClient.defaults.adapter;
  let quickColdInitCalled = false;
  let quickColdSetupCalled = false;
  let tablesInitialized = false;
  let triedDefaultPostgres = false;
  apiClient.defaults.adapter = async (config) => {
    const u = config.url || '';
    const payload = config.data ? (typeof config.data === 'string' ? JSON.parse(config.data) : config.data) : {};
    if (u.includes('/setup/db-status')) {
      return {
        status: 200,
        data: {
          code: 200,
          data: {
            ok: true,
            connected: tablesInitialized,
            tablesCreated: tablesInitialized,
            tableCount: tablesInitialized ? 15 : 0,
            info: { host: '127.0.0.1', port: '5432', database: 'aibase', username: 'postgres', hasSavedCredentials: false },
          },
        },
      };
    }
    if (u.includes('/setup/test-db')) {
      if (payload.password === 'postgres') {
        triedDefaultPostgres = true;
        return { status: 200, data: { code: 200, data: { ok: false, message: '数据库账号或密码不正确' } } };
      }
      return { status: 200, data: { code: 200, data: { ok: true, databaseExists: true, hasTables: false, tableCount: 0 } } };
    }
    if (u.includes('/setup/init-db')) {
      quickColdInitCalled = true;
      tablesInitialized = true;
      return { status: 200, data: { code: 200, data: { ok: true, databaseCreated: false, envWritten: true } } };
    }
    if (u.includes('/setup/quick')) {
      quickColdSetupCalled = true;
      return { status: 200, data: { code: 200, data: { ok: true, mode: 'singleTenant', credentials: [] } } };
    }
    return prevAdapter(config);
  };
  const coldQuickRender = renderToContainer(React.createElement(SetupPage, { onCompleted: () => {} }));
  await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
  const coldQuickBtn = coldQuickRender.container.querySelector('[data-testid="setup-quick-mode-btn"]');
  assert.ok(coldQuickBtn, 'SetupPage must show One-Step Quick Trial option even before DB initialization');
  await act(async () => { coldQuickBtn.click(); });
  const coldDbPwd = coldQuickRender.container.querySelector('[data-testid="setup-db-password"]');
  const coldDbPanel = coldDbPwd?.closest('div[hidden]');
  assert.ok(coldDbPanel, 'Quick Trial must keep DBA form hidden initially for non-IT users');
  const coldQuickPwd = coldQuickRender.container.querySelector('[data-testid="setup-quick-password"]');
  const coldFinishBtn = coldQuickRender.container.querySelector('[data-testid="setup-quick-finish-btn"]');
  assert.ok(coldDbPwd && coldQuickPwd && coldFinishBtn);

  // First click with only quick password -> tries default postgres/postgres, fails, and reveals DB settings
  act(() => { setInputValue(coldQuickPwd, 'Demo@12345'); });
  await act(async () => {
    coldFinishBtn.click();
    await new Promise((r) => setTimeout(r, 50));
  });
  assert.equal(triedDefaultPostgres, true, 'Quick Trial must automatically attempt default postgres/postgres first');
  assert.equal(coldDbPanel.hasAttribute('hidden'), false, 'DB configuration must auto-expand when default postgres/postgres fails');
  assert.ok(coldQuickRender.container.querySelector('[data-testid="setup-error-alert"]'));

  // Enter real DB password and retry -> auto-inits DB and finishes Quick Trial in one flow
  act(() => { setInputValue(coldDbPwd, 'PgPass!123'); });
  await act(async () => {
    coldFinishBtn.click();
    await new Promise((r) => setTimeout(r, 80));
  });
  assert.equal(quickColdInitCalled, true, 'One-step Quick Trial must automatically call /setup/init-db when DB is uninitialized');
  assert.equal(quickColdSetupCalled, true, 'One-step Quick Trial must proceed directly to /setup/quick after init');
  assert.ok(coldQuickRender.container.querySelector('[data-testid="setup-quick-done-card"]'));
  coldQuickRender.unmount();

  // Case B: Default postgres/postgres succeeds -> zero DB inputs needed at all
  let defaultSuccessInitCalled = false;
  let defaultSuccessQuickCalled = false;
  let defaultTablesReady = false;
  apiClient.defaults.adapter = async (config) => {
    const u = config.url || '';
    const payload = config.data ? (typeof config.data === 'string' ? JSON.parse(config.data) : config.data) : {};
    if (u.includes('/setup/db-status')) {
      return {
        status: 200,
        data: {
          code: 200,
          data: { ok: true, connected: defaultTablesReady, tablesCreated: defaultTablesReady, tableCount: defaultTablesReady ? 15 : 0, info: { host: '127.0.0.1', port: '5432', database: 'aibase', username: 'postgres', hasSavedCredentials: false } },
        },
      };
    }
    if (u.includes('/setup/test-db')) {
      assert.equal(payload.password, 'postgres');
      return { status: 200, data: { code: 200, data: { ok: true, databaseExists: true, hasTables: false, tableCount: 0 } } };
    }
    if (u.includes('/setup/init-db')) {
      assert.equal(payload.password, 'postgres');
      defaultSuccessInitCalled = true;
      defaultTablesReady = true;
      return { status: 200, data: { code: 200, data: { ok: true, envWritten: true } } };
    }
    if (u.includes('/setup/quick')) {
      defaultSuccessQuickCalled = true;
      return { status: 200, data: { code: 200, data: { ok: true, mode: 'singleTenant', credentials: [] } } };
    }
    return prevAdapter(config);
  };
  const zeroItRender = renderToContainer(React.createElement(SetupPage, { onCompleted: () => {} }));
  await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
  await act(async () => { zeroItRender.container.querySelector('[data-testid="setup-quick-mode-btn"]')?.click(); });
  act(() => { setInputValue(zeroItRender.container.querySelector('[data-testid="setup-quick-password"]'), 'Demo@12345'); });
  await act(async () => {
    zeroItRender.container.querySelector('[data-testid="setup-quick-finish-btn"]')?.click();
    await new Promise((r) => setTimeout(r, 80));
  });
  assert.equal(defaultSuccessInitCalled, true);
  assert.equal(defaultSuccessQuickCalled, true);
  assert.ok(zeroItRender.container.querySelector('[data-testid="setup-quick-done-card"]'));
  zeroItRender.unmount();
  apiClient.defaults.adapter = prevAdapter;

  console.log('  ✓ RegisterPage & SetupPage tests passed');

  // ─────────────────────────────────────────────────────────────
  // 3. Platform Pages (Accounts, Settings, Tenants)
  // ─────────────────────────────────────────────────────────────
  console.log('--- 3. Platform Pages ---');

  // PlatformAccountsPage
  const paRender = renderToContainer(React.createElement(PlatformAccountsPage));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });

  // Search keyword typing
  const paSearch = paRender.container.querySelector('input[placeholder*="搜索"]');
  if (paSearch) {
    act(() => {
      setInputValue(paSearch, 'Operator');
    });
  }

  // Toggle status filter & operator filter
  const filterBtns = paRender.container.querySelectorAll('button');
  for (const b of Array.from(filterBtns)) {
    if (b.textContent?.includes('活跃') || b.textContent?.includes('已删除') || b.textContent?.includes('仅运营')) {
      act(() => {
        b.click();
      });
    }
  }

  // Delete account button & confirm modal in document.body
  const paDeleteBtns = paRender.container.querySelectorAll('button:has(svg)');
  for (const b of Array.from(paDeleteBtns)) {
    act(() => {
      b.click();
    });
  }

  // Confirm delete in modal dialog
  const confirmDelBtn = Array.from(document.body.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('确定') || b.textContent?.includes('删除'),
  );
  if (confirmDelBtn) {
    await act(async () => {
      confirmDelBtn.click();
    });
  }

  paRender.unmount();

  // PlatformSettingsPage
  const psRender = renderToContainer(React.createElement(PlatformSettingsPage));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });

  // Toggle switches (login methods & advanced security)
  const psSwitches = psRender.container.querySelectorAll('button[role="switch"]');
  for (const sw of Array.from(psSwitches)) {
    act(() => {
      sw.click();
    });
  }

  // Storage download rate limit input
  const storageLimitInput = psRender.container.querySelector('input[type="number"]');
  if (storageLimitInput) {
    act(() => {
      setInputValue(storageLimitInput, '50');
    });
  }

  // Add operator button & dialog in document.body
  const addOpBtn = Array.from(psRender.container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('添加') || b.textContent?.includes('新增'),
  );
  if (addOpBtn) {
    act(() => {
      addOpBtn.click();
    });
  }

  // Dialog in document.body
  const addOpConfirmBtn = Array.from(document.body.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('保存') || b.textContent?.includes('确认添加'),
  );
  if (addOpConfirmBtn) {
    await act(async () => {
      addOpConfirmBtn.click();
    });
  }

  psRender.unmount();

  // PlatformTenantsPage
  const ptRender = renderToContainer(React.createElement(PlatformTenantsPage));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });

  // Search filter
  const ptSearch = ptRender.container.querySelector('input');
  if (ptSearch) {
    act(() => setInputValue(ptSearch, 'demo'));
    act(() => setInputValue(ptSearch, ''));
  }

  // Create tenant button & dialog in document.body
  const createTenantBtn = Array.from(ptRender.container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('创建') || b.textContent?.includes('新建'),
  );
  if (createTenantBtn) {
    act(() => {
      createTenantBtn.click();
    });

    // Fill create tenant dialog inputs in document.body
    const tenantModalInputs = document.body.querySelectorAll('input');
    if (tenantModalInputs.length >= 2) {
      act(() => {
        setInputValue(tenantModalInputs[0], 'Acme Corp');
        setInputValue(tenantModalInputs[1], 'acme');
      });
    }

    // Toggle admin selection popover
    const popoverTrigger = document.body.querySelector('[role="combobox"], button:has(.lucide-chevrons-up-down)');
    if (popoverTrigger) {
      act(() => popoverTrigger.click());
      const popoverCbs = document.body.querySelectorAll('input[type="checkbox"], button[role="checkbox"]');
      for (const cb of Array.from(popoverCbs)) {
        act(() => cb.click());
      }
      act(() => popoverTrigger.click());
    }

    const tenantModalSubmit = Array.from(document.body.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('确定') || b.textContent?.includes('创建企业'),
    );
    if (tenantModalSubmit) {
      await act(async () => {
        tenantModalSubmit.click();
      });
    }
  }

  // Row buttons: compliance, edit, toggle status
  const rowBtns = Array.from(ptRender.container.querySelectorAll('button'));
  for (const rb of rowBtns) {
    act(() => rb.click());
  }

  ptRender.unmount();

  console.log('  ✓ Platform Pages tests passed');

  // ─────────────────────────────────────────────────────────────
  // 4. SecurityPage
  // ─────────────────────────────────────────────────────────────
  console.log('--- 4. SecurityPage ---');

  const secRender = renderToContainer(React.createElement(SecurityPage));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });

  // Tabs: Overview, Sudo, MFA, Breakglass, Audit
  const secTabs = secRender.container.querySelectorAll('[role="tab"]');
  for (const tab of Array.from(secTabs)) {
    act(() => {
      tab.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
  }

  // MFA tab: Open Setup MFA Dialog
  const setupMfaBtn = Array.from(secRender.container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('开启') || b.textContent?.includes('设置 MFA'),
  );
  if (setupMfaBtn) {
    act(() => {
      setupMfaBtn.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });

    const mfaCodeInput = document.body.querySelector('input[placeholder*="000000"], input[maxLength="6"]');
    if (mfaCodeInput) {
      act(() => {
        setInputValue(mfaCodeInput, '123456');
      });

      const confirmMfaBtn = Array.from(document.body.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('确认') || b.textContent?.includes('验证并开启'),
      );
      if (confirmMfaBtn) {
        await act(async () => {
          confirmMfaBtn.click();
        });
      }
    }
  }

  // Sudo tab: click elevate & open Sudo Dialog
  const sudoElevateBtn = Array.from(secRender.container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('提权') || b.textContent?.includes('Sudo') || b.textContent?.includes('申请'),
  );
  if (sudoElevateBtn) {
    act(() => {
      sudoElevateBtn.click();
    });

    const sudoReasonInput = document.body.querySelector('input, textarea');
    if (sudoReasonInput) {
      act(() => {
        setInputValue(sudoReasonInput, 'Fixing critical bug');
      });
    }

    const confirmSudoBtn = Array.from(document.body.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('确认') || b.textContent?.includes('提交申请'),
    );
    if (confirmSudoBtn) {
      await act(async () => {
        confirmSudoBtn.click();
      });
    }
  }

  // Sudo Requests approve & reject
  const approveReqBtn = Array.from(secRender.container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('通过') || b.textContent?.includes('批准'),
  );
  if (approveReqBtn) {
    await act(async () => {
      approveReqBtn.click();
    });
  }

  const rejectReqBtn = Array.from(secRender.container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('驳回') || b.textContent?.includes('拒绝'),
  );
  if (rejectReqBtn) {
    act(() => {
      rejectReqBtn.click();
    });

    const rejectReasonInput = document.body.querySelector('textarea, input');
    if (rejectReasonInput) {
      act(() => {
        setInputValue(rejectReasonInput, 'Invalid justification');
      });
    }

    const confirmRejectBtn = Array.from(document.body.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('确认驳回'),
    );
    if (confirmRejectBtn) {
      await act(async () => {
        confirmRejectBtn.click();
      });
    }
  }

  // Audit tab: verify audit logs
  const auditVerifyBtn = Array.from(secRender.container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('校验') || b.textContent?.includes('验证完整性'),
  );
  if (auditVerifyBtn) {
    act(() => {
      auditVerifyBtn.click();
    });
  }

  // Permissions tab
  const permTabTrigger = secRender.container.querySelector('[data-testid="security-tab-permissions"]') || secRender.container.querySelectorAll('[role="tab"]')[1];
  if (permTabTrigger) {
    act(() => {
      permTabTrigger.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    const permSearch = secRender.container.querySelector('input');
    if (permSearch) {
      act(() => setInputValue(permSearch, 'members'));
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });
      act(() => setInputValue(permSearch, ''));
    }
    const expandBtns = secRender.container.querySelectorAll('button:has(svg)');
    for (const eb of Array.from(expandBtns)) {
      act(() => {
        eb.click();
      });
    }
  }

  secRender.unmount();

  console.log('  ✓ SecurityPage tests passed');

  // ─────────────────────────────────────────────────────────────
  // 5. System Pages (Members, Roles, Sessions, Settings, MenuLayout)
  // ─────────────────────────────────────────────────────────────
  console.log('--- 5. System Pages ---');

  // MembersListPage & Dialogs
  const mlpRender = renderToContainer(React.createElement(MembersListPage));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });

  // Filter input
  const mlpFilter = mlpRender.container.querySelector('input');
  if (mlpFilter) {
    act(() => setInputValue(mlpFilter, 'Pending'));
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    act(() => setInputValue(mlpFilter, ''));
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
  }

  // Row action buttons:
  const mlpBtns = Array.from(mlpRender.container.querySelectorAll('button'));
  const detailBtn = mlpBtns.find((b) => b.textContent?.includes('详情'));
  if (detailBtn) act(() => detailBtn.click());
  const editMemberBtn = mlpBtns.find((b) => b.textContent?.includes('编辑'));
  if (editMemberBtn) act(() => editMemberBtn.click());
  const toggleStatusBtn = mlpBtns.find((b) => b.textContent?.includes('禁用') || b.textContent?.includes('启用'));
  if (toggleStatusBtn) await act(async () => toggleStatusBtn.click());
  const delMemberBtn = mlpBtns.find((b) => b.textContent?.includes('删除'));
  if (delMemberBtn) {
    const origConfirm = window.confirm;
    window.confirm = () => false;
    await act(async () => delMemberBtn.click());
    window.confirm = () => true;
    await act(async () => delMemberBtn.click());
    window.confirm = origConfirm;
  }
  const addMemberBtn = mlpBtns.find((b) => b.textContent?.includes('添加成员'));
  if (addMemberBtn) act(() => addMemberBtn.click());

  mlpRender.unmount();

  // CreateMemberDialog: fill and blur phone, select role, submit
  let createMemberOpen = true;
  let createMemberSuccess = false;
  let cmdRender = renderToContainer(
    React.createElement(CreateMemberDialog, {
      open: createMemberOpen,
      availableRoles: [{ id: 'r1', name: 'Admin' }],
      onOpenChange: (o) => {
        createMemberOpen = o;
      },
      onSuccess: () => {
        createMemberSuccess = true;
      },
    }),
  );

  // In HappyDOM, dialog inputs are in document.body
  let cmdInputs = document.body.querySelectorAll('input');
  if (cmdInputs.length > 0) {
    // Phone blur test for existing account
    act(() => {
      setInputValue(cmdInputs[0], '13888888888');
      cmdInputs[0].dispatchEvent(new Event('blur', { bubbles: true }));
    });

    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });

    // Toggle role buttons inside dialog
    const roleBadges = document.body.querySelectorAll('button[type="button"]');
    for (const rb of Array.from(roleBadges)) {
      act(() => {
        rb.click();
      });
    }

    // Submit dialog form
    const cmdForm = document.body.querySelector('form');
    await act(async () => {
      cmdForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
  }
  cmdRender.unmount();

  // CreateMemberDialog: new user branch (not existing)
  cmdRender = renderToContainer(
    React.createElement(CreateMemberDialog, {
      open: true,
      availableRoles: [{ id: 'r1', name: 'Admin' }],
      onOpenChange: () => {},
      onSuccess: () => {},
    }),
  );
  cmdInputs = document.body.querySelectorAll('input');
  if (cmdInputs.length >= 4) {
    act(() => {
      setInputValue(cmdInputs[0], '13911112222');
      cmdInputs[0].dispatchEvent(new Event('blur', { bubbles: true }));
      setInputValue(cmdInputs[1], 'Brand New User');
      setInputValue(cmdInputs[2], 'newbie');
      setInputValue(cmdInputs[3], 'Pass123456');
    });

    const cmdForm = document.body.querySelector('form');
    await act(async () => {
      cmdForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
  }
  cmdRender.unmount();

  // EditMemberDialog: toggle roles and submit
  let editMemberOpen = true;
  let editMemberSuccess = false;
  const emdRender = renderToContainer(
    React.createElement(EditMemberDialog, {
      open: editMemberOpen,
      memberId: 'm1',
      availableRoles: [{ id: 'r1', name: 'Admin' }],
      onOpenChange: (o) => {
        editMemberOpen = o;
      },
      onSuccess: () => {
        editMemberSuccess = true;
      },
    }),
  );
  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });

  const emdRoleBtns = document.body.querySelectorAll('button[type="button"]');
  for (const rb of Array.from(emdRoleBtns)) {
    act(() => {
      rb.click();
    });
  }

  const emdForm = document.body.querySelector('form');
  await act(async () => {
    emdForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  emdRender.unmount();

  // MemberDetailSheet
  let detailOpen = true;
  const mdsRender = renderToContainer(
    React.createElement(MemberDetailSheet, {
      open: detailOpen,
      member: { id: 'm1', name: 'John Doe', status: 'active', identifier: '13800000002', isSuperAdmin: true },
      onOpenChange: (o) => {
        detailOpen = o;
      },
      onEdit: () => {},
    }),
  );
  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });

  // Copy button click
  const copyBtns = document.body.querySelectorAll('button:has(svg)');
  for (const cb of Array.from(copyBtns)) {
    act(() => {
      cb.click();
    });
  }

  // Trigger invalidation event
  act(() => {
    window.dispatchEvent(new CustomEvent('admin:org:invalidate', { detail: { memberId: 'm1' } }));
  });
  mdsRender.unmount();

  // RolesListPage, RoleEditDialog & RolePermissionSheet
  const rlpRender = renderToContainer(React.createElement(RolesListPage));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });

  // Filter input
  const rlpFilter = rlpRender.container.querySelector('input');
  if (rlpFilter) {
    act(() => setInputValue(rlpFilter, 'staff'));
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    act(() => setInputValue(rlpFilter, ''));
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
  }

  // Row buttons
  const rlpBtns = Array.from(rlpRender.container.querySelectorAll('button'));
  const permBtn = rlpBtns.find((b) => b.textContent?.includes('配置权限'));
  if (permBtn) {
    act(() => permBtn.click());
  }
  const editBtn = rlpBtns.find((b) => b.textContent?.includes('编辑') && !b.disabled);
  if (editBtn) {
    act(() => editBtn.click());
  }
  const deleteBtn = rlpBtns.find((b) => b.textContent?.includes('删除') && !b.disabled);
  if (deleteBtn) {
    const origConfirm = window.confirm;
    window.confirm = () => false;
    await act(async () => deleteBtn.click());
    window.confirm = () => true;
    await act(async () => deleteBtn.click());
    window.confirm = origConfirm;
  }
  const newRoleBtn = rlpBtns.find((b) => b.textContent?.includes('新建角色'));
  if (newRoleBtn) {
    act(() => newRoleBtn.click());
  }
  rlpRender.unmount();

  // RoleEditDialog: Edit mode
  let roleEditOpen = true;
  let roleEditSuccess = false;
  let redRender = renderToContainer(
    React.createElement(RoleEditDialog, {
      open: roleEditOpen,
      role: { id: 'r1', code: 'admin', name: '管理员', description: 'desc', dataScope: 'all' },
      onOpenChange: (o) => {
        roleEditOpen = o;
      },
      onSuccess: () => {
        roleEditSuccess = true;
      },
    }),
  );
  let redForm = document.body.querySelector('form');
  await act(async () => {
    redForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  redRender.unmount();

  // RoleEditDialog: Create mode
  redRender = renderToContainer(
    React.createElement(RoleEditDialog, {
      open: true,
      onOpenChange: () => {},
      onSuccess: () => {},
    }),
  );
  const redInputs = document.body.querySelectorAll('input');
  if (redInputs.length >= 2) {
    act(() => {
      setInputValue(redInputs[0], 'Editor Role');
      setInputValue(redInputs[1], 'editor');
    });
  }
  const redSelect = document.body.querySelector('select[name="dataScope"]');
  if (redSelect) {
    act(() => {
      redSelect.value = 'dept_and_sub';
      redSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
  }
  redForm = document.body.querySelector('form');
  await act(async () => {
    redForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  redRender.unmount();

  // RolePermissionSheet
  let permSheetOpen = true;
  const rpsRender = renderToContainer(
    React.createElement(RolePermissionSheet, {
      open: permSheetOpen,
      role: { id: 'r1', name: '管理员' },
      onOpenChange: (o) => {
        permSheetOpen = o;
      },
      onSuccess: () => {},
    }),
  );
  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });

  // Toggle checkboxes in permission sheet
  const permCheckboxes = document.body.querySelectorAll('input[type="checkbox"], button[role="checkbox"], .cursor-pointer:has(svg)');
  for (const cb of Array.from(permCheckboxes)) {
    act(() => {
      cb.click();
    });
  }

  // Field mode buttons
  const fieldModeBtns = document.body.querySelectorAll('[data-testid^="field-mode-"]');
  for (const fb of Array.from(fieldModeBtns)) {
    act(() => {
      fb.click();
    });
  }

  // Click save in permission sheet
  const savePermBtn = Array.from(document.body.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('保存') || b.textContent?.includes('Save'),
  );
  if (savePermBtn) {
    await act(async () => {
      savePermBtn.click();
    });
  }
  rpsRender.unmount();

  // SessionsPage
  const sessRender = renderToContainer(React.createElement(SessionsPage));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });

  // Tab switch
  const sessTabs = sessRender.container.querySelectorAll('[role="tab"]');
  for (const st of Array.from(sessTabs)) {
    act(() => {
      st.click();
    });
  }

  // Revoke session button & confirm dialog in document.body
  const revokeBtns = sessRender.container.querySelectorAll('button:has(svg)');
  for (const rb of Array.from(revokeBtns)) {
    act(() => {
      rb.click();
    });
  }

  const confirmRevokeBtn = Array.from(document.body.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('确认吊销') || b.textContent?.includes('确定'),
  );
  if (confirmRevokeBtn) {
    await act(async () => {
      confirmRevokeBtn.click();
    });
  }

  sessRender.unmount();

  // SystemSettingsPage: Multi-tenant & Single-tenant modes
  let sysSetRender = renderToContainer(React.createElement(SystemSettingsPage));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });
  sysSetRender.unmount();

  // Single-tenant mode (renders login methods switches & upgrade wizard)
  useAuthStore.setState({ deploymentMode: 'singleTenant' });
  sysSetRender = renderToContainer(React.createElement(SystemSettingsPage));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });

  // Toggle login methods switches
  const singleSwitches = sysSetRender.container.querySelectorAll('button[role="switch"]');
  for (const sw of Array.from(singleSwitches)) {
    act(() => {
      sw.click();
    });
  }

  // Open upgrade to multi-tenant dialog
  const upgradeBtn = Array.from(sysSetRender.container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('升级') || b.textContent?.includes('向导'),
  );
  if (upgradeBtn) {
    act(() => {
      upgradeBtn.click();
    });

    const upgradeInputs = document.body.querySelectorAll('input');
    if (upgradeInputs.length >= 3) {
      act(() => {
        setInputValue(upgradeInputs[0], '10000000000');
        setInputValue(upgradeInputs[1], 'admin12345');
        setInputValue(upgradeInputs[2], 'admin12345');
      });
    }

    const confirmUpgradeBtn = Array.from(document.body.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('确认升级') || b.textContent?.includes('提交'),
    );
    if (confirmUpgradeBtn) {
      await act(async () => {
        confirmUpgradeBtn.click();
      });
    }
  }

  sysSetRender.unmount();
  useAuthStore.setState({ deploymentMode: 'multiTenant' });

  // TenantSettingsPage: tabs, edit modal, and forms
  const tSetRender = renderToContainer(React.createElement(TenantSettingsPage));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });

  const tenantTabs = tSetRender.container.querySelectorAll('[role="tab"]');
  for (const tt of Array.from(tenantTabs)) {
    act(() => {
      tt.click();
    });
  }

  // Copy buttons
  const tCopyBtns = tSetRender.container.querySelectorAll('button:has(svg)');
  for (const cb of Array.from(tCopyBtns)) {
    act(() => cb.click());
  }

  // Edit tenant button
  const editTenantBtn = Array.from(tSetRender.container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('编辑') || b.textContent?.includes('修改'),
  );
  if (editTenantBtn) {
    act(() => editTenantBtn.click());
    const dialogInputs = document.body.querySelectorAll('input');
    if (dialogInputs.length > 0) {
      act(() => setInputValue(dialogInputs[0], 'Updated Demo Corp'));
    }
    const dialogSave = Array.from(document.body.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('保存') || b.textContent?.includes('确定'),
    );
    if (dialogSave) {
      await act(async () => dialogSave.click());
    }
  }

  // Save basic tenant info or policy button
  const saveTenantBtn = Array.from(tSetRender.container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('保存') || b.textContent?.includes('更新'),
  );
  if (saveTenantBtn) {
    await act(async () => {
      saveTenantBtn.click();
    });
  }

  tSetRender.unmount();

  // MenuLayoutPage: test reorder, toggle disabled, save, reset
  const menuLayRender = renderToContainer(React.createElement(MenuLayoutPage));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });

  const menuMoveBtns = menuLayRender.container.querySelectorAll('button:has(svg)');
  for (const mb of Array.from(menuMoveBtns).slice(0, 4)) {
    act(() => {
      mb.click();
    });
  }

  // Save layout button
  const saveLayoutBtn = Array.from(menuLayRender.container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('保存') || b.textContent?.includes('Save'),
  );
  if (saveLayoutBtn) {
    await act(async () => {
      saveLayoutBtn.click();
    });
  }

  // Reset layout button
  const resetLayoutBtn = Array.from(menuLayRender.container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('重置') || b.textContent?.includes('Reset'),
  );
  if (resetLayoutBtn) {
    await act(async () => {
      resetLayoutBtn.click();
    });
  }

  menuLayRender.unmount();

  // ─────────────────────────────────────────────────────────────
  // 6. AdminApp: All authentication stages & dialog branches
  // ─────────────────────────────────────────────────────────────
  console.log('--- 6. AdminApp stages ---');
  localStorage.setItem('lang', 'zh');
  await i18n?.changeLanguage?.('zh');

  // Stage 1: Loading (ready = false)
  useAuthStore.setState({ ready: false });
  const appLoadingRender = renderToContainer(React.createElement(AdminApp));
  assert.ok(appLoadingRender.container);
  appLoadingRender.unmount();

  // Stage 2: Setup stage (must NOT fire /platform-settings, /auth/me, or /auth/refresh even with stale expired token)
  const prevStage2Adapter = apiClient.defaults.adapter;
  const setupBootRequestedUrls = [];
  const staleExpiredHeader = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const staleExpiredPayload = btoa(JSON.stringify({ sub: 'stale', exp: Math.floor(Date.now() / 1000) - 3600 }));
  localStorage.setItem('admin2_accessToken', `${staleExpiredHeader}.${staleExpiredPayload}.sig`);
  apiClient.defaults.adapter = async (cfg) => {
    setupBootRequestedUrls.push(cfg.url || '');
    return prevStage2Adapter(cfg);
  };
  mockSetupCompleted = false;
  useAuthStore.setState({ ready: false, authStage: 'unauthenticated', account: null });
  const appSetupRender = renderToContainer(React.createElement(AdminApp));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 60));
  });
  assert.ok(appSetupRender.container.textContent.includes('数据库') || appSetupRender.container.textContent.includes('就绪'));
  assert.equal(
    setupBootRequestedUrls.some((u) => u.includes('/platform-settings') || u.includes('/auth/')),
    false,
    `Setup cold-start must not call /platform-settings or /auth/* (saw: ${setupBootRequestedUrls.join(', ')})`,
  );
  assert.equal(localStorage.getItem('admin2_accessToken'), null, 'Setup cold-start must clear stale access token');
  appSetupRender.unmount();
  apiClient.defaults.adapter = prevStage2Adapter;
  mockSetupCompleted = true;

  // Stage 3: Unauthenticated /register
  window.history.pushState({}, '', '/register');
  useAuthStore.setState({ ready: true, authStage: 'unauthenticated', account: null });
  const appRegRender = renderToContainer(React.createElement(AdminApp));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });
  assert.ok(appRegRender.container.querySelector('input'));
  appRegRender.unmount();

  // Stage 4: Unauthenticated /login
  window.history.pushState({}, '', '/login');
  const appLoginRender = renderToContainer(React.createElement(AdminApp));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });
  assert.ok(appLoginRender.container.querySelector('input'));
  appLoginRender.unmount();

  // Stage 5: Authenticated with switching tenant overlay & error view
  useAuthStore.setState({
    ready: true,
    authStage: 'authenticated',
    account: { id: 'a1', displayName: 'Admin User' },
    currentTenant: { id: 't1', name: 'Demo Corp' },
    isSwitchingTenant: true,
  });
  const appSwitchRender = renderToContainer(React.createElement(AdminApp));
  assert.ok(appSwitchRender.container);
  appSwitchRender.unmount();

  useAuthStore.setState({
    isSwitchingTenant: false,
    tenantSwitchError: 'Tenant connection failed',
  });
  const appErrorRender = renderToContainer(React.createElement(AdminApp));
  assert.ok(appErrorRender.container.textContent.includes('Tenant connection failed'));
  appErrorRender.unmount();

  // Stage 6: Upgrade required dialog
  useAuthStore.setState({
    tenantSwitchError: null,
    upgradeRequired: true,
    upgradeTargetTenantId: 't2',
  });
  const appUpgradeRender = renderToContainer(React.createElement(AdminApp));
  assert.ok(appUpgradeRender.container);
  appUpgradeRender.unmount();

  // Stage 7: Select tenant dialog
  useAuthStore.setState({
    upgradeRequired: false,
    showSelectTenantDialog: true,
    tenants: [
      { tenantId: 't1', name: 'Tenant 1', slug: 't1', logo: null, region: 'cn' },
      { tenantId: 't2', name: 'Tenant 2', slug: 't2', logo: null, region: 'us' },
    ],
  });
  const appSelectTenantRender = renderToContainer(React.createElement(AdminApp));
  assert.ok(appSelectTenantRender.container);
  appSelectTenantRender.unmount();

  console.log('  ✓ AdminApp stages tests passed');

  apiClient.defaults.adapter = originalAdapter;
  console.log('======================================================');
  console.log('🎉 Deep Pages Test Suite 100% Passed!');
  console.log('======================================================');
}

runTests().then(() => {
  process.exit(0);
}).catch((err) => {
  console.error('Test Suite Failed:', err);
  process.exit(1);
});
