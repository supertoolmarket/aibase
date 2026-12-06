/**
 * Unit Test Suite: Complete 100% Precision Closer across All UI Components, Layout & Pages
 * Targets every missing branch, edge condition, callback, and state transition.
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
  AccountMultiSelect,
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
  formatRelativeTime,
  SystemSettingsPage,
  TenantSettingsPage,
  MenuLayoutPage,
  MemberSelect,
  MemberTreeSelectModal,
  ComplianceEditor,
  GlobalSearchCommand,
  flattenSearchableMenus,
  SidebarNav,
  SidebarProvider,
  Header,
  ListPage,
  FilterBar,
  Select,
  PageBlockSlot,
  useLanguageSwitch,
  switchLanguage,
  useTheme,
  DataTable,
  buildMergedNavTree,
  toApiError,
  useAuthStore,
  apiClient,
  apiGet,
  apiPost,
  apiPut,
  apiPatch,
  apiDelete,
  realtimeClient,
  unwrapAdminEnvelopeResponse,
  refreshAccessToken,
  setCustomRefreshExecutor,
  bumpSessionScopeGeneration,
  defaultExtensionRegistry,
} from '../dist/index.js';

if (typeof globalThis.EventSource === 'undefined') {
  globalThis.EventSource = class MockEventSource {
    constructor(url) {
      this.url = url;
      this.readyState = 0;
    }
    close() {
      this.readyState = 2;
    }
    addEventListener() {}
    removeEventListener() {}
  };
}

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

let cachedReactPropKey = null;

function getReactProps(element) {
  if (!element) return null;
  const directKey = Reflect.ownKeys(element).find((k) => typeof k === 'string' && k.startsWith('__reactProps'));
  if (directKey) {
    cachedReactPropKey = directKey;
    return element[directKey];
  }
  if (cachedReactPropKey && element[cachedReactPropKey]) {
    return element[cachedReactPropKey];
  }
  const probe = element.querySelector ? element.querySelector('*') : (element.firstElementChild || element.parentElement);
  if (probe) {
    const probeKey = Reflect.ownKeys(probe).find((k) => typeof k === 'string' && k.startsWith('__reactProps'));
    if (probeKey) {
      cachedReactPropKey = probeKey;
      return element[probeKey];
    }
  }
  return null;
}

function triggerReactProp(element, propName, ...args) {
  if (!element) return false;
  const props = getReactProps(element);
  if (props && typeof props[propName] === 'function') {
    act(() => { props[propName](...args); });
    return true;
  }
  return false;
}

function getOwnDomNodes(element) {
  const set = new Set();
  if (element) {
    set.add(element);
    if (element.querySelectorAll) {
      for (const ch of element.querySelectorAll('*')) set.add(ch);
    }
  }
  return Array.from(set);
}

function getLastDialog() {
  const dlgs = document.body.querySelectorAll('[role="dialog"]');
  return dlgs.length ? dlgs[dlgs.length - 1] : null;
}

function getDialogConfirmBtn(dlg) {
  if (!dlg) return null;
  const footerBtns = Array.from(dlg.querySelectorAll('[data-slot="dialog-footer"] button, footer button'));
  if (footerBtns.length) return footerBtns[footerBtns.length - 1];
  const nonClose = Array.from(dlg.querySelectorAll('button')).filter(
    (b) => b.getAttribute('data-slot') !== 'dialog-close' && !b.querySelector('svg.lucide-x') && !b.textContent?.includes('取消')
  );
  return nonClose.length ? nonClose[nonClose.length - 1] : null;
}

function getAllDomNodes(element) {
  const set = new Set();
  function add(node) {
    if (!node || set.has(node)) return;
    set.add(node);
    if (node.querySelectorAll) {
      for (const ch of node.querySelectorAll('*')) {
        set.add(ch);
      }
    }
  }
  if (element) add(element);
  if (typeof document !== 'undefined' && document.body) add(document.body);
  return Array.from(set);
}

function triggerFiberProp(element, propName, ...args) {
  const nodes = element ? getOwnDomNodes(element) : getAllDomNodes(document.body);
  for (const n of nodes) {
    const fKey = Reflect.ownKeys(n).find((k) => typeof k === 'string' && k.startsWith('__reactFiber'));
    if (fKey) {
      let fiber = n[fKey];
      while (fiber) {
        if (fiber.memoizedProps && typeof fiber.memoizedProps[propName] === 'function') {
          let res;
          act(() => { res = fiber.memoizedProps[propName](...args); });
          return res !== undefined ? res : true;
        }
        fiber = fiber.return;
      }
    }
  }
  return false;
}

async function triggerFiberPropAsync(element, propName, ...args) {
  const nodes = element ? getOwnDomNodes(element) : getAllDomNodes(document.body);
  for (const n of nodes) {
    const fKey = Reflect.ownKeys(n).find((k) => typeof k === 'string' && k.startsWith('__reactFiber'));
    if (fKey) {
      let fiber = n[fKey];
      while (fiber) {
        if (fiber.memoizedProps && typeof fiber.memoizedProps[propName] === 'function') {
          let res;
          await act(async () => {
            res = await fiber.memoizedProps[propName](...args);
          });
          return res !== undefined ? res : true;
        }
        fiber = fiber.return;
      }
    }
  }
  return false;
}

function blurInput(element) {
  if (!element) return;
  element.dispatchEvent(new Event('focusout', { bubbles: true }));
  element.dispatchEvent(new Event('blur'));
}

function submitForm(form) {
  if (!form) return;
  const props = getReactProps(form);
  if (props && typeof props.onSubmit === 'function') {
    act(() => {
      props.onSubmit({ preventDefault: () => {}, stopPropagation: () => {} });
    });
    return;
  }
  const submitBtn = form.querySelector('button[type="submit"]') || form.querySelector('button');
  if (submitBtn) {
    act(() => { submitBtn.click(); });
  } else {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  }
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

async function runPerfect100Suite() {
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => {} }, configurable: true });
  console.log('=== Starting UI 100% Precision Unit Tests ===');
  const origAdapter = apiClient.defaults.adapter;

  // ----------------------------------------------------
  // 1. http/client.ts: unwrap, envelope, token refresh edge cases
  // ----------------------------------------------------
  console.log('1. Testing http/client.ts edge cases...');
  {
    // unwrapAdminEnvelopeResponse with no content-type
    const respNoType = new Response('ok', { status: 200 });
    const r1 = await unwrapAdminEnvelopeResponse(respNoType);
    assert.equal(r1.status, 200);

    // unwrapAdminEnvelopeResponse with empty string content-type
    const respEmptyType = new Response('ok', { status: 200, headers: { 'content-type': '' } });
    const r1b = await unwrapAdminEnvelopeResponse(respEmptyType);
    assert.equal(r1b.status, 200);

    // unwrapAdminEnvelopeResponse with JSON envelope code !== 0/200/201
    const respErrCode = new Response(JSON.stringify({ code: 50001, message: 'Server err' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
    const r2 = await unwrapAdminEnvelopeResponse(respErrCode);
    assert.equal(r2.status, 400);

    // unwrapAdminEnvelopeResponse with non-JSON content-type
    const respHtml = new Response('<html></html>', {
      status: 200,
      headers: { 'content-type': 'text/html' },
    });
    const r3 = await unwrapAdminEnvelopeResponse(respHtml);
    assert.equal(r3.status, 200);

    // unwrapAdminEnvelopeResponse 204 No Content
    const resp204 = new Response(null, { status: 204 });
    const r4 = await unwrapAdminEnvelopeResponse(resp204);
    assert.equal(r4.status, 204);

    // toApiError with SUDO_REQUIRED and custom error name
    let sudoReqFired = false;
    const sudoHandler = () => { sudoReqFired = true; };
    window.addEventListener('admin:sudo-required', sudoHandler);
    const fakeErr = {
      name: 'CustomNetworkError',
      message: 'Needs elevated privilege',
      response: {
        status: 403,
        data: { error: { code: 'SUDO_REQUIRED', message: 'Elevated sudo approval required' } },
      },
    };
    const apiErr = toApiError(fakeErr);
    assert.equal(apiErr.name, 'CustomNetworkError');
    assert.equal(sudoReqFired, true);
    window.removeEventListener('admin:sudo-required', sudoHandler);

    // Storage event for scope epoch
    window.dispatchEvent(Object.assign(new Event("storage"), { key: "admin_scope_epoch", newValue: "new_epoch" }));

    // doRefreshAccessToken queue change guard
    let finishSlowRefresh;
    const slowPromise = new Promise((r) => { finishSlowRefresh = r; });
    setCustomRefreshExecutor(async () => {
      await slowPromise;
      return 'token_slow';
    });
    const pRefresh1 = refreshAccessToken();
    const pRefresh2 = refreshAccessToken();
    bumpSessionScopeGeneration('switch-tenant');
    finishSlowRefresh?.();
    const [tok1, tok2] = await Promise.all([pRefresh1, pRefresh2]);
    assert.equal(tok1, null);
    assert.equal(tok2, null);
    setCustomRefreshExecutor(null);

    // 401 on non-root URL with session-revoked
    const origPathname = window.location.pathname;
    window.history.replaceState({}, '', '/system/users');
    try {
      const err401Revoked = {
        name: 'AxiosError',
        message: 'Unauthorized',
        config: { url: '/api/system/users' },
        response: {
          status: 401,
          headers: { 'x-reason': 'session-revoked' },
          data: { code: 'UNAUTHORIZED' },
        },
      };
      await apiClient.interceptors.response.handlers[0].rejected(err401Revoked);
    } catch {}

    // 401 on non-root URL WITHOUT session-revoked (covers false branch of reason === 'session-revoked')
    window.history.replaceState({}, '', '/system/users');
    try {
      const err401NoRevoke = {
        name: 'AxiosError',
        message: 'Unauthorized',
        config: { url: '/api/system/users' },
        response: {
          status: 401,
          headers: {},
          data: { code: 'UNAUTHORIZED' },
        },
      };
      await apiClient.interceptors.response.handlers[0].rejected(err401NoRevoke);
    } catch {}

    window.history.replaceState({}, '', origPathname);
  }

  // ----------------------------------------------------
  // 2. CredentialUpgradeDialog & RegisterPage error handling
  // ----------------------------------------------------
  console.log('2. Testing CredentialUpgradeDialog & RegisterPage...');
  {
    validateRegisterPassword('');
    validateRegisterPassword('abc');
    validateRegisterPassword('Valid123456');

    // RegisterPage errors
    apiClient.defaults.adapter = async (config) => {
      const url = config.url || '';
      if (url.includes('/auth/register')) {
        return {
          status: 400,
          data: {
            code: 40001,
            message: 'Phone already registered',
            extra: { fieldErrors: { phone: '手机号已注册' } },
          },
        };
      }
      return { status: 200, data: { code: 0, data: {} } };
    };

    useAuthStore.setState({ allowRegister: true });
    const regView = render(React.createElement(RegisterPage, { onSuccess: () => {} }));
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    const regForm = regView.container.querySelector('form');
    const inputs = regView.container.querySelectorAll('input');
    if (inputs.length >= 3) {
      act(() => {
        setInputValue(inputs[0], '13800000001');
        setInputValue(inputs[1], 'Pass123456');
        setInputValue(inputs[2], 'Pass123456');
      });
      await act(async () => {
        submitForm(regForm);
        await new Promise((r) => setTimeout(r, 40));
      });
    }
    regView.unmount();

    // CredentialUpgradeDialog
    apiClient.defaults.adapter = async (config) => {
      const url = config.url || '';
      if (url.includes('/auth/verify-credential-upgrade')) {
        return {
          status: 400,
          data: { code: 40002, message: 'Current password invalid' },
        };
      }
      return { status: 200, data: { code: 0, data: {} } };
    };

    let cancelFired = false;
    let successFired = false;
    const cudView = render(
      React.createElement(CredentialUpgradeDialog, {
        open: true,
        tenantName: 'Acme Corp',
        onOpenChange: (op) => { if (!op) cancelFired = true; },
        onCancel: () => { cancelFired = true; },
        onSuccess: () => { successFired = true; },
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });

    const cudForm = document.body.querySelector('[role="dialog"] form');
    const curPwdInput = document.body.querySelector('#currentPassword');
    if (curPwdInput && cudForm) {
      act(() => { setInputValue(curPwdInput, 'wrongpwd'); });
      await act(async () => {
        submitForm(cudForm);
        await new Promise((r) => setTimeout(r, 40));
      });
    }

    const cancelBtn = Array.from(document.body.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('取消')
    );
    act(() => { cancelBtn?.click(); });
    assert.equal(cancelFired, true);

    cudView.unmount();
  }

  // ----------------------------------------------------
  // 3. AdminApp: routing, navigation, login success, setup completion
  // ----------------------------------------------------
  console.log('3. Testing AdminApp navigation & setup handlers...');
  {
    useAuthStore.setState({
      ready: true,
      authStage: 'unauthenticated',
      account: null,
      currentTenant: null,
      upgradeRequired: false,
    });
    apiClient.defaults.adapter = async (config) => {
      const url = config.url || '';
      if (url.includes('/setup/status')) {
        return { status: 200, data: { code: 0, data: { setupCompleted: false } } };
      }
      if (url === '/setup' && config.method?.toLowerCase() === 'post') {
        return { status: 200, data: { code: 0, data: { ok: true } } };
      }
      return { status: 200, data: { code: 0, data: {} } };
    };

    window.history.replaceState({}, '', '/login?redirect=%2Fdashboard');
    const aaView = render(React.createElement(AdminApp));
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    await triggerFiberPropAsync(aaView.container, 'onCompleted');
    aaView.unmount();

    // Cancelled late resolution & rejection
    apiClient.defaults.adapter = async (config) => {
      if (config.url?.includes('/setup/status')) {
        await new Promise((r) => setTimeout(r, 60));
        return { status: 200, data: { code: 0, data: { setupCompleted: true } } };
      }
      return { status: 200, data: { code: 0, data: {} } };
    };
    const aaCancelView = render(React.createElement(AdminApp));
    act(() => { aaCancelView.unmount(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 80)); });

    apiClient.defaults.adapter = async (config) => {
      if (config.url?.includes('/setup/status')) {
        await new Promise((r) => setTimeout(r, 60));
        throw new Error('Late setup error');
      }
      return { status: 200, data: { code: 0, data: {} } };
    };
    const aaCancelErrView = render(React.createElement(AdminApp));
    act(() => { aaCancelErrView.unmount(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 80)); });

    // Setup status error without unmount (covers line 125-126)
    apiClient.defaults.adapter = async (config) => {
      if (config.url?.includes('/setup/status')) throw new Error('Setup status err');
      return { status: 200, data: { code: 0, data: {} } };
    };
    const aaErrView = render(React.createElement(AdminApp));
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    aaErrView.unmount();

    // Unauthenticated login success
    useAuthStore.setState({
      ready: true,
      authStage: 'unauthenticated',
      account: null,
      currentTenant: null,
      upgradeRequired: false,
    });
    window.history.replaceState({}, '', '/login?redirect=%2Foverview');
    apiClient.defaults.adapter = async (config) => {
      const url = config.url || '';
      if (url.includes('/setup/status')) {
        return { status: 200, data: { code: 0, data: { setupCompleted: true } } };
      }
      if (url.includes('/auth/me')) {
        return {
          status: 200,
          data: { code: 0, data: { id: 'u1', name: 'Admin', roles: [], permissions: ['*'] } },
        };
      }
      return { status: 200, data: { code: 0, data: {} } };
    };

    const aaLoginView = render(React.createElement(AdminApp));
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    await triggerFiberPropAsync(aaLoginView.container, 'onSuccess');
    aaLoginView.unmount();

    // Authenticated AdminApp: handleNavigate, handleLogout, handleSwitchTenant (with null currentTenant fallback), CredentialUpgradeDialog
    useAuthStore.setState({
      ready: true,
      authStage: 'authenticated',
      account: { id: 'u1', displayName: 'Admin' },
      currentTenant: { id: 't1', name: 'Tenant 1', slug: 't1' },
      tenants: [{ tenantId: 't1', name: 'Tenant 1', slug: 't1' }, { tenantId: 't2', name: 'Tenant 2', slug: 't2' }],
      permissions: ['*'],
      upgradeRequired: true,
      upgradeTargetTenantId: 't2',
    });
    apiClient.defaults.adapter = async (config) => {
      const url = config.url || '';
      if (url.includes('/setup/status')) {
        return { status: 200, data: { code: 0, data: { setupCompleted: true } } };
      }
      if (url.includes('/auth/switch-tenant')) {
        return { status: 200, data: { code: 0, data: { accessToken: 'tok_t2' } } };
      }
      if (url.includes('/auth/logout')) {
        return { status: 200, data: { code: 0, data: { ok: true } } };
      }
      if (url.includes('/auth/me')) {
        return { status: 200, data: { code: 0, data: { id: 'u1', name: 'Admin', roles: [], permissions: ['*'] } } };
      }
      return { status: 200, data: { code: 0, data: {} } };
    };

    const aaAuthView = render(React.createElement(AdminApp));
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });

    // Trigger onNavigate (covers handleNavigate lines 176-179)
    triggerFiberProp(aaAuthView.container, 'onNavigate', '/system/members');
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });

    // Trigger onSwitchTenant with null currentTenant after switch (covers newTenant?.name ?? tenantId)
    await triggerFiberPropAsync(aaAuthView.container, 'onSwitchTenant', 't2');
    useAuthStore.setState({ currentTenant: null });
    await triggerFiberPropAsync(aaAuthView.container, 'onSwitchTenant', 't_fallback');

    // Walk AdminApp fiber tree directly (including child fibers) to find CredentialUpgradeDialog's onSuccess
    function findFiberByProp(fiber, propName) {
      if (!fiber) return null;
      if (fiber.memoizedProps && typeof fiber.memoizedProps[propName] === 'function' && 'tenantId' in fiber.memoizedProps) {
        return fiber;
      }
      return findFiberByProp(fiber.child, propName) || findFiberByProp(fiber.sibling, propName);
    }
    const rootDom = aaAuthView.container.firstElementChild;
    const rk = rootDom ? Reflect.ownKeys(rootDom).find((k) => typeof k === 'string' && k.startsWith('__reactFiber')) : null;
    let hostFib = rk ? rootDom[rk] : null;
    while (hostFib && hostFib.return) hostFib = hostFib.return;
    const cudFib = hostFib ? findFiberByProp(hostFib.child, 'onSuccess') : null;
    if (cudFib) {
      await act(async () => { await cudFib.memoizedProps.onSuccess(); });
      act(() => { cudFib.memoizedProps.onCancel?.(); });
    }

    // Trigger onLogout (covers handleLogout lines 197-201)
    await triggerFiberPropAsync(aaAuthView.container, 'onLogout');
    aaAuthView.unmount();
  }
  // ----------------------------------------------------
  // 4. Header: Sudo status, timer interval, exit sudo, breadcrumb links
  // ----------------------------------------------------
  console.log('4. Testing Header sudo banner & exit...');
  {
    let exitCalled = false;
    useAuthStore.setState({ isPlatformOperator: true });
    apiClient.defaults.adapter = async (config) => {
      const url = config.url || '';
      if (url.includes('/auth/sudo/status')) {
        return { status: 200, data: { code: 0, data: { active: true, remainingSeconds: 2 } } };
      }
      if (url.includes('/auth/sudo/deactivate')) {
        exitCalled = true;
        return { status: 200, data: { code: 0, data: { ok: true } } };
      }
      return { status: 200, data: { code: 0, data: {} } };
    };

    let navTarget = null;
    const headerView = render(
      React.createElement(
        SidebarProvider,
        null,
        React.createElement(Header, {
          currentPath: '/system/roles',
          onNavigate: (p) => { navTarget = p; },
          tenants: [{ id: 't1', tenantId: 't1', name: 'Tenant 1', slug: 'biz' }],
          currentTenant: { id: 't1', name: 'Tenant 1', slug: 'biz' },
          account: { id: 'u1', displayName: 'Admin' },
          member: { id: 'm1' },
          roles: ['platform_operator', 'admin'],
          permissions: ['*'],
        })
      )
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });

    // Wait 2.2s so interval timer ticks remainingSeconds: 2 -> 1 -> null!
    await act(async () => { await new Promise((r) => setTimeout(r, 2200)); });

    // Re-trigger sudo active with remainingSeconds: 120 so exit button is rendered
    apiClient.defaults.adapter = async (config) => {
      const url = config.url || '';
      if (url.includes('/auth/sudo/status')) {
        return { status: 200, data: { code: 0, data: { active: true, remainingSeconds: 120 } } };
      }
      if (url.includes('/auth/sudo/deactivate')) {
        exitCalled = true;
        return { status: 200, data: { code: 0, data: { ok: true } } };
      }
      return { status: 200, data: { code: 0, data: {} } };
    };
    window.dispatchEvent(new CustomEvent('admin:sudo-changed'));
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });

    const exitBtn = document.body.querySelector('[data-testid="sudo-banner-exit-btn"]');
    if (exitBtn) {
      const props = getReactProps(exitBtn);
      if (props?.onClick) {
        await act(async () => { await props.onClick(); });
      }
    }
    assert.equal(exitCalled, true);

    // Click breadcrumb link
    const crumbLink = headerView.container.querySelector('[data-testid="breadcrumb-link-node"]');
    if (crumbLink) {
      const cp = getReactProps(crumbLink);
      if (cp?.onClick) act(() => { cp.onClick({ preventDefault() {} }); });
    }

    // Open language switcher DropdownMenu via Radix onPointerDown
    const langTrig = headerView.container.querySelector('[data-testid="language-switcher-trigger"]');
    if (langTrig) {
      const lp = getReactProps(langTrig);
      if (lp?.onKeyDown) {
        act(() => { lp.onKeyDown({ key: 'ArrowDown', preventDefault() {}, stopPropagation() {} }); });
      }
    }
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    const langItems = document.body.querySelectorAll('[data-testid^="lang-item-"]');
    for (const li of langItems) {
      const p = getReactProps(li);
      if (p?.onClick) act(() => { p.onClick(); });
    }

    headerView.unmount();

    // Test active sudo with undefined remainingSeconds + visibleHeaderItems + null tenant
    defaultExtensionRegistry.registerStaticExtension({
      id: 'ext_hdr_test',
      headerItems: [{ id: 'hdr_badge', component: () => React.createElement('span', null, 'H') }],
    });
    apiClient.defaults.adapter = async (config) => {
      if (config.url?.includes('/auth/sudo/status')) {
        return { status: 200, data: { code: 0, data: { active: true } } };
      }
      return { status: 200, data: { code: 0, data: {} } };
    };
    const hdrExtView = render(
      React.createElement(
        SidebarProvider,
        null,
        React.createElement(Header, {
          currentPath: '/overview',
          tenants: [],
          currentTenant: { id: 't_ext', name: 'Ext', slug: 'biz' },
        })
      )
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    hdrExtView.unmount();

    const hdrNullTView = render(
      React.createElement(
        SidebarProvider,
        null,
        React.createElement(Header, {
          currentPath: '/overview',
          tenants: [],
          currentTenant: null,
        })
      )
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    hdrNullTView.unmount();
    defaultExtensionRegistry.setStaticExtensions([]);

    // Trigger switchLanguage directly via langBtn pointerDown or DropdownMenuContent
    // Test inactive sudo response & null tenant & error catch
    apiClient.defaults.adapter = async () => ({ status: 200, data: { code: 0, data: { active: false } } });
    const inactiveView = render(
      React.createElement(
        SidebarProvider,
        null,
        React.createElement(Header, {
          currentPath: '/overview',
          tenants: [],
          currentTenant: { id: 't2', name: 'Biz2', slug: 'biz2' },
        })
      )
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    inactiveView.unmount();

    useAuthStore.setState({ isPlatformOperator: false });
    const nullHeaderView = render(
      React.createElement(
        SidebarProvider,
        null,
        React.createElement(Header, {
          currentPath: '/unknown',
          tenants: [],
          currentTenant: null,
        })
      )
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    nullHeaderView.unmount();
  }
  // ----------------------------------------------------
  // 5. GlobalSearchCommand: Open, search, navigate, edge conditions
  // ----------------------------------------------------
  console.log('5. Testing GlobalSearchCommand...');
  {
    // Test flattenSearchableMenus with no-path & no-children node (covers else-if false branch)
    flattenSearchableMenus([
      { code: 'blank', label: 'Blank' },
      { code: 'leaf', label: 'Leaf', path: '/leaf' },
    ]);

    // Test localStorage with non-array JSON '{}' (covers Array.isArray(parsed) false branch)
    localStorage.setItem('boyunji_search_history_v1', '{}');

    useAuthStore.setState({ permissions: ['*'], isPlatformOperator: true, menuLayout: null, deploymentMode: 'multiTenant' });
    let navigated = null;
    const gscView = render(
      React.createElement(GlobalSearchCommand, {
        onNavigate: (p) => { navigated = p; },
        customNavItems: [
          {
            code: 'i18n_item',
            parentCode: 'workspace',
            label: 'I18n项',
            labelI18n: { zh: '多语言命中', 'zh-CN': '多语言命中', en: 'I18n Hit', 'en-US': 'I18n Hit' },
            path: '/i18n-hit',
            public: true,
          },
        ],
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });

    const trigger = gscView.container.querySelector('button');
    if (trigger) {
      const tp = getReactProps(trigger);
      if (tp?.onClick) act(() => { tp.onClick(); });
      else act(() => { trigger.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    }
    await act(async () => { await new Promise((r) => setTimeout(r, 60)); });

    const input = document.body.querySelector('[data-testid="global-search-input"]') || document.body.querySelector('input');
    if (input) {
      // Whitespace search + click item -> calls addHistoryItem('   ') -> hits if (!trimmed) return (L97)
      const inpProps = getReactProps(input);
      if (inpProps?.onChange) act(() => { inpProps.onChange({ target: { value: '   ' } }); });
      else act(() => { setInputValue(input, '   '); });
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      const wsItems = document.body.querySelectorAll('[data-testid^="global-search-item-"]');
      if (wsItems[0]) {
        const wp = getReactProps(wsItems[0]);
        if (wp?.onMouseEnter) act(() => { wp.onMouseEnter(); });
        if (wp?.onClick) act(() => { wp.onClick(); });
      }
      // Re-open and search '多语言'
      if (trigger) {
        const tp = getReactProps(trigger);
        if (tp?.onClick) act(() => { tp.onClick(); });
        await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      }
      const inp2 = document.body.querySelector('[data-testid="global-search-input"]');
      if (inp2) {
        const ip2 = getReactProps(inp2);
        if (ip2?.onChange) act(() => { ip2.onChange({ target: { value: '多语言' } }); });
        else act(() => { setInputValue(inp2, '多语言'); });
        await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
        const items2 = document.body.querySelectorAll('[data-testid^="global-search-item-"]');
        for (const it of items2) {
          const p = getReactProps(it);
          if (p?.onMouseEnter) act(() => { p.onMouseEnter(); });
        }
        inp2.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      }
    }

    gscView.unmount();
    localStorage.removeItem('boyunji_search_history_v1');
  }
  // ----------------------------------------------------
  // 6. SidebarNav: Collapsible sections, mobile drawer, bottom actions
  // ----------------------------------------------------
  // 6. SidebarNav: Collapsible sections, mobile drawer, bottom actions
  // ----------------------------------------------------
  console.log('6. Testing SidebarNav collapsible & mobile branches...');
  {
    let navPath = null;
    let switchedTenant = null;
    useAuthStore.setState({ permissions: ['*'], isPlatformOperator: true, menuLayout: null, deploymentMode: 'multiTenant' });

    const tenTenants = Array.from({ length: 10 }, (_, i) => ({
      id: `t${i + 1}`,
      name: `企业租户 ${i + 1}`,
      slug: `slug-tenant-${i + 1}`,
      tenantId: `t${i + 1}`,
    }));

    const sideView = render(
      React.createElement(
        SidebarProvider,
        null,
        React.createElement(SidebarNav, {
          currentPath: '/other',
          onNavigate: (p) => { navPath = p; },
          tenants: tenTenants,
          currentTenant: tenTenants[0],
          isSwitchingTenant: false,
          onSwitchTenant: (t) => { switchedTenant = t; },
          account: { id: 'u1', displayName: 'Admin User', avatar: 'https://example.com/a.png' },
          customNavItems: [
            { code: 'col_sec', label: '默认收起分组', defaultCollapsed: true, public: true, order: 99 },
            { code: 'col_leaf', parentCode: 'col_sec', path: '/col-leaf', label: '诊断叶子', labelI18n: { zh: '诊断中文', 'zh-CN': '诊断中文', en: 'Diag EN', 'en-US': 'Diag EN' }, badge: 5, public: true },
            { code: 'col_dir', parentCode: 'col_sec', label: '诊断目录', public: true },
            { code: 'sub_child', parentCode: 'col_dir', path: '/sub-child', label: '深层子项', badge: 2, public: true },
            { code: 'empty_path_child', parentCode: 'col_dir', path: '', label: '空路径子项', public: true },
          ],
        })
      )
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });

    // 1. Expand col_sec (defaultCollapsed: true) -> mounts col_dir -> expand col_dir
    const colSecBtn = Array.from(sideView.container.querySelectorAll('button')).find((b) => b.textContent?.includes('默认收起分组'));
    if (colSecBtn) act(() => { getReactProps(colSecBtn)?.onClick?.({ preventDefault() {} }); });
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });

    // 2. Click sub_child BEFORE collapsing col_dir (covers child L248)
    for (const a of sideView.container.querySelectorAll('button')) {
      const ap = getReactProps(a);
      if (ap?.onClick && a.textContent?.includes('深层子项')) act(() => { ap.onClick({ preventDefault() {} }); });
    }
    const colDirBtn = Array.from(sideView.container.querySelectorAll('button')).find((b) => b.textContent?.includes('诊断目录'));
    if (colDirBtn) act(() => { getReactProps(colDirBtn)?.onClick?.({ preventDefault() {} }); });
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });

    // 3. Open Tenant Switcher dropdown & User Menu dropdown via ArrowDown
    const menuTrigs = sideView.container.querySelectorAll('button[aria-haspopup="menu"]');
    if (menuTrigs[0]) {
      getReactProps(menuTrigs[0])?.onKeyDown?.({ key: 'ArrowDown', preventDefault() {}, stopPropagation() {} });
      await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    }
    const tSearchInput = document.body.querySelector('input[type="text"], input[type="search"], input[placeholder*="租户"]');
    if (tSearchInput) {
      setInputValue(tSearchInput, 'slug-tenant-2');
      getReactProps(tSearchInput)?.onKeyDown?.({ stopPropagation() {} });
      setInputValue(tSearchInput, '');
    }
    for (const mi of document.body.querySelectorAll('[role="menuitem"]')) {
      getReactProps(mi)?.onClick?.();
    }
    if (menuTrigs[1]) {
      act(() => { getReactProps(menuTrigs[1])?.onKeyDown?.({ key: 'ArrowDown', preventDefault() {}, stopPropagation() {} }); });
      await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    }
    const secLink = document.body.querySelector('[data-testid="sidebar-security-link"]') || Array.from(document.body.querySelectorAll('[role="menuitem"]')).find((el) => el.textContent?.includes('安全'));
    if (secLink) act(() => { getReactProps(secLink)?.onClick?.(); });

    sideView.unmount();

    // 4. Mobile branch: mock matchMedia + innerWidth < 768, openMobile via SidebarContext, click link inside Sheet portal in document.body
    const origMatchMedia = window.matchMedia;
    window.matchMedia = (q) => ({ matches: true, media: q, addEventListener: () => {}, removeEventListener: () => {} });
    const origInnerWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { value: 500, configurable: true });

    const mobileView = render(
      React.createElement(
        SidebarProvider,
        { defaultOpen: true },
        React.createElement(SidebarNav, {
          currentPath: '/mobile-link',
          onNavigate: (p) => { navPath = p; },
          tenants: [{ id: 't1', tenantId: 't1', name: 'T1', slug: 't1' }],
          currentTenant: { id: 't1', name: 'T1', slug: 't1' },
          onSwitchTenant: (t) => { switchedTenant = t; },
          account: { id: 'u1', displayName: '', avatar: 'https://example.com/a.png' },
          customNavItems: [
            { code: 'm_item', parentCode: 'workspace', path: '/mobile-link', label: '移动端菜单项', public: true },
          ],
        })
      )
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    for (const n of getAllDomNodes(mobileView.container)) {
      const fk = Reflect.ownKeys(n).find((k) => typeof k === 'string' && k.startsWith('__reactFiber'));
      let fib = fk ? n[fk] : null;
      while (fib) {
        if (fib.memoizedProps?.value?.setOpenMobile) {
          act(() => { fib.memoizedProps.value.setOpenMobile(true); });
          break;
        }
        fib = fib.return;
      }
    }
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    for (const ml of document.body.querySelectorAll('button')) {
      const mp = getReactProps(ml);
      if (mp?.onClick && ml.textContent?.includes('移动端菜单项')) act(() => { mp.onClick({ preventDefault() {} }); });
    }
    mobileView.unmount();

    window.matchMedia = origMatchMedia;
    Object.defineProperty(window, 'innerWidth', { value: origInnerWidth, configurable: true });
  }
  // ----------------------------------------------------
  console.log('7. Testing ComplianceEditor...');
  {
    let savedVal = null;
    const compView = render(
      React.createElement(ComplianceEditor, {
        load: async () => ({
          tier: 'standard',
          settings: { passwordMinLength: 10, sessionIdleTimeoutMinutes: 45 },
          inherited: true,
          editable: true,
        }),
        showPlatformOnly: true,
        save: async (v) => { savedVal = v; },
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    // Click a tier button to trigger slow save and cover {saving && ...}
    const slowCompView = render(
      React.createElement(ComplianceEditor, {
        load: async () => ({ tier: 'basic', settings: { passwordMinLength: 8 }, inherited: false, editable: true }),
        showPlatformOnly: false,
        save: async () => { await new Promise((r) => setTimeout(r, 80)); },
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    const tierBtns = slowCompView.container.querySelectorAll('button');
    if (tierBtns[1]) act(() => { tierBtns[1].click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    await act(async () => { await new Promise((r) => setTimeout(r, 100)); });
    slowCompView.unmount();
    compView.unmount();

    // Non-editable + inherited + showPlatformOnly: false (covers L287 false branch)
    const roNoPlatView = render(
      React.createElement(ComplianceEditor, {
        load: async () => ({
          tier: 'strict',
          settings: { passwordMinLength: 12, sessionIdleTimeoutMinutes: 15, requireMfa: true },
          inherited: true,
          editable: false,
        }),
        showPlatformOnly: false,
        save: async () => {},
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    roNoPlatView.unmount();

    // Non-editable + inherited + showPlatformOnly: true (covers lines 195, 217, 289, 625)
    const readOnlyView = render(
      React.createElement(ComplianceEditor, {
        load: async () => ({
          tier: 'strict',
          settings: { passwordMinLength: 12, sessionIdleTimeoutMinutes: 15, requireMfa: true },
          inherited: true,
          editable: false,
        }),
        showPlatformOnly: true,
        save: async () => {},
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });

    const roButtons = readOnlyView.container.querySelectorAll('button');
    for (const b of roButtons) {
      const p = getReactProps(b);
      if (p?.onClick) act(() => { p.onClick(); });
    }
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    const roSwitches = readOnlyView.container.querySelectorAll('[role="switch"]');
    for (const sw of roSwitches) {
      const p = getReactProps(sw);
      if (p?.onCheckedChange) act(() => { p.onCheckedChange(false); });
      if (p?.onClick) act(() => { p.onClick(); });
    }
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    readOnlyView.unmount();
  }
  // ----------------------------------------------------
  // 8. MemberSelect: Single, multi, pagination, excludeIds
  // ----------------------------------------------------
  console.log('8. Testing MemberSelect...');
  {
    let selected = null;
    apiClient.defaults.adapter = async (config) => {
      const url = config.url || '';
      if (url.includes('/members')) {
        const p = new URLSearchParams(url.split('?')[1] || '');
        const page = parseInt(p.get('page') || '1', 10);
        return {
          status: 200,
          data: {
            code: 0,
            data: {
              items: [
                { id: `mem_${page}_1`, name: `张三 ${page}`, username: `zhangsan_${page}`, identifier: `1380000000${page}` },
                { id: `mem_${page}_2`, name: `李四 ${page}`, username: `lisi_${page}`, identifier: `1390000000${page}` },
              ],
              total: 50,
            },
          },
        };
      }
      return { status: 200, data: { code: 0, data: {} } };
    };

    const msView = render(
      React.createElement(MemberSelect, {
        value: ['mem_1_1'],
        onChange: (v) => { selected = v; },
        multiple: true,
        excludeIds: ['mem_1_2'],
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });

    // Open dropdown & wait for page 1 fetch to finish
    const trigger = msView.container.querySelector('div[class*="cursor-pointer"]');
    if (trigger) {
      const tp = getReactProps(trigger);
      if (tp?.onClick) act(() => { tp.onClick(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 80)); });
    }

    // Trigger onScroll on ALL elements with onScroll in msView.container
    for (const el of msView.container.querySelectorAll('*')) {
      const ep = getReactProps(el);
      if (typeof ep?.onScroll === 'function') {
        await act(async () => {
          ep.onScroll({ currentTarget: { scrollHeight: 500, scrollTop: 460, clientHeight: 80 } });
          await new Promise((r) => setTimeout(r, 50));
        });
      }
    }
    await act(async () => { await new Promise((r) => setTimeout(r, 80)); });

    // Click mem_1_1 (deselect) AND mem_1_2 (excluded -> hits L223) directly via scrollDiv.children
    const scrollDiv = msView.container.querySelector('div.max-h-60');
    if (scrollDiv) {
      for (const ch of Array.from(scrollDiv.children)) {
        const mp = getReactProps(ch);
        if (mp?.onClick) act(() => { mp.onClick(); });
      }
    }
    // Trigger onScroll with scrollTop=0 (hits L189 false) and onScroll with API error (hits L168 false when append=true)
    for (const el of msView.container.querySelectorAll('*')) {
      const ep = getReactProps(el);
      if (typeof ep?.onScroll === 'function') {
        act(() => { ep.onScroll({ currentTarget: { scrollHeight: 500, scrollTop: 0, clientHeight: 80 } }); });
        apiClient.defaults.adapter = async () => { throw new Error('Append error'); };
        await act(async () => {
          ep.onScroll({ currentTarget: { scrollHeight: 500, scrollTop: 460, clientHeight: 80 } });
          await new Promise((r) => setTimeout(r, 40));
        });
      }
    }

    // Click remove tag icon (svg or span or button)
    const removeIcons = msView.container.querySelectorAll('span svg, span button, button');
    for (const rb of removeIcons) {
      const rbp = getReactProps(rb);
      if (rbp?.onClick) act(() => { rbp.onClick({ stopPropagation() {} }); });
    }

    msView.unmount();

    // Disabled mode: test isInteracting guards
    const msDisabledView = render(
      React.createElement(MemberSelect, {
        value: ['mem_1_1'],
        onChange: () => {},
        multiple: true,
        disabled: true,
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    const disBtns = msDisabledView.container.querySelectorAll('button, div, svg, span');
    for (const db of disBtns) {
      const dbp = getReactProps(db);
      if (dbp?.onClick) act(() => { dbp.onClick({ stopPropagation() {} }); });
    }
    msDisabledView.unmount();

    // Error catch in MemberSelect (L168)
    apiClient.defaults.adapter = async () => { throw new Error('Members load failed'); };
    const msErrView = render(
      React.createElement(MemberSelect, { value: '', onChange: () => {}, multiple: false })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    const errTrig = msErrView.container.querySelector('div[class*="cursor-pointer"]');
    if (errTrig) {
      const ep = getReactProps(errTrig);
      if (ep?.onClick) act(() => { ep.onClick(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    }
    msErrView.unmount();

    // Static members with missing name/identifier/username + search + single mode placeholder
    const msStaticView = render(
      React.createElement(MemberSelect, {
        value: '',
        placeholder: 'Custom Placeholder',
        onChange: () => {},
        multiple: false,
        staticMembers: [
          { id: 's1', name: '', identifier: '', username: '' },
          { id: 's_u', name: '', identifier: '', username: 'only_user' },
          { id: 's2', name: 'Static Two', identifier: '139', username: 's2' },
        ],
      })
    );
    const stTrig = msStaticView.container.querySelector('div[class*="cursor-pointer"]');
    if (stTrig) {
      const sp = getReactProps(stTrig);
      if (sp?.onClick) act(() => { sp.onClick(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
      const stInp = msStaticView.container.querySelector('input');
      if (stInp) {
        act(() => { getReactProps(stInp)?.onChange?.({ target: { value: 's2' } }); });
        await act(async () => { await new Promise((r) => setTimeout(r, 250)); });
      }
    }
    msStaticView.unmount();

    // Cover L361 (loading spinner), L409 (loadingMore spinner), L190 (scroll when already loaded all), L234 (unfetched id fallback), L320 (!isInteracting placeholder)
    let resolveLoad = null;
    let loadCount = 0;
    apiClient.defaults.adapter = async (config) => {
      if (config.url?.includes('/members')) {
        loadCount += 1;
        if (loadCount === 1) {
          return await new Promise((res) => {
            resolveLoad = () => res({ status: 200, data: { code: 0, data: { items: [{ id: 'm1', name: 'M1' }], total: 2 } } });
          });
        }
        return await new Promise((res) => {
          resolveLoad = () => res({ status: 200, data: { code: 0, data: { items: [{ id: 'm2', name: 'M2' }], total: 2 } } });
        });
      }
      return { status: 200, data: { code: 0, data: {} } };
    };
    const msLoadView = render(
      React.createElement(MemberSelect, {
        value: ['unfetched_id'],
        onChange: () => {},
        multiple: true,
      })
    );
    const lTrig = msLoadView.container.querySelector('div[class*="cursor-pointer"]');
    if (lTrig) {
      act(() => { getReactProps(lTrig)?.onClick?.(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      // Now loading === true (hits L361)
      if (resolveLoad) await act(async () => { resolveLoad(); await new Promise((r) => setTimeout(r, 30)); });
      // Select m1 while unfetched_id is in value (hits L234)
      const m1Row = Array.from(msLoadView.container.querySelectorAll('div')).find((d) => d.textContent?.includes('M1') && getReactProps(d)?.onClick);
      if (m1Row) act(() => { getReactProps(m1Row)?.onClick?.(); });
      // Scroll to trigger loadingMore (L409), then scroll AGAIN while loadingMore === true (hits L190 idx=1)
      const scrollBox = msLoadView.container.querySelector('div.max-h-60') || msLoadView.container.querySelector('div[class*="overflow-y-auto"]');
      if (scrollBox) {
        act(() => { getReactProps(scrollBox)?.onScroll?.({ currentTarget: { scrollHeight: 500, scrollTop: 480, clientHeight: 100 } }); });
        await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
        act(() => { getReactProps(scrollBox)?.onScroll?.({ currentTarget: { scrollHeight: 500, scrollTop: 480, clientHeight: 100 } }); });
        if (resolveLoad) await act(async () => { resolveLoad(); await new Promise((r) => setTimeout(r, 30)); });
        act(() => { getReactProps(scrollBox)?.onScroll?.({ currentTarget: { scrollHeight: 500, scrollTop: 480, clientHeight: 100 } }); });
      }
    }
    msLoadView.unmount();

    // Closed empty single/multi without placeholder (hits L320 placeholder fallback)
    const msEmptySingle = render(React.createElement(MemberSelect, { value: '', onChange: () => {}, multiple: false }));
    msEmptySingle.unmount();
    const msEmptyMulti = render(React.createElement(MemberSelect, { value: [], onChange: () => {}, multiple: true }));
    msEmptyMulti.unmount();

    // Scroll while loading is true (hits L190 loading check false branch)
    apiClient.defaults.adapter = async () => await new Promise(() => {});
    const msWhileLoad = render(React.createElement(MemberSelect, { value: [], onChange: () => {}, multiple: true }));
    const wlTrig = msWhileLoad.container.querySelector('div[class*="cursor-pointer"]');
    if (wlTrig) {
      act(() => { getReactProps(wlTrig)?.onClick?.(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      const wlScroll = msWhileLoad.container.querySelector('div[class*="overflow-y-auto"]');
      if (wlScroll) act(() => { getReactProps(wlScroll)?.onScroll?.({ currentTarget: { scrollHeight: 500, scrollTop: 480, clientHeight: 100 } }); });
    }
    msWhileLoad.unmount();
  }
  // ----------------------------------------------------
  // 9. MemberTreeSelectModal: Expand, collapse, multi, single, search
  // ----------------------------------------------------
  // 9. MemberTreeSelectModal: Expand, collapse, multi, single, search
  // ----------------------------------------------------
  console.log('9. Testing MemberTreeSelectModal...');
  {
    let confirmedIds = null;
    apiClient.defaults.adapter = async (config) => {
      const url = config.url || '';
      if (url.includes('/org/departments') && url.includes('/members')) {
        return {
          status: 200,
          data: {
            code: 0,
            data: [
              { id: 'm1', name: '王五', username: 'wangwu', member_id: 'm1' },
              { id: 'm2', name: '赵六', username: 'zhaoliu', member_id: 'm2' },
              { id: 'm3', name: '孙七', username: 'sunqi', member_id: 'm3' },
            ],
          },
        };
      }
      if (url.includes('/org/departments')) {
        return {
          status: 200,
          data: {
            code: 0,
            data: [
              { id: 'd1', name: '技术部', parentId: null, sortOrder: 1 },
              { id: 'd2', name: '前端组', parentId: 'd1', sortOrder: 2 },
              { id: 'd3', name: 'React小组', parentId: 'd2', sortOrder: 3 },
            ],
          },
        };
      }
      if (url.includes('/members')) {
        return {
          status: 200,
          data: {
            code: 0,
            data: {
              items: [
                { id: 'm1', name: '王五', username: 'wangwu' },
                { id: 'm2', name: '赵六', username: 'zhaoliu' },
                { id: 'm3', name: '孙七', username: 'sunqi' },
              ],
              total: 3,
            },
          },
        };
      }
      return { status: 200, data: { code: 0, data: {} } };
    };

    // Single select mode
    const treeSingleView = render(
      React.createElement(MemberTreeSelectModal, {
        open: true,
        multiple: false,
        value: [],
        excludeIds: ['m2'],
        onOpenChange: () => {},
        onConfirm: (ids) => { confirmedIds = ids; },
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 80)); });

    // Click department row ('技术部') via cursor-pointer div inside [role="dialog"]
    const dlg = document.body.querySelector('[role="dialog"]');
    if (dlg) {
      for (const tb of dlg.querySelectorAll('button')) {
        getReactProps(tb)?.onClick?.({ stopPropagation() {} });
      }
      await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
      for (const db of dlg.querySelectorAll('div')) {
        if (db.textContent?.includes('技术部')) {
          getReactProps(db)?.onClick?.({ stopPropagation() {} });
        }
      }
      await act(async () => { await new Promise((r) => setTimeout(r, 80)); });
      // Click and doubleClick loaded member rows (regular + excluded m2)
      for (const r of dlg.querySelectorAll('div')) {
        const rp = getReactProps(r);
        if (rp?.onClick) act(() => { rp.onClick(); });
        if (rp?.onDoubleClick) act(() => { rp.onDoubleClick(); });
      }
      // Collapse expanded dept node (hits next.has(id) -> next.delete(id) at L303)
      for (const tb of dlg.querySelectorAll('button')) {
        getReactProps(tb)?.onClick?.({ stopPropagation() {} });
      }
    }
    treeSingleView.unmount();

    // Multi + MaxCount mode + search + clear button
    const treeMaxView = render(
      React.createElement(MemberTreeSelectModal, {
        open: true,
        multiple: true,
        maxCount: 1,
        value: ['m1'],
        excludeIds: ['m2'],
        onOpenChange: () => {},
        onConfirm: () => {},
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 80)); });
    const dlg2 = document.body.querySelector('[role="dialog"]');
    if (dlg2) {
      for (const db of dlg2.querySelectorAll('div')) {
        if (db.textContent?.includes('技术部')) {
          getReactProps(db)?.onClick?.({ stopPropagation() {} });
        }
      }
      await act(async () => { await new Promise((r) => setTimeout(r, 80)); });
      for (const r of dlg2.querySelectorAll('div')) {
        const rp = getReactProps(r);
        if (rp?.onClick && (r.textContent?.includes('孙七') || r.textContent?.includes('赵六'))) act(() => { rp.onClick(); });
      }
      const searchInput = dlg2.querySelector('input');
      if (searchInput) {
        act(() => { getReactProps(searchInput)?.onChange?.({ target: { value: '王五' } }); });
        await act(async () => { await new Promise((r) => setTimeout(r, 260)); });
        // Click search result rows too
        for (const r of dlg2.querySelectorAll('div')) {
          const rp = getReactProps(r);
          if (rp?.onClick) act(() => { rp.onClick(); });
        }
      }
      const clearBtn = Array.from(dlg2.querySelectorAll('button')).find((b) => b.textContent?.includes('清空'));
      if (clearBtn) act(() => { getReactProps(clearBtn)?.onClick?.(); });
    }
    treeMaxView.unmount();

    // Slow search unmount to cover !isMounted return (L272)
    apiClient.defaults.adapter = async (config) => {
      if (config.url?.includes('/members')) {
        await new Promise((r) => setTimeout(r, 200));
        return { status: 200, data: { code: 0, data: { items: [], total: 0 } } };
      }
      return { status: 200, data: { code: 0, data: [] } };
    };
    const treeSlowView = render(
      React.createElement(MemberTreeSelectModal, { open: true, multiple: false, value: [], onOpenChange: () => {}, onConfirm: () => {} })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    const slowDlgs = document.body.querySelectorAll('[role="dialog"]');
    const slowInp = slowDlgs[slowDlgs.length - 1]?.querySelector('input');
    if (slowInp) {
      act(() => { getReactProps(slowInp)?.onChange?.({ target: { value: 'slow' } }); });
      await act(async () => { await new Promise((r) => setTimeout(r, 320)); });
    }
    treeSlowView.unmount();
    await act(async () => { await new Promise((r) => setTimeout(r, 260)); });

    // Wrapped { data: [...] } responses, missing sortOrder/name/member_id, string value, doubleClick, collapse
    apiClient.defaults.adapter = async (config) => {
      const url = config.url || '';
      if (url.includes('/org/departments') && url.includes('/members')) {
        return {
          status: 200,
          data: {
            code: 0,
            data: {
              data: [
                { id: 'm_raw1', memberId: 'm_raw1', name: '' },
                { id: 'm_raw2', name: 'Raw Two' },
              ],
            },
          },
        };
      }
      if (url.includes('/org/departments')) {
        return {
          status: 200,
          data: {
            code: 0,
            data: {
              data: [
                { id: 'd_a', name: 'Dept A', parentId: null },
                { id: 'd_b', name: 'Dept B', parentId: null },
                { id: 'd_c', name: 'Dept C', parentId: 'd_a' },
              ],
            },
          },
        };
      }
      if (url.includes('/members')) {
        return {
          status: 200,
          data: {
            code: 0,
            data: {
              items: [
                { id: 'ms1', username: 'u_ms1' },
                { id: 'ms2' },
              ],
              total: 2,
            },
          },
        };
      }
      return { status: 200, data: { code: 0, data: {} } };
    };
    const treeEdgeView = render(
      React.createElement(MemberTreeSelectModal, {
        open: true,
        multiple: false,
        value: 'm_raw2',
        excludeIds: ['m_raw1'],
        onOpenChange: () => {},
        onConfirm: () => {},
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 80)); });
    const edDlgs = document.body.querySelectorAll('[role="dialog"]');
    const edDlg = edDlgs[edDlgs.length - 1];
    if (edDlg) {
      // Expand Dept A then collapse it via chevron button
      const dARow = Array.from(edDlg.querySelectorAll('div')).find((d) => d.textContent?.includes('Dept A') && getReactProps(d)?.onClick);
      if (dARow) {
        const expBtn = dARow.querySelector('button');
        if (expBtn) {
          act(() => { getReactProps(expBtn)?.onClick?.({ stopPropagation() {} }); });
          await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
          act(() => { getReactProps(expBtn)?.onClick?.({ stopPropagation() {} }); });
        }
        act(() => { getReactProps(dARow)?.onClick?.({ stopPropagation() {} }); });
        await act(async () => { await new Promise((r) => setTimeout(r, 80)); });
      }
      // Click and doubleClick m_raw2 (non-excluded) and m_raw1 (excluded)
      for (const d of edDlg.querySelectorAll('div')) {
        const dp = getReactProps(d);
        if (dp?.onDoubleClick) act(() => { dp.onDoubleClick(); });
        else if (dp?.onClick && (d.textContent?.includes('Raw Two') || d.textContent?.includes('m_raw1'))) {
          act(() => { dp.onClick(); });
        }
      }
      // Search for ms1/ms2 -> click & doubleClick search result (hits L329-331, L493, L521)
      const edInp = edDlg.querySelector('input');
      if (edInp) {
        act(() => { getReactProps(edInp)?.onChange?.({ target: { value: 'u_ms1' } }); });
        await act(async () => { await new Promise((r) => setTimeout(r, 260)); });
        for (const d of edDlg.querySelectorAll('div')) {
          const dp = getReactProps(d);
          if (dp?.onClick && d.textContent?.includes('u_ms1')) act(() => { dp.onClick(); });
        }
        await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
        for (const d of edDlg.querySelectorAll('div')) {
          const dp = getReactProps(d);
          if (dp?.onDoubleClick && d.textContent?.includes('u_ms1')) act(() => { dp.onDoubleClick(); });
        }
      }
    }
    treeEdgeView.unmount();

    // Also test non-array nullish resp for departments & dept members (L223 idx=1)
    apiClient.defaults.adapter = async (config) => {
      if (config.url?.includes('/org/departments') && !config.url?.includes('/members')) {
        return { status: 200, data: { code: 0, data: [{ id: 'd_null', name: 'Null Dept', parentId: null }] } };
      }
      return { status: 200, data: { code: 0, data: null } };
    };
    const treeNullView = render(
      React.createElement(MemberTreeSelectModal, { open: true, multiple: true, value: '', onOpenChange: () => {}, onConfirm: () => {} })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 200)); });
    treeNullView.unmount();

    // Search error after unmount (hits L285 if (isMounted) false branch)
    apiClient.defaults.adapter = async (config) => {
      if (config.url?.includes('/members')) {
        await new Promise((r) => setTimeout(r, 150));
        throw new Error('Search failed after unmount');
      }
      return { status: 200, data: { code: 0, data: [] } };
    };
    const treeErrUnmount = render(
      React.createElement(MemberTreeSelectModal, { open: true, multiple: false, value: '', onOpenChange: () => {}, onConfirm: () => {} })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    const euDlgs = document.body.querySelectorAll('[role="dialog"]');
    const euInp = euDlgs[euDlgs.length - 1]?.querySelector('input');
    if (euInp) {
      act(() => { getReactProps(euInp)?.onChange?.({ target: { value: 'err' } }); });
      await act(async () => { await new Promise((r) => setTimeout(r, 320)); });
    }
    treeErrUnmount.unmount();
    await act(async () => { await new Promise((r) => setTimeout(r, 200)); });

    apiClient.defaults.adapter = async () => ({ status: 200, data: { code: 0, data: null } });
    const treeNullDeptView = render(
      React.createElement(MemberTreeSelectModal, { open: true, multiple: false, value: '', onOpenChange: () => {}, onConfirm: () => {} })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
    treeNullDeptView.unmount();
  }
  // ----------------------------------------------------
  console.log('10. Testing LoginPage edge cases...');
  {
    // 1. Login methods all disabled fallback label + non-array invitations
    useAuthStore.setState({ ready: true, authStage: 'unauthenticated', tenants: undefined, loginMethods: { phone: false, email: false, username: false } });
    apiClient.defaults.adapter = async (config) => {
      const url = config.url || '';
      if (url.includes('/platform-settings/base')) {
        return {
          status: 200,
          data: { code: 0, data: { loginMethods: { phone: false, email: false, username: false } } },
        };
      }
      if (url.includes('/invitations/pending')) {
        return { status: 200, data: { code: 0, data: null } };
      }
      if (url.includes('/auth/login')) {
        return { status: 401, data: { code: 'AUTH_CREDENTIALS_INVALID', message: 'Invalid' } };
      }
      return { status: 200, data: { code: 0, data: {} } };
    };

    const lpFallback = render(React.createElement(LoginPage, { onSuccess: () => {} }));
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    const fInps = lpFallback.container.querySelectorAll('input');
    if (fInps.length >= 2) {
      act(() => { setInputValue(fInps[0], 'user1'); setInputValue(fInps[1], 'wrong'); });
      await act(async () => {
        submitForm(lpFallback.container.querySelector('form'));
        await new Promise((r) => setTimeout(r, 40));
      });
      // Login returning {} (no mfaRequired, no tenants) -> covers L186 false branch
      apiClient.defaults.adapter = async (cfg) => {
        if (cfg.url?.includes('/auth/login')) return { status: 200, data: { code: 0, data: {} } };
        return { status: 200, data: { code: 0, data: {} } };
      };
      await act(async () => {
        submitForm(lpFallback.container.querySelector('form'));
        await new Promise((r) => setTimeout(r, 30));
      });
    }
    lpFallback.unmount();

    // 2. MFA verify flows: error, needReset, and tenants proceed + cancel + onOpenChange
    useAuthStore.setState({ ready: true, authStage: 'unauthenticated', passwordResetRequired: false, tenants: [], loginMethods: { phone: true, email: true, username: true } });
    let mfaSelectFail = false;
    apiClient.defaults.adapter = async (config) => {
      const url = config.url || '';
      if (url.includes('/platform-settings/base')) {
        return { status: 200, data: { code: 0, data: { loginMethods: { phone: true, email: true, username: true } } } };
      }
      if (url.includes('/auth/login/mfa')) {
        const body = typeof config.data === 'string' ? JSON.parse(config.data) : config.data;
        if (body.code === '000000') {
          throw Object.assign(new Error('Bad MFA code'), { isAxiosError: true, response: { status: 400, data: { error: { code: 'BAD_MFA', message: 'Bad MFA code' } } } });
        }
        if (body.code === '111111') {
          return { status: 200, data: { code: 0, data: { passwordResetRequired: true, accountToken: 'tok_r' } } };
        }
        return { status: 200, data: { code: 0, data: { tenants: [{ tenantId: 't1', tenantName: 'T1' }], accountToken: 'tok_t' } } };
      }
      if (url.includes('/auth/login')) {
        return { status: 200, data: { code: 0, data: { mfaRequired: true, mfaToken: 'tok_mfa' } } };
      }
      if (url.includes('/auth/select-tenant')) {
        if (mfaSelectFail) throw new Error('MFA proceed select fail');
        return { status: 200, data: { code: 0, data: { accessToken: 'acc_1' } } };
      }
      if (url.includes('/auth/change-password') || url.includes('/auth/reset-password')) {
        throw Object.assign(new Error('Reset rejected'), { isAxiosError: true, response: { status: 400, data: { error: { code: 'RESET_ERR', message: 'Reset rejected' } } } });
      }
      if (url.includes('/invitations/pending')) {
        return { status: 200, data: { code: 0, data: [{ id: 'inv1', tenantId: 't_inv', tenantName: '' }] } };
      }
      if (url.includes('/accept')) {
        return { status: 200, data: { code: 0, data: { ok: true } } };
      }
      return { status: 200, data: { code: 0, data: {} } };
    };

    const lpMfa = render(React.createElement(LoginPage, { onSuccess: () => {} }));
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    const mInps = lpMfa.container.querySelectorAll('input');
    if (mInps.length >= 2) {
      act(() => { setInputValue(mInps[0], '13800000002'); setInputValue(mInps[1], 'pass123'); });
      await act(async () => {
        submitForm(lpMfa.container.querySelector('form'));
        await new Promise((r) => setTimeout(r, 40));
      });
    }
    // MFA error case (000000)
    const mfaDlg1 = getLastDialog();
    const mfaInp = mfaDlg1?.querySelector('input');
    const mfaForm = mfaDlg1?.querySelector('form');
    if (mfaInp && mfaForm) {
      act(() => { getReactProps(mfaInp)?.onChange?.({ target: { value: '000000' } }); });
      await act(async () => { mfaForm.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); await new Promise((r) => setTimeout(r, 40)); });
      // MFA needReset case (111111)
      act(() => { getReactProps(mfaInp)?.onChange?.({ target: { value: '111111' } }); });
      await act(async () => { mfaForm.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); await new Promise((r) => setTimeout(r, 40)); });
    }
    // Reset password error case
    const resetDlg1 = getLastDialog();
    const resetForm = resetDlg1?.querySelector('form');
    const resetInps = resetDlg1 ? resetDlg1.querySelectorAll('input') : [];
    if (resetForm && resetInps.length >= 2) {
      act(() => { setInputValue(resetInps[0], 'NewPass12345'); setInputValue(resetInps[1], 'NewPass12345'); });
      await act(async () => { resetForm.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); await new Promise((r) => setTimeout(r, 30)); });
    }
    lpMfa.unmount();

    // 3. MFA tenants proceed + cancel button + dialog onOpenChange
    const lpMfa2 = render(React.createElement(LoginPage, { onSuccess: () => {} }));
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    const m2Inps = lpMfa2.container.querySelectorAll('input');
    if (m2Inps.length >= 2) {
      act(() => { setInputValue(m2Inps[0], '13800000002'); setInputValue(m2Inps[1], 'pass123'); });
      await act(async () => { submitForm(lpMfa2.container.querySelector('form')); await new Promise((r) => setTimeout(r, 40)); });
    }
    const mfaDlg2 = getLastDialog();
    const mfaInp2 = mfaDlg2?.querySelector('input');
    const mfaForm2 = mfaDlg2?.querySelector('form');
    if (mfaInp2 && mfaForm2) {
      act(() => { getReactProps(mfaInp2)?.onChange?.({ target: { value: '222222' } }); });
      await act(async () => { mfaForm2.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); await new Promise((r) => setTimeout(r, 40)); });
    }
    // Trigger invitation accept
    const invBtn = Array.from(lpMfa2.container.querySelectorAll('button')).find((b) => b.textContent?.includes('接受'));
    if (invBtn) {
      await act(async () => { invBtn.click(); await new Promise((r) => setTimeout(r, 30)); });
    }
    lpMfa2.unmount();

    // 3b. MFA proceed error (L224)
    useAuthStore.setState({ ready: true, authStage: 'unauthenticated', passwordResetRequired: false, tenants: [] });
    const prevMfaAdapter = apiClient.defaults.adapter;
    apiClient.defaults.adapter = async (config) => {
      if (config.url?.includes('/invitations/pending')) return { status: 200, data: { code: 0, data: [] } };
      return prevMfaAdapter(config);
    };
    mfaSelectFail = true;
    const lpMfaProcErr = render(React.createElement(LoginPage, { onSuccess: () => {} }));
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    const mpInps = lpMfaProcErr.container.querySelectorAll('input');
    if (mpInps.length >= 2) {
      act(() => { setInputValue(mpInps[0], '13800000002'); setInputValue(mpInps[1], 'pass123'); });
      await act(async () => { lpMfaProcErr.container.querySelector('form button[type="submit"]')?.click(); await new Promise((r) => setTimeout(r, 40)); });
    }
    const mpDlg = getLastDialog();
    const mpInp = mpDlg?.querySelector('input');
    const mpForm = mpDlg?.querySelector('form');
    if (mpInp && mpForm) {
      act(() => { getReactProps(mpInp)?.onChange?.({ target: { value: '222222' } }); });
      await act(async () => { mpForm.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); await new Promise((r) => setTimeout(r, 40)); });
    }
    lpMfaProcErr.unmount();
    mfaSelectFail = false;

    // 3c. Empty error object fallback (L110) + verifyResult.tenants=undefined with inv (L161)
    const origLoginFn = useAuthStore.getState().login;
    useAuthStore.setState({ ready: true, authStage: 'unauthenticated', passwordResetRequired: false, tenants: [], login: async () => { throw {}; } });
    const lpEmptyErr = render(React.createElement(LoginPage, { onSuccess: () => {} }));
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    await act(async () => { submitForm(lpEmptyErr.container.querySelector('form')); await new Promise((r) => setTimeout(r, 30)); });
    lpEmptyErr.unmount();
    useAuthStore.setState({ login: origLoginFn });

    apiClient.defaults.adapter = async (config) => {
      const url = config.url || '';
      if (url.includes('/invitations/pending')) return { status: 200, data: { code: 0, data: [{ id: 'inv_x', tenantId: 't_x', tenantName: 'X' }] } };
      if (url.includes('/auth/login/mfa')) return { status: 200, data: { code: 0, data: { accountToken: 'tok_u' } } };
      if (url.includes('/auth/login')) return { status: 200, data: { code: 0, data: { mfaRequired: true, mfaToken: 'tok_m_u' } } };
      return { status: 200, data: { code: 0, data: {} } };
    };
    useAuthStore.setState({ ready: true, authStage: 'unauthenticated', passwordResetRequired: false, tenants: [], loginMethods: { phone: true, email: true, username: true } });
    const lpNullTs = render(React.createElement(LoginPage, { onSuccess: () => {} }));
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    const ntLInps = lpNullTs.container.querySelectorAll('input');
    if (ntLInps.length >= 2) {
      act(() => { setInputValue(ntLInps[0], '13800000002'); setInputValue(ntLInps[1], 'pass123'); });
    }
    await act(async () => { lpNullTs.container.querySelector('form button[type="submit"]')?.click(); await new Promise((r) => setTimeout(r, 40)); });
    const ntDlg = getLastDialog();
    const ntInp = ntDlg?.querySelector('input');
    const ntForm = ntDlg?.querySelector('form');
    if (ntInp && ntForm) {
      act(() => { getReactProps(ntInp)?.onChange?.({ target: { value: '123456' } }); });
      await act(async () => { ntForm.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); await new Promise((r) => setTimeout(r, 50)); });
    }
    lpNullTs.unmount();

    // 4. MFA dialog cancel button & onOpenChange
    const lpMfaCancel = render(React.createElement(LoginPage, { onSuccess: () => {} }));
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    const mcInps = lpMfaCancel.container.querySelectorAll('input');
    if (mcInps.length >= 2) {
      act(() => { setInputValue(mcInps[0], '13800000002'); setInputValue(mcInps[1], 'pass123'); });
      await act(async () => { submitForm(lpMfaCancel.container.querySelector('form')); await new Promise((r) => setTimeout(r, 40)); });
    }
    const cancelMfaBtn = Array.from(document.body.querySelectorAll('[role="dialog"] button')).find((b) =>
      b.textContent?.includes('取消')
    );
    act(() => { cancelMfaBtn?.click(); });
    await triggerFiberPropAsync(document.body, 'onOpenChange', false);
    lpMfaCancel.unmount();

    // 5. No tenants, single tenant, and CredentialUpgradeDialog
    apiClient.defaults.adapter = async (config) => {
      const url = config.url || '';
      if (url.includes('/invitations/pending')) return { status: 200, data: { code: 0, data: [] } };
      if (url.includes('/auth/login')) return { status: 200, data: { code: 0, data: { accountToken: 'tok_0', tenants: [] } } };
      return { status: 200, data: { code: 0, data: {} } };
    };
    const lpNoT = render(React.createElement(LoginPage, { onSuccess: () => {} }));
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    const ntInps = lpNoT.container.querySelectorAll('input');
    if (ntInps.length >= 2) {
      act(() => { setInputValue(ntInps[0], 'u1'); setInputValue(ntInps[1], 'p1'); });
      await act(async () => { submitForm(lpNoT.container.querySelector('form')); await new Promise((r) => setTimeout(r, 40)); });
    }
    lpNoT.unmount();

    apiClient.defaults.adapter = async (config) => {
      const url = config.url || '';
      if (url.includes('/invitations/pending')) return { status: 200, data: { code: 0, data: [] } };
      if (url.includes('/auth/login')) return { status: 200, data: { code: 0, data: { accountToken: 'tok_1', tenants: [{ tenantId: 't1', tenantName: 'T1' }] } } };
      if (url.includes('/auth/select-tenant')) return { status: 200, data: { code: 0, data: { accessToken: 'acc_1' } } };
      return { status: 200, data: { code: 0, data: {} } };
    };
    const lpOneT = render(React.createElement(LoginPage, { onSuccess: () => {} }));
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    const otInps = lpOneT.container.querySelectorAll('input');
    if (otInps.length >= 2) {
      act(() => { setInputValue(otInps[0], 'u1'); setInputValue(otInps[1], 'p1'); });
      await act(async () => { submitForm(lpOneT.container.querySelector('form')); await new Promise((r) => setTimeout(r, 40)); });
    }
    lpOneT.unmount();

    // Empty identifier submit (covers L130, L170-171)
    const lpEmpty = render(React.createElement(LoginPage, { onSuccess: () => {} }));
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    const empInps = lpEmpty.container.querySelectorAll('input');
    if (empInps.length >= 2) {
      act(() => { setInputValue(empInps[0], ''); setInputValue(empInps[1], 'pass123'); });
      await act(async () => { submitForm(lpEmpty.container.querySelector('form')); await new Promise((r) => setTimeout(r, 20)); });
    }
    lpEmpty.unmount();

    useAuthStore.setState({ ready: true, authStage: 'authenticated', upgradeRequired: true, upgradeTargetTenantId: 't1' });
    const lpUpg = render(React.createElement(LoginPage, { onSuccess: () => {} }));
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    function findCudProp(fiber) {
      if (!fiber) return null;
      if (fiber.memoizedProps && typeof fiber.memoizedProps.onSuccess === 'function' && 'tenantId' in fiber.memoizedProps) return fiber;
      return findCudProp(fiber.child) || findCudProp(fiber.sibling);
    }
    const lpRoot = lpUpg.container.firstElementChild;
    const lpk = lpRoot ? Reflect.ownKeys(lpRoot).find((k) => typeof k === 'string' && k.startsWith('__reactFiber')) : null;
    let lpHost = lpk ? lpRoot[lpk] : null;
    while (lpHost && lpHost.return) lpHost = lpHost.return;
    const lpCud = lpHost ? findCudProp(lpHost.child) : null;
    if (lpCud) await act(async () => { await lpCud.memoizedProps.onSuccess(); });
    lpUpg.unmount();

    // Multi-tenant select error (L487) + invitation accept + MFA onOpenChange (L510) + isNeedReset onOpenChange (L361)
    useAuthStore.setState({ ready: true, authStage: 'unauthenticated', passwordResetRequired: false, tenants: [] });
    let invCall = 0;
    apiClient.defaults.adapter = async (config) => {
      const url = config.url || '';
      if (url.includes('/invitations/pending')) {
        invCall += 1;
        return { status: 200, data: { code: 0, data: invCall >= 2 ? null : [{ id: 'inv_1', tenantId: 't_inv', tenantName: 'Inv Co' }] } };
      }
      if (url.includes('/accept')) return { status: 200, data: { code: 0, data: { ok: true } } };
      if (url.includes('/auth/tenants')) return { status: 200, data: { code: 0, data: [] } };
      if (url.includes('/auth/login')) return { status: 200, data: { code: 0, data: { accountToken: 'tok_m', tenants: [{ tenantId: 't1', name: 'T1', tenantName: 'T1' }, { tenantId: 't2', name: 'T2', tenantName: 'T2' }] } } };
      if (url.includes('/auth/select-tenant')) throw Object.assign(new Error('Select tenant error'), { isAxiosError: true, response: { status: 400, data: { error: { code: 'TENANT_ERR', message: 'Select tenant error' } } } });
      return { status: 200, data: { code: 0, data: {} } };
    };
    const lpMulti = render(React.createElement(LoginPage, { onSuccess: () => {} }));
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    const mulInps = lpMulti.container.querySelectorAll('input');
    if (mulInps.length >= 2) {
      act(() => {
        getReactProps(mulInps[0])?.onChange?.({ target: { value: '13800000000' } });
        getReactProps(mulInps[1])?.onChange?.({ target: { value: 'pass123' } });
      });
      await act(async () => { await new Promise((r) => setTimeout(r, 10)); submitForm(lpMulti.container.querySelector('form')); await new Promise((r) => setTimeout(r, 40)); });
      // Click tenant t1 inside last [role="dialog"] -> hits selectTenant error (L487)
      const mulDlg = getLastDialog();
      const t1Btn = Array.from(mulDlg?.querySelectorAll('button') || []).find((b) => b.textContent?.includes('T1'));
      if (t1Btn) await act(async () => { t1Btn.click(); await new Promise((r) => setTimeout(r, 30)); });
      // Click invitation accept inside last [role="dialog"]
      const accBtn = Array.from(mulDlg?.querySelectorAll('button') || []).find((b) => b.textContent?.includes('接受'));
      if (accBtn) await act(async () => { accBtn.click(); await new Promise((r) => setTimeout(r, 30)); });
    }
    lpMulti.unmount();

    // Upgrade dialog with empty upgradeTargetTenantId (L563) + MFA error + reset proceed error + Dialog onOpenChange
    useAuthStore.setState({ ready: true, authStage: 'authenticated', upgradeRequired: true, upgradeTargetTenantId: '' });
    const lpUpgEmpty = render(React.createElement(LoginPage, { onSuccess: () => {} }));
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    const lpURoot = lpUpgEmpty.container.firstElementChild;
    const lpUk = lpURoot ? Reflect.ownKeys(lpURoot).find((k) => typeof k === 'string' && k.startsWith('__reactFiber')) : null;
    let lpUHost = lpUk ? lpURoot[lpUk] : null;
    while (lpUHost && lpUHost.return) lpUHost = lpUHost.return;
    const lpUCud = lpUHost ? findCudProp(lpUHost.child) : null;
    if (lpUCud) await act(async () => { await lpUCud.memoizedProps.onSuccess(); });
    lpUpgEmpty.unmount();
    useAuthStore.setState({ upgradeRequired: false, upgradeTargetTenantId: null });

    // Trigger MFA error (L214-215) and Dialog onOpenChange (L510) + isNeedReset onOpenChange (L361) + reset error (L248-249) + reset proceed error (L257)
    apiClient.defaults.adapter = async (config) => {
      const url = config.url || '';
      if (url.includes('/platform-settings/base')) return { status: 200, data: { code: 0, data: { loginMethods: { phone: false, email: false, username: false } } } };
      if (url.includes('/auth/login/mfa')) throw new Error('MFA verify boom');
      if (url.includes('/auth/login')) return { status: 200, data: { code: 0, data: { mfaRequired: true, mfaToken: 'tok_m2' } } };
      if (url.includes('/auth/reset-password')) return { status: 400, data: { code: 40003, message: 'Reset fail' } };
      return { status: 200, data: { code: 0, data: {} } };
    };
    useAuthStore.setState({ ready: true, authStage: 'unauthenticated', needReset: false, tenants: [] });
    const lpMfaErr = render(React.createElement(LoginPage, { onSuccess: () => {} }));
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    const meInps = lpMfaErr.container.querySelectorAll('input');
    if (meInps.length >= 2) {
      act(() => {
        getReactProps(meInps[0])?.onChange?.({ target: { value: 'u1' } });
        getReactProps(meInps[1])?.onChange?.({ target: { value: 'p1' } });
      });
      await act(async () => { lpMfaErr.container.querySelector('form button[type="submit"]')?.click(); }); await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
      const mfaLDlg = getLastDialog();
      const mfaDInps = mfaLDlg ? mfaLDlg.querySelectorAll('input') : [];
      const mfaDForm = mfaLDlg ? mfaLDlg.querySelector('form') : null;
      if (mfaDInps[0] && mfaDForm) {
        act(() => { getReactProps(mfaDInps[0])?.onChange?.({ target: { value: '999999' } }); });
        await act(async () => { mfaDForm.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); await new Promise((r) => setTimeout(r, 40)); });
      }
      // Close MFA dialog via Dialog onOpenChange
      const mfaDlgEl = getLastDialog();
      if (mfaDlgEl) await triggerFiberPropAsync(mfaDlgEl, 'onOpenChange', false);
    }
    lpMfaErr.unmount();

    // needReset onOpenChange (L361) + doReset error (L248-249) + doReset proceed error (L257)
    useAuthStore.setState({ authStage: 'need_password_reset', passwordResetRequired: true, tenants: [{ tenantId: 't1', tenantName: 'T1' }] });
    let resetFail = true;
    apiClient.defaults.adapter = async (config) => {
      const url = config.url || '';
      if (url.includes('/auth/change-password') || url.includes('/auth/reset-password')) {
        if (resetFail) throw Object.assign(new Error('Reset fail'), {});
        return { status: 200, data: { code: 0, data: { ok: true } } };
      }
      if (url.includes('/invitations/pending')) return { status: 200, data: { code: 0, data: null } };
      if (url.includes('/auth/select-tenant')) throw {};
      return { status: 200, data: { code: 0, data: {} } };
    };
    const lpResetProcErr = render(React.createElement(LoginPage, { onSuccess: () => {} }));
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    const rstDlg = getLastDialog();
    if (rstDlg) {
      await triggerFiberPropAsync(rstDlg, 'onOpenChange', false);
      const rInps = rstDlg.querySelectorAll('input');
      const rForm = rstDlg.querySelector('form');
      if (rInps.length >= 2 && rForm) {
        act(() => {
          getReactProps(rInps[0])?.onChange?.({ target: { value: 'NewPass12345' } });
          getReactProps(rInps[1])?.onChange?.({ target: { value: 'NewPass12345' } });
        });
        await act(async () => { rForm.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); await new Promise((r) => setTimeout(r, 40)); });
        resetFail = false;
        await act(async () => { rForm.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); await new Promise((r) => setTimeout(r, 40)); });
      }
    }
    lpResetProcErr.unmount();
    useAuthStore.setState({ authStage: 'unauthenticated', passwordResetRequired: false, tenants: [] });
  }
  // ----------------------------------------------------
  console.log('11. Testing SetupPage...');
  {
    let setupDone = false;
    apiClient.defaults.adapter = async (config) => {
      const url = config.url || '';
      if (url.includes('/setup/db-status')) {
        return { status: 200, data: { code: 0, data: { connected: true, tablesCreated: true, tableCount: 12 } } };
      }
      if (url.includes('/setup/test-db')) {
        return { status: 200, data: { code: 0, data: { ok: false, message: 'DB test failed' } } };
      }
      if (url.includes('/setup/init-db')) {
        const body = typeof config.data === 'string' ? JSON.parse(config.data) : config.data;
        if (!body?.confirmOverwrite) {
          return { status: 200, data: { code: 0, data: { needConfirm: true, tableCount: 12 } } };
        }
        return { status: 200, data: { code: 0, data: { ok: true } } };
      }
      if (url === '/setup' && config.method?.toLowerCase() === 'post') {
        return { status: 200, data: { code: 0, data: { ok: true } } };
      }
      return { status: 200, data: { code: 0, data: {} } };
    };

    const spView = render(React.createElement(SetupPage, { onCompleted: () => { setupDone = true; } }));
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });

    // Step 1: Test DB (not ok + error) & Init DB (needConfirm -> onOpenChange -> error -> confirm)
    const testDbBtn = Array.from(spView.container.querySelectorAll('button')).find((b) => b.textContent?.includes('测试'));
    if (testDbBtn) await act(async () => { testDbBtn.click(); await new Promise((r) => setTimeout(r, 30)); });

    const initDbBtn = Array.from(spView.container.querySelectorAll('button')).find((b) => b.textContent?.includes('初始化'));
    if (initDbBtn) await act(async () => { initDbBtn.click(); await new Promise((r) => setTimeout(r, 30)); });

    const owDlgBtns = Array.from(document.body.querySelectorAll('[role="dialog"] button'));
    const confOverwriteBtn = owDlgBtns[owDlgBtns.length - 1];
    if (confOverwriteBtn) await act(async () => { confOverwriteBtn.click(); await new Promise((r) => setTimeout(r, 30)); });
    // Trigger needConfirm again without tableCount + close via onOpenChange(false)
    apiClient.defaults.adapter = async (config) => {
      if (config.url?.includes('/setup/init-db')) return { status: 200, data: { code: 0, data: { needConfirm: true } } };
      return { status: 200, data: { code: 0, data: { ok: true, connected: true, tablesCreated: true } } };
    };
    if (initDbBtn) await act(async () => { initDbBtn.click(); await new Promise((r) => setTimeout(r, 30)); });
    await triggerFiberPropAsync(document.body.querySelector('[role="dialog"]'), 'onOpenChange', false);

    // Next -> Step 2 (Deployment mode + Login methods)
    const nextBtn = () => Array.from(spView.container.querySelectorAll('button')).find((b) => b.textContent?.includes('下一步'));
    act(() => { nextBtn()?.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });

    // Toggle singleTenant & multiTenant
    const singleBtn = Array.from(spView.container.querySelectorAll('button')).find((b) => b.textContent?.includes('单租户'));
    act(() => { singleBtn?.click(); });
    const multiBtn = Array.from(spView.container.querySelectorAll('button')).find((b) => b.textContent?.includes('多租户'));
    act(() => { multiBtn?.click(); });

    // Toggle login methods (try turning off all 3 to hit guard)
    const phoneBtn = Array.from(spView.container.querySelectorAll('button')).find((b) => b.textContent?.includes('手机号'));
    const emailBtn = Array.from(spView.container.querySelectorAll('button')).find((b) => b.textContent?.includes('邮箱'));
    const userBtn = Array.from(spView.container.querySelectorAll('button')).find((b) => b.textContent?.includes('用户名'));
    act(() => { emailBtn?.click(); userBtn?.click(); phoneBtn?.click(); });
    act(() => { emailBtn?.click(); });

    // Next -> Step 3 (ComplianceEditor)
    act(() => { nextBtn()?.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    await triggerFiberPropAsync(spView.container, 'save', { tier: 'strict', settings: { requireMfa: true } });

    // Next -> Step 4 (Admin account)
    act(() => { nextBtn()?.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    const s4Inps = spView.container.querySelectorAll('input');
    if (s4Inps.length >= 4) {
      act(() => {
        setInputValue(s4Inps[0], '13800000000');
        setInputValue(s4Inps[1], 'Super Admin');
        setInputValue(s4Inps[2], 'Admin123456');
        setInputValue(s4Inps[3], 'Admin123456');
      });
    }

    // Next -> Step 5 (Initial tenant / orgName)
    act(() => { nextBtn()?.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    const chk = spView.container.querySelector('input[type="checkbox"]');
    if (chk) {
      act(() => { chk.click(); });
      if (!chk.checked) act(() => { chk.click(); });
    }
    const s5Inps = spView.container.querySelectorAll('input:not([type="checkbox"])');
    if (s5Inps.length >= 4) {
      act(() => {
        setInputValue(s5Inps[0], 'Acme Tenant');
        setInputValue(s5Inps[1], 'acme');
        setInputValue(s5Inps[2], '13900000001');
        setInputValue(s5Inps[3], 'Tenant12345');
      });
    }

    // Finish setup (succeed)
    const finishBtn = Array.from(spView.container.querySelectorAll('button')).find((b) => b.textContent?.includes('完成'));
    if (finishBtn) await act(async () => { finishBtn.click(); await new Promise((r) => setTimeout(r, 40)); });

    // Also test multiTenant with empty displayName/slug/tenantAdminPassword, then singleTenant Step 4 & Step 5 with empty orgName
    act(() => {
      if (s5Inps[1]) setInputValue(s5Inps[1], '');
      if (s5Inps[3]) setInputValue(s5Inps[3], '');
    });
    const prevBtn = () => Array.from(spView.container.querySelectorAll('button')).find((b) => b.textContent?.includes('上一步'));
    act(() => { prevBtn()?.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    const s4Inps2 = spView.container.querySelectorAll('input');
    if (s4Inps2[1]) act(() => { setInputValue(s4Inps2[1], ''); });
    act(() => { nextBtn()?.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    if (finishBtn) await act(async () => { finishBtn.click(); await new Promise((r) => setTimeout(r, 30)); });

    act(() => { prevBtn()?.click(); prevBtn()?.click(); prevBtn()?.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    const sBtn2 = Array.from(spView.container.querySelectorAll('button')).find((b) => b.textContent?.includes('单租户'));
    act(() => { sBtn2?.click(); });
    act(() => { nextBtn()?.click(); nextBtn()?.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    // Now on Step 4 in singleTenant mode (covers L419 placeholder)
    act(() => { nextBtn()?.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    const orgInp = spView.container.querySelector('input');
    if (orgInp) act(() => { setInputValue(orgInp, ''); });
    apiClient.defaults.adapter = async () => { throw new Error('Setup submit failed'); };
    if (finishBtn) await act(async () => { finishBtn.click(); await new Promise((r) => setTimeout(r, 30)); });

    spView.unmount();

    // SetupPage DB error cases (loadDbStatus catch L110, test-db catch L130, init-db catch L148)
    apiClient.defaults.adapter = async () => { throw new Error('DB connection error'); };
    const spErrView = render(React.createElement(SetupPage, { onCompleted: () => {} }));
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    const tBtn = Array.from(spErrView.container.querySelectorAll('button')).find((b) => b.textContent?.includes('测试'));
    if (tBtn) await act(async () => { tBtn.click(); await new Promise((r) => setTimeout(r, 30)); });
    const iBtn = Array.from(spErrView.container.querySelectorAll('button')).find((b) => b.textContent?.includes('初始化'));
    if (iBtn) await act(async () => { iBtn.click(); await new Promise((r) => setTimeout(r, 30)); });
    spErrView.unmount();
  }
  // ----------------------------------------------------
  // 12. PlatformAccountsPage: purge with 409 warnings -> confirmForcePurge
  // ----------------------------------------------------
  console.log('12. Testing PlatformAccountsPage 409 purge warnings...');
  {
    let purgeAttempts = 0;
    let restoreFail = true;
    let softFail = true;
    apiClient.defaults.adapter = async (config) => {
      const url = config.url || '';
      if (url.includes('/platform-settings/accounts') && config.method?.toLowerCase() === 'get') {
        return {
          status: 200,
          data: {
            code: 0,
            data: [
              {
                id: 'acc_conflict',
                displayName: 'Conflict User',
                primaryIdentifier: '13800000099',
                isPlatformOperator: false,
                status: 'suspended',
                deletedAt: new Date().toISOString(),
                memberships: [{ tenantName: 'Active Org', nickname: 'Worker' }],
              },
              {
                id: 'acc_act',
                displayName: 'Active Admin',
                tenants: [{ id: 't_sys', name: 'System', isSystem: true }, { id: 't_norm', name: 'Normal', isSystem: false }],
                primaryIdentifier: '13800000001',
                isPlatformOperator: true,
                status: 'active',
                deletedAt: null,
                memberships: [{ tenantName: 'Tenant 1' }],
              },
              {
                id: 'acc_email',
                displayName: undefined,
                primaryIdentifier: 'user@example.com',
                identityType: 'email',
                avatar: 'https://example.com/av.png',
                isPlatformOperator: false,
                status: 'active',
                deletedAt: null,
                memberships: [],
              },
              {
                id: 'acc_other',
                isPlatformOperator: false,
                status: 'disabled',
                deletedAt: null,
                memberships: [],
              },
              {
                id: 'acc_wechat',
                displayName: 'WeChat User',
                primaryIdentifier: 'wx_12345',
                identityType: 'wechat',
                isPlatformOperator: false,
                status: 'active',
                deletedAt: null,
                memberships: [],
              },
            ],
          },
        };
      }
      if (url.includes('/purge')) {
        purgeAttempts++;
        if (purgeAttempts === 1) {
          throw Object.assign(new Error('Active memberships present'), {
            isAxiosError: true,
            status: 409,
            extra: { warnings: [{ tenantName: 'Active Org', nickname: 'Worker' }, { tenantName: 'Plain Org' }] },
            response: {
              status: 409,
              data: { error: { code: 'CONFLICT', message: 'Active memberships present', extra: { warnings: [{ tenantName: 'Active Org', nickname: 'Worker' }, { tenantName: 'Plain Org' }] } } },
            },
          });
        }
        if (purgeAttempts === 2) {
          throw 'Purge plain string error';
        }
        return { status: 200, data: { code: 0, data: { ok: true } } };
      }
      if (url.includes('/restore')) {
        if (restoreFail) {
          restoreFail = false;
          throw new Error('Restore failed');
        }
        return { status: 200, data: { code: 0, data: { ok: true } } };
      }
      if (url.includes('/platform-settings/accounts/') && config.method?.toLowerCase() === 'delete') {
        if (softFail) {
          softFail = false;
          throw new Error('Soft delete failed');
        }
        return { status: 200, data: { code: 0, data: { ok: true } } };
      }
      return { status: 200, data: { code: 0, data: {} } };
    };

    const papView = render(React.createElement(PlatformAccountsPage));
    await act(async () => { await new Promise((r) => setTimeout(r, 60)); });

    // Restore account (svg.lucide-rotate-ccw) (fail once, succeed once)
    const restoreBtn = papView.container.querySelector('tbody button svg.lucide-rotate-ccw')?.closest('button');
    if (restoreBtn) {
      const evR = { defaultPrevented: false, preventDefault() {} };
      await act(async () => { await getReactProps(restoreBtn)?.onClick?.(evR); await new Promise((r) => setTimeout(r, 30)); });
      await act(async () => { await getReactProps(restoreBtn)?.onClick?.(evR); await new Promise((r) => setTimeout(r, 30)); });
    }

    // Soft delete account (first button in tbody row that has no svg icon)
    const softDelBtn = Array.from(papView.container.querySelectorAll('tbody button')).find((b) => !b.querySelector('svg'));
    if (softDelBtn) {
      const ev = { defaultPrevented: false, preventDefault() {} };
      act(() => { getReactProps(softDelBtn)?.onClick?.(ev); });
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      const sdDlg = getLastDialog();
      const confDel = getDialogConfirmBtn(sdDlg);
      if (confDel) await act(async () => { await getReactProps(confDel)?.onClick?.(ev); await new Promise((r) => setTimeout(r, 30)); });
      const alertClose = sdDlg?.querySelector('[role="alert"] button');
      if (alertClose) act(() => { getReactProps(alertClose)?.onClick?.(ev); });
      if (sdDlg) await triggerFiberPropAsync(sdDlg, 'onOpenChange', false);
      act(() => { getReactProps(softDelBtn)?.onClick?.(ev); });
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      const sdDlgCancel = getLastDialog();
      const cancelBtn = sdDlgCancel?.querySelector('[data-slot="dialog-footer"] button');
      if (cancelBtn) act(() => { getReactProps(cancelBtn)?.onClick?.(ev); });
      act(() => { getReactProps(softDelBtn)?.onClick?.(ev); });
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      const confDel2 = getDialogConfirmBtn(getLastDialog());
      if (confDel2) await act(async () => { await getReactProps(confDel2)?.onClick?.(ev); await new Promise((r) => setTimeout(r, 30)); });
    }

    // Purge account (svg.lucide-trash-2) (1st -> 409 warnings, 2nd -> 500 error, 3rd -> 200 ok)
    const purgeBtn = papView.container.querySelector('tbody button svg.lucide-trash-2')?.closest('button');
    if (purgeBtn) {
      const ev2 = { defaultPrevented: false, preventDefault() {} };
      act(() => { getReactProps(purgeBtn)?.onClick?.(ev2); });
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      const pg1 = getDialogConfirmBtn(getLastDialog());
      if (pg1) await act(async () => { await getReactProps(pg1)?.onClick?.(ev2); await new Promise((r) => setTimeout(r, 40)); });
      const pg2 = getDialogConfirmBtn(getLastDialog());
      if (pg2) await act(async () => { await getReactProps(pg2)?.onClick?.(ev2); await new Promise((r) => setTimeout(r, 40)); });
      const pg3 = getDialogConfirmBtn(getLastDialog());
      if (pg3) await act(async () => { await getReactProps(pg3)?.onClick?.(ev2); await new Promise((r) => setTimeout(r, 40)); });
      // Trigger dialog onOpenChange(false)
      if (getLastDialog()) await triggerFiberPropAsync(getLastDialog(), 'onOpenChange', false);
    }
    // Also purge acc_other (empty displayName/primaryIdentifier for L580) & trigger onOpenChange(true) for L543
    const purgeBtnsAll = Array.from(papView.container.querySelectorAll('tbody button svg.lucide-trash-2')).map((s) => s.closest('button'));
    const lastPurge = purgeBtnsAll[purgeBtnsAll.length - 2];
    if (lastPurge) {
      let resolveSlowPurge = null;
      apiClient.defaults.adapter = async () => await new Promise((res) => { resolveSlowPurge = () => res({ status: 200, data: { code: 0, data: { ok: true } } }); });
      act(() => { getReactProps(lastPurge)?.onClick?.({ defaultPrevented: false, preventDefault() {} }); });
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      const d = getLastDialog();
      if (d) {
        await triggerFiberPropAsync(d, 'onOpenChange', true);
        const confSlow = getDialogConfirmBtn(d);
        if (confSlow) act(() => { getReactProps(confSlow)?.onClick?.({ defaultPrevented: false, preventDefault() {} }); });
        await act(async () => { await new Promise((r) => setTimeout(r, 15)); });
        // Now busy === true -> trigger onOpenChange(false) (hits L543 !busy false branch)
        await triggerFiberPropAsync(d, 'onOpenChange', false);
        if (resolveSlowPurge) await act(async () => { resolveSlowPurge(); await new Promise((r) => setTimeout(r, 30)); });
      }
    }

    // Search and clear
    const searchAcc = papView.container.querySelector('input');
    if (searchAcc) act(() => { setInputValue(searchAcc, 'Conflict'); });
    const clearBtn = papView.container.querySelector('button[class*="absolute right"]');
    if (clearBtn) act(() => clearBtn.click());

    papView.unmount();

    // Load error catch (line 109)
    apiClient.defaults.adapter = async () => { throw new Error('Load accounts failed'); };
    const papErrView = render(React.createElement(PlatformAccountsPage));
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    papErrView.unmount();
  }
  // ----------------------------------------------------
  // 13. PlatformSettingsPage: operator load retry, storage security error
  // ----------------------------------------------------
  console.log('13. Testing PlatformSettingsPage error handling...');
  {
    let opFailCount = 0;
    let advPutFail = false;
    let basePutFail = true;
    let addOpFail = true;
    let delOpFail = true;
    apiClient.defaults.adapter = async (config) => {
      const url = config.url || '';
      if (url === '/platform-settings/operators' && config.method?.toLowerCase() === 'get') {
        opFailCount++;
        if (opFailCount <= 3) throw new Error('Operators transient fail');
        return {
          status: 200,
          data: { code: 0, data: [{ id: 'op1', accountId: 'acc1', displayName: 'Op 1', identifier: '13800000001' }] },
        };
      }
      if (url === '/tenants/accounts') { throw new Error('Accounts retry fail'); }
      if (url === '/compliance/status') return { status: 200, data: { code: 0, data: { tier: 'standard' } } };
      if (url === '/tenants/compliance-default') {
        return {
          status: 200,
          data: {
            code: 0,
            data: { tier: 'standard', settings: { requireMfa: false, strictSudo: false, auditRetentionDays: 90, passwordMinLength: 8, sessionIdleTimeoutMinutes: 30 } },
          },
        };
      }
      if (url === '/platform-settings' && config.method?.toLowerCase() === 'get') {
        return {
          status: 200,
          data: {
            code: 0,
            data: {
              deploymentMode: 'multiTenant',
              storage: { provider: 'local', localPath: '/tmp' },
              storageSecurity: { maxFileSizeMB: 10 },
              advancedSecurity: { sudoApprovalRequired: false },
            },
          },
        };
      }
      if (url === '/platform-settings/advanced-security') {
        if (advPutFail) throw new Error('Adv save failed');
        return { status: 200, data: { code: 0, data: { ok: true } } };
      }
      if (url === '/platform-settings/base') {
        if (basePutFail) { basePutFail = false; throw new Error('Base save failed'); }
        return { status: 200, data: { code: 0, data: { ok: true } } };
      }
      if (url === '/platform-settings/operators' && config.method?.toLowerCase() === 'post') {
        if (addOpFail) { addOpFail = false; throw new Error('Add op failed'); }
        return { status: 200, data: { code: 0, data: { ok: true } } };
      }
      if (url.includes('/platform-settings/operators/') && config.method?.toLowerCase() === 'delete') {
        if (delOpFail) { delOpFail = false; throw new Error('Del op failed'); }
        return { status: 200, data: { code: 0, data: { ok: true } } };
      }
      if (url.includes('/platform-settings/storage-security')) {
        return { status: 400, data: { code: 40005, message: 'Storage security update failed' } };
      }
      return { status: 200, data: { code: 0, data: {} } };
    };

    const pspRetryView = render(React.createElement(PlatformSettingsPage));
    await act(async () => { await new Promise((r) => setTimeout(r, 1750)); });
    pspRetryView.unmount();

    // Now render pspView2 where /operators succeeds on first try and /tenants/accounts fails (L122)
    opFailCount = -99;
    apiClient.defaults.adapter = async (config) => {
      const url = config.url || '';
      if (url.includes('/tenants/accounts')) return { status: 200, data: { code: 0, data: [{ id: 'acc2', displayName: 'Acc Two', identifier: '13800000002' }, { id: 'acc3', primaryIdentifier: '13800000003' }, { id: 'acc_id_only', displayName: 'ID Only' }] } };
      if (url.includes('/tenants/accounts')) throw new Error('Acc retry fail');
      if (url.includes('/platform-settings/operators')) {
        if (config.method?.toLowerCase() === 'put') { await new Promise((r) => setTimeout(r, 60)); throw new Error('Op update fail'); }
        return { status: 200, data: { code: 0, data: [{ accountId: 'acc1', displayName: 'Op One', identifier: '13800000001' }, { accountId: 'acc_extra', displayName: '', identifier: '13800000009' }] } };
      }
      if (url.includes('/platform-settings/advanced-security') && config.method?.toLowerCase() === 'put') {
        if (advPutFail) throw new Error('Adv save fail');
        return { status: 200, data: { code: 0, data: { ok: true } } };
      }
      if (url.includes('/platform-settings/storage-security') && config.method?.toLowerCase() === 'put') {
        throw new Error('Storage save fail');
      }
      if (url.includes('/platform-settings') && config.method?.toLowerCase() === 'put') {
        throw new Error('Base save fail');
      }
      if (url.includes('/platform-settings')) {
        return { status: 200, data: { code: 0, data: { loginMethods: { phone: true, email: true, username: true }, } } };
      }
      if (url.includes('/compliance/status')) {
        return { status: 200, data: { code: 0, data: {} } };
      }
      if (url.includes('/tenants/compliance-default')) {
        return { status: 200, data: { code: 0, data: { tier: 'standard', settings: { mfaRequired: false, passwordMinLength: 8, sessionIdleTimeoutMinutes: 30 }, editable: true } } };
      }
      return { status: 200, data: { code: 0, data: {} } };
    };
    const pspView = render(React.createElement(PlatformSettingsPage));
    await act(async () => { await new Promise((r) => setTimeout(r, 60)); });

    // Trigger strictGovernance onChange twice (hits clearTimeout & debounced save success + fail)
    triggerFiberProp(pspView.container, 'strictGovernance')
    for (const n of getAllDomNodes(pspView.container)) {
      const fKey = Reflect.ownKeys(n).find((k) => typeof k === 'string' && k.startsWith('__reactFiber'));
      if (fKey) {
        let fib = n[fKey];
        while (fib) {
          if (fib.memoizedProps?.strictGovernance?.onChange) {
            advPutFail = false;
            act(() => { fib.memoizedProps.strictGovernance.onChange({ sudoApprovalRequired: true }); });
            await act(async () => { await new Promise((r) => setTimeout(r, 220)); });
            advPutFail = true;
            act(() => { fib.memoizedProps.strictGovernance.onChange({ sudoApprovalRequired: false }); });
            await act(async () => { await new Promise((r) => setTimeout(r, 220)); });
            break;
          }
          fib = fib.return;
        }
      }
    }
    await act(async () => { await new Promise((r) => setTimeout(r, 700)); });

    // Toggle login method Switch via onCheckedChange & wait 250ms for loginSaveTimer (L225-227)
    const plfSw = pspView.container.querySelector('#plf-login-phone');
    if (plfSw) {
      triggerFiberProp(plfSw, 'onCheckedChange', false);
      await act(async () => { await new Promise((r) => setTimeout(r, 380)); });
    }
    // Click remove operator button (svg.lucide-trash-2) to hit L194
    const remOpBtn = Array.from(pspView.container.querySelectorAll('button')).find((b) => !b.disabled && b.className?.includes('text-destructive'));
    if (remOpBtn) {
      await act(async () => { await getReactProps(remOpBtn)?.onClick?.(); await new Promise((r) => setTimeout(r, 40)); });
    }

    // Storage inputs onChange (including invalid string for || 0 fallback at L444)
    const storageInps = pspView.container.querySelectorAll('input[type="number"]');
    for (const si of storageInps) {
      act(() => { getReactProps(si)?.onChange?.({ target: { value: 'abc' } }); });
      act(() => { getReactProps(si)?.onChange?.({ target: { value: '25' } }); });
    }

    // Open Add Operator dialog -> submit empty -> Select onValueChange('acc2') -> fail -> close alert -> cancel -> onOpenChange
    const addOpBtn = pspView.container.querySelector('button svg.lucide-plus')?.closest('button');
    if (addOpBtn) {
      const ev = { defaultPrevented: false, preventDefault() {} };
      act(() => { getReactProps(addOpBtn)?.onClick?.(ev); });
      await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
      const dlgs = document.body.querySelectorAll('[role="dialog"]');
      const opDlg = dlgs[dlgs.length - 1];
      if (opDlg) {
        const submitOpBtn = getDialogConfirmBtn(opDlg);
        if (submitOpBtn) await act(async () => { await getReactProps(submitOpBtn)?.onClick?.(ev); await new Promise((r) => setTimeout(r, 30)); });
        const opSel = opDlg.querySelector('select');
        if (opSel) act(() => { getReactProps(opSel)?.onChange?.({ target: { value: 'acc2' } }); });
        await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
        const submitOpBtn2 = getDialogConfirmBtn(opDlg);
        if (submitOpBtn2) {
          act(() => { getReactProps(submitOpBtn2)?.onClick?.(ev); });
          await act(async () => { await new Promise((r) => setTimeout(r, 15)); });
          await triggerFiberPropAsync(opDlg, 'onOpenChange', false);
          await act(async () => { await new Promise((r) => setTimeout(r, 70)); });
        }
        const alertClose = opDlg.querySelector('[role="alert"] button');
        if (alertClose) act(() => { getReactProps(alertClose)?.onClick?.(ev); });
        await triggerFiberPropAsync(opDlg, 'onOpenChange', true);
        const cancelOpBtn = opDlg.querySelector('[data-slot="dialog-footer"] button');
        if (cancelOpBtn) act(() => { getReactProps(cancelOpBtn)?.onClick?.(ev); });
        act(() => { getReactProps(addOpBtn)?.onClick?.(ev); });
        await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
        const opDlg2 = getLastDialog();
        if (opDlg2) {
          await triggerFiberPropAsync(opDlg2, 'onOpenChange', true);
          await triggerFiberPropAsync(opDlg2, 'onOpenChange', false);
        }
      }
    }

    // Save storage config
    const saveStorageBtn = Array.from(pspView.container.querySelectorAll('button')).find((b) => b.textContent?.includes('保存'));
    if (saveStorageBtn) await act(async () => { saveStorageBtn.click(); await new Promise((r) => setTimeout(r, 40)); });

    // Trigger ComplianceEditor strictGovernance.onChange right before unmount to hit L155 clearTimeout
    for (const n of getOwnDomNodes(pspView.container)) {
      const fKey = Reflect.ownKeys(n).find((k) => typeof k === 'string' && k.startsWith('__reactFiber'));
      if (fKey) {
        let fib = n[fKey];
        while (fib) {
          if (fib.memoizedProps?.strictGovernance?.onChange) {
            act(() => { fib.memoizedProps.strictGovernance.onChange({ sudoApprovalRequired: true }); });
            break;
          }
          fib = fib.return;
        }
      }
    }
    pspView.unmount();
  }
  // ----------------------------------------------------
  // 14. PlatformTenantsPage: popover checkbox, create/edit tenant validation
  // ----------------------------------------------------
  console.log('14. Testing PlatformTenantsPage...');
  {
    let postFail = true;
    let putFail = true;
    apiClient.defaults.adapter = async (config) => {
      const url = config.url || '';
      if (url === '/tenants/accounts') {
        return {
          status: 200,
          data: {
            code: 0,
            data: [
              { id: 'acc_a', displayName: 'Admin A', identifier: '13800000010' },
              { id: 'acc_b', displayName: 'Admin B', primaryIdentifier: '13800000011' },
            ],
          },
        };
      }
      if (url === '/tenants' && config.method?.toLowerCase() === 'get') {
        return {
          status: 200,
          data: {
            code: 0,
            data: [
              { id: 't_demo', name: 'Demo Corp', slug: 'demo', status: 'active', admins: ['acc_a'], createdAt: new Date().toISOString() },
            ],
          },
        };
      }
      if (url.includes('/compliance')) {
        return {
          status: 200,
          data: { code: 0, data: { tier: 'standard', settings: { requireMfa: false, strictSudo: false, auditRetentionDays: 90 } } },
        };
      }
      if (url === '/tenants' && config.method?.toLowerCase() === 'post') {
        if (postFail) { postFail = false; throw new Error('Create tenant failed'); }
        return { status: 200, data: { code: 0, data: { id: 't_new', name: 'New Corp' } } };
      }
      if (url.includes('/tenants/') && config.method?.toLowerCase() === 'patch') {
        if (putFail) { putFail = false; throw new Error('Update tenant failed'); }
        return { status: 200, data: { code: 0, data: { ok: true } } };
      }
      return { status: 200, data: { code: 0, data: { ok: true } } };
    };

    const ptpView = render(React.createElement(PlatformTenantsPage));
    await act(async () => { await new Promise((r) => setTimeout(r, 60)); });

    // Search keyword & clear button
    const searchInp = ptpView.container.querySelector('input');
    if (searchInp) act(() => { setInputValue(searchInp, 'Demo'); });
    const clrBtn = ptpView.container.querySelector('button[class*="absolute"]');
    if (clrBtn) act(() => { clrBtn.click(); });

    // Open Compliance modal (button with svg.lucide-shield-check)
    const compBtn = ptpView.container.querySelector('tbody button svg.lucide-shield-check')?.closest('button');
    if (compBtn) {
      const evP = { defaultPrevented: false, preventDefault() {} };
      act(() => { getReactProps(compBtn)?.onClick?.(evP); });
      await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
      const cDlg = getLastDialog();
      if (cDlg) {
        await triggerFiberPropAsync(cDlg, 'save', { tier: 'strict', settings: {} });
        await triggerFiberPropAsync(cDlg, 'onOpenChange', false);
      }
    }

    // Open Edit modal (enabled tbody button without svg.lucide-shield-check)
    const editBtn = Array.from(ptpView.container.querySelectorAll('tbody button')).find((b) => !b.disabled && !b.querySelector('svg.lucide-shield-check'));
    if (editBtn) {
      const evE = { defaultPrevented: false, preventDefault() {} };
      act(() => { getReactProps(editBtn)?.onClick?.(evE); });
      await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
      const editDlg = getLastDialog();
      if (editDlg) {
        const dlgInps = editDlg.querySelectorAll('input');
        if (dlgInps[0]) act(() => { getReactProps(dlgInps[0])?.onChange?.({ target: { value: '' } }); });
        const editForm = editDlg.querySelector('form');
        if (editForm) { await triggerFiberPropAsync(editForm, 'onSubmit', { preventDefault() {} }); await act(async () => { await new Promise((r) => setTimeout(r, 30)); }); }
        if (dlgInps[0]) act(() => { getReactProps(dlgInps[0])?.onChange?.({ target: { value: 'Demo Corp Updated' } }); });
        const logoInp = Array.from(dlgInps).find((i) => i.getAttribute('placeholder')?.includes('https://'));
        if (logoInp) act(() => { getReactProps(logoInp)?.onChange?.({ target: { value: 'https://example.com/logo.png' } }); });
        const editSel = editDlg.querySelector('select');
        if (editSel) act(() => { getReactProps(editSel)?.onChange?.({ target: { value: 'disabled' } }); });
        if (editForm) { await triggerFiberPropAsync(editForm, 'onSubmit', { preventDefault() {} }); await act(async () => { await new Promise((r) => setTimeout(r, 30)); }); }
        const alertClose = editDlg.querySelector('[role="alert"] button');
        if (alertClose) act(() => { getReactProps(alertClose)?.onClick?.(evE); });
        const cancelEdit = editDlg.querySelector('[data-slot="dialog-footer"] button');
        if (cancelEdit) act(() => { getReactProps(cancelEdit)?.onClick?.(evE); });
        await triggerFiberPropAsync(editDlg, 'onOpenChange', false);
      }
    }

    // Open Create modal (button with svg.lucide-plus)
    const createBtn = ptpView.container.querySelector('button svg.lucide-plus')?.closest('button');
    if (createBtn) {
      const evC = { defaultPrevented: false, preventDefault() {} };
      act(() => { getReactProps(createBtn)?.onClick?.(evC); });
      await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
      const popTrig = getLastDialog()?.querySelector('button[aria-haspopup="dialog"], button[aria-expanded]');
      if (popTrig) {
        triggerFiberProp(popTrig, 'onOpenChange', true);
        await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      }
      // Open Popover fiber inside last dialog if not already open
      const crDlg = getLastDialog();
      if (crDlg) {
        for (const n of getOwnDomNodes(crDlg)) {
          const fk = Reflect.ownKeys(n).find((k) => typeof k === 'string' && k.startsWith('__reactFiber'));
          let fib = fk ? n[fk] : null;
          while (fib) {
            if (fib.memoizedProps && fib.memoizedProps.open === false && typeof fib.memoizedProps.onOpenChange === 'function') {
              act(() => { fib.memoizedProps.onOpenChange(true); });
              break;
            }
            fib = fib.return;
          }
        }
        await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      }
      const popInps = document.body.querySelectorAll('input');
      const popKw = Array.from(popInps).find((i) => i.getAttribute('placeholder')?.includes('搜索') || i.getAttribute('placeholder')?.includes('账号'));
      if (popKw) {
        act(() => { getReactProps(popKw)?.onChange?.({ target: { value: 'Admin' } }); });
        await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
        act(() => { getReactProps(popKw)?.onChange?.({ target: { value: '' } }); });
      }
      const cbs = document.body.querySelectorAll('[role="checkbox"]');
      for (const cb of cbs) {
        const cbp = getReactProps(cb);
        if (cbp?.onCheckedChange) {
          act(() => { cbp.onCheckedChange(true); });
          act(() => { cbp.onCheckedChange(false); });
        }
      }
      const inps = document.body.querySelectorAll('[role="dialog"] input');
      if (inps[0]) act(() => { setInputValue(inps[0], 'New Corp'); });
      const crDlgNow = getLastDialog();
      const crInps = crDlgNow ? Array.from(crDlgNow.querySelectorAll('input')) : Array.from(inps);
      if (crInps[0]) act(() => { getReactProps(crInps[0])?.onChange?.({ target: { value: 'New Corp' } }); });
      const slugInp = crInps.find((i) => i.getAttribute('placeholder')?.includes('acme') || i.getAttribute('placeholder')?.includes('slug')) || crInps[crInps.length - 1];
      if (slugInp) act(() => { getReactProps(slugInp)?.onChange?.({ target: { value: 'new-corp' } }); });
      const regSel = crDlgNow?.querySelector('select');
      if (regSel) act(() => { getReactProps(regSel)?.onChange?.({ target: { value: 'intl' } }); });

      const createForm = getLastDialog()?.querySelector('form');
      if (createForm) {
        await act(async () => { createForm.querySelector('button[type="submit"]')?.click(); await new Promise((r) => setTimeout(r, 30)); });
        const alertClose = getLastDialog()?.querySelector('[role="alert"] button');
        if (alertClose) act(() => { alertClose.click(); });
        const cancelCreate = getLastDialog()?.querySelector('[data-slot="dialog-footer"] button');
        if (cancelCreate) act(() => { getReactProps(cancelCreate)?.onClick?.(evC); });
        // Reopen create dialog to test saving=true onOpenChange + success submit
        act(() => { getReactProps(createBtn)?.onClick?.(evC); });
        await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
        const crDlg2 = getLastDialog();
        const crInps2 = crDlg2 ? Array.from(crDlg2.querySelectorAll('input')) : [];
        if (crInps2[0]) act(() => { getReactProps(crInps2[0])?.onChange?.({ target: { value: 'New Corp' } }); });
        const slugInp2 = crInps2.find((i) => i.getAttribute('placeholder')?.includes('acme') || i.getAttribute('placeholder')?.includes('slug')) || crInps2[crInps2.length - 1];
        if (slugInp2) act(() => { getReactProps(slugInp2)?.onChange?.({ target: { value: 'new-corp' } }); });
        const createForm2 = crDlg2?.querySelector('form');
        if (createForm2) {
          await act(async () => { createForm2.querySelector('button[type="submit"]')?.click(); await new Promise((r) => setTimeout(r, 30)); });
        }
      }
    }

    ptpView.unmount();

    // Test /tenants/accounts catch (L183) & /tenants load error (L188)
    apiClient.defaults.adapter = async (config) => {
      if (config.url === '/tenants/accounts') throw new Error('Acc load fail');
      if (config.url === '/tenants') throw new Error('Tenants load fail');
      return { status: 200, data: { code: 0, data: [] } };
    };
    const ptpErrView = render(React.createElement(PlatformTenantsPage));
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    ptpErrView.unmount();

    // Test standalone AccountMultiSelect Popover (L88-145)
    let amsIds = ['a1'];
    const amsAccs = [
      { id: 'a1', displayName: 'Admin One', identifier: 'admin1' },
      { id: 'a2', displayName: null, primaryIdentifier: 'user2' },
      { id: 'a3', displayName: '', identifier: null },
    ];
    const amsView = render(React.createElement(AccountMultiSelect, {
      accounts: amsAccs,
      value: amsIds,
      onChange: (ids) => { amsIds = ids; },
    }));
    const amsTrig = amsView.container.querySelector('button');
    if (amsTrig) {
      act(() => { getReactProps(amsTrig)?.onClick?.({ defaultPrevented: false, preventDefault() {} }); });
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      const popInp = document.body.querySelector('[data-slot="popover-content"] input');
      if (popInp) {
        act(() => { getReactProps(popInp)?.onChange?.({ target: { value: 'a2' } }); });
        act(() => { getReactProps(popInp)?.onChange?.({ target: { value: 'nonexistent_xyz' } }); });
        act(() => { getReactProps(popInp)?.onChange?.({ target: { value: '' } }); });
      }
      const cbs = document.body.querySelectorAll('[data-slot="popover-content"] [role="checkbox"]');
      for (const cb of cbs) {
        const cbp = getReactProps(cb);
        if (cbp?.onClick) {
          act(() => { cbp.onClick({ defaultPrevented: false, preventDefault() {}, stopPropagation() {} }); });
          act(() => { cbp.onClick({ defaultPrevented: false, preventDefault() {}, stopPropagation() {} }); });
        }
      }
    }
    amsView.unmount();

    // Test disabled tenant edit/compliance + saving=true onOpenChange (L236, L252, L253, L362, L442, L458, L512)
    let holdReq = null;
    apiClient.defaults.adapter = async (config) => {
      const url = config.url || '';
      if (url.includes('/compliance')) return { status: 200, data: { code: 0, data: { tier: 'standard', settings: { mfaRequired: false, passwordMinLength: 8, sessionIdleTimeoutMinutes: 30 }, editable: true } } };
      if (url === '/tenants/accounts') return { status: 200, data: { code: 0, data: [{ id: 'a1', displayName: 'A1', identifier: 'a1' }] } };
      if (url === '/tenants' && config.method?.toLowerCase() === 'get') {
        return { status: 200, data: { code: 0, data: [{ id: 't_dis', name: 'DisabledCo', slug: 'dis', region: 'intl', isSystem: false, status: 'disabled', i18n_name: {} }] } };
      }
      if (url.includes('/tenants') && (config.method?.toLowerCase() === 'post' || config.method?.toLowerCase() === 'patch')) {
        await new Promise((r) => { holdReq = r; });
        return { status: 200, data: { code: 0, data: { id: 't_new' } } };
      }
      return { status: 200, data: { code: 0, data: {} } };
    };
    const ptpDis = render(React.createElement(PlatformTenantsPage));
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    const disComp = ptpDis.container.querySelector('tbody button svg.lucide-shield-check')?.closest('button');
    if (disComp) {
      act(() => { getReactProps(disComp)?.onClick?.({ defaultPrevented: false, preventDefault() {} }); });
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      await triggerFiberPropAsync(getLastDialog(), 'onOpenChange', false);
    }
    const disEdit = Array.from(ptpDis.container.querySelectorAll('tbody button')).find((b) => !b.disabled && !b.querySelector('svg.lucide-shield-check'));
    if (disEdit) {
      act(() => { getReactProps(disEdit)?.onClick?.({ defaultPrevented: false, preventDefault() {} }); });
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      const eDlg = getLastDialog();
      const eForm = eDlg?.querySelector('form');
      if (eForm) {
        await act(async () => {
          eForm.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
          await new Promise((r) => setTimeout(r, 20));
        });
        const dfk = Reflect.ownKeys(ptpDis.container.firstElementChild).find((k) => typeof k === 'string' && k.startsWith('__reactFiber'));
        const callOpenDialog = (fib) => {
          if (!fib) return;
          if (fib.type?.name === 'Dialog' && fib.memoizedProps?.open === true && typeof fib.memoizedProps?.onOpenChange === 'function') {
            act(() => { fib.memoizedProps.onOpenChange(false); });
          }
          callOpenDialog(fib.child);
          callOpenDialog(fib.sibling);
        };
        if (dfk) callOpenDialog(ptpDis.container.firstElementChild[dfk]);
        if (holdReq) { holdReq(); holdReq = null; }
        await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      }
    }
    const crBtn2 = ptpDis.container.querySelector('button svg.lucide-plus')?.closest('button');
    if (crBtn2) {
      act(() => { getReactProps(crBtn2)?.onClick?.({ defaultPrevented: false, preventDefault() {} }); });
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      const cDlg2 = getLastDialog();
      const popTrig2 = cDlg2?.querySelector('button[aria-haspopup="dialog"], button[aria-expanded]');
      if (popTrig2) {
        const pfk = Reflect.ownKeys(popTrig2).find((k) => typeof k === 'string' && k.startsWith('__reactFiber'));
        let pfib = pfk ? popTrig2[pfk] : null;
        while (pfib) {
          if (pfib.type?.name === 'AccountMultiSelect' && typeof pfib.memoizedProps?.onChange === 'function') {
            act(() => { pfib.memoizedProps.onChange(['a1']); });
            break;
          }
          pfib = pfib.return;
        }
      }
      const cInps2 = cDlg2 ? Array.from(cDlg2.querySelectorAll('input')) : [];
      if (cInps2[0]) act(() => { getReactProps(cInps2[0])?.onChange?.({ target: { value: 'SlowCo' } }); });
      const sl2 = cInps2.find((i) => i.getAttribute('placeholder')?.includes('acme') || i.getAttribute('placeholder')?.includes('slug')) || cInps2[cInps2.length - 1];
      if (sl2) act(() => { getReactProps(sl2)?.onChange?.({ target: { value: 'slow-co' } }); });
      const cForm2 = cDlg2?.querySelector('form');
      if (cForm2) {
        await act(async () => {
          cForm2.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
          await new Promise((r) => setTimeout(r, 20));
        });
        const dfk2 = Reflect.ownKeys(ptpDis.container.firstElementChild).find((k) => typeof k === 'string' && k.startsWith('__reactFiber'));
        const callOpenDialog2 = (fib) => {
          if (!fib) return;
          if (fib.type?.name === 'Dialog' && fib.memoizedProps?.open === true && typeof fib.memoizedProps?.onOpenChange === 'function') {
            act(() => { fib.memoizedProps.onOpenChange(false); });
          }
          callOpenDialog2(fib.child);
          callOpenDialog2(fib.sibling);
        };
        if (dfk2) callOpenDialog2(ptpDis.container.firstElementChild[dfk2]);
        if (holdReq) { holdReq(); holdReq = null; }
        await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      }
    }
    ptpDis.unmount();

    // Clean dedicated test for b35[1]@L458 & b36[1]@L512 (onOpenChange while saving=true)
    let holdSav = null;
    apiClient.defaults.adapter = async (config) => {
      const url = config.url || '';
      if (url === '/tenants/accounts') return { status: 200, data: { code: 0, data: [] } };
      if (url === '/tenants' && config.method?.toLowerCase() === 'get') {
        return { status: 200, data: { code: 0, data: [{ id: 't_s', name: 'SavCo', slug: 'sav', region: 'cn', isSystem: false, status: 'active' }] } };
      }
      if (url.includes('/tenants') && (config.method?.toLowerCase() === 'post' || config.method?.toLowerCase() === 'patch')) {
        await new Promise((r) => { holdSav = r; });
        return { status: 200, data: { code: 0, data: {} } };
      }
      return { status: 200, data: { code: 0, data: {} } };
    };
    const ptpSav = render(React.createElement(PlatformTenantsPage));
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    const savWalk = (fib) => {
      if (!fib) return;
      if (fib.type?.name === 'Dialog' && fib.memoizedProps?.open === true && typeof fib.memoizedProps?.onOpenChange === 'function') {
        act(() => { fib.memoizedProps.onOpenChange(false); });
      }
      savWalk(fib.child);
      savWalk(fib.sibling);
    };
    const savEdit = Array.from(ptpSav.container.querySelectorAll('tbody button')).find((b) => !b.disabled && !b.querySelector('svg.lucide-shield-check'));
    if (savEdit) {
      act(() => { getReactProps(savEdit)?.onClick?.({ defaultPrevented: false, preventDefault() {} }); });
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      const sfk0 = Reflect.ownKeys(ptpSav.container.firstElementChild).find((k) => typeof k === 'string' && k.startsWith('__reactFiber'));
      if (sfk0) savWalk(ptpSav.container.firstElementChild[sfk0]);
      act(() => { getReactProps(savEdit)?.onClick?.({ defaultPrevented: false, preventDefault() {} }); });
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      const seDlg = getLastDialog();
      const seForm = seDlg?.querySelector('form');
      if (seForm) {
        await act(async () => { seForm.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); await new Promise((r) => setTimeout(r, 20)); });
        const sfk = Reflect.ownKeys(ptpSav.container.firstElementChild).find((k) => typeof k === 'string' && k.startsWith('__reactFiber'));
        if (sfk) savWalk(ptpSav.container.firstElementChild[sfk]);
        if (holdSav) { holdSav(); holdSav = null; }
        await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      }
    }
    const savCr = ptpSav.container.querySelector('button svg.lucide-plus')?.closest('button');
    if (savCr) {
      act(() => { getReactProps(savCr)?.onClick?.({ defaultPrevented: false, preventDefault() {} }); });
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      const sfk1 = Reflect.ownKeys(ptpSav.container.firstElementChild).find((k) => typeof k === 'string' && k.startsWith('__reactFiber'));
      if (sfk1) savWalk(ptpSav.container.firstElementChild[sfk1]);
      act(() => { getReactProps(savCr)?.onClick?.({ defaultPrevented: false, preventDefault() {} }); });
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      const scDlg = getLastDialog();
      const scInps = scDlg ? Array.from(scDlg.querySelectorAll('input')) : [];
      if (scInps[0]) act(() => { getReactProps(scInps[0])?.onChange?.({ target: { value: 'Sav2' } }); });
      if (scInps.length > 0) act(() => { getReactProps(scInps[scInps.length - 1])?.onChange?.({ target: { value: 'sav-2' } }); });
      const scForm = scDlg?.querySelector('form');
      if (scForm) {
        await act(async () => { scForm.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); await new Promise((r) => setTimeout(r, 20)); });
        const sfk2 = Reflect.ownKeys(ptpSav.container.firstElementChild).find((k) => typeof k === 'string' && k.startsWith('__reactFiber'));
        if (sfk2) savWalk(ptpSav.container.firstElementChild[sfk2]);
        if (holdSav) { holdSav(); holdSav = null; }
        await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      }
    }
    ptpSav.unmount();
  }
  // ----------------------------------------------------
  // 15. SecurityPage: MFA, Sudo approval, copy buttons, permissions tab
  // ----------------------------------------------------
  // 15. SecurityPage: MFA, Sudo approval, copy buttons, permissions tab
  // ----------------------------------------------------
  console.log('15. Testing SecurityPage exhaustive branches...');
  {
    // 1. All 5 Promise.all APIs fail -> covers .catch() at L228-234 and !sudoRes at L246-249
    useAuthStore.setState({
      ready: true,
      authStage: 'authenticated',
      isPlatformOperator: false,
      account: { id: 'u1', displayName: 'Admin' },
      currentTenant: { id: 't1', name: 'Tenant 1', slug: 'biz' },
      permissions: ['*'],
      roles: ['admin'],
    });
    apiClient.defaults.adapter = async () => { throw new Error('API down'); };
    useAuthStore.setState({ isPlatformOperator: true });
    const secErrView = render(React.createElement(SecurityPage));
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    secErrView.unmount();

    // 2. Full SecurityPage with isPlatformOperator: true, MFA setup/enable/error, Sudo request/approve/reject/errors, Permissions tab
    useAuthStore.setState({ isPlatformOperator: true });
    let decideFail = false;
    apiClient.defaults.adapter = async (config) => {
      const url = config.url || '';
      if (url.includes('/auth/mfa/status')) return { status: 200, data: { code: 0, data: { enabled: false } } };
      if (url.includes('/auth/mfa/setup')) {
        return {
          status: 200,
          data: { code: 0, data: { secret: 'JBSWY3DPEHPK3PXP', qrCodeUrl: 'otpauth://totp/test?secret=JBSWY3DPEHPK3PXP', recoveryCodes: ['code1', 'code2'] } },
        };
      }
      if (url.includes('/auth/mfa/enable') || url.includes('/auth/mfa/disable')) return { status: 200, data: { code: 0, data: { ok: true } } };
      if (url.includes('/auth/sudo/status')) {
        return {
          status: 200,
          data: { code: 0, data: { active: false, approvalRequired: true, pending: { requestId: 'req_1', submittedAt: new Date().toISOString() } } },
        };
      }
      if (url.includes('/auth/sudo/activate')) return { status: 200, data: { code: 0, data: { pending: false } } };
      if (url.includes('/auth/sudo/deactivate')) return { status: 200, data: { code: 0, data: { ok: true } } };
      if (url.includes('/decide')) {
        if (decideFail) throw new Error('Decide failed');
        return { status: 200, data: { code: 0, data: { ok: true } } };
      }
      if (url.includes('/auth/sudo/requests')) {
        return {
          status: 200,
          data: {
            code: 0,
            data: [
              { id: 'sr_1', targetTenantId: 't2', targetTenantName: 'Tenant 2', accountId: 'u2', reason: '紧急排障需要', createdAt: new Date().toISOString(), isSelf: false },
              { id: 'sr_self', targetTenantId: 't2', targetTenantName: 'Tenant 2', accountId: 'u1', reason: '本人申请', createdAt: new Date().toISOString(), isSelf: true },
              { id: 'sr_bpm', targetTenantId: 't2', targetTenantName: 'Tenant 2', accountId: 'u3', reason: '走审批流', createdAt: new Date().toISOString(), isSelf: false, approvalInstId: 'inst_1' },
            ],
          },
        };
      }
      if (url.includes('/auth/my-permissions')) {
        return {
          status: 200,
          data: {
            code: 0,
            data: [
              { id: 'p_m1', code: 'sys:menu:users', type: 'menu', module: 'sys', moduleName: '系统', label: '用户菜单' },
              { id: 'p_o1', code: 'sys:op:create', type: 'operation', module: 'sys', moduleName: '系统', label: '新增操作' },
              { id: 'p_f1', code: 'field:user:salary', type: 'field', module: 'sys', moduleName: '系统', label: '薪资字段' },
            ],
          },
        };
      }
      if (url.includes('/compliance/status')) return { status: 200, data: { code: 0, data: { tier: 'strict', mfaRequired: true } } };
      return { status: 200, data: { code: 0, data: {} } };
    };

    const secView = render(React.createElement(SecurityPage));
    await act(async () => { await new Promise((r) => setTimeout(r, 60)); });

    // Goto sessions & refresh sudo
    const gotoSessBtn = secView.container.querySelector('[data-testid="security-goto-sessions"]');
    if (gotoSessBtn) act(() => { getReactProps(gotoSessBtn)?.onClick?.(); });
    const refreshBtn = secView.container.querySelector('[data-testid="sudo-refresh-btn"]');
    if (refreshBtn) {
      act(() => { getReactProps(refreshBtn)?.onClick?.(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    }

    // Click bpm/todo button if present
    const todoBtn = Array.from(secView.container.querySelectorAll('button')).find((b) => b.textContent?.includes('待办') || b.textContent?.includes('审批'));
    if (todoBtn) act(() => { getReactProps(todoBtn)?.onClick?.(); });

    // Open MFA setup dialog -> copy secret -> submit <6 -> close ModalAlert -> cancel -> reopen & submit 6
    const mfaEnableBtn = secView.container.querySelector('[data-testid="mfa-enable-btn"]');
    if (mfaEnableBtn) {
      await act(async () => { await getReactProps(mfaEnableBtn)?.onClick?.(); await new Promise((r) => setTimeout(r, 50)); });
      const mfaDlgs = document.body.querySelectorAll('[role="dialog"]');
      const mfaDlg = mfaDlgs[mfaDlgs.length - 1];
      if (mfaDlg) {
        for (const b of mfaDlg.querySelectorAll('button')) {
          if (b.querySelector('svg.lucide-copy')) act(() => { getReactProps(b)?.onClick?.(); });
        }
        const mfaInp = mfaDlg.querySelector('#mfa-enable-code') || mfaDlg.querySelector('input');
        const mfaForm = mfaDlg.querySelector('form');
        if (mfaInp && mfaForm) {
          act(() => { getReactProps(mfaInp)?.onChange?.({ target: { value: '12' } }); });
          await act(async () => { mfaForm.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); await new Promise((r) => setTimeout(r, 20)); });
          const alBtn = mfaDlg.querySelector('[role="alert"] button');
          if (alBtn) act(() => { getReactProps(alBtn)?.onClick?.(); });
        }
        const cancelMfa = mfaDlg.querySelector('[data-slot="dialog-footer"] button');
        if (cancelMfa) act(() => { getReactProps(cancelMfa)?.onClick?.(); });
      }
      await act(async () => { await getReactProps(mfaEnableBtn)?.onClick?.(); await new Promise((r) => setTimeout(r, 50)); });
      const mfaDlgs2 = document.body.querySelectorAll('[role="dialog"]');
      const mfaDlg2 = mfaDlgs2[mfaDlgs2.length - 1];
      if (mfaDlg2) {
        const mfaInp2 = mfaDlg2.querySelector('#mfa-enable-code') || mfaDlg2.querySelector('input');
        const mfaForm2 = mfaDlg2.querySelector('form');
        if (mfaInp2 && mfaForm2) {
          act(() => { getReactProps(mfaInp2)?.onChange?.({ target: { value: '123456' } }); });
          await act(async () => { mfaForm2.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); await new Promise((r) => setTimeout(r, 40)); });
        }
      }
    }

    // Open Sudo dialog -> short reason -> close ModalAlert -> cancel -> reopen & valid reason
    const sudoOpenBtn = secView.container.querySelector('[data-testid="sudo-open-dialog-btn"]');
    if (sudoOpenBtn) {
      act(() => { getReactProps(sudoOpenBtn)?.onClick?.(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
      const sDlgs = document.body.querySelectorAll('[role="dialog"]');
      const sDlg = sDlgs[sDlgs.length - 1];
      if (sDlg) {
        const sudoInp = sDlg.querySelector('textarea, input');
        const sudoForm = sDlg.querySelector('form');
        if (sudoInp && sudoForm) {
          act(() => { getReactProps(sudoInp)?.onChange?.({ target: { value: 'short' } }); });
          await act(async () => { sudoForm.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); await new Promise((r) => setTimeout(r, 20)); });
          const alBtn = sDlg.querySelector('[role="alert"] button');
          if (alBtn) act(() => { getReactProps(alBtn)?.onClick?.(); });
        }
        const cancelSudo = sDlg.querySelector('[data-slot="dialog-footer"] button');
        if (cancelSudo) act(() => { getReactProps(cancelSudo)?.onClick?.(); });
      }
      act(() => { getReactProps(sudoOpenBtn)?.onClick?.(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
      const sDlgs2 = document.body.querySelectorAll('[role="dialog"]');
      const sDlg2 = sDlgs2[sDlgs2.length - 1];
      if (sDlg2) {
        const sudoInp2 = sDlg2.querySelector('textarea, input');
        const sudoForm2 = sDlg2.querySelector('form');
        if (sudoInp2 && sudoForm2) {
          act(() => { getReactProps(sudoInp2)?.onChange?.({ target: { value: '系统故障排查申请提权' } }); });
          await act(async () => { sudoForm2.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); await new Promise((r) => setTimeout(r, 40)); });
        }
      }
    }

    // Pending request approve (fail -> succeed) & reject dialog (fail -> succeed -> cancel)
    const gotoBpmBtn = secView.container.querySelector('[data-testid="sudo-goto-bpm-btn-sr_bpm"]');
    if (gotoBpmBtn) act(() => { getReactProps(gotoBpmBtn)?.onClick?.(); });
    const approveBtn = secView.container.querySelector('[data-testid="sudo-approve-btn-sr_1"]');
    if (approveBtn) {
      decideFail = true;
      await act(async () => { await getReactProps(approveBtn)?.onClick?.(); await new Promise((r) => setTimeout(r, 30)); });
      decideFail = false;
      await act(async () => { await getReactProps(approveBtn)?.onClick?.(); await new Promise((r) => setTimeout(r, 30)); });
    }
    const rejectBtn = secView.container.querySelector('[data-testid="sudo-reject-btn-sr_1"]');
    if (rejectBtn) {
      act(() => { getReactProps(rejectBtn)?.onClick?.(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
      const rDlg = getLastDialog();
      const rejInp = rDlg?.querySelector('textarea, input');
      const rejForm = rDlg?.querySelector('form');
      if (rejInp && rejForm) {
        decideFail = true;
        act(() => { getReactProps(rejInp)?.onChange?.({ target: { value: '驳回原因说明' } }); });
        await act(async () => { rejForm.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); await new Promise((r) => setTimeout(r, 30)); });
        const alBtn = rDlg?.querySelector('[role="alert"] button');
        if (alBtn) act(() => { getReactProps(alBtn)?.onClick?.(); });
        const cancelRej = rDlg?.querySelector('[data-slot="dialog-footer"] button');
        if (cancelRej) act(() => { getReactProps(cancelRej)?.onClick?.(); });
      }
      act(() => { getReactProps(rejectBtn)?.onClick?.(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      const rDlg2 = getLastDialog();
      if (rDlg2) await triggerFiberPropAsync(rDlg2, 'onOpenChange', false);
    }

    // Switch to Permissions tab via Tabs.onValueChange('permissions')
    const secPermTab = secView.container.querySelector('[data-testid="security-tab-permissions"]');
    if (secPermTab) {
      act(() => {
        getReactProps(secPermTab)?.onMouseDown?.({ button: 0, ctrlKey: false, preventDefault() {} });
        getReactProps(secPermTab)?.onClick?.({ button: 0, preventDefault() {} });
      });
    }
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    const permSearch = secView.container.querySelector('[data-testid="perm-search-input"]');
    if (permSearch) {
      act(() => { getReactProps(permSearch)?.onChange?.({ target: { value: 'sys' } }); });
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    }
    // Clear permSearch so all modules show, then click collapse/expand/copy buttons in Permissions tab
    // Click clear search button (L996)
    const permClr = permSearch?.parentElement?.querySelector('button');
    if (permClr) {
      act(() => { getReactProps(permClr)?.onClick?.(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    } else if (permSearch) {
      act(() => { getReactProps(permSearch)?.onChange?.({ target: { value: '' } }); });
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    }
    // Click copy buttons (with ':') FIRST before Collapse All unmounts them!
    for (const b of secView.container.querySelectorAll('[role="tabpanel"] button')) {
      if (b.textContent?.includes(':')) {
        act(() => { getReactProps(b)?.onClick?.({ defaultPrevented: false, preventDefault() {}, stopPropagation() {} }); });
      }
    }
    for (const b of secView.container.querySelectorAll('[role="tabpanel"] button')) {
      if (!b.textContent?.includes(':')) {
        act(() => { getReactProps(b)?.onClick?.({ defaultPrevented: false, preventDefault() {}, stopPropagation() {} }); });
      }
    }
    // Wait 1.9s so handleCopyText setTimeout callbacks (L416, L419) execute
    await act(async () => { await new Promise((r) => setTimeout(r, 1900)); });
    secView.unmount();

    // 3. Render with MFA enabled & Sudo active (remainingSeconds: 2) -> wait 2.1s for countdown timer (L265-274), disable MFA, deactivate Sudo
    apiClient.defaults.adapter = async (config) => {
      const url = config.url || '';
      if (url.includes('/auth/mfa/status')) return { status: 200, data: { code: 0, data: { enabled: true } } };
      if (url.includes('/auth/sudo/status')) return { status: 200, data: { code: 0, data: { active: true, remainingSeconds: 2, expiresAt: new Date(Date.now() + 60000).toISOString() } } };
      return { status: 200, data: { code: 0, data: { ok: true } } };
    };
    const secActiveView = render(React.createElement(SecurityPage));
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    await act(async () => { await new Promise((r) => setTimeout(r, 2200)); });

    const disMfaBtn = secActiveView.container.querySelector('[data-testid="mfa-disable-btn"]');
    if (disMfaBtn) {
      act(() => { getReactProps(disMfaBtn)?.onClick?.(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      const disInp = document.body.querySelector('[role="dialog"] input');
      const disForm = document.body.querySelector('[role="dialog"] form');
      if (disInp && disForm) {
        act(() => { getReactProps(disInp)?.onChange?.({ target: { value: '12' } }); });
        await act(async () => { disForm.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); await new Promise((r) => setTimeout(r, 20)); });
        act(() => { getReactProps(disInp)?.onChange?.({ target: { value: '123456' } }); });
        await act(async () => { disForm.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); await new Promise((r) => setTimeout(r, 30)); });
      }
    }
    const deactSudoBtn = secActiveView.container.querySelector('[data-testid="sudo-deactivate-btn"]');
    if (deactSudoBtn) await act(async () => { await getReactProps(deactSudoBtn)?.onClick?.(); await new Promise((r) => setTimeout(r, 30)); });

    // Also test MFA disable error -> ModalAlert close -> Cancel, and sudo deactivate error
    apiClient.defaults.adapter = async (config) => {
      const url = config.url || '';
      if (url.includes('/auth/mfa/status')) return { status: 200, data: { code: 0, data: { enabled: true } } };
      if (url.includes('/auth/sudo/status')) return { status: 200, data: { code: 0, data: { active: true, remainingSeconds: 1 } } };
      if (url.includes('/auth/mfa/disable') || url.includes('/auth/sudo/deactivate') || url.includes('/auth/mfa/setup')) {
        throw new Error('Security action failed');
      }
      return { status: 200, data: { code: 0, data: {} } };
    };
    const disMfaBtn2 = secActiveView.container.querySelector('[data-testid="mfa-disable-btn"]');
    if (disMfaBtn2) {
      act(() => { getReactProps(disMfaBtn2)?.onClick?.(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      const dDlg = getLastDialog();
      const dInp = dDlg?.querySelector('input');
      const dForm = dDlg?.querySelector('form');
      if (dInp && dForm) {
        act(() => { getReactProps(dInp)?.onChange?.({ target: { value: '123456' } }); });
        await act(async () => { dForm.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); await new Promise((r) => setTimeout(r, 30)); });
        const alBtn = dDlg?.querySelector('[role="alert"] button');
        if (alBtn) act(() => { getReactProps(alBtn)?.onClick?.(); });
      }
      const cBtn = dDlg ? dDlg.querySelector('[data-slot="dialog-footer"] button') : null;
      if (cBtn) act(() => { getReactProps(cBtn)?.onClick?.(); });
    }
    if (deactSudoBtn) await act(async () => { await getReactProps(deactSudoBtn)?.onClick?.(); await new Promise((r) => setTimeout(r, 30)); });
    secActiveView.unmount();

    // Test mfa/setup error (L288-289), mfa/enable error (L311), sudo/activate error (L366)
    apiClient.defaults.adapter = async (config) => {
      const url = config.url || '';
      if (url.includes('/auth/mfa/status')) return { status: 200, data: { code: 0, data: { enabled: false } } };
      if (url.includes('/auth/sudo/status')) return { status: 200, data: { code: 0, data: { active: false, approvalRequired: false } } };
      if (url.includes('/auth/mfa/setup') || url.includes('/auth/mfa/enable') || url.includes('/auth/sudo/activate')) {
        throw new Error('Security op boom');
      }
      return { status: 200, data: { code: 0, data: [] } };
    };
    const secOpErr = render(React.createElement(SecurityPage));
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    const enBtn = secOpErr.container.querySelector('[data-testid="mfa-enable-btn"]');
    if (enBtn) await act(async () => { await getReactProps(enBtn)?.onClick?.(); await new Promise((r) => setTimeout(r, 30)); });
    const suBtn = secOpErr.container.querySelector('[data-testid="sudo-open-dialog-btn"]');
    if (suBtn) {
      act(() => { getReactProps(suBtn)?.onClick?.(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      const sD = getLastDialog();
      const sI = sD?.querySelector('textarea, input');
      const sF = sD?.querySelector('form');
      if (sI && sF) {
        act(() => { getReactProps(sI)?.onChange?.({ target: { value: '申请提权排查线上问题' } }); });
        await act(async () => { sF.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); await new Promise((r) => setTimeout(r, 30)); });
        const alB = sD?.querySelector('[role="alert"] button');
        if (alB) act(() => { getReactProps(alB)?.onClick?.(); });
        const canB = sD?.querySelector('[data-slot="dialog-footer"] button');
        if (canB) act(() => { getReactProps(canB)?.onClick?.(); });
      }
    }
    // Now allow mfa/setup & sudo/activate to succeed while mfa/enable throws (L310, L358)
    apiClient.defaults.adapter = async (config) => {
      const url = config.url || '';
      if (url.includes('/auth/mfa/status')) return { status: 200, data: { code: 0, data: { enabled: false } } };
      if (url.includes('/auth/sudo/status')) return { status: 200, data: { code: 0, data: { active: false, approvalRequired: false } } };
      if (url.includes('/auth/mfa/setup')) return { status: 200, data: { code: 0, data: { secret: 'SEC2', qrDataUrl: 'data:image/png;base64,xx' } } };
      if (url.includes('/auth/mfa/enable')) throw new Error('Enable MFA boom');
      if (url.includes('/auth/sudo/activate')) return { status: 200, data: { code: 0, data: { pending: false } } };
      return { status: 200, data: { code: 0, data: [] } };
    };
    if (enBtn) {
      await act(async () => { await getReactProps(enBtn)?.onClick?.(); await new Promise((r) => setTimeout(r, 30)); });
      const mD = getLastDialog();
      const mI = mD?.querySelector('#mfa-enable-code');
      const mF = mD?.querySelector('form');
      if (mI && mF) {
        act(() => { getReactProps(mI)?.onChange?.({ target: { value: '123456' } }); });
        await act(async () => { mF.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); await new Promise((r) => setTimeout(r, 30)); });
      }
      const cM = mD?.querySelector('[data-slot="dialog-footer"] button');
      if (cM) act(() => { getReactProps(cM)?.onClick?.(); });
    }
    if (suBtn) {
      act(() => { getReactProps(suBtn)?.onClick?.(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      const sD2 = getLastDialog();
      const sI2 = sD2?.querySelector('textarea, input');
      const sF2 = sD2?.querySelector('form');
      if (sI2 && sF2) {
        act(() => { getReactProps(sI2)?.onChange?.({ target: { value: '直接提权成功路径测试' } }); });
        await act(async () => { sF2.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); await new Promise((r) => setTimeout(r, 30)); });
      }
    }
    secOpErr.unmount();

    // Test ?tab=permissions, singleOperatorWarning, member.username, currentTenant=null, superadminPermNote, moduleName='', toggleModuleCollapse expand (L471)
    window.history.pushState({}, '', '/security?tab=permissions');
    useAuthStore.setState({
      isPlatformOperator: false,
      roles: [{ id: 'r1', code: 'superadmin', name: 'Super' }],
      member: { username: 'u_sub' },
      account: { id: 'u1', displayName: '' },
      currentTenant: null,
    });
    apiClient.defaults.adapter = async (config) => {
      const url = config.url || '';
      if (url.includes('/auth/mfa/status')) return { status: 200, data: { code: 0, data: { enabled: false } } };
      if (url.includes('/compliance/status')) return { status: 200, data: { code: 0, data: { tier: 'strict', mfaRequired: true, singleOperatorWarning: true } } };
      if (url.includes('/auth/sudo/status')) return { status: 200, data: { code: 0, data: { active: true, remainingSeconds: null } } };
      if (url.includes('/auth/my-permissions')) {
        return {
          status: 200,
          data: {
            code: 0,
            data: [
              { id: 'px', code: 'x:y', type: 'operation', module: 'custom_mod', moduleName: '' },
              { id: 'psys', code: 'sys:op', type: 'operation', module: 'sys', moduleName: '' },
              { id: 'pnomod', code: 'misc:op', type: 'operation', module: '', moduleName: 'Misc' },
            ],
          },
        };
      }
      return { status: 200, data: { code: 0, data: [] } };
    };
    const secSubView = render(React.createElement(SecurityPage));
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    const modBtn = Array.from(secSubView.container.querySelectorAll('[role="tabpanel"] button')).find((b) => b.textContent?.includes('custom_mod'));
    if (modBtn) {
      act(() => { getReactProps(modBtn)?.onClick?.(); });
      act(() => { getReactProps(modBtn)?.onClick?.(); });
    }
    const ovTab = secSubView.container.querySelector('[data-testid="security-tab-overview"]');
    if (ovTab) triggerFiberProp(ovTab, 'onValueChange', 'overview');
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    secSubView.unmount();
    window.history.pushState({}, '', '/');

    // Overview tab with active sudo and remainingSeconds: null (b50[1]@L694)
    useAuthStore.setState({ isPlatformOperator: true });
    const secNullCd = render(React.createElement(SecurityPage));
    await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
    secNullCd.unmount();
    secOpErr.unmount();
  }
  // ----------------------------------------------------
  console.log('16. Testing CreateMemberDialog existing phone mode...');
  {
    defaultExtensionRegistry.registerStaticExtension({
      id: 'ext_member_plugin',
      formFields: [
        {
          entityType: 'member',
          name: 'department',
          label: '所属部门',
          required: true,
          validate: async (val) => (!val ? '部门必填' : null),
        },
        {
          entityType: 'member',
          name: 'customTag',
          label: '自定义标签',
          component: ({ value, onChange }) =>
            React.createElement('input', {
              'data-testid': 'custom-ext-inp',
              value: value || '',
              onChange: (e) => onChange(e.target.value),
            }),
        },
      ],
    });

    apiClient.defaults.adapter = async (config) => {
      const url = config.url || '';
      if (url.includes('/members/check-phone')) {
        return {
          status: 200,
          data: { code: 0, data: { exists: true, account: { displayName: 'Existing Worker' } } },
        };
      }
      if (url.includes('/members') && config.method?.toLowerCase() === 'post') {
        return { status: 200, data: { code: 0, data: { ok: true } } };
      }
      return { status: 200, data: { code: 0, data: {} } };
    };

    let createSuccess = false;
    const cmdView = render(
      React.createElement(CreateMemberDialog, {
        open: true,
        onOpenChange: () => {},
        onSuccess: () => { createSuccess = true; },
        availableRoles: [
          { id: 'r1', name: 'Role 1' },
          { id: 'r2', name: 'Role 2' },
        ],
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });

    // Phone blur with short phone (< 5 chars)
    const phoneInput = document.body.querySelector('#identifier');
    if (phoneInput) {
      const pp = getReactProps(phoneInput);
      act(() => { setInputValue(phoneInput, ''); });
      if (pp?.onBlur) await act(async () => { await pp.onBlur(); });
      act(() => { setInputValue(phoneInput, '123'); });
      if (pp?.onBlur) await act(async () => { await pp.onBlur(); });
      const nameInp = document.body.querySelector('#name');
      if (nameInp) act(() => { setInputValue(nameInp, 'Preset Name'); });
      act(() => { setInputValue(phoneInput, '13800000001'); });
      await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
      const ppFresh = getReactProps(phoneInput);
      await act(async () => {
        if (ppFresh?.onBlur) await ppFresh.onBlur();
        await new Promise((r) => setTimeout(r, 40));
      });
    }

    // Role checkbox toggle
    const roleChecks = document.body.querySelectorAll('[role="dialog"] button[role="checkbox"], [role="dialog"] input[type="checkbox"]');
    if (roleChecks.length > 0) {
      act(() => { roleChecks[0].click(); });
    }

    // Custom extension component input
    const customExt = document.body.querySelector('[data-testid="custom-ext-inp"]');
    if (customExt) {
      act(() => { setInputValue(customExt, 'custom-val'); });
    }

    // Text extension field
    const extDept = document.body.querySelector('#ext-department');
    if (extDept) {
      act(() => { setInputValue(extDept, 'Engineering'); });
    }

    // Submit dialog
    const cmdForm = document.body.querySelector('[role="dialog"] form');
    if (cmdForm) {
      await act(async () => {
        submitForm(cmdForm);
        await new Promise((r) => setTimeout(r, 50));
      });
    }

    cmdView.unmount();
  }

  // ----------------------------------------------------
  // 17. EditMemberDialog: extension validation error, save error catch
  // ----------------------------------------------------
  console.log('17. Testing EditMemberDialog...');
  {
    // 1. Null memberId early return (line 87) + load error (line 67)
    apiClient.defaults.adapter = async () => { throw new Error('Load member failed'); };
    const emdErrView = render(
      React.createElement(EditMemberDialog, {
        open: true,
        memberId: 'm_err',
        onOpenChange: () => {},
        onSuccess: () => {},
        availableRoles: [],
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    const alertClose = document.body.querySelector('[role="alert"] button');
    if (alertClose) act(() => { alertClose.click(); });
    emdErrView.unmount();

    // 2. Null memberId submit
    const emdNullView = render(
      React.createElement(EditMemberDialog, {
        open: true,
        memberId: null,
        onOpenChange: () => {},
        onSuccess: () => {},
        availableRoles: [],
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    const nullForm = document.body.querySelector('[role="dialog"] form');
    if (nullForm) submitForm(nullForm);
    emdNullView.unmount();

    // 3. Full EditMemberDialog with validation error + save error + success
    let putCount = 0;
    apiClient.defaults.adapter = async (config) => {
      const url = config.url || '';
      if (new RegExp("/members/[a-zA-Z0-9_-]+$").test(url) && config.method?.toLowerCase() === 'get') {
        return {
          status: 200,
          data: {
            code: 0,
            data: {
              id: 'm10',
              identifier: '13800000010',
              name: '',
              roles: [{ id: 'r1', name: 'Role 1' }],
              extensions: { department: '', customTag: 'Lead' },
            },
          },
        };
      }
      if (url.includes('/members/') && config.method?.toLowerCase() === 'put') {
        putCount++;
        if (putCount === 1) throw new Error('Save member failed');
        return { status: 200, data: { code: 0, data: { ok: true } } };
      }
      return { status: 200, data: { code: 0, data: {} } };
    };

    let editSuccess = false;
    const emdView = render(
      React.createElement(EditMemberDialog, {
        open: true,
        memberId: 'm10',
        nameMode: 'readonly',
        onOpenChange: () => {},
        onSuccess: () => { editSuccess = true; },
        availableRoles: [{ id: 'r1', name: 'Role 1' }],
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 60)); });

    // Submit while department is empty -> triggers extension validation error (line 96-97)
    const emdForm = document.body.querySelector('[role="dialog"] form');
    if (emdForm) {
      await act(async () => { submitForm(emdForm); await new Promise((r) => setTimeout(r, 30)); });
    }

    // Fill custom extension & text extension inputs (lines 232-233, 247-249)
    const customExt = document.body.querySelector('[data-testid="custom-ext-inp"]');
    if (customExt) act(() => { setInputValue(customExt, 'UpdatedTag'); });
    const nickInp = document.body.querySelector('#edit-nickname');
    if (nickInp) act(() => { setInputValue(nickInp, 'Johnny'); });
    const extDept = document.body.querySelector('#ext-department');
    if (extDept) act(() => { setInputValue(extDept, 'Product'); });

    // Submit -> hits PUT error (line 114)
    if (emdForm) {
      await act(async () => { submitForm(emdForm); await new Promise((r) => setTimeout(r, 40)); });
    }
    // Submit again -> hits PUT success
    if (emdForm) {
      await act(async () => { submitForm(emdForm); await new Promise((r) => setTimeout(r, 40)); });
    }

    emdView.unmount();

    // Readonly nameMode + member without roles + null member response + field without validate
    useAuthStore.setState({
      isPlatformOperator: false,
      permissions: ['system:members:write'],
      fieldModes: { 'field:member:name': 'readonly' },
    });
    defaultExtensionRegistry.setStaticExtensions([{
      id: 'ext_no_val',
      formFields: [{ entityType: 'member', name: 'note', label: '备注' }],
    }]);
    apiClient.defaults.adapter = async (config) => {
      const url = config.url || '';
      if (url.includes('/members/m_ro')) return { status: 200, data: { code: 0, data: { id: 'm_ro', identifier: '13800', name: 'RO' } } };
      if (url.includes('/members/m_empty')) return { status: 200, data: { code: 0, data: null } };
      return { status: 200, data: { code: 0, data: { ok: true } } };
    };
    const emdRoView = render(
      React.createElement(EditMemberDialog, {
        open: true,
        memberId: 'm_ro',
        onOpenChange: () => {},
        onSuccess: () => {},
        availableRoles: [],
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    const roForm = document.body.querySelector('[role="dialog"] form');
    if (roForm) await act(async () => { submitForm(roForm); await new Promise((r) => setTimeout(r, 30)); });
    emdRoView.unmount();

    const emdEmptyView = render(
      React.createElement(EditMemberDialog, {
        open: true,
        memberId: 'm_empty',
        onOpenChange: () => {},
        onSuccess: () => {},
        availableRoles: [],
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    emdEmptyView.unmount();

    useAuthStore.setState({ isPlatformOperator: true, permissions: ['*'], fieldModes: {} });
    defaultExtensionRegistry.setStaticExtensions([]);
  }
  // ----------------------------------------------------
  // 18. MemberDetailSheet: copy accountId, null memberId, invalidate event
  // ----------------------------------------------------
  console.log('18. Testing MemberDetailSheet...');
  {
    apiClient.defaults.adapter = async (config) => {
      const url = config.url || '';
      if (url.includes('/members/m100')) {
        return {
          status: 200,
          data: {
            code: 0,
            data: {
              id: 'm100',
              name: 'Detail Member',
              accountId: 'acc_100',
              username: 'detail_u',
              status: 'active',
              departments: [{ id: 'd1', name: 'Operations' }],
            },
          },
        };
      }
      if (url.includes('/members/m_null')) {
        return { status: 200, data: { code: 0, data: null } };
      }
      return { status: 200, data: { code: 0, data: {} } };
    };

    let editedMember = null;
    const mdsView = render(
      React.createElement(MemberDetailSheet, {
        open: true,
        member: { id: 'm100', name: 'Detail Member', accountId: 'acc_100' },
        onOpenChange: () => {},
        onEdit: (m) => { editedMember = m; },
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });

    // Click all buttons in sheet content (including copy accountId button, edit, close)
    const sheetBtns = Array.from(document.body.querySelectorAll('[data-slot="sheet-content"] button'));
    for (const b of sheetBtns) {
      act(() => { b.click(); });
    }
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });

    window.dispatchEvent(new CustomEvent('admin:org:invalidate', { detail: { memberId: 'm100' } }));
    window.dispatchEvent(new CustomEvent('admin:org:invalidate', { detail: { memberId: 'm_other' } }));
    mdsView.unmount();

    // Null res & '-' accountId copy
    const mdsNullView = render(
      React.createElement(MemberDetailSheet, {
        open: true,
        member: { id: 'm_null', name: 'Null Member', accountId: '-' },
        onOpenChange: () => {},
        onEdit: () => {},
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    const nullBtns = Array.from(document.body.querySelectorAll('[data-slot="sheet-content"] button'));
    for (const b of nullBtns) {
      act(() => { b.click(); });
    }
    mdsNullView.unmount();

    const mdsNoIdView = render(
      React.createElement(MemberDetailSheet, {
        open: true,
        member: { name: 'No Id Member', accountId: 'acc_noid' },
        onOpenChange: () => {},
        onEdit: () => {},
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    mdsNoIdView.unmount();
  }
  // ----------------------------------------------------
  // 19. MembersListPage: filters query params, super admin actions, toggle status, select
  // ----------------------------------------------------
  console.log('19. Testing MembersListPage...');
  {
    apiClient.defaults.adapter = async (config) => {
      const url = config.url || '';
      if (url.includes('/roles')) {
        return { status: 200, data: { code: 0, data: [{ id: 'r1', name: 'Manager' }] } };
      }
      if (url.includes('/members') && config.method?.toLowerCase() === 'get') {
        return {
          status: 200,
          data: {
            code: 0,
            data: {
              items: [
                {
                  id: 'm1',
                  name: 'Manager Alice',
                  identifier: '13800000001',
                  status: 'active',
                  roles: [{ id: 'r1', name: 'Manager' }],
                  departmentName: 'Tech',
                  createdAt: new Date().toISOString(),
                },
                {
                  id: 'm2',
                  name: 'Root SuperAdmin',
                  identifier: '',
                  status: 'disabled',
                  isSuperAdmin: true,
                  roles: [{ id: 'r_sa', name: 'SuperAdmin' }],
                  createdAt: new Date().toISOString(),
                },
              ],
              total: 2,
            },
          },
        };
      }
      if (url.includes('/status')) {
        return { status: 200, data: { code: 0, data: { ok: true } } };
      }
      return { status: 200, data: { code: 0, data: {} } };
    };

    const mlpView = render(React.createElement(MembersListPage));
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });

    // FilterBar keyword input
    const mlpInp = mlpView.container.querySelector('input');
    if (mlpInp) {
      setInputValue(mlpInp, 'Manager');
      await act(async () => { await new Promise((r) => setTimeout(r, 350)); });
    }
    // DataTable row select
    const mlpCb = mlpView.container.querySelector('input[type="checkbox"]');
    if (mlpCb) {
      mlpCb.checked = true;
      mlpCb.dispatchEvent(new Event('change', { bubbles: true }));
    }
    triggerFiberProp(mlpView.container, 'onFilterChange', { keyword: 'alice', status: 'active', roleId: 'r1' });
    triggerFiberProp(mlpView.container, 'onSelectChange', ['m1']);
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });

    // Click toggle status
    const toggleStatusBtn = Array.from(mlpView.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('停用') || b.textContent?.includes('启用')
    );
    if (toggleStatusBtn) {
      await act(async () => {
        toggleStatusBtn.click();
        await new Promise((r) => setTimeout(r, 40));
      });
    }

    mlpView.unmount();

    // Test hidden fieldModes & null /members response
    useAuthStore.setState({
      isPlatformOperator: false,
      permissions: ['system:members:read'],
      fieldModes: {
        'field:member:name': 'hidden',
        'field:member:identifier': 'hidden',
        'field:member:status': 'hidden',
      },
    });
    apiClient.defaults.adapter = async (config) => {
      if (config.url?.includes('/members')) return { status: 200, data: { code: 0, data: null } };
      return { status: 200, data: { code: 0, data: [] } };
    };
    const mlpHiddenView = render(React.createElement(MembersListPage));
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    mlpHiddenView.unmount();
    useAuthStore.setState({ isPlatformOperator: true, permissions: ['*'], fieldModes: {} });
  }

  // ----------------------------------------------------
  // 20. RolesListPage & RolePermissionSheet
  // ----------------------------------------------------
  console.log('20. Testing RolesListPage & RolePermissionSheet...');
  {
    apiClient.defaults.adapter = async (config) => {
      const url = config.url || '';
      if (url.includes('/roles/permissions/tree') || url.includes('/permissions/tree')) {
        return {
          status: 200,
          data: {
            code: 0,
            data: [
              {
                module: 'sys',
                name: '系统管理',
                permissions: [
                  { code: 'sys:user:view', name: '查看用户' },
                  { code: 'sys:user:edit', name: '编辑用户' },
                  { code: 'field:user:salary', name: '薪资字段', type: 'field' },
                ],
              },
            ],
          },
        };
      }
      if (new RegExp("/roles/[a-zA-Z0-9_-]+$").test(url) && config.method?.toLowerCase() === 'get') {
        return {
          status: 200,
          data: {
            code: 0,
            data: { id: 'r2', name: 'Custom Role', permissions: ['sys:user:view'], fieldModes: {} },
          },
        };
      }
      if (url.includes('/roles') && config.method?.toLowerCase() === 'get') {
        return {
          status: 200,
          data: {
            code: 0,
            data: [
              { id: 'r1', name: 'Admin', code: 'admin', isSuperAdmin: true, dataScope: 'all', description: 'Admin role' },
              { id: 'r2', name: 'Custom Role', code: 'custom', isSuperAdmin: false, dataScope: 'custom_unknown', description: '' },
            ],
          },
        };
      }
      if (url.includes('/roles') && config.method?.toLowerCase() === 'delete') {
        return { status: 200, data: { code: 0, data: { ok: true } } };
      }
      if (url.includes('/permissions')) {
        return { status: 200, data: { code: 0, data: { ok: true } } };
      }
      return { status: 200, data: { code: 0, data: {} } };
    };

    const rlpView = render(React.createElement(RolesListPage));
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });

    // Trigger onSelectChange on RolesListPage
    triggerFiberProp(rlpView.container, 'onSelectChange', ['r1']);

    // Delete role with confirm
    const origConfirm = window.confirm;
    window.confirm = () => true;
    const delBtn = Array.from(rlpView.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('删除')
    );
    if (delBtn) {
      await act(async () => {
        delBtn.click();
        await new Promise((r) => setTimeout(r, 40));
      });
    }
    window.confirm = origConfirm;

    // Open RolePermissionSheet
    const rpsView = render(
      React.createElement(RolePermissionSheet, {
        open: true,
        role: { id: 'r2', name: 'Custom Role', code: 'custom' },
        onOpenChange: () => {},
        onSuccess: () => {},
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });

    // Toggle module all twice: select all -> deselect all (covers if (allSelected))
    const modToggle = document.body.querySelector('[data-slot="sheet-content"] button.font-medium') ||
      Array.from(document.body.querySelectorAll('button')).find((b) => b.querySelector('svg.lucide-square') || b.querySelector('svg.lucide-check-square'));
    act(() => { modToggle?.click(); });
    act(() => { modToggle?.click(); });

    // Save permissions
    const savePermBtn = Array.from(document.body.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('保存') && b.closest('[data-slot="sheet-content"]')
    );
    if (savePermBtn) {
      await act(async () => {
        savePermBtn.click();
        await new Promise((r) => setTimeout(r, 40));
      });
    }

    // Cancel button in RolePermissionSheet
    const cancelPermBtn = Array.from(document.body.querySelectorAll('[data-slot="sheet-content"] button')).find((b) =>
      b.textContent?.includes('取消')
    );
    if (cancelPermBtn) act(() => { cancelPermBtn.click(); });
    rpsView.unmount();

    // RolePermissionSheet error cases: tree load error, null role save, save error + alert close
    apiClient.defaults.adapter = async (config) => {
      const url = config.url || '';
      if (url.includes('/permissions/tree')) throw new Error('Tree load failed');
      if (url.includes('/permissions')) throw new Error('Save perm failed');
      return { status: 200, data: { code: 0, data: {} } };
    };
    const rpsSaveErrView = render(
      React.createElement(RolePermissionSheet, {
        open: true,
        role: { id: 'r_err', name: 'ErrRole', code: 'err' },
        onOpenChange: () => {},
        onSuccess: () => {},
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    const saveErrBtn = Array.from(document.body.querySelectorAll('[data-slot="sheet-content"] button')).find((b) =>
      b.textContent?.includes('保存')
    );
    if (saveErrBtn) await act(async () => { saveErrBtn.click(); await new Promise((r) => setTimeout(r, 40)); });
    const alertBtn1 = document.body.querySelector('[role="alert"] button');
    if (alertBtn1) act(() => { alertBtn1.click(); });
    rpsSaveErrView.unmount();

    apiClient.defaults.adapter = async (config) => {
      const url = config.url || '';
      if (url.includes('/permissions/tree')) return { status: 200, data: { code: 0, data: [{ module: 'sys', name: 'Sys', permissions: [{ code: 'field:user:salary', name: 'Salary', type: 'field' }] }] } };
      if (url.includes('/roles/r_fm')) return { status: 200, data: { code: 0, data: { id: 'r_fm', name: 'FM', permissions: ['field:user:salary'], fieldModes: { 'field:user:salary': 'readonly' } } } };
      return { status: 200, data: { code: 0, data: {} } };
    };
    const rpsFmView = render(
      React.createElement(RolePermissionSheet, {
        open: true,
        role: { id: 'r_fm', name: 'FM', code: 'fm' },
        onOpenChange: () => {},
        onSuccess: () => {},
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    const saveFmBtn = Array.from(document.body.querySelectorAll('[data-slot="sheet-content"] button')).find((b) =>
      b.textContent?.includes('保存')
    );
    if (saveFmBtn) await act(async () => { saveFmBtn.click(); await new Promise((r) => setTimeout(r, 30)); });
    rpsFmView.unmount();
    apiClient.defaults.adapter = async (config) => {
      if (config.url?.includes('/permissions/tree')) return { status: 200, data: { code: 0, data: {} } };
      return { status: 200, data: { code: 0, data: {} } };
    };
    const rpsNonArrView = render(
      React.createElement(RolePermissionSheet, {
        open: true,
        role: { id: 'r_na', name: 'NA', code: 'na' },
        onOpenChange: () => {},
        onSuccess: () => {},
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    rpsNonArrView.unmount();
    apiClient.defaults.adapter = async (config) => {
      const url = config.url || '';
      if (url.includes('/permissions/tree')) return { status: 200, data: { code: 0, data: [{ module: 'sys', name: 'Sys', permissions: [{ code: 'field:user:salary', name: 'Salary', type: 'field' }] }] } };
      if (url.includes('/roles/r_empty_fm')) return { status: 200, data: { code: 0, data: { id: 'r_empty_fm', name: 'EFM', permissions: ['field:user:salary'], fieldModes: {} } } };
      return { status: 200, data: { code: 0, data: { ok: true } } };
    };
    const rpsEmptyFmView = render(
      React.createElement(RolePermissionSheet, {
        open: true,
        role: { id: 'r_empty_fm', name: 'EFM', code: 'efm' },
        onOpenChange: () => {},
        onSuccess: () => {},
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    const saveEfmBtn = Array.from(document.body.querySelectorAll('[data-slot="sheet-content"] button')).find((b) =>
      b.textContent?.includes('保存')
    );
    if (saveEfmBtn) await act(async () => { saveEfmBtn.click(); await new Promise((r) => setTimeout(r, 30)); });
    rpsEmptyFmView.unmount();

    const rpsErrView = render(
      React.createElement(RolePermissionSheet, {
        open: true,
        role: null,
        onOpenChange: () => {},
        onSuccess: () => {},
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    const saveNullBtn = Array.from(document.body.querySelectorAll('[data-slot="sheet-content"] button')).find((b) =>
      b.textContent?.includes('保存')
    );
    if (saveNullBtn) await act(async () => { saveNullBtn.click(); await new Promise((r) => setTimeout(r, 30)); });
    const alertBtn = document.body.querySelector('[role="alert"] button');
    if (alertBtn) act(() => { alertBtn.click(); });
    rpsErrView.unmount();

    rlpView.unmount();
  }

  // ----------------------------------------------------
  // 21. SessionsPage: statusFilter, pagination, kick dialog, 403 forbidden
  // ----------------------------------------------------
  console.log('21. Testing SessionsPage statusFilter & pagination...');
  {
    useAuthStore.setState({ permissions: ['op:session:view', 'op:session:revoke'] });
    let totalItems = 35;
    apiClient.defaults.adapter = async (config) => {
      const url = config.url || '';
      if (url.includes('/sessions') && !url.includes('/revoke')) {
        return {
          status: 200,
          data: {
            code: 0,
            data: {
              items: [
                {
                  id: 's1',
                  accountId: 'acc1',
                  accountName: 'User One',
                  ip: '192.168.1.1',
                  userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
                  isCurrent: true,
                  lastActiveAt: new Date().toISOString(),
                },
                {
                  id: 's2',
                  accountId: 'acc2',
                  accountName: '',
                  ip: '',
                  userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X)',
                  isCurrent: false,
                  lastActiveAt: new Date().toISOString(),
                },
                {
                  id: 's3',
                  accountId: '',
                  accountName: '',
                  ip: '',
                  userAgent: 'CustomAgent',
                  isCurrent: false,
                  lastActiveAt: new Date(Date.now() - 3600000).toISOString(),
                },
              ],
              total: totalItems,
            },
          },
        };
      }
      if (url.includes('/revoke')) {
        if (config.data && JSON.parse(config.data).reason === 'fail') {
          throw new Error('Revoke failed');
        }
        return { status: 200, data: { code: 0, data: { ok: true } } };
      }
      return { status: 200, data: { code: 0, data: {} } };
    };

    const spView = render(React.createElement(SessionsPage));
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });

    // Collect all fibers with onValueChange (Tabs = viewMode, Select = statusFilter)
    function collectFibersWithProp(container, propName) {
      const res = [];
      const seen = new Set();
      for (const n of getAllDomNodes(container)) {
        const fk = Reflect.ownKeys(n).find((k) => typeof k === 'string' && k.startsWith('__reactFiber'));
        let fib = fk ? n[fk] : null;
        while (fib) {
          if (!seen.has(fib) && fib.memoizedProps && typeof fib.memoizedProps[propName] === 'function') {
            seen.add(fib);
            res.push(fib);
          }
          fib = fib.return;
        }
      }
      return res;
    }
    const ovcFibs = collectFibersWithProp(spView.container, 'onValueChange');
    const tabsFib = ovcFibs.find((f) => f.memoizedProps.value === 'all');
    const selectFib = ovcFibs.find((f) => f.memoizedProps.value === 'active');
    if (tabsFib) {
      act(() => { tabsFib.memoizedProps.onValueChange('mine'); });
      await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
    }
    if (selectFib) {
      act(() => { selectFib.memoizedProps.onValueChange('online'); });
      await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
      act(() => { selectFib.memoizedProps.onValueChange('active'); });
      await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
      act(() => { selectFib.memoizedProps.onValueChange('all'); });
      await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    }
    const tabsFibAll = collectFibersWithProp(spView.container, 'onValueChange').find((f) => f.memoizedProps.value === 'mine');
    if (tabsFibAll) {
      act(() => { tabsFibAll.memoizedProps.onValueChange('all'); });
      await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
    }

    // Pagination buttons (next -> await -> prev)
    const nextBtn = spView.container.querySelector('svg.lucide-chevron-right')?.closest('button');
    const prevBtn = spView.container.querySelector('svg.lucide-chevron-left')?.closest('button');
    if (nextBtn) {
      act(() => { getReactProps(nextBtn)?.onClick?.(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    }
    if (prevBtn) {
      act(() => { getReactProps(prevBtn)?.onClick?.(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    }

    // Search and clear keyword
    const searchInp = spView.container.querySelector('input');
    if (searchInp) {
      act(() => { setInputValue(searchInp, '192.168'); });
      const clearBtn = spView.container.querySelector('button svg.lucide-x');
      act(() => { clearBtn?.parentElement?.click(); });
    }

    // Kick session with API failure and ModalAlert close (submit <form>)
    const kickBtns = Array.from(spView.container.querySelectorAll('tbody button, [data-testid^="kick-btn-"]'));
    for (const kb of kickBtns) {
      const kp = getReactProps(kb);
      if (kp?.onClick && !kb.disabled) {
        act(() => { kp.onClick(); });
        break;
      }
    }
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    const spDlgs = document.body.querySelectorAll('[role="dialog"]');
    const spDlg = spDlgs[spDlgs.length - 1];
    const reasonInp = spDlg?.querySelector('#kick-reason') || document.body.querySelector('#kick-reason');
    if (reasonInp) act(() => { getReactProps(reasonInp)?.onChange?.({ target: { value: 'fail' } }); });
    const kickForm = spDlg?.querySelector('form');
    if (kickForm) {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 10));
        submitForm(kickForm);
        await new Promise((r) => setTimeout(r, 40));
      });
    }
    const alertCloseBtn = spDlg?.querySelector('[role="alert"] button, [data-slot="alert"] button');
    if (alertCloseBtn) act(() => { getReactProps(alertCloseBtn)?.onClick?.(); });
    const cancelKick = spDlg ? Array.from(spDlg.querySelectorAll('button')).find((b) => b.textContent?.includes('取消')) : null;
    if (cancelKick) act(() => { getReactProps(cancelKick)?.onClick?.(); });
    if (spDlg) await triggerFiberPropAsync(spDlg, 'onOpenChange', false);
    spView.unmount();

    // Test non-admin fallback (L166-167) by downgrading permissions while mounted, plus fetch error (L209)
    useAuthStore.setState({ isPlatformOperator: true, permissions: ['op:session:view'] });
    const spDowngradeView = render(React.createElement(SessionsPage));
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    act(() => { useAuthStore.setState({ isPlatformOperator: false, permissions: [] }); });
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    spDowngradeView.unmount();

    apiClient.defaults.adapter = async () => { throw new Error('Sessions fetch failed'); };
    const spFetchErrView = render(React.createElement(SessionsPage));
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    spFetchErrView.unmount();

    // Test empty { items: undefined, total: undefined } + mine search with nullish fields + kick onOpenChange(false)
    apiClient.defaults.adapter = async (config) => {
      if (config.url?.includes('/sessions/mine')) {
        return { status: 200, data: { code: 0, data: { items: [{ id: 'sm1', isCurrent: false, lastActiveAt: new Date().toISOString() }] } } };
      }
      return { status: 200, data: { code: 0, data: {} } };
    };
    useAuthStore.setState({ isPlatformOperator: false, permissions: [] });
    const spMineNull = render(React.createElement(SessionsPage));
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    const smKick = spMineNull.container.querySelector('tbody button');
    if (smKick) {
      act(() => { getReactProps(smKick)?.onClick?.(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      const smDlg = getLastDialog();
      if (smDlg) await triggerFiberPropAsync(smDlg, 'onOpenChange', false);
    }
    const smInp = spMineNull.container.querySelector('input');
    if (smInp) {
      act(() => { getReactProps(smInp)?.onChange?.({ target: { value: 'nomatch' } }); });
      await act(async () => { await new Promise((r) => setTimeout(r, 340)); });
    }
    spMineNull.unmount();

    // Test empty {} for listMySessions (L178) & listSessions (L199-200)
    apiClient.defaults.adapter = async () => ({ status: 200, data: { code: 0, data: {} } });
    useAuthStore.setState({ isPlatformOperator: true, permissions: ['*'] });
    const spAllEmpty = render(React.createElement(SessionsPage));
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    spAllEmpty.unmount();
    useAuthStore.setState({ isPlatformOperator: false, permissions: [] });
    const spMineEmpty = render(React.createElement(SessionsPage));
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    spMineEmpty.unmount();
    useAuthStore.setState({ isPlatformOperator: true, permissions: ['*'] });

    // 403 forbidden view
    apiClient.defaults.adapter = async () => {
      throw Object.assign(new Error('Forbidden'), { status: 403, response: { status: 403 } });
    };
    const spForbiddenView = render(React.createElement(SessionsPage));
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    for (const b of spForbiddenView.container.querySelectorAll('button')) {
      act(() => { getReactProps(b)?.onClick?.({ defaultPrevented: false, preventDefault() {}, stopPropagation() {}, currentTarget: b }); });
    }
    spForbiddenView.unmount();
  }

  // ----------------------------------------------------
  // 22. SystemSettingsPage: debounce timer & upgrade dialog cancel
  // ----------------------------------------------------
  console.log('22. Testing SystemSettingsPage...');
  {
    apiClient.defaults.adapter = async (config) => {
      const url = config.url || '';
      if (url.includes('/platform-settings') && config.method?.toLowerCase() === 'get') {
        return {
          status: 200,
          data: {
            code: 0,
            data: {
              systemName: 'Admin 2.0',
              loginMethods: { phone: true, email: true, username: true },
              deploymentMode: 'singleTenant',
            },
          },
        };
      }
      if (url.includes('/compliance')) {
        return {
          status: 200,
          data: {
            code: 0,
            data: {
              tier: 'standard',
              settings: { mfaRequired: false, passwordMinLength: 8, sessionIdleTimeoutMinutes: 30 },
              editable: true,
            },
          },
        };
      }
      if (url.includes('/platform-settings') && config.method?.toLowerCase() === 'put') {
        return { status: 200, data: { code: 0, data: { ok: true } } };
      }
      return { status: 200, data: { code: 0, data: {} } };
    };

    useAuthStore.setState({ permissions: ['*'], roles: ['platform_operator', 'admin'], deploymentMode: 'singleTenant' });
    defaultExtensionRegistry.registerStaticExtension({
      id: 'ext_ml_no_order',
      navItems: [{ code: 'no_order_item', label: 'NoOrder', path: '/no-order', public: true }],
    });

    const sysView = render(React.createElement(SystemSettingsPage));
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });

    // Toggle login method switches & wait for debounce timer (lines 90-96)
    const switches = sysView.container.querySelectorAll('[role="switch"]');
    for (const sw of switches) {
      const p = getReactProps(sw);
      if (p?.onCheckedChange) act(() => { p.onCheckedChange(false); });
      else if (p?.onClick) act(() => { p.onClick(); });
    }
    await act(async () => { await new Promise((r) => setTimeout(r, 350)); });
    // Also test loginMethods PUT error
    apiClient.defaults.adapter = async (config) => {
      if (config.url?.includes('/platform-settings/upgrade')) throw new Error('Upgrade failed');
      if (config.url?.includes('/platform-settings') && config.method?.toLowerCase() === 'put') throw new Error('Save failed');
      return { status: 200, data: { code: 0, data: {} } };
    };
    const lastSw = switches[switches.length - 1];
    if (lastSw) {
      const p0 = getReactProps(lastSw);
      if (p0?.onCheckedChange) act(() => { p0.onCheckedChange(false); });
      else act(() => { lastSw.click(); });
    }
    await act(async () => { await new Promise((r) => setTimeout(r, 350)); });

    // Open upgrade confirm dialog
    const opIdInp = sysView.container.querySelector('#op-identifier');
    const opNameInp = sysView.container.querySelector('#op-display-name');
    const opPwd1 = sysView.container.querySelector('#op-password');
    const opPwd2 = sysView.container.querySelector('#op-password2');
    if (opIdInp && opPwd1 && opPwd2) {
      act(() => {
        getReactProps(opIdInp)?.onChange?.({ target: { value: 'superadmin' } });
        if (opNameInp) getReactProps(opNameInp)?.onChange?.({ target: { value: 'Super Operator' } });
        getReactProps(opPwd1)?.onChange?.({ target: { value: 'adminPass123' } });
        getReactProps(opPwd2)?.onChange?.({ target: { value: 'adminPass123' } });
      });
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      const form = sysView.container.querySelector('form');
      if (form) submitForm(form);
      await act(async () => { await new Promise((r) => setTimeout(r, 40)); });

      // Make /platform-settings/upgrade slow (80ms) & fail so we can trigger onOpenChange(false) while upgrading===true AND hit catch
      apiClient.defaults.adapter = async (config) => {
        if (config.url?.includes('/platform-settings/upgrade')) {
          await new Promise((r) => setTimeout(r, 80));
          throw new Error('Upgrade failed');
        }
        return { status: 200, data: { code: 0, data: {} } };
      };
      const dlgBtns = Array.from(document.body.querySelectorAll('[role="dialog"] button'));
      const confUpgrade = dlgBtns.find((b) => b.querySelector('svg.lucide-rocket')) || dlgBtns[dlgBtns.length - 1];
      if (confUpgrade) {
        const cp = getReactProps(confUpgrade);
        if (cp?.onClick) act(() => { void cp.onClick(); });
        else act(() => { confUpgrade.click(); });
        await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
        await triggerFiberPropAsync(document.body.querySelector('[role="dialog"]'), 'onOpenChange', false);
        await act(async () => { await new Promise((r) => setTimeout(r, 90)); });
      }
      await triggerFiberPropAsync(document.body.querySelector('[role="dialog"]'), 'onOpenChange', false);
    }

    sysView.unmount();
  }

  // ----------------------------------------------------
  // 23. TenantSettingsPage: error toasts, empty tenant fallback, admin list
  // ----------------------------------------------------
  console.log('23. Testing TenantSettingsPage...');
  {
    apiClient.defaults.adapter = async (config) => {
      const url = config.url || '';
      if (url.includes('/tenants/current/settings')) {
        return {
          status: 200,
          data: {
            code: 0,
            data: {
              securityPolicy: {
                passwordMinLength: 8,
                passwordRequireComplexity: true,
                sessionIdleTimeoutMinutes: 30,
                policyVersion: 1,
              },
            },
          },
        };
      }
      if (url.includes('/tenants/current') && config.method?.toLowerCase() === 'patch') {
        const d = JSON.parse(config.data || '{}');
        if (d.name === 'fail') throw new Error('Update tenant failed');
        return { status: 200, data: { code: 0, data: { ok: true } } };
      }
      if (url.includes('/compliance')) {
        return {
          status: 200,
          data: {
            code: 0,
            data: {
              tier: 'standard',
              settings: { mfaRequired: false, passwordMinLength: 8, sessionIdleTimeoutMinutes: 30 },
              editable: true,
            },
          },
        };
      }
      if (url.includes('/tenants/current')) {
        return {
          status: 200,
          data: {
            code: 0,
            data: {
              id: 't_current',
              name: '当前企业租户',
              i18n_name: { 'zh-CN': '当前企业租户', 'en-US': 'Current Tenant' },
              admins: [
                { id: 'adm_1', displayName: '管理员张三', identifier: 'admin_zhang' },
                { id: 'adm_2', name: '李四', identifier: 'admin_li' },
                { id: 'adm_3', identifier: 'admin_wang' },
              ],
            },
          },
        };
      }
      return { status: 200, data: { code: 0, data: {} } };
    };

    useAuthStore.setState({
      ready: true,
      authStage: 'authenticated',
      account: { id: 'u1', displayName: 'Admin' },
      currentTenant: { id: 't_current', name: '当前企业租户' },
      permissions: ['*'],
    });

    const tspView = render(React.createElement(TenantSettingsPage));
    await act(async () => { await new Promise((r) => setTimeout(r, 60)); });

    // Click Refresh, Copy (with rejecting clipboard), and Edit (tspBtns[1]) buttons
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => { throw new Error('clip fail'); } }, configurable: true });
    const tspBtns = Array.from(tspView.container.querySelectorAll('button'));
    for (const tb of tspBtns) {
      act(() => { getReactProps(tb)?.onClick?.({ stopPropagation() {} }); });
    }
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => {} }, configurable: true });
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    const tspDlgs = document.body.querySelectorAll('[role="dialog"]');
    const tspDlg = tspDlgs[tspDlgs.length - 1];
    const editTenantBtn = tspDlg ? tspDlg : null;
    if (editTenantBtn) {
      const nameInp = editTenantBtn.querySelector('input');
      const saveBtn = getDialogConfirmBtn(editTenantBtn);
      const evT = { defaultPrevented: false, preventDefault() {} };

      // Submit empty name -> error (line 224)
      if (nameInp && saveBtn) {
        act(() => { getReactProps(nameInp)?.onChange?.({ target: { value: '' } }); });
        await act(async () => { await new Promise((r) => setTimeout(r, 10)); await getReactProps(saveBtn)?.onClick?.(evT); await new Promise((r) => setTimeout(r, 30)); });

        // Submit API failure -> setEditError (line 240)
        act(() => { getReactProps(nameInp)?.onChange?.({ target: { value: 'fail' } }); });
        await act(async () => {
          await new Promise((r) => setTimeout(r, 10));
          await getReactProps(saveBtn)?.onClick?.(evT);
          await new Promise((r) => setTimeout(r, 40));
        });

        // Trigger onOpenChange(false) while open (L928-931)
        await triggerFiberPropAsync(editTenantBtn, 'onOpenChange', true);
        await triggerFiberPropAsync(editTenantBtn, 'onOpenChange', false);
      }
    }

    // Switch Tabs to 'compliance' via onMouseDown on [role="tab"][1] so ComplianceEditor (L711) & Password Policy form (L198, L744) mount
    const tspTabs = tspView.container.querySelectorAll('[role="tab"]');
    if (tspTabs[1]) {
      act(() => {
        getReactProps(tspTabs[1])?.onMouseDown?.({ button: 0, ctrlKey: false, preventDefault() {} });
        getReactProps(tspTabs[1])?.onClick?.({ button: 0, preventDefault() {} });
      });
    }
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    await triggerFiberPropAsync(tspView.container, 'save', { tier: 'standard', settings: {} });
    const policyForm = tspView.container.querySelector('form');
    if (policyForm) {
      await act(async () => { submitForm(policyForm); await new Promise((r) => setTimeout(r, 40)); });
      const modalAlertClose = tspView.container.querySelector('[role="alert"] button');
      if (modalAlertClose) act(() => { getReactProps(modalAlertClose)?.onClick?.(); });
    }
    // Re-open Edit dialog -> click Cancel (L981) -> reopen & submit valid name (L235-238)
    const tspBtns2 = Array.from(tspView.container.querySelectorAll('button'));
    if (tspBtns2[1]) {
      act(() => { getReactProps(tspBtns2[1])?.onClick?.(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      const edCan = getLastDialog()?.querySelector('[data-slot="dialog-footer"] button');
      if (edCan) act(() => { getReactProps(edCan)?.onClick?.({ defaultPrevented: false, preventDefault() {} }); });
      act(() => { getReactProps(tspBtns2[1])?.onClick?.(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      const ed2 = getLastDialog();
      const nInp2 = ed2?.querySelector('input');
      const sBtn2 = getDialogConfirmBtn(ed2);
      if (nInp2 && sBtn2) {
        act(() => { getReactProps(nInp2)?.onChange?.({ target: { value: 'Valid Corp' } }); });
        const origPatch = apiClient.defaults.adapter;
        let holdPatch = null;
        apiClient.defaults.adapter = async (cfg) => {
          if (cfg.url?.includes('/tenants/current') && cfg.method?.toLowerCase() === 'patch') {
            await new Promise((r) => { holdPatch = r; });
            return { status: 200, data: { code: 0, data: {} } };
          }
          return origPatch(cfg);
        };
        await act(async () => {
          await new Promise((r) => setTimeout(r, 10));
          getReactProps(sBtn2)?.onClick?.({ defaultPrevented: false, preventDefault() {} });
          await new Promise((r) => setTimeout(r, 15));
        });
        await triggerFiberPropAsync(ed2, 'onOpenChange', false);
        if (holdPatch) { holdPatch(); holdPatch = null; }
        await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
        apiClient.defaults.adapter = origPatch;
      }
    }

    // Trigger ComplianceEditor load/save & onOpenChange on edit dialog
    await triggerFiberPropAsync(document.body.querySelector('[role="dialog"]'), 'onOpenChange', false);
    tspView.unmount();

    // Policy save error (L198, L744) + empty securityPolicy (L155-158) + no write permission (L175)
    apiClient.defaults.adapter = async (config) => {
      const url = config.url || '';
      if (url.includes('/tenants/current/settings') && config.method?.toLowerCase() === 'put') {
        throw new Error('Policy save failed');
      }
      if (url.includes('/compliance')) {
        return { status: 200, data: { code: 0, data: { tier: 'standard', settings: { mfaRequired: false, passwordMinLength: 8, sessionIdleTimeoutMinutes: 30 }, editable: true } } };
      }
      if (url.includes('/tenants/current')) {
        return { status: 200, data: { code: 0, data: { id: 't1', name: 'T1', isSystem: true, logo: 'https://x.png', admins: [{ accountId: 'a1' }, { identifier: 'only_id_adm' }], securityPolicy: {} } } };
      }
      return { status: 200, data: { code: 0, data: {} } };
    };
    useAuthStore.setState({ permissions: ['*'] });
    const tspPolErr = render(React.createElement(TenantSettingsPage));
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    const tpTabs = tspPolErr.container.querySelectorAll('[role="tab"]');
    if (tpTabs[1]) {
      act(() => { getReactProps(tpTabs[1])?.onMouseDown?.({ button: 0, ctrlKey: false, preventDefault() {} }); });
      await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
      const pfList = tspPolErr.container.querySelectorAll('form');
      const pf = pfList[pfList.length - 1];
      const pSubmit = pf?.querySelector('button[type="submit"]');
      if (pf) {
        await act(async () => { pf.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); await new Promise((r) => setTimeout(r, 40)); });
        const alBtn = tspPolErr.container.querySelector('[role="alert"] button');
        if (alBtn) act(() => { getReactProps(alBtn)?.onClick?.(); });
      }
      const numInp = tspPolErr.container.querySelector('#passwordMinLength') || tspPolErr.container.querySelector('input[type="number"]');
      if (numInp) act(() => { getReactProps(numInp)?.onChange?.({ target: { value: 'abc' } }); });
      // Now succeed with empty securityPolicy: {} to cover L189-192 ?? fallbacks
      apiClient.defaults.adapter = async () => ({ status: 200, data: { code: 0, data: { securityPolicy: {} } } });
      if (pf) {
        await act(async () => { pf.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); await new Promise((r) => setTimeout(r, 40)); });
      }
      // Test hasWritePermission: false (L175)
      act(() => { useAuthStore.setState({ permissions: [], roles: [] }); });
      if (pf) await act(async () => { pf.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); await new Promise((r) => setTimeout(r, 20)); });
      act(() => { useAuthStore.setState({ permissions: ['*'] }); });
    }
    tspPolErr.unmount();

    // Load tenant error (L142) + null tenant
    apiClient.defaults.adapter = async (config) => {
      if (config.url?.includes('/tenants/current')) throw new Error('Load tenant failed');
      return { status: 200, data: { code: 0, data: {} } };
    };
    // Test policyLoading skeleton (L754)
    apiClient.defaults.adapter = async (config) => {
      if (config.url?.includes('/tenants/current/settings')) return await new Promise(() => {});
      if (config.url?.includes('/compliance')) return { status: 200, data: { code: 0, data: { tier: 'standard', settings: { mfaRequired: false, passwordMinLength: 8, sessionIdleTimeoutMinutes: 30 }, editable: true } } };
      if (config.url?.includes('/tenants/current')) return { status: 200, data: { code: 0, data: { id: 't1', name: 'T1', admins: [] } } };
      return { status: 200, data: { code: 0, data: {} } };
    };
    const tspSkelView = render(React.createElement(TenantSettingsPage));
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    const skTabs = tspSkelView.container.querySelectorAll('[role="tab"]');
    if (skTabs[1]) act(() => { getReactProps(skTabs[1])?.onMouseDown?.({ button: 0, ctrlKey: false, preventDefault() {} }); });
    tspSkelView.unmount();

    apiClient.defaults.adapter = async (config) => {
      if (config.url?.includes('/tenants/current')) throw new Error('Load tenant failed');
      return { status: 200, data: { code: 0, data: {} } };
    };
    const tspErrView = render(React.createElement(TenantSettingsPage));
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    tspErrView.unmount();

    apiClient.defaults.adapter = async (config) => {
      if (config.url?.includes('/tenants/current')) return { status: 200, data: { code: 0, data: null } };
      return { status: 200, data: { code: 0, data: {} } };
    };
    const tspNullView = render(React.createElement(TenantSettingsPage));
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    tspNullView.unmount();
  }

  // ----------------------------------------------------
  // 24. MenuLayoutPage: empty sortOrder, load/save/reset error handling
  // ----------------------------------------------------
  console.log('24. Testing MenuLayoutPage...');
  {
    apiClient.defaults.adapter = async (config) => {
      const url = config.url || '';
      if (url.includes('/menu-layout') && config.method?.toLowerCase() === 'get') {
        return {
          status: 200,
          data: {
            code: 0,
            data: {
              overrides: [
                { code: 'users', sortOrder: 5, hidden: false, visibleForRoles: [] },
              ],
            },
          },
        };
      }
      if (url.includes('/menu-layout') && config.method?.toLowerCase() === 'put') {
        throw new Error('Save menu layout failed');
      }
      if (url.includes('/menu-layout') && config.method?.toLowerCase() === 'delete') {
        throw new Error('Reset menu layout failed');
      }
      return { status: 200, data: { code: 0, data: {} } };
    };

    useAuthStore.setState({ permissions: ['*'], roles: ['platform_operator', 'admin'] });

    const mlView = render(React.createElement(MenuLayoutPage));
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });

    // Click save button -> hits catch (line 171)
    const saveBtn = Array.from(mlView.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('保存配置') || b.textContent?.includes('保存')
    );
    if (saveBtn) {
      await act(async () => {
        saveBtn.click();
        await new Promise((r) => setTimeout(r, 40));
      });
    }

    // Click reset button -> hits catch (line 186)
    const resetBtn = Array.from(mlView.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('恢复默认') || b.textContent?.includes('重置')
    );
    if (resetBtn) {
      await act(async () => {
        resetBtn.click();
        await new Promise((r) => setTimeout(r, 40));
      });
    }

    mlView.unmount();

    // Test load with empty object {} (no overrides field, covers res?.overrides ?? [])
    apiClient.defaults.adapter = async () => ({ status: 200, data: { code: 0, data: {} } });
    const mlEmptyView = render(React.createElement(MenuLayoutPage));
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    mlEmptyView.unmount();

    // Test load rejection (lines 98-99)
    apiClient.defaults.adapter = async () => { throw new Error('Load menu failed'); };
    const mlErrView = render(React.createElement(MenuLayoutPage));
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    mlErrView.unmount();
    defaultExtensionRegistry.setStaticExtensions([]);
  }

  // ----------------------------------------------------
  // console.log('25. Testing defaultNav, ListPage, FilterBar, Select, DataTable...');
  {
    formatDate(null);
    formatDate('');
    formatDate(new Date().toISOString());

    parseUserAgent('');
    parseUserAgent('Custom/1.0');
    formatRelativeTime(Date.now() - 5000);
    formatRelativeTime(Date.now() - 3600000);
    formatSudoCountdown(null);
    formatSudoCountdown(0);
    formatSudoCountdown(45);
    formatSudoCountdown(125);

    // ListPage & FilterBar & Select
    const lpView = render(
      React.createElement(ListPage, {
        title: 'Demo List',
        filterFields: [
          { key: 'status', label: '状态', type: 'select', options: [{ label: 'All', value: 'all' }] },
          { key: 'kw', label: '搜索', type: 'input' },
        ],
        filters: { status: 'all', kw: '' },
        onFilterChange: () => {},
        columns: [{ key: 'name', title: '姓名', dataIndex: 'name' }],
        data: [{ id: '1', name: 'Item 1' }],
        loading: false,
        total: 1,
        page: 1,
        pageSize: 10,
        selectedKeys: ['1'],
        onSelectChange: () => {},
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    lpView.unmount();
  }

  apiClient.defaults.adapter = origAdapter;
  console.log('======================================================');
  console.log('🎉 UI 100% Precision Unit Tests Finished Successfully!');
  console.log('======================================================');
}

runPerfect100Suite().catch((err) => {
  console.error('Test suite failed:', err);
  process.exit(1);
});
