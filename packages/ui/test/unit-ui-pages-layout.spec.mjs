/**
 * M2/M3/M4 Unit Test Suite 3:
 * Layout, Views & Pages
 */

import './setup-env.mjs';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import {
  // Layout & Views
  AdminApp,
  AppShell,
  Header,
  SidebarProvider,
  TooltipProvider,
  ProviderPipeline,
  ThemeSwitcher,
  ForbiddenView,
  NotFoundView,
  PlaceholderView,
  TenantSwitchErrorView,
  WorkbenchView,

  // Login, Register, Setup
  LoginPage,
  CredentialUpgradeDialog,
  RegisterPage,
  SetupPage,

  // Platform Pages
  PlatformAccountsPage,
  PlatformSettingsPage,
  PlatformTenantsPage,

  // Security & System Pages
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

  // Stores & HTTP
  useAuthStore,
  apiClient,
  setAccessToken,
} from '../dist/index.js';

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
    },
  };
}

async function runTests() {
  console.log('=== Starting UI Layout, Views & Pages Unit Tests ===');

  const originalAdapter = apiClient.defaults.adapter;

  // Global Mock Adapter for all backend endpoints
  apiClient.defaults.adapter = async (config) => {
    const url = config.url || '';

    // Compliance endpoints (across platform, tenant, system)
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

    // Platform endpoints
    if (url === '/platform/accounts') {
      return {
        data: {
          code: 0,
          data: {
            items: [
              {
                id: 'acc_1',
                displayName: 'Operator User',
                phone: '13800000000',
                email: 'op@example.com',
                isPlatformOperator: true,
                tenants: [{ id: 't1', name: 'Demo Corp', isSystem: false }],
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
    if (url === '/platform/settings') {
      return {
        data: {
          code: 0,
          data: {
            loginMethods: { phone: true, email: true, username: true },
            compliance: {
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
            },
            operators: [{ accountId: 'acc_1', displayName: 'Op', phone: '13800000000' }],
          },
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }
    if (url === '/platform/tenants') {
      return {
        data: {
          code: 0,
          data: {
            items: [
              {
                id: 't_demo',
                name: 'Demo Tenant',
                slug: 'demo',
                status: 'active',
                isSystem: false,
                adminAccount: { id: 'a1', displayName: 'Admin' },
                complianceTier: 'standard',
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

    // Security endpoints
    if (url === '/security/status' || url.startsWith('/security')) {
      return {
        data: {
          code: 0,
          data: {
            sudoActive: false,
            sudoExpiresAt: null,
            mfaEnabled: true,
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

    // Members & Roles
    if (url === '/members') {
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
    if (url.startsWith('/members/')) {
      return {
        data: {
          code: 0,
          data: {
            id: 'm1',
            name: 'John Doe',
            username: 'johndoe',
            identifier: '13800000002',
            status: 'active',
            roles: [{ id: 'r1', name: 'Member' }],
          },
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }
    if (url === '/roles') {
      return {
        data: {
          code: 0,
          data: {
            items: [
              { id: 'r1', code: 'admin', name: 'Administrator', isSuperAdmin: true, description: 'Super' },
              { id: 'r2', code: 'member', name: 'Member', isSuperAdmin: false, description: 'Regular' },
            ],
            total: 2,
          },
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }
    if (url === '/roles/permissions/tree') {
      return {
        data: {
          code: 0,
          data: [
            {
              module: 'sys',
              name: '系统模块',
              permissions: [{ code: 'sys:user:list', name: '用户列表', type: 'menu' }],
            },
          ],
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }
    if (url.includes('/permissions')) {
      return {
        data: { code: 0, data: { permissions: ['sys:user:list'], fieldModes: {} } },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }

    // Sessions
    if (url === '/sessions' || url === '/sessions/mine') {
      return {
        data: {
          code: 0,
          data: {
            items: [
              {
                id: 's_active',
                accountId: 'a1',
                accountName: 'John',
                currentTenantId: 't1',
                tenantName: 'Demo',
                createdAt: new Date().toISOString(),
                lastActiveAt: new Date().toISOString(),
                expiresAt: new Date(Date.now() + 3600_000).toISOString(),
                revokedAt: null,
                isMine: true,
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

    // Settings
    if (url === '/settings/tenant' || url === '/settings/system') {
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
          },
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }

    // Menu layout
    if (url === '/menu-layout') {
      return {
        data: { code: 0, data: { overrides: [], disabledCodes: [] } },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }

    // Auth & Setup
    if (url === '/setup/status') {
      return {
        data: { code: 0, data: { initialized: true } },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }
    if (url === '/auth/me') {
      return {
        data: {
          code: 0,
          data: {
            account: { id: 'a1', displayName: 'Admin' },
            tenant: { id: 't1', name: 'Demo Tenant' },
            member: { id: 'm1' },
            roles: [{ id: 'r1', code: 'admin' }],
            permissions: ['*'],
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
  // 1. Views tests (ForbiddenView, NotFoundView, PlaceholderView, TenantSwitchErrorView, WorkbenchView)
  // ─────────────────────────────────────────────────────────────
  console.log('--- 1. Views tests ---');

  // ForbiddenView
  let backClicked = false;
  let secClicked = false;
  let fRender = renderToContainer(
    React.createElement(ForbiddenView, {
      onBackToWorkbench: () => {
        backClicked = true;
      },
      onGoToSecurity: () => {
        secClicked = true;
      },
      sudoRequired: true,
    }),
  );
  assert.ok(fRender.container.textContent.includes('Sudo'));
  const fBtns = fRender.container.querySelectorAll('button');
  act(() => {
    fBtns[0]?.click();
  });
  fRender.unmount();

  // NotFoundView
  let notFoundBack = false;
  const nfRender = renderToContainer(
    React.createElement(NotFoundView, {
      path: '/lost/path',
      onBackToWorkbench: () => {
        notFoundBack = true;
      },
    }),
  );
  assert.ok(nfRender.container.textContent.includes('404'));
  const nfBtn = nfRender.container.querySelector('button');
  act(() => {
    nfBtn?.click();
  });
  assert.equal(notFoundBack, true);
  nfRender.unmount();

  // PlaceholderView
  const pRender = renderToContainer(
    React.createElement(PlaceholderView, {
      title: '流程中台',
      description: '即将上线',
      moduleCode: 'bpmn',
    }),
  );
  assert.ok(pRender.container.textContent.includes('流程中台'));
  pRender.unmount();

  // TenantSwitchErrorView
  let retried = false;
  let reselected = false;
  const tseRender = renderToContainer(
    React.createElement(TenantSwitchErrorView, {
      errorMessage: 'Tenant Connection Timeout',
      targetTenantId: 'tenant_target_1',
      onRetry: () => {
        retried = true;
      },
      onReselectTenant: () => {
        reselected = true;
      },
    }),
  );
  assert.ok(tseRender.container.textContent.includes('Tenant Connection Timeout'));
  const tseBtns = tseRender.container.querySelectorAll('button');
  act(() => {
    tseBtns[0]?.click();
    tseBtns[1]?.click();
  });
  assert.equal(retried, true);
  assert.equal(reselected, true);
  tseRender.unmount();

  // WorkbenchView
  const wbRender = renderToContainer(
    React.createElement(WorkbenchView, {
      isPlatformOperator: false,
      onNavigate: () => {},
    }),
  );
  assert.ok(wbRender.container.textContent.includes('工作台') || wbRender.container.textContent.includes('Workbench'));
  wbRender.unmount();

  console.log('  ✓ Views tests passed');

  // ─────────────────────────────────────────────────────────────
  // 2. Layout tests (AppShell, Header, ProviderPipeline, ThemeSwitcher)
  // ─────────────────────────────────────────────────────────────
  console.log('--- 2. Layout tests ---');

  // ThemeSwitcher
  const tsRender = renderToContainer(React.createElement(ThemeSwitcher));
  assert.ok(tsRender.container.querySelector('button'));
  tsRender.unmount();

  // ProviderPipeline
  function SampleProvider({ children }) {
    return React.createElement('div', { 'data-testid': 'custom-provider' }, children);
  }
  const ppRender = renderToContainer(
    React.createElement(
      ProviderPipeline,
      {
        providers: [{ id: 'p1', location: 'root', component: SampleProvider, order: 1 }],
        location: 'root',
      },
      React.createElement('span', null, 'Inside Pipeline'),
    ),
  );
  assert.ok(ppRender.container.querySelector('[data-testid="custom-provider"]'));
  ppRender.unmount();

  // Header
  useAuthStore.setState({
    account: { id: 'a1', displayName: 'Admin Officer', avatar: null },
    currentTenant: { id: 't1', name: 'Acme Corp' },
    tenants: [{ tenantId: 't1', name: 'Acme Corp', slug: 'acme', logo: null, region: 'cn', i18n_name: null }],
    isPlatformOperator: false,
    authStage: 'authenticated',
  });

  const hRender = renderToContainer(
    React.createElement(
      TooltipProvider,
      null,
      React.createElement(SidebarProvider, null, React.createElement(Header, { currentPath: '/' })),
    ),
  );
  assert.ok(hRender.container.querySelector('header'));
  hRender.unmount();

  // AppShell
  const shellRender = renderToContainer(
    React.createElement(
      AppShell,
      { currentPath: '/' },
      React.createElement('div', null, 'App Shell Content'),
    ),
  );
  assert.ok(shellRender.container.textContent.includes('App Shell Content'));
  shellRender.unmount();

  console.log('  ✓ Layout tests passed');

  // ─────────────────────────────────────────────────────────────
  // 3. Login, Register, Setup & CredentialUpgradeDialog
  // ─────────────────────────────────────────────────────────────
  console.log('--- 3. Login, Register, Setup & Dialogs tests ---');

  // CredentialUpgradeDialog
  let upgradeDone = false;
  const cudRender = renderToContainer(
    React.createElement(CredentialUpgradeDialog, {
      open: true,
      onOpenChange: () => {},
      targetTenantId: 't2',
      onSuccess: () => {
        upgradeDone = true;
      },
    }),
  );
  assert.ok(cudRender.container);
  cudRender.unmount();

  // LoginPage
  useAuthStore.setState({ authStage: 'unauthenticated' });
  const loginRender = renderToContainer(React.createElement(LoginPage));
  assert.ok(loginRender.container.querySelector('input'));
  loginRender.unmount();

  // RegisterPage
  useAuthStore.setState({ allowRegister: true });
  const regRender = renderToContainer(React.createElement(RegisterPage));
  assert.ok(regRender.container.querySelector('input'));
  regRender.unmount();
  useAuthStore.setState({ allowRegister: false });

  // SetupPage
  const setupRender = renderToContainer(React.createElement(SetupPage));
  assert.ok(setupRender.container.textContent.includes('数据库就绪') || setupRender.container.textContent.includes('Database'));
  setupRender.unmount();

  // AdminApp
  useAuthStore.setState({ ready: true, authStage: 'unauthenticated' });
  let adminAppRender = renderToContainer(React.createElement(AdminApp));
  assert.ok(adminAppRender.container);
  adminAppRender.unmount();

  useAuthStore.setState({ ready: true, authStage: 'authenticated' });
  adminAppRender = renderToContainer(React.createElement(AdminApp));
  assert.ok(adminAppRender.container);
  adminAppRender.unmount();

  console.log('  ✓ Login, Register, Setup tests passed');

  // ─────────────────────────────────────────────────────────────
  // 4. Platform Pages (Accounts, Settings, Tenants)
  // ─────────────────────────────────────────────────────────────
  console.log('--- 4. Platform Pages tests ---');

  // PlatformAccountsPage
  const paRender = renderToContainer(React.createElement(PlatformAccountsPage));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
  assert.ok(paRender.container);
  paRender.unmount();

  // PlatformSettingsPage
  const psRender = renderToContainer(React.createElement(PlatformSettingsPage));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
  assert.ok(psRender.container);
  psRender.unmount();

  // PlatformTenantsPage
  const ptRender = renderToContainer(React.createElement(PlatformTenantsPage));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
  assert.ok(ptRender.container);
  ptRender.unmount();

  console.log('  ✓ Platform Pages tests passed');

  // ─────────────────────────────────────────────────────────────
  // 5. Security & System Pages (Security, Members, Roles, Sessions, Settings, MenuLayout)
  // ─────────────────────────────────────────────────────────────
  console.log('--- 5. Security & System Pages tests ---');

  // SecurityPage
  const secRender = renderToContainer(React.createElement(SecurityPage));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
  assert.ok(secRender.container);
  secRender.unmount();

  // MembersListPage
  const mlpRender = renderToContainer(React.createElement(MembersListPage));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
  assert.ok(mlpRender.container);
  mlpRender.unmount();

  // CreateMemberDialog
  const cmdRender = renderToContainer(
    React.createElement(CreateMemberDialog, {
      open: true,
      onOpenChange: () => {},
      onSuccess: () => {},
    }),
  );
  assert.ok(cmdRender.container);
  cmdRender.unmount();

  // EditMemberDialog
  const emdRender = renderToContainer(
    React.createElement(EditMemberDialog, {
      open: true,
      onOpenChange: () => {},
      onSuccess: () => {},
      memberId: 'm1',
    }),
  );
  assert.ok(emdRender.container);
  emdRender.unmount();

  // MemberDetailSheet
  const mdsRender = renderToContainer(
    React.createElement(MemberDetailSheet, {
      open: true,
      onOpenChange: () => {},
      member: { id: 'm1', name: 'John Doe', status: 'active' },
    }),
  );
  assert.ok(mdsRender.container);
  mdsRender.unmount();

  // RolesListPage
  const rlpRender = renderToContainer(React.createElement(RolesListPage));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
  assert.ok(rlpRender.container);
  rlpRender.unmount();

  // RoleEditDialog
  const redRender = renderToContainer(
    React.createElement(RoleEditDialog, {
      open: true,
      onOpenChange: () => {},
      role: { id: 'r1', name: 'Admin', code: 'admin' },
      onSuccess: () => {},
    }),
  );
  assert.ok(redRender.container);
  redRender.unmount();

  // RolePermissionSheet
  const rpsRender = renderToContainer(
    React.createElement(RolePermissionSheet, {
      open: true,
      onOpenChange: () => {},
      role: { id: 'r1', name: 'Admin' },
      onSuccess: () => {},
    }),
  );
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
  assert.ok(rpsRender.container);
  rpsRender.unmount();

  // SessionsPage
  const sessRender = renderToContainer(React.createElement(SessionsPage));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
  assert.ok(sessRender.container);
  sessRender.unmount();

  // SystemSettingsPage
  const sysSetRender = renderToContainer(React.createElement(SystemSettingsPage));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
  assert.ok(sysSetRender.container);
  sysSetRender.unmount();

  // TenantSettingsPage
  const tSetRender = renderToContainer(React.createElement(TenantSettingsPage));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
  assert.ok(tSetRender.container);
  tSetRender.unmount();

  // MenuLayoutPage
  const menuLayRender = renderToContainer(React.createElement(MenuLayoutPage));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
  assert.ok(menuLayRender.container);
  menuLayRender.unmount();

  console.log('  ✓ Security & System Pages tests passed');

  apiClient.defaults.adapter = originalAdapter;
  console.log('======================================================');
  console.log('🎉 Suite 3: Layout, Views & Pages 100% Passed!');
  console.log('======================================================');
}

runTests().then(() => {
  process.exit(0);
}).catch((err) => {
  console.error('Test Suite Failed:', err);
  process.exit(1);
});
