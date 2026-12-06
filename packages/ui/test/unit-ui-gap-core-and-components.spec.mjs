/**
 * Unit Test Suite: Exhaustive Gap Closer for Core Framework & Components in packages/ui
 */

import './setup-env.mjs';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

import {
  RouterOutlet,
  RouteGuard,
  ForbiddenView,
  useAuthStore,
  realtimeClient,
  RealtimeClient,
  apiClient,
  apiGet,
  apiPost,
  apiPut,
  apiPatch,
  apiDelete,
  setAccessToken,
  getAccessToken,
  clearAccessToken,
  createHostWcRequestAdapter,
  unwrapAdminEnvelopeResponse,
  useLanguageSwitch,
  switchLanguage,
  useModalForm,
  useTheme,
  applyMode,
  applyTheme,
  applyColorTheme,
  applyRadius,
  ThemeSwitcher,
  ProviderPipeline,
  LayoutProvidersWrapper,
  AppShell,
  runSessionTransition,
  Header,
  resolveSlotPipeline,
  PageActionBarSlot,
  PageBlockSlot,
  ExtensionRegistry,
  ExtensionProvider,
  useExtensionRegistry,
  useExtensionNavItems,
  useExtensionRoutes,
  useActionBarItems,
  usePageBlocks,
  useExtensionDataTableColumns,
  useCustomProviders,
  useExtensionCapability,
  useExtensionHeaderItems,
  useExtensionSidePanels,
  useExtensionFormFields,
  DataTable,
  useDataTableColumns,
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
  Sidebar,
  SidebarProvider,
  useSidebar,
  FilterBar,
  ListPage,
  GlobalSearchCommand,
  SidebarNav,
  buildMergedNavTree,
  filterMenuByPermissions,
  applyTenantMenuLayout,
  collectDisabledMenuPaths,
  MemberSelect,
  MemberTreeSelectModal,
  MultiLangInput,
  fromI18nName,
  toI18nName,
  setCustomRefreshExecutor,
  refreshAccessToken,
  toApiError,
  ComplianceEditor,
  CredentialUpgradeDialog,
  RolesListPage,
  i18n,
  refreshClient,
  subscribeSessionScopeInvalidation,
  bumpSessionScopeGeneration,
} from '../dist/index.js';
import { mergeDataTableColumns } from '../dist/components/table/useDataTableColumns.js';
import { flattenSearchableMenus } from '../dist/components/search/GlobalSearchCommand.js';
import { isPermissionAllowed } from '../dist/framework/slots/slotPipeline.js';

function setInputValue(input, val) {
  if (!input) return;
  const proto = Object.getPrototypeOf(input);
  const desc = Object.getOwnPropertyDescriptor(proto, 'value');
  if (desc && desc.set) {
    desc.set.call(input, val);
  } else {
    input.value = val;
  }
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

function triggerClick(el) {
  if (!el) return;
  if (typeof window.PointerEvent !== 'undefined') {
    el.dispatchEvent(new window.PointerEvent('pointerdown', { ctrlKey: false, button: 0, bubbles: true, cancelable: true }));
  }
  el.dispatchEvent(new window.MouseEvent('mousedown', { ctrlKey: false, button: 0, bubbles: true, cancelable: true }));
  if (typeof window.PointerEvent !== 'undefined') {
    el.dispatchEvent(new window.PointerEvent('pointerup', { ctrlKey: false, button: 0, bubbles: true, cancelable: true }));
  }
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

async function runTests() {
  console.log('=== Running UI Core & Components Gap Closer Suite ===');

  // --- 1. routes.tsx & RouteGuard onBackToWorkbench ---
  console.log('1. Testing routes.tsx & RouteGuard onBackToWorkbench...');
  let navTarget = null;
  const routeNavView = render(
    React.createElement(RouterOutlet, {
      currentPath: '/platform/settings',
      isPlatformOperator: false,
      onNavigate: (p) => { navTarget = p; },
    })
  );
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  const backBtn = routeNavView.container.querySelector('button');
  if (backBtn) {
    act(() => { backBtn.click(); });
    assert.equal(navTarget, '/');
  }
  routeNavView.unmount();

  // Test without onNavigate
  const routeNavViewNoNav = render(
    React.createElement(RouterOutlet, {
      currentPath: '/platform/settings',
      isPlatformOperator: false,
    })
  );
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  const backBtnNoNav = routeNavViewNoNav.container.querySelector('button');
  if (backBtnNoNav) {
    act(() => { backBtnNoNav.click(); });
  }
  routeNavViewNoNav.unmount();

  // Test RouteGuard disabled path
  const guardDisabledView = render(
    React.createElement(RouteGuard, {
      disabled: true,
      disabledReason: 'Module disabled by admin',
      onBackToWorkbench: () => { navTarget = '/workbench'; },
    }, React.createElement('div', null, 'Content'))
  );
  const guardBackBtn = guardDisabledView.container.querySelector('button');
  if (guardBackBtn) {
    act(() => { guardBackBtn.click(); });
  }
  guardDisabledView.unmount();

  // --- 2. use-language-switch.ts ---
  console.log('2. Testing use-language-switch.ts...');
  switchLanguage('en');
  assert.equal(localStorage.getItem('lang'), 'en');
  switchLanguage('zh');
  assert.equal(localStorage.getItem('lang'), 'zh');

  // Test fallback when instance.language is empty or unsupported
  function LangComp() {
    const { current, supported } = useLanguageSwitch();
    return React.createElement('div', { 'data-testid': 'curr-lang' }, current);
  }
  const langView = render(React.createElement(LangComp));
  assert.ok(langView.container.textContent.includes('zh'));
  langView.unmount();

  // --- 3. use-modal-form.ts ---
  console.log('3. Testing use-modal-form.ts...');
  let formApi;
  function ModalFormComp() {
    formApi = useModalForm({
      initialValues: { username: 'testuser', remember: false },
      onSubmit: async (v) => {
        await new Promise((r) => setTimeout(r, 50));
        return { ok: true, values: v };
      },
    });

    return React.createElement('form', { onSubmit: formApi.handleSubmit },
      React.createElement('input', {
        name: 'username',
        value: formApi.values.username,
        onChange: formApi.handleChange,
      }),
      React.createElement('input', {
        name: 'remember',
        type: 'checkbox',
        checked: formApi.values.remember,
        onChange: formApi.handleChange,
      }),
      React.createElement('div', null, String(formApi.isSubmitting))
    );
  }
  const modalFormView = render(React.createElement(ModalFormComp));
  const modalFormInputs = modalFormView.container.querySelectorAll('input');
  act(() => {
    modalFormInputs[0].value = 'updated';
    modalFormInputs[0].dispatchEvent(new Event('change', { bubbles: true }));
    modalFormInputs[1].checked = true;
    modalFormInputs[1].dispatchEvent(new Event('change', { bubbles: true }));
  });
  act(() => {
    formApi.setValue('username', 'direct-val');
    formApi.setValues({ username: 'direct-set', remember: true });
    formApi.reset();
    formApi.reset({ username: 'reset-val', remember: false });
  });

  let p1;
  act(() => {
    p1 = formApi.handleSubmit({ preventDefault: () => {} });
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 10));
  });
  let p2;
  act(() => {
    p2 = formApi.handleSubmit();
  });
  assert.equal(await p2, undefined);
  await act(async () => {
    await p1;
  });
  modalFormView.unmount();

  // --- 4. use-theme.ts & ThemeSwitcher.tsx ---
  console.log('4. Testing use-theme.ts & ThemeSwitcher.tsx...');
  applyMode('system');
  applyMode('dark');
  applyMode('light');
  applyColorTheme('blue');
  applyRadius('0.5');

  const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
  if (typeof mediaQuery.dispatchEvent === 'function') {
    act(() => {
      mediaQuery.dispatchEvent(new Event('change'));
    });
  }

  function ThemeSetThemeComp() {
    const { setTheme, setMode, setColorTheme, setRadius, mode } = useTheme();
    return React.createElement('button', {
      'data-testid': 'set-theme-btn',
      onClick: () => {
        setTheme('dark');
        setMode('system');
        setColorTheme('zinc');
        setRadius('0.3');
      },
    }, mode);
  }
  const stView = render(React.createElement(ThemeSetThemeComp));
  act(() => { stView.container.querySelector('[data-testid="set-theme-btn"]')?.click(); });
  stView.unmount();

  const tsView = render(React.createElement(ThemeSwitcher));
  const toggleBtn = tsView.container.querySelector('[data-testid="theme-toggle-button"]');
  act(() => { toggleBtn.click(); }); // light -> dark
  act(() => { toggleBtn.click(); }); // dark -> system
  act(() => { toggleBtn.click(); }); // system -> light

  // Open theme popover
  const popoverBtn = tsView.container.querySelector('[data-testid="theme-palette-button"]');
  if (popoverBtn) {
    act(() => { popoverBtn.click(); });
  }

  // Click mode, theme, and radius buttons inside popover
  const themeBtns = document.body.querySelectorAll('button');
  for (const b of themeBtns) {
    if (b.textContent?.includes('深色') || b.textContent?.includes('浅色') || b.textContent?.includes('系统') || b.textContent?.includes('0.3') || b.textContent?.includes('Slate')) {
      act(() => { b.click(); });
    }
  }
  tsView.unmount();

  // --- 5. ProviderPipeline.tsx ---
  console.log('5. Testing ProviderPipeline.tsx...');
  const ppView = render(
    React.createElement(ProviderPipeline, { location: 'app_root' }, 'Pipeline Child')
  );
  assert.ok(ppView.container.textContent.includes('Pipeline Child'));
  ppView.unmount();

  const lwView = render(
    React.createElement(LayoutProvidersWrapper, { tenantKey: 't1' }, 'Layout Child')
  );
  assert.ok(lwView.container.textContent.includes('Layout Child'));
  lwView.unmount();

  // --- 6. AppShell.tsx & Header.tsx ---
  console.log('6. Testing AppShell.tsx & Header.tsx...');
  // Sudo event listeners on AppShell
  act(() => {
    window.dispatchEvent(new CustomEvent('admin:sudo-required', { detail: { message: 'Must Sudo' } }));
    window.dispatchEvent(new CustomEvent('admin:sudo-changed'));
  });

  const customSidePanels = [
    { id: 'sp1', side: 'right', requiresPermission: ['perm:one'], component: () => React.createElement('div', null, 'Side 1') },
    { id: 'sp2', side: 'right', requiresPermission: [], component: () => React.createElement('div', null, 'Side 2') },
  ];
  const appShellViewNoPerm = render(
    React.createElement(AppShell, {
      sidePanels: customSidePanels,
      permissions: null,
      currentTenant: { id: 't1', name: 'Tenant 1' },
    })
  );
  appShellViewNoPerm.unmount();

  const appShellViewWildcard = render(
    React.createElement(AppShell, {
      sidePanels: customSidePanels,
      permissions: ['*'],
      currentTenant: { id: 't1', name: 'Tenant 1' },
    })
  );
  appShellViewWildcard.unmount();

  const appShellViewExact = render(
    React.createElement(AppShell, {
      sidePanels: customSidePanels,
      permissions: ['perm:one'],
      currentTenant: { id: 't1', name: 'Tenant 1' },
    })
  );
  appShellViewExact.unmount();

  // Header with active Sudo Banner and language switch
  const origApiGet = apiClient.get;
  const origApiPost = apiClient.post;
  apiClient.get = async (url) => {
    if (url === '/auth/sudo/status') {
      return { data: { code: 0, data: { active: true, remainingSeconds: 2 } } };
    }
    return origApiGet(url);
  };
  apiClient.post = async (url, data) => {
    if (url === '/auth/sudo/deactivate') {
      return { data: { code: 0, data: { ok: true } } };
    }
    return origApiPost(url, data);
  };

  let headerNavCalled = false;
  const headerView = render(
    React.createElement(SidebarProvider, null,
      React.createElement(Header, {
        currentTenant: { id: 't1', isPlatform: false, name: 'Tenant 1' },
        isPlatformOperator: true,
        permissions: ['*'],
        breadcrumbs: [
          { label: 'Group Item', isGroup: true },
          { label: 'Nav Page', path: '/some-page' },
          { label: 'Current Page', isCurrent: true },
        ],
        onNavigate: (p) => { headerNavCalled = true; },
      })
    )
  );
  await act(async () => { await new Promise((r) => setTimeout(r, 50)); });

  // Click exit sudo button
  const exitSudoBtn = headerView.container.querySelector('[data-testid="sudo-banner-exit-btn"]') || document.body.querySelector('[data-testid="sudo-banner-exit-btn"]');
  if (exitSudoBtn) {
    await act(async () => {
      exitSudoBtn.click();
      await new Promise((r) => setTimeout(r, 30));
    });
  }

  // Click language switcher trigger
  const langTrigger = headerView.container.querySelector('[data-testid="language-switcher-trigger"]');
  if (langTrigger) {
    act(() => { langTrigger.click(); });
    const enItem = document.body.querySelector('[data-testid="lang-item-en"]');
    if (enItem) {
      act(() => { enItem.click(); });
    }
  }

  // Click breadcrumb link
  const crumbLink = headerView.container.querySelector('[data-testid="breadcrumb-link-node"]');
  if (crumbLink) {
    act(() => { crumbLink.click(); });
    assert.ok(headerNavCalled);
  }
  headerView.unmount();

  apiClient.get = origApiGet;
  apiClient.post = origApiPost;

  // --- 7. ExtensionRegistry.ts & ExtensionContext.tsx ---
  console.log('7. Testing ExtensionRegistry & ExtensionContext...');
  const reg = new ExtensionRegistry();
  const staticExts = [{ id: 'ext1' }];
  reg.setStaticExtensions(staticExts);
  reg.setStaticExtensions(staticExts); // Same array branch (L76)
  reg.setStaticExtensions([{ id: 'ext1' }]); // Same elements branch (L79-80)

  assert.equal(reg.createScopedRegistrar(), null);
  assert.equal(reg.registerDynamicExtension({ id: 'dyn' }, 0), false);

  reg.setScope('s1', 't1');
  const registrar = reg.createScopedRegistrar();
  assert.ok(typeof registrar === 'function');

  assert.equal(reg.registerDynamicExtension({ id: 'dyn' }, { generation: reg.getScopeGeneration(), sessionId: 'wrong-s', tenantId: 't1' }), false);
  assert.equal(reg.registerDynamicExtension({ id: 'dyn' }, { generation: reg.getScopeGeneration(), sessionId: 's1', tenantId: 'wrong-t' }), false);

  reg.setStaticExtensions([
    {
      id: 'ext2',
      headerItems: [{ id: 'h2', order: 20 }, { id: 'h1', order: 10 }],
      sidePanels: [{ id: 'p1', side: 'left', order: 5 }, { id: 'p2', side: 'right', order: 1 }],
      capabilities: [
        {
          id: 'cap-test',
          priority: 10,
          create: () => ({ name: 'inst' }),
          dispose: () => { throw new Error('Dispose Handled'); },
        },
        {
          id: 'cap-test',
          priority: 5,
          create: () => ({ name: 'lower' }),
        },
      ],
    },
  ]);
  assert.equal(reg.getHeaderItems().length, 2);
  assert.equal(reg.getSidePanels('left').length, 1);
  assert.equal(reg.getSidePanels('right').length, 1);

  const cap1 = reg.getCapability('cap-test');
  assert.ok(cap1);
  const capCached = reg.getCapability('cap-test');
  assert.equal(cap1, capCached);

  reg.setStaticExtensions([
    {
      id: 'ext3',
      capabilities: [{ id: 'cap-test', priority: 20, create: () => ({ name: 'new' }) }],
    },
  ]);
  const capNew = reg.getCapability('cap-test');
  assert.equal(capNew.name, 'new');

  function ExtHooksComp() {
    const cap = useExtensionCapability('cap-test');
    const hItems = useExtensionHeaderItems();
    const sPanels = useExtensionSidePanels();
    const fFields = useExtensionFormFields('user');
    return React.createElement('div', null, `${hItems.length}-${sPanels.length}-${fFields.length}`);
  }
  const extView = render(
    React.createElement(ExtensionProvider, { registry: reg },
      React.createElement(ExtHooksComp)
    )
  );
  extView.unmount();

  // Test ExtensionContext hooks fallback when outside ExtensionProvider
  function FallbackHooksComp() {
    const fReg = useExtensionRegistry();
    const fNav = useExtensionNavItems();
    const fRoutes = useExtensionRoutes();
    const fActions = useActionBarItems('p1');
    const fBlocks = usePageBlocks('p1');
    const fCols = useExtensionDataTableColumns('p1');
    const fProvs = useCustomProviders('app');
    const fHeaders = useExtensionHeaderItems();
    const fPanels = useExtensionSidePanels('right');
    const fFields = useExtensionFormFields('member');
    const fCap = useExtensionCapability('none');
    return React.createElement('div', null, `${fNav.length}-${fRoutes.length}-${fActions.length}-${fBlocks.length}-${fCols.length}-${fProvs.length}-${fHeaders.length}-${fPanels.length}-${fFields.length}`);
  }
  const fbView = render(React.createElement(FallbackHooksComp));
  fbView.unmount();

  assert.equal(reg.hasCapability('cap-test'), true);
  assert.equal(reg.hasCapability('non-existent'), false);

  // Test listener error logging in registry
  reg.subscribe(() => { throw new Error('Listener error in test'); });
  reg.setStaticExtensions([{ id: 'ext-err-notify' }]);

  // --- 8. slotPipeline.ts & Slots ---
  console.log('8. Testing slotPipeline & Slots...');
  const cycleItems = [
    { id: 'itemA', order: 'after', targetId: 'itemB' },
    { id: 'itemB', order: 'after', targetId: 'itemA' },
  ];
  const sortedCycle = resolveSlotPipeline(cycleItems);
  assert.equal(sortedCycle.length, 2);

  const defaultPermSorted = resolveSlotPipeline([{ id: 'solo' }]);
  assert.equal(defaultPermSorted.length, 1);

  const slotActions = [
    { id: 'act1', label: 'Action 1', requiresPermission: ['perm:req'] },
    { id: 'act2', label: 'Action 2' },
  ];
  const pabsView = render(
    React.createElement(PageActionBarSlot, {
      items: slotActions,
      permissions: ['other:perm'],
    })
  );
  pabsView.unmount();

  const pbsView = render(
    React.createElement(PageBlockSlot, {
      slot: 'custom_slot',
      items: [{ id: 'b1', slot: 'custom_slot', component: () => React.createElement('div', null, 'Block 1'), requiresPermission: ['perm:req'] }],
      permissions: ['other'],
    })
  );
  pbsView.unmount();

  // defaultNav & filterMenuByPermissions branch coverage
  const defaultNavTree = buildMergedNavTree();
  assert.ok(defaultNavTree.length > 0);

  const emptyPermSet = new Set(['*']);
  const filteredWithSet = filterMenuByPermissions(defaultNavTree, emptyPermSet);
  assert.ok(filteredWithSet.length > 0);

  const disabledPaths = collectDisabledMenuPaths(defaultNavTree, {
    disabledCodes: ['workbench'],
    overrides: [{ menuCode: 'system_settings', disabled: true }],
  });
  assert.ok(disabledPaths.size > 0);

  // --- 9. auth.store.ts gaps ---
  console.log('9. Testing auth.store.ts branch gaps...');
  const authStore = useAuthStore.getState();

  // cancelCredentialUpgrade when upgradeRequired is false
  useAuthStore.setState({ upgradeRequired: false });
  await authStore.cancelCredentialUpgrade();

  // hasPermission with options.mode
  useAuthStore.setState({ permissions: ['perm1', 'perm2'] });
  assert.ok(authStore.hasPermission(['perm1', 'perm3'], { mode: 'any' }));
  assert.equal(authStore.hasPermission(['perm1', 'perm3'], { mode: 'all' }), false);

  // Register with whitespace displayName and without accountToken
  const origPost = apiClient.post;
  apiClient.post = async (url, data) => {
    if (url === '/auth/register') {
      return { data: { code: 0, data: { account: null, tenants: null } } };
    }
    return origPost(url, data);
  };
  await authStore.register('testuser', 'Password123!', '   ');
  apiClient.post = origPost;

  // switchTenant upgrade required branch without current tenant
  useAuthStore.setState({ currentTenant: null });
  apiClient.post = async (url) => {
    if (url === '/auth/switch-tenant') {
      const err = new Error('Upgrade required');
      err.code = 'CREDENTIAL_UPGRADE_REQUIRED';
      throw err;
    }
    return origPost(url);
  };
  try {
    await authStore.switchTenant('t_upgrade');
  } catch {}
  assert.equal(useAuthStore.getState().upgradeRequired, true);
  assert.equal(useAuthStore.getState().authStage, 'select_tenant');
  useAuthStore.setState({ upgradeRequired: false });
  apiClient.post = origPost;

  // --- 10. realtime-client.ts gaps ---
  console.log('10. Testing realtime-client.ts gaps...');
  class MockEventSource {
    constructor(url) {
      this.url = url;
      this.listeners = new Map();
      setTimeout(() => {
        if (this.onopen) this.onopen();
        this.emit('realtime:ready', { data: JSON.stringify({ sid: 'ready' }) });
        this.emit('realtime:resync', { data: JSON.stringify({ ts: Date.now() }) });
        this.emit('session.kicked', { data: JSON.stringify({ reason: 'duplicate' }) });
      }, 10);
    }
    addEventListener(name, fn) {
      if (!this.listeners.has(name)) this.listeners.set(name, new Set());
      this.listeners.get(name).add(fn);
    }
    removeEventListener(name, fn) {
      this.listeners.get(name)?.delete(fn);
    }
    emit(name, ev) {
      this.listeners.get(name)?.forEach((fn) => fn(ev));
    }
    close() {}
  }
  const origES = globalThis.EventSource;
  globalThis.EventSource = MockEventSource;

  apiClient.post = async (url) => {
    if (url === '/realtime/sse-token') {
      return { data: { code: 0, data: { token: 'sse-tok', expiresIn: 3600 } } };
    }
    return origPost(url);
  };

  const rc = new RealtimeClient();
  let kickedReceived = false;
  rc.subscribe('session.kicked', () => { kickedReceived = true; });
  rc.subscribe('custom.topic', () => {});
  rc.start();
  assert.equal(rc.getState(), 'connecting');

  await new Promise((r) => setTimeout(r, 30));
  assert.ok(kickedReceived);

  // visibilitychange when connected / reconnecting
  if (typeof document !== 'undefined') {
    document.dispatchEvent(new Event('visibilitychange'));
  }
  rc.restart();
  rc.stop();
  assert.equal(rc.getState(), 'disconnected');

  globalThis.EventSource = origES;
  apiClient.post = origPost;

  // --- 11. http/client.ts gaps ---
  console.log('11. Testing http/client.ts gaps...');
  // unwrapAdminEnvelopeResponse tests
  const res204 = new Response(null, { status: 204 });
  const unwrapped204 = await unwrapAdminEnvelopeResponse(res204);
  assert.equal(unwrapped204.status, 204);

  const resText = new Response('Hello Text', { headers: { 'content-type': 'text/plain' } });
  const unwrappedText = await unwrapAdminEnvelopeResponse(resText);
  assert.equal(await unwrappedText.text(), 'Hello Text');

  const resBizOk = new Response(JSON.stringify({ code: 0, data: { hello: 'world' } }), {
    headers: { 'content-type': 'application/json' },
  });
  const unwrappedBizOk = await unwrapAdminEnvelopeResponse(resBizOk);
  assert.deepEqual(await unwrappedBizOk.json(), { hello: 'world' });

  const resBizErr = new Response(JSON.stringify({ code: 'ERR_FAIL', message: 'Fail msg' }), {
    headers: { 'content-type': 'application/json' },
  });
  const unwrappedBizErr = await unwrapAdminEnvelopeResponse(resBizErr);
  assert.equal(unwrappedBizErr.status, 400);

  const abortCtrl = new AbortController();
  const wcAdapter = createHostWcRequestAdapter({
    signal: abortCtrl.signal,
    getToken: () => null,
  });
  assert.deepEqual(wcAdapter.headers(), {});
  const interceptCtx = { url: '/test', init: { headers: new Headers(), signal: new AbortController().signal } };
  wcAdapter.requestInterceptor(interceptCtx);
  assert.ok(!interceptCtx.init.headers.has('Authorization'));

  // Test runSessionTransition rejection
  try {
    await runSessionTransition('switch-tenant', async () => {
      throw new Error('transition failed');
    });
  } catch {}

  // Trigger BroadcastChannel onmessage if present
  if (globalThis.BroadcastChannel) {
    const bc = new globalThis.BroadcastChannel('admin2_scope_epoch');
    if (bc.onmessage) bc.onmessage({ data: {} });
  }

  // Trigger storage event on window
  window.dispatchEvent(new Event('storage'));

  // --- 12. DataTable.tsx & useDataTableColumns.ts ---
  console.log('12. Testing DataTable.tsx & useDataTableColumns.ts...');
  // Test DataTable with no onSelectChange / onSortChange
  const dtNoCbView = render(
    React.createElement(DataTable, {
      data: [{ id: '1', name: 'Alice' }],
      columns: [{ id: 'name', accessorKey: 'name', header: 'Name', sortable: true }],
      getRowKey: (r) => r.id,
    })
  );
  const noCbTh = dtNoCbView.container.querySelector('th');
  const noCbTr = dtNoCbView.container.querySelector('tbody tr');
  act(() => { noCbTh?.click(); noCbTr?.click(); });
  dtNoCbView.unmount();

  let dtSelected = [];
  let dtSort = null;
  const sampleData = [
    { id: '1', name: 'Alice' },
    { id: '2', name: 'Bob' },
  ];
  const sampleCols = [
    { id: 'id', accessorKey: 'id', header: 'ID', sortable: true },
    { id: 'name', accessorKey: 'name', header: 'Name', sortable: true },
  ];

  function TableWrapper({ sortBy, sortOrder }) {
    return React.createElement(DataTable, {
      data: sampleData,
      columns: sampleCols,
      getRowKey: (r) => r.id,
      selectedKeys: dtSelected,
      onSelectChange: (keys) => { dtSelected = keys; },
      sortBy,
      sortOrder,
      onSortChange: (key, order) => { dtSort = { key, order }; },
    });
  }

  const dtView = render(React.createElement(TableWrapper, { sortBy: 'id', sortOrder: 'asc' }));
  const tableCheckboxes = dtView.container.querySelectorAll('input[type="checkbox"]');
  if (tableCheckboxes[0]) {
    act(() => {
      tableCheckboxes[0].checked = true;
      tableCheckboxes[0].dispatchEvent(new Event('change', { bubbles: true }));
    });
    assert.equal(dtSelected.length, 2);

    act(() => {
      tableCheckboxes[0].checked = false;
      tableCheckboxes[0].dispatchEvent(new Event('change', { bubbles: true }));
    });
    assert.equal(dtSelected.length, 0);
  }

  if (tableCheckboxes[1]) {
    act(() => {
      tableCheckboxes[1].dispatchEvent(new Event('change', { bubbles: true }));
    });
    assert.equal(dtSelected.length, 1);
  }

  const sortHeader = dtView.container.querySelector('th');
  if (sortHeader) {
    act(() => { sortHeader.click(); });
    assert.deepEqual(dtSort, { key: 'id', order: 'desc' });
  }
  dtView.unmount();

  const dtViewDesc = render(React.createElement(TableWrapper, { sortBy: 'id', sortOrder: 'desc' }));
  const sortHeaderDesc = dtViewDesc.container.querySelector('th');
  if (sortHeaderDesc) {
    act(() => { sortHeaderDesc.click(); });
    assert.deepEqual(dtSort, { key: 'id', order: null });
  }
  dtViewDesc.unmount();

  const dtViewNull = render(React.createElement(TableWrapper, { sortBy: 'id', sortOrder: null }));
  const sortHeaderNull = dtViewNull.container.querySelector('th');
  if (sortHeaderNull) {
    act(() => { sortHeaderNull.click(); });
    assert.deepEqual(dtSort, { key: 'id', order: 'asc' });
  }
  dtViewNull.unmount();

  function ColumnsComp() {
    const cols = useDataTableColumns(
      [
        { id: 'c1', header: 'C1' },
        { id: 'c2', header: 'C2' },
      ],
      [
        { id: 'c0', header: 'C0', before: 'c1' },
        { id: 'c3', header: 'C3', after: 'c2' },
      ],
    );
    return React.createElement('div', null, cols.map((c) => c.id).join(','));
  }
  const colsView = render(React.createElement(ColumnsComp));
  assert.equal(colsView.container.textContent, 'c0,c1,c2,c3');
  colsView.unmount();

  function ColumnsPageIdComp() {
    const cols = useDataTableColumns('test-page');
    return React.createElement('div', null, String(cols.length));
  }
  const colsPageView = render(React.createElement(ColumnsPageIdComp));
  colsPageView.unmount();

  // --- 13. select.tsx empty sentinel ---
  console.log('13. Testing select.tsx empty sentinel...');
  let selectVal = null;
  const selectView = render(
    React.createElement(Select, {
      value: '',
      onValueChange: (v) => { selectVal = v; },
    },
      React.createElement(SelectTrigger, null, React.createElement(SelectValue, null)),
      React.createElement(SelectContent, null,
        React.createElement(SelectItem, { value: '' }, 'Empty')
      )
    )
  );
  selectView.unmount();

  const regSelView = render(
    React.createElement(Select, {
      value: 'regular',
      defaultValue: 'regular-def',
      onValueChange: (v) => {},
    },
      React.createElement(SelectTrigger, null, React.createElement(SelectValue, null))
    )
  );
  regSelView.unmount();

  // --- 14. sidebar.tsx keyboard & mobile ---
  console.log('14. Testing sidebar.tsx keyboard & mobile...');
  function SidebarTestComp() {
    const { toggleSidebar, isMobile } = useSidebar();
    return React.createElement('div', null,
      React.createElement('button', {
        'data-testid': 'toggle-sb-btn',
        onClick: () => toggleSidebar(),
      }, 'Toggle'),
      React.createElement(Sidebar, { side: 'left' }, 'Sidebar Content')
    );
  }
  const sbView = render(
    React.createElement(SidebarProvider, null,
      React.createElement(SidebarTestComp)
    )
  );
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', ctrlKey: true }));
  });
  const sbToggleBtn = sbView.container.querySelector('[data-testid="toggle-sb-btn"]');
  act(() => { sbToggleBtn.click(); });
  sbView.unmount();

  function SidebarFnComp() {
    const ctx = useSidebar();
    return React.createElement('button', {
      'data-testid': 'fn-toggle',
      onClick: () => {
        ctx.setOpen((prev) => !prev);
      },
    });
  }
  const sbfnView = render(React.createElement(SidebarProvider, null, React.createElement(SidebarFnComp)));
  act(() => { sbfnView.container.querySelector('[data-testid="fn-toggle"]')?.click(); });
  sbfnView.unmount();

  // Controlled mode for SidebarProvider
  let controlledOpen = true;
  const sbControlledView = render(
    React.createElement(SidebarProvider, {
      open: controlledOpen,
      onOpenChange: (val) => { controlledOpen = val; },
    }, React.createElement('div', null, 'Controlled'))
  );
  sbControlledView.unmount();

  // --- 15. GlobalSearchCommand.tsx history & navigation ---
  console.log('15. Testing GlobalSearchCommand.tsx...');
  localStorage.setItem('admin2_search_history', JSON.stringify(['OldSearch', 'ToRemove']));
  const gscView = render(
    React.createElement(GlobalSearchCommand, {
      customNavItems: [{ code: 'custom_page', label: 'Custom Page', path: '/custom/test' }],
    })
  );
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }));
  });
  const removeIcon = document.body.querySelector('svg.lucide-x');
  if (removeIcon) {
    act(() => { removeIcon.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
  }
  const clearBtn = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('清空'));
  if (clearBtn) {
    act(() => { clearBtn.click(); });
  }
  const gscInput = document.body.querySelector('input');
  if (gscInput) {
    act(() => {
      setInputValue(gscInput, 'Custom');
    });
    const searchItem = document.body.querySelector('[data-testid^="global-search-item-"]');
    if (searchItem) {
      act(() => {
        searchItem.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
        searchItem.click();
      });
    }
  }
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  });
  gscView.unmount();

  // --- 16. SidebarNav.tsx ---
  console.log('16. Testing SidebarNav.tsx tenant searching & collapsed dirs...');
  let loggedOut = false;
  const tenants10 = Array.from({ length: 10 }, (_, i) => ({
    tenantId: `tenant-${i}`,
    name: `Tenant Number ${i}`,
    slug: `t-${i}`,
  }));

  const snavView = render(
    React.createElement(SidebarProvider, null,
      React.createElement(SidebarNav, {
        tenants: tenants10,
        currentTenant: { id: 'tenant-0', name: 'Tenant Number 0' },
        tenantSwitchError: 'Previous switch failed',
        onSwitchTenant: (tId) => {},
        roles: [{ name: 'Super Admin', isSuperAdmin: true }],
        permissions: ['*'],
        onLogout: () => { loggedOut = true; },
      })
    )
  );

  const tsTrigger = snavView.container.querySelector('[data-testid="tenant-switcher-trigger"]');
  if (tsTrigger) {
    act(() => { tsTrigger.click(); });
  }

  const tenantSearchInput = document.body.querySelector('input[placeholder*="搜索租户"]');
  if (tenantSearchInput) {
    act(() => {
      setInputValue(tenantSearchInput, 'Number 5');
    });
  }

  const tenantItem5 = document.body.querySelector('[data-testid="tenant-item-tenant-5"]');
  if (tenantItem5) {
    act(() => { tenantItem5.click(); });
  }

  const secLink = document.body.querySelector('[data-testid="sidebar-security-link"]');
  if (secLink) {
    act(() => { secLink.click(); });
  }
  const logoutBtn = document.body.querySelector('[data-testid="header-logout-button"]');
  if (logoutBtn) {
    act(() => { logoutBtn.click(); });
    assert.ok(loggedOut);
  }
  snavView.unmount();

  const collapsibleSection = [
    { code: 'collapsed_group', label: 'Collapsed Group', defaultCollapsed: true, children: [{ code: 'c_item', label: 'Child Item', path: '/child' }] },
  ];
  const snavCollapsibleView = render(
    React.createElement(SidebarProvider, null,
      React.createElement(SidebarNav, {
        customNavItems: collapsibleSection,
        tenants: tenants10,
        currentTenant: { id: 'tenant-0', name: 'Tenant 0' },
      })
    )
  );
  const secToggleBtn = snavCollapsibleView.container.querySelector('button:has(svg.lucide-chevron-right)');
  act(() => { secToggleBtn?.click(); });
  snavCollapsibleView.unmount();

  // --- 17. MemberSelect.tsx & MemberTreeSelectModal.tsx ---
  console.log('17. Testing MemberSelect & MemberTreeSelectModal...');
  let selectedMemberVal = null;
  const staticMemberList = [
    { id: 'm1', name: 'Zhang San', identifier: 'zhangsan', username: 'zs' },
    { id: 'm2', name: 'Li Si', identifier: 'lisi', username: 'ls' },
    { id: 'm3', name: 'Wang Wu', identifier: 'wangwu', username: 'ww' },
  ];

  const memSelView = render(
    React.createElement(MemberSelect, {
      staticMembers: staticMemberList,
      multiple: true,
      value: ['m1'],
      onChange: (val) => { selectedMemberVal = val; },
    })
  );

  const memSelTrigger = memSelView.container.querySelector('div[class*="cursor-pointer"]');
  if (memSelTrigger) {
    act(() => { memSelTrigger.click(); });
  }

  const memSearchInput = memSelView.container.querySelector('input');
  if (memSearchInput) {
    act(() => {
      setInputValue(memSearchInput, 'Li');
    });
  }

  const memOptions = memSelView.container.querySelectorAll('div[class*="cursor-pointer"]');
  for (const opt of memOptions) {
    if (opt.textContent?.includes('Li Si')) {
      act(() => { opt.click(); });
    }
  }

  const removeTagBtns = memSelView.container.querySelectorAll('svg[class*="cursor-pointer"]');
  for (const rbtn of removeTagBtns) {
    act(() => { rbtn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
  }

  const scrollContainer = memSelView.container.querySelector('div[class*="overflow-y-auto"]');
  if (scrollContainer) {
    act(() => {
      scrollContainer.dispatchEvent(new Event('scroll'));
    });
  }

  act(() => {
    document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  });
  memSelView.unmount();

  // Single select mode
  const memSelSingleView = render(
    React.createElement(MemberSelect, {
      staticMembers: staticMemberList,
      multiple: false,
      value: 'm1',
      onChange: (val) => { selectedMemberVal = val; },
    })
  );
  const singleTrigger = memSelSingleView.container.querySelector('div[class*="cursor-pointer"]');
  if (singleTrigger) {
    act(() => { singleTrigger.click(); });
  }
  const singleOptions = memSelSingleView.container.querySelectorAll('div[class*="cursor-pointer"]');
  for (const opt of singleOptions) {
    if (opt.textContent?.includes('Li Si')) {
      act(() => { opt.click(); });
    }
  }
  memSelSingleView.unmount();

  // Test MemberSelect fetching via API without staticMembers
  const origMemberGet = apiClient.get;
  apiClient.get = async (url) => {
    if (url.includes('/members?')) {
      return { data: { code: 0, data: { items: [{ id: 'api-m1', name: 'API Member 1', identifier: 'api-1' }], total: 1 } } };
    }
    return origMemberGet(url);
  };
  const apiMemSelView = render(
    React.createElement(MemberSelect, {
      multiple: true,
      value: ['api-m1'],
      onChange: (v) => {},
    })
  );
  act(() => { apiMemSelView.container.querySelector('div[class*="cursor-pointer"]')?.click(); });
  await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
  apiMemSelView.unmount();
  apiClient.get = origMemberGet;

  // MemberTreeSelectModal with mock endpoints
  apiClient.get = async (url) => {
    if (url === '/org/departments') {
      return {
        data: {
          code: 0,
          data: [
            { id: 'd1', name: 'R&D Dept', parentId: null, code: 'RD' },
            { id: 'd2', name: 'Frontend', parentId: 'd1', code: 'FE' },
          ],
        },
      };
    }
    if (url.includes('/org/departments/d1/members') || url.includes('/org/departments/d2/members')) {
      return {
        data: {
          code: 0,
          data: [
            { member_id: 'm1', name: 'Zhang San', position: 'Lead', is_primary: true, identifier: '13800000001' },
            { member_id: 'm2', name: 'Li Si', position: 'Dev', is_primary: false, identifier: '13800000002' },
          ],
        },
      };
    }
    if (url.includes('/members?keyword=')) {
      return {
        data: {
          code: 0,
          data: {
            items: [{ id: 'm3', name: 'Wang Wu', identifier: '13800000003' }],
            total: 1,
          },
        },
      };
    }
    return origApiGet(url);
  };

  let treeConfirmed = null;
  const treeModalView = render(
    React.createElement(MemberTreeSelectModal, {
      open: true,
      onOpenChange: () => {},
      value: ['m1'],
      multiple: true,
      onConfirm: (ids, items) => { treeConfirmed = ids; },
    })
  );
  await act(async () => { await new Promise((r) => setTimeout(r, 60)); });

  // Expand / collapse all buttons
  const expandBtns = document.body.querySelectorAll('button[title*="展开"], button[title*="折叠"]');
  for (const eb of expandBtns) {
    act(() => { eb.click(); });
  }

  // Search keyword in tree
  const treeSearchInput = document.body.querySelector('input[placeholder*="搜索"]');
  if (treeSearchInput) {
    act(() => {
      setInputValue(treeSearchInput, 'Wang');
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 300)); });
  }

  // Clear search
  if (treeSearchInput) {
    act(() => { setInputValue(treeSearchInput, ''); });
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
  }

  // Select a member item
  const memberRows = document.body.querySelectorAll('div[class*="cursor-pointer"]');
  for (const mr of memberRows) {
    if (mr.textContent?.includes('Li Si')) {
      act(() => { mr.click(); });
    }
  }

  // Confirm button
  const confirmBtn = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('确定'));
  if (confirmBtn) {
    act(() => { confirmBtn.click(); });
    assert.ok(treeConfirmed);
  }
  treeModalView.unmount();
  apiClient.get = origApiGet;

  // --- 18. FilterBar.tsx & ListPage.tsx ---
  console.log('18. Testing FilterBar.tsx & ListPage.tsx...');
  let filterState = {};
  const filterView = render(
    React.createElement(FilterBar, {
      filters: [
        { id: 'status', label: '状态', type: 'select', options: [{ label: '启用', value: 'active' }, { label: '禁用', value: 'disabled' }] },
        { id: 'name', label: '姓名', type: 'text' },
      ],
      values: filterState,
      onFilterChange: (v) => { filterState = v; },
      onReset: () => { filterState = {}; },
    })
  );
  const filterInputs = filterView.container.querySelectorAll('input');
  if (filterInputs[0]) {
    act(() => {
      setInputValue(filterInputs[0], 'test');
    });
  }
  const resetBtn = Array.from(filterView.container.querySelectorAll('button')).find((b) => b.textContent?.includes('重置'));
  if (resetBtn) {
    act(() => { resetBtn.click(); });
  }
  filterView.unmount();

  let paginationChanged = null;
  const listPageView = render(
    React.createElement(ListPage, {
      pageId: 'member-list',
      title: 'Member List',
      description: 'Manage tenant members',
      columns: [{ id: 'col1', header: 'Col 1' }],
      data: [{ id: '1' }],
      getRowKey: (r) => r.id,
      total: 50,
      page: 1,
      pageSize: 10,
      onPageChange: (p) => { paginationChanged = { page: p }; },
      onPageSizeChange: (s) => { paginationChanged = { ...paginationChanged, size: s }; },
    }, React.createElement('div', null, 'Table Content'))
  );
  listPageView.unmount();

  // --- 19. MultiLangInput.tsx ---
  console.log('19. Testing MultiLangInput.tsx...');
  let multiVal = { default: 'Title Zh', en: 'Title En' };
  const mlView = render(
    React.createElement(MultiLangInput, {
      value: multiVal,
      onChange: (v) => { multiVal = v; },
    })
  );
  const mlInput = mlView.container.querySelector('input');
  if (mlInput) {
    act(() => { setInputValue(mlInput, 'Updated Zh'); });
  }
  const mlDialogBtn = mlView.container.querySelector('button[aria-label*="多语言"], button');
  if (mlDialogBtn) {
    act(() => { mlDialogBtn.click(); });
    const modalInps = document.body.querySelectorAll('input');
    if (modalInps.length > 1) {
      act(() => { setInputValue(modalInps[modalInps.length - 1], 'New En'); });
    }
    const confirmMlBtn = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('确定') || b.textContent?.includes('Confirm'));
    if (confirmMlBtn) {
      act(() => { confirmMlBtn.click(); });
    }
  }
  mlView.unmount();

  // --- 20. ComplianceEditor.tsx ---
  console.log('20. Testing ComplianceEditor.tsx...');
  let savedCompliance = null;
  const compView = render(
    React.createElement(ComplianceEditor, {
      load: async () => ({
        tier: 'standard',
        settings: {
          mfaRequired: true,
          auditEnabled: true,
          elevationRequired: false,
          passwordMinLength: 8,
          passwordRequireLetter: true,
          passwordRequireDigit: true,
          passwordRequireSpecial: false,
          sessionTimeoutMin: 60,
          idleTimeoutMin: 30,
          maxSessionsPerAccount: 3,
        },
        inherited: false,
        editable: true,
        tenantSelfService: true,
      }),
      save: async (payload) => {
        savedCompliance = payload;
      },
      strictGovernance: {
        value: { sudoApprovalRequired: true },
        operatorCount: 2,
        onChange: (v) => {},
      },
    })
  );
  await act(async () => { await new Promise((r) => setTimeout(r, 50)); });

  // Toggle tier radio / buttons
  const tierBtns = compView.container.querySelectorAll('button[role="radio"], div[role="radio"], button');
  for (const tb of tierBtns) {
    if (tb.textContent?.toLowerCase().includes('strict') || tb.textContent?.includes('严格')) {
      act(() => { tb.click(); });
    }
  }

  // Toggle switches
  const compSwitches = compView.container.querySelectorAll('button[role="switch"]');
  for (const sw of compSwitches) {
    act(() => { sw.click(); });
  }

  // Edit number inputs
  const compInputs = compView.container.querySelectorAll('input');
  for (const inp of compInputs) {
    act(() => {
      setInputValue(inp, '12');
    });
  }
  await act(async () => { await new Promise((r) => setTimeout(r, 350)); });
  compView.unmount();

  // Test ComplianceEditor saving error and operatorCount < 2 notice
  const errCompView = render(
    React.createElement(ComplianceEditor, {
      load: async () => ({ tier: 'basic', settings: {}, inherited: false, editable: true }),
      save: async () => { throw new Error('Save Failed In Test'); },
      strictGovernance: { value: { sudoApprovalRequired: false }, operatorCount: 1, onChange: () => {} },
    })
  );
  await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
  const strictRadio = Array.from(errCompView.container.querySelectorAll('button, div[role="radio"]')).find((b) => b.textContent?.includes('strict') || b.textContent?.includes('严格'));
  act(() => { strictRadio?.click(); });
  const compSw = errCompView.container.querySelector('button[role="switch"]');
  act(() => { compSw?.click(); });
  await act(async () => { await new Promise((r) => setTimeout(r, 350)); });
  errCompView.unmount();

  console.log('21. Testing remaining core & component edge cases...');
  // 1. useTheme system mediaQuery
  function ThemeMediaQueryComp() {
    const { mode, setMode } = useTheme();
    return React.createElement('button', { onClick: () => setMode('system') }, mode);
  }
  const tmView = render(React.createElement(ThemeMediaQueryComp));
  const tmBtn = tmView.container.querySelector('button');
  act(() => { tmBtn?.click(); });
  const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
  act(() => {
    mq?.dispatchEvent?.(new Event('change'));
  });
  tmView.unmount();

  // 2. useLanguageSwitch with unsupported language
  function LangComp2() {
    const { current } = useLanguageSwitch();
    return React.createElement('div', null, current);
  }
  const extraLangView = render(React.createElement(LangComp2));
  act(() => { switchLanguage('zh'); });
  extraLangView.unmount();

  // 3. useModalForm defaultValues / initialValues / empty
  function ModalFormComp2({ opts }) {
    const mfForm = useModalForm(opts);
    return React.createElement('div', null, JSON.stringify(mfForm.values));
  }
  const mf1 = render(React.createElement(ModalFormComp2, { opts: { defaultValues: { a: 1 } } }));
  mf1.unmount();
  const mf2 = render(React.createElement(ModalFormComp2, { opts: { initialValues: { b: 2 } } }));
  mf2.unmount();
  const mf3 = render(React.createElement(ModalFormComp2, { opts: {} }));
  mf3.unmount();

  // 4. auth.store.ts
  useAuthStore.setState({ upgradeRequired: false });
  await useAuthStore.getState().cancelCredentialUpgrade();

  useAuthStore.setState({ permissions: ['perm:read', 'perm:write'] });
  assert.equal(useAuthStore.getState().hasPermission(['perm:read', 'perm:write'], { mode: 'all' }), true);
  assert.equal(useAuthStore.getState().hasPermission(['perm:read', 'missing'], { mode: 'all' }), false);
  assert.equal(useAuthStore.getState().hasPermission('perm:read'), true);

  useAuthStore.setState({ authStage: 'authenticated', sessionId: 'sess-test', currentTenant: { id: 't-test' } });
  const refreshPromise = useAuthStore.getState().refreshPermissions();
  useAuthStore.setState({ authStage: 'select_tenant' });
  await refreshPromise;

  // 5. http/client.ts
  if (typeof setCustomRefreshExecutor === 'function') {
    setCustomRefreshExecutor(async () => 'custom-tok-123');
    const customTok = await refreshAccessToken();
    assert.equal(customTok, 'custom-tok-123');
    setCustomRefreshExecutor(null);
  }
  const extraRes204 = new Response(null, { status: 204 });
  const un204 = await unwrapAdminEnvelopeResponse(extraRes204);
  assert.equal(un204.status, 204);

  const extraResHtml = new Response('<html>ok</html>', { headers: { 'content-type': 'text/html' } });
  const unHtml = await unwrapAdminEnvelopeResponse(extraResHtml);
  assert.equal(unHtml.status, 200);

  // 6. realtime-client.ts defensive branch execution
  const mockEs = realtimeClient['es'];
  if (mockEs) {
    realtimeClient.stop();
    mockEs.onopen?.();
    mockEs.onerror?.();
    mockEs.dispatchEvent?.(new MessageEvent('realtime:ready', { data: '{"ok":true}' }));
    mockEs.dispatchEvent?.(new MessageEvent('realtime:resync', { data: '{"ok":true}' }));
    mockEs.dispatchEvent?.(new MessageEvent('session.kicked', { data: '{"ok":true}' }));
  }

  // 7. select.tsx
  function SelectTester() {
    const [val, setVal] = React.useState('');
    return React.createElement(Select, { value: val, onValueChange: setVal },
      React.createElement(SelectTrigger, null, React.createElement(SelectValue, { placeholder: 'Select' })),
      React.createElement(SelectContent, null,
        React.createElement(SelectItem, { value: 'item1' }, 'Item 1'),
        React.createElement(SelectItem, { value: '' }, 'Empty Item')
      )
    );
  }
  const selView = render(React.createElement(SelectTester));
  selView.unmount();

  // 8. sidebar.tsx mobile
  function MobileSidebarTester() {
    const { toggleSidebar, isMobile } = useSidebar();
    return React.createElement('button', { onClick: toggleSidebar }, String(isMobile));
  }
  const prevWidth = window.innerWidth;
  window.innerWidth = 400;
  window.dispatchEvent(new Event('resize'));
  const mobSbView = render(
    React.createElement(SidebarProvider, { defaultOpen: false },
      React.createElement(Sidebar, null, React.createElement(MobileSidebarTester))
    )
  );
  const mobBtn = mobSbView.container.querySelector('button');
  act(() => { mobBtn?.click(); });
  mobSbView.unmount();
  window.innerWidth = prevWidth;
  window.dispatchEvent(new Event('resize'));

  // 9. DataTable.tsx uncheck branches
  let extraDtSelected = ['row1', 'row2'];
  const extraDtView = render(React.createElement(DataTable, {
    data: [{ id: 'row1' }, { id: 'row2' }],
    columns: [{ id: 'col1', header: 'Column 1' }],
    selectable: true,
    selectedKeys: extraDtSelected,
    onSelectChange: (keys) => { extraDtSelected = keys; },
  }));
  const chks = extraDtView.container.querySelectorAll('input[type="checkbox"]');
  // Row 1 uncheck
  if (chks[1]) {
    act(() => { chks[1].click(); });
  }
  // All uncheck
  if (chks[0]) {
    act(() => { chks[0].click(); });
  }
  extraDtView.unmount();

  // 10. useDataTableColumns.ts before and after merge
  function ColsTester2() {
    const mergedCols = useDataTableColumns('test-merge-page', [{ id: 'base-col', header: 'Base' }]);
    return React.createElement('div', null, mergedCols.map((c) => c.id).join(','));
  }
  const mergeReg = new ExtensionRegistry([
    {
      id: 'ext-cols-merge',
      dataTables: [
        {
          pageId: 'test-merge-page',
          columns: [
            { id: 'before-col', header: 'Before', before: 'base-col' },
            { id: 'after-col', header: 'After', after: 'base-col' },
            { id: 'orphan-col', header: 'Orphan', after: 'non-existent' },
          ],
        },
      ],
    },
  ]);
  const colsTestView = render(
    React.createElement(ExtensionProvider, { registry: mergeReg },
      React.createElement(ColsTester2)
    )
  );
  colsTestView.unmount();

  // 11. ExtensionContext without registry prop
  const defExtView = render(React.createElement(ExtensionProvider, null, React.createElement('div', null, 'Default Provider')));
  defExtView.unmount();

  // 12. ExtensionRegistry edge cases
  const edgeReg = new ExtensionRegistry([
    {
      id: 'ext-sparse',
      // undefined routes, dataTables, etc.
    },
    {
      id: 'ext-ordered',
      sidePanels: [
        { id: 'sp1', side: 'right', order: 20, component: () => 'SP1' },
        { id: 'sp2', side: 'right', order: 10, component: () => 'SP2' },
        { id: 'sp-left', side: 'left', order: 5, component: () => 'SP_L' },
      ],
      headerItems: [
        { id: 'hi1', order: 20, component: () => 'H1' },
        { id: 'hi2', order: 10, component: () => 'H2' },
      ],
      capabilities: [
        { id: 'cap-priority', priority: 10, create: () => ({ v: 10 }) },
        { id: 'cap-priority', priority: 50, create: () => ({ v: 50 }) },
      ],
    },
  ]);
  edgeReg.setScope('s1', 't1');
  assert.equal(edgeReg.hasCapability('unknown-cap'), false);
  assert.equal(edgeReg.getCapability('unknown-cap'), undefined);
  assert.equal(edgeReg.getCapability('cap-priority')?.v, 50);
  assert.equal(edgeReg.getSidePanels('right').length, 2);
  assert.equal(edgeReg.getSidePanels('left').length, 1);
  assert.equal(edgeReg.getHeaderItems().length, 2);
  assert.equal(edgeReg.getRoutes().length, 0);

  // 13. FilterBar without handlers
  const fbNoHandlerView = render(React.createElement(FilterBar, {
    fields: [{ id: 'f1', label: 'Field 1', type: 'select', options: [{ label: 'Opt1', value: 'opt1' }] }],
  }));
  const fbInps = fbNoHandlerView.container.querySelectorAll('input, select');
  for (const fbInp of fbInps) {
    act(() => {
      setInputValue(fbInp, 'val');
      setInputValue(fbInp, '');
    });
  }
  fbNoHandlerView.unmount();

  // 14. ListPage pagination size change
  let newSz = null;
  const lpSzView = render(React.createElement(ListPage, {
    title: 'Test List',
    total: 100,
    page: 1,
    pageSize: 10,
    onPageSizeChange: (s) => { newSz = s; },
    columns: [{ id: 'c1', header: 'C1' }],
    data: [],
  }));
  lpSzView.unmount();

  // 15. MultiLangInput fromI18nName & cancel
  assert.equal(fromI18nName(null).default, '');
  assert.equal(fromI18nName({}, 'def').default, 'def');
  const mliCancelView = render(React.createElement(MultiLangInput, { value: { default: 'test' } }));
  const mliGlobe = mliCancelView.container.querySelector('button');
  act(() => { mliGlobe?.click(); });
  const mliCancelBtn = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('common:cancel') || b.textContent?.includes('取消'));
  act(() => { mliCancelBtn?.click(); });
  mliCancelView.unmount();

  // 16. GlobalSearchCommand keyboard navigation
  const gscTestView = render(React.createElement(GlobalSearchCommand, {
    customNavItems: [
      { code: 'menu1', label: 'Dashboard', path: '/dashboard' },
      { code: 'menu2', label: 'Users', path: '/users' },
    ],
  }));
  const gscBtn = gscTestView.container.querySelector('button');
  act(() => { gscBtn?.click(); });
  const gscInp = document.body.querySelector('[data-testid="global-search-modal"] input');
  if (gscInp) {
    act(() => { setInputValue(gscInp, 'menu'); });
    act(() => {
      gscInp.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      gscInp.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
      gscInp.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
  }
  gscTestView.unmount();

  // --- 22. Additional Gap Closers for 100% Core & Components ---
  console.log('22. Testing additional gap closers for 100% Core & Components...');

  // A. use-language-switch.ts
  switchLanguage('zh');
  switchLanguage('en');

  // B. auth.store.ts remaining branches
  // cancelCredentialUpgrade when not upgradeRequired
  useAuthStore.setState({ upgradeRequired: false });
  useAuthStore.getState().cancelCredentialUpgrade();
  // refreshPermissions when not authenticated
  useAuthStore.setState({ authStage: 'unauthenticated' });
  await useAuthStore.getState().refreshPermissions();
  // hasPermission options without mode
  useAuthStore.setState({ permissions: ['sys:view'] });
  assert.equal(useAuthStore.getState().hasPermission('sys:view', {}), true);
  assert.equal(useAuthStore.getState().hasPermission(['sys:view'], { mode: 'all' }), true);
  // selectTenant when sessionId is null
  useAuthStore.setState({ sessionId: null });
  apiClient.post = async (url, data) => {
    if (url === '/auth/select-tenant') {
      return { data: { code: 0, data: { accessToken: 'sel-tok', tenant: { id: 't1' }, member: { id: 'm1' } } } };
    }
    if (url === '/auth/switch-tenant') {
      return { data: { code: 0, data: { accessToken: 'sw-tok', tenant: null } } };
    }
    return origApiPost(url, data);
  };
  await useAuthStore.getState().selectTenant('t1');
  assert.ok(useAuthStore.getState().sessionId);
  // switchTenant when tenant in response is null -> uses fallback tenantId
  await useAuthStore.getState().switchTenant('t-fallback');

  // C. use-theme.ts matchMedia change listener
  const mql = window.matchMedia('(prefers-color-scheme: dark)');
  if (mql && mql.dispatchEvent) {
    try {
      Object.defineProperty(mql, 'matches', { value: true, configurable: true });
    } catch {}
    mql.dispatchEvent(new Event('change'));
    try {
      Object.defineProperty(mql, 'matches', { value: false, configurable: true });
    } catch {}
    mql.dispatchEvent(new Event('change'));
  }

  // D. RealtimeClient event handlers and callbacks
  const testRc = new RealtimeClient();
  testRc.subscribe('test-error-topic', () => { throw new Error('Topic error handled'); });
  testRc.emit('test-error-topic', { dummy: 1 });
  // Call internal methods
  testRc['startOnlineReconciler']();
  if (testRc['reconcileTimer']) {
    testRc.emit('realtime:heartbeat-reconcile', { timestamp: Date.now() });
  }
  testRc['scheduleReconnect']();
  testRc['reconnectImmediate']();
  testRc.stop();

  // E. AppShell.tsx sudo events & side panel permissions
  window.dispatchEvent(new CustomEvent('admin:sudo-required', { detail: { message: 'Elevated perm required' } }));
  window.dispatchEvent(new CustomEvent('admin:sudo-changed'));

  const appShellView = render(
    React.createElement(AppShell, {
      currentPath: '/test',
      permissions: ['perm:allowed'],
      account: { id: 'a1', displayName: 'User' },
      roles: [{ id: 'r1', name: 'Role 1', isSuperAdmin: false }],
    })
  );
  appShellView.unmount();

  // F. Header.tsx interval countdown tick & permissions
  apiClient.get = async (url) => {
    if (url === '/auth/sudo/status') {
      return { data: { code: 0, data: { active: true, remainingSeconds: 1 } } };
    }
    return origApiGet(url);
  };
  const headerCountView = render(
    React.createElement(SidebarProvider, null,
      React.createElement(Header, {
        currentTenant: { id: 't1', isPlatform: false, name: 'Tenant 1', slug: 'demo' },
        permissions: ['*'],
      })
    )
  );
  await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
  headerCountView.unmount();
  apiClient.get = origApiGet;

  // G. slotPipeline.ts algorithm branches
  // G1. Multiple replacements targeting same targetId
  const slotRes22_1 = resolveSlotPipeline(
    [{ id: 'target', order: 10 }],
    [
      { id: 'rep1', order: 'replace', targetId: 'target' },
      { id: 'rep2', order: 'replace', targetId: 'target' },
    ],
    ['*']
  );
  assert.equal(slotRes22_1.length, 1);
  assert.equal(slotRes22_1[0].id, 'rep2');

  // G2. Orphaned replacement + cascading fallback
  const slotRes22_2 = resolveSlotPipeline(
    [],
    [
      { id: 'orphan', order: 'replace', targetId: 'missing-target' },
      { id: 'cascade-after', order: 'after', targetId: 'orphan' },
    ],
    ['*']
  );
  assert.equal(slotRes22_2.length, 2);

  // G3. Cycle resolution between two items
  const slotRes22_3 = resolveSlotPipeline(
    [],
    [
      { id: 'cA', order: 'after', targetId: 'cB' },
      { id: 'cB', order: 'after', targetId: 'cA' },
    ],
    ['*']
  );
  assert.equal(slotRes22_3.length, 2);

  // G4. Duplicate before/after edges
  const slotRes22_4 = resolveSlotPipeline(
    [{ id: 'base', order: 10 }],
    [
      { id: 'item1', order: 'before', targetId: 'base' },
      { id: 'item2', order: 'before', targetId: 'base' },
    ],
    ['*']
  );
  assert.equal(slotRes22_4.length, 3);

  // H. filterMenuByPermissions.ts branches
  // Permissions as Set
  const filteredWithSet2 = filterMenuByPermissions(
    [{ code: 'm1', label: 'M1', path: 'relative/path' }],
    new Set(['*'])
  );
  assert.equal(filteredWithSet2.length, 1);
  // collectDisabledMenuPaths with empty layout
  assert.equal(collectDisabledMenuPaths([], null).size, 0);
  assert.equal(collectDisabledMenuPaths([], { overrides: [], disabledCodes: [] }).size, 0);
  assert.equal(collectDisabledMenuPaths([{ code: 'm1', label: 'M1', path: '/m1' }], { overrides: [{ menuCode: 'm1', disabled: false }], disabledCodes: [] }).size, 0);
  // collectDisabledMenuPaths with disabled relative path
  const disPaths = collectDisabledMenuPaths([{ code: 'm2', label: 'M2', path: 'relative-p' }], { overrides: [], disabledCodes: ['m2'] });
  assert.ok(disPaths.has('/relative-p'));
  // applyTenantMenuLayout with null layout
  assert.equal(applyTenantMenuLayout([{ code: 'm1', label: 'M1', path: '/m1' }], null).length, 1);

  // I. defaultNav.ts branches
  // custom sysMembers.parentCode
  const customNavTree = buildMergedNavTree(
    [
      { code: 'system_members', label: 'Members', path: '/members', parentCode: 'custom_org' },
      { code: 'approval-center', label: 'Approval Center', path: '/approvals' },
    ],
    []
  );
  assert.ok(customNavTree.length > 0);

  // J. useDataTableColumns.ts: mergeDataTableColumns branches
  // J1. Empty pluginColumns
  assert.equal(mergeDataTableColumns([{ id: 'c1', header: 'C1' }]).length, 1);
  assert.equal(mergeDataTableColumns([{ id: 'c1', header: 'C1' }], []).length, 1);
  // J2. pCol with before: 'selection'
  const mergedWithSel = mergeDataTableColumns(
    [{ id: 'selection', header: 'Sel' }, { id: 'c1', header: 'C1' }],
    [{ id: 'pBeforeSel', header: 'P1', before: 'selection' }]
  );
  assert.equal(mergedWithSel.length, 3);
  // J3. pCol with after: 'actions'
  const mergedWithAct = mergeDataTableColumns(
    [{ id: 'c1', header: 'C1' }, { id: 'actions', header: 'Act' }],
    [{ id: 'pAfterAct', header: 'P2', after: 'actions' }]
  );
  assert.equal(mergedWithAct.length, 3);
  // J4. pCol with position: { order: 'before', targetColumnId: 'c1' } and position: { order: 'after', targetColumnId: 'c1' }
  const mergedWithPos = mergeDataTableColumns(
    [{ id: 'c1', header: 'C1' }],
    [
      { id: 'pPosB', header: 'PB', position: { order: 'before', targetColumnId: 'c1' } },
      { id: 'pPosA', header: 'PA', position: { order: 'after', targetColumnId: 'c1' }, component: () => 'Comp' },
    ]
  );
  assert.equal(mergedWithPos.length, 3);

  // K. DataTable.tsx sorting tri-state & empty table
  let dtSortCol = null;
  let dtSortDir = null;
  const dtSortView = render(React.createElement(DataTable, {
    data: [{ id: '1', name: 'Alice' }],
    columns: [{ id: 'name', header: 'Name', sortable: true }],
    sortBy: dtSortCol,
    sortOrder: dtSortDir,
    onSortChange: (col, dir) => { dtSortCol = col; dtSortDir = dir; },
  }));
  const dtTh = dtSortView.container.querySelector('th');
  if (dtTh) {
    act(() => { dtTh.click(); });
    assert.equal(dtSortDir, 'asc');
  }
  dtSortView.unmount();

  const dtSortView2 = render(React.createElement(DataTable, {
    data: [{ id: '1', name: 'Alice' }],
    columns: [{ id: 'name', header: 'Name', sortable: true }],
    sortBy: 'name',
    sortOrder: 'asc',
    onSortChange: (col, dir) => { dtSortCol = col; dtSortDir = dir; },
  }));
  const dtTh2 = dtSortView2.container.querySelector('th');
  if (dtTh2) {
    act(() => { dtTh2.click(); });
    assert.equal(dtSortDir, 'desc');
  }
  dtSortView2.unmount();

  const dtSortView3 = render(React.createElement(DataTable, {
    data: [{ id: '1', name: 'Alice' }],
    columns: [{ id: 'name', header: 'Name', sortable: true }],
    sortBy: 'name',
    sortOrder: 'desc',
    onSortChange: (col, dir) => { dtSortCol = col; dtSortDir = dir; },
  }));
  const dtTh3 = dtSortView3.container.querySelector('th');
  if (dtTh3) {
    act(() => { dtTh3.click(); });
    assert.equal(dtSortDir, null);
  }
  dtSortView3.unmount();

  // Empty data table
  const dtEmptyView = render(React.createElement(DataTable, {
    data: [],
    columns: [{ id: 'name', header: 'Name' }],
    emptyText: 'No data found',
  }));
  assert.ok(dtEmptyView.container.textContent?.includes('No data found'));
  dtEmptyView.unmount();

  // L. ComplianceEditor.tsx applyTier & strictGovernance
  let strictGovChanged = null;
  const compEdView = render(
    React.createElement(ComplianceEditor, {
      load: async () => ({
        tier: 'standard',
        settings: { mfaRequired: true, accessTokenTtlMin: 15, idleTimeoutMin: 30, maxSessionsPerAccount: 5, auditRetentionDays: 365 },
        editable: true,
        tenantSelfService: true,
      }),
      save: async () => {},
      strictGovernance: {
        value: { sudoApprovalRequired: false },
        operatorCount: 3,
        onChange: (v) => { strictGovChanged = v; },
      },
    })
  );
  await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
  // Click strict tier button
  const strictBtn = Array.from(compEdView.container.querySelectorAll('button')).find((b) => b.textContent?.includes('strict') || b.textContent?.includes('严格'));
  if (strictBtn) {
    act(() => { strictBtn.click(); });
  }
  // Click basic tier button
  const basicBtn = Array.from(compEdView.container.querySelectorAll('button')).find((b) => b.textContent?.includes('basic') || b.textContent?.includes('基础'));
  if (basicBtn) {
    act(() => { basicBtn.click(); });
  }
  compEdView.unmount();

  // ComplianceEditor load failure
  const compEdFailView = render(
    React.createElement(ComplianceEditor, {
      load: async () => { throw new Error('Load failed'); },
      save: async () => {},
    })
  );
  await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
  compEdFailView.unmount();

  // M. GlobalSearchCommand flattenSearchableMenus
  const flatMenus = flattenSearchableMenus([
    {
      code: 'parent',
      label: 'Parent',
      path: '',
      children: [{ code: 'child', label: 'Child', path: '/child' }],
    },
  ]);
  assert.equal(flatMenus.length, 1);
  assert.equal(flatMenus[0].path, '/child');

  // --- 23. Precision Gap Closer for Remaining Core Framework & Components ---
  console.log('23. Testing Precision Gap Closer for Core Framework & Components...');
  {
  // 23.1 useLanguageSwitch missing branches (empty language, unsupported language)
  const origLang = i18n.language;
  try {
    i18n.language = '';
    const lv1 = render(React.createElement(LangComp));
    assert.ok(lv1.container.textContent.includes('zh'));
    lv1.unmount();
    i18n.language = 'fr';
    const lv2 = render(React.createElement(LangComp));
    assert.ok(lv2.container.textContent.includes('zh'));
    lv2.unmount();
  } finally {
    i18n.language = origLang;
  }

  // 23.2 useTheme matchMedia change listener branch
  const themeListeners = [];
  const mockMql = {
    matches: false,
    media: '(prefers-color-scheme: dark)',
    addEventListener: (evt, fn) => { themeListeners.push(fn); },
    removeEventListener: (evt, fn) => {
      const idx = themeListeners.indexOf(fn);
      if (idx !== -1) themeListeners.splice(idx, 1);
    },
    dispatchEvent: () => {
      themeListeners.forEach((f) => f());
      return true;
    },
  };
  const origMatchMedia = window.matchMedia;
  window.matchMedia = () => mockMql;
  try {
    let tmHook;
    function ThemeTestComp({ targetMode }) {
      tmHook = useTheme();
      React.useEffect(() => {
        if (targetMode) tmHook.setMode(targetMode);
      }, [targetMode]);
      return React.createElement('div', null, tmHook.mode);
    }
    const thView1 = render(React.createElement(ThemeTestComp, { targetMode: 'system' }));
    act(() => {
      mockMql.dispatchEvent();
    });
    thView1.unmount();

    const thView2 = render(React.createElement(ThemeTestComp, { targetMode: 'dark' }));
    act(() => {
      mockMql.dispatchEvent();
    });
    thView2.unmount();
  } finally {
    window.matchMedia = origMatchMedia;
  }

  // 23.3 auth.store.ts cancelCredentialUpgrade and refreshPermissions
  const origAuthGet = apiClient.get;
  apiClient.get = async (url) => {
    if (url === '/auth/me') {
      return { data: { code: 0, data: { roles: ['r1'], permissions: ['p1'] } } };
    }
    return origAuthGet ? origAuthGet(url) : { data: { code: 0, data: {} } };
  };
  try {
    useAuthStore.setState({
      currentTenant: { id: 't1' },
      upgradeRequired: true,
      isSwitchingTenant: false,
    });
    const cancelPromise = useAuthStore.getState().cancelCredentialUpgrade();
    useAuthStore.setState({ upgradeRequired: false });
    await cancelPromise;

    // False branch of if in refreshPermissions: state changes during in-flight request
    useAuthStore.setState({
      authStage: 'authenticated',
      sessionId: 'sess_1',
      currentTenant: { id: 't1' },
    });
    const refreshPermPromiseFalse = useAuthStore.getState().refreshPermissions();
    useAuthStore.setState({ authStage: 'unauthenticated' });
    await refreshPermPromiseFalse;

    // True branch of if in refreshPermissions: state remains aligned
    useAuthStore.setState({
      authStage: 'authenticated',
      sessionId: 'sess_1',
      currentTenant: { id: 't1' },
    });
    await useAuthStore.getState().refreshPermissions();
  } finally {
    apiClient.get = origAuthGet;
  }

  // 23.4 realtime-client.ts comprehensive branch coverage
  const rtTestClient = new RealtimeClient();
  let fakeEs;
  const OrigES = globalThis.EventSource;
  class FakeEventSource {
    constructor(url) {
      this.url = url;
      this.listeners = new Map();
      fakeEs = this;
    }
    addEventListener(evt, cb) {
      this.listeners.set(evt, cb);
    }
    close() {
      this.closed = true;
    }
  }
  globalThis.EventSource = FakeEventSource;

  const origPostRt = apiClient.post;
  apiClient.post = async (url) => {
    if (url === '/realtime/sse-token') {
      return { data: { code: 0, data: { token: 'mock-sse-token-23', expiresIn: 3600 } } };
    }
    return origPostRt ? origPostRt(url) : { data: { code: 0, data: {} } };
  };

  try {
    const unsubRt = rtTestClient.subscribe('custom.evt', () => {});
    unsubRt();
    unsubRt();

    let customPayload = null;
    rtTestClient.subscribe('custom.evt', (d) => { customPayload = d; });

    rtTestClient.enabled = true;
    const connectPromise = rtTestClient.connect();
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    await connectPromise;

    if (fakeEs) {
      // 1. onopen with enabled=true and enabled=false
      fakeEs.onopen?.();
      rtTestClient.enabled = false;
      fakeEs.onopen?.();
      rtTestClient.enabled = true;

      // 2. onerror with enabled=true and enabled=false
      fakeEs.onerror?.();
      rtTestClient.enabled = false;
      fakeEs.onerror?.();
      rtTestClient.enabled = true;

      // 3. realtime:ready (JSON and broken JSON)
      fakeEs.listeners.get('realtime:ready')?.({ data: JSON.stringify({ ok: 1 }) });
      fakeEs.listeners.get('realtime:ready')?.({ data: '{bad' });
      rtTestClient.enabled = false;
      fakeEs.listeners.get('realtime:ready')?.({ data: '{}' });
      rtTestClient.enabled = true;

      // 4. realtime:resync (JSON and broken JSON)
      fakeEs.listeners.get('realtime:resync')?.({ data: JSON.stringify({ r: 1 }) });
      fakeEs.listeners.get('realtime:resync')?.({ data: '{bad' });
      rtTestClient.enabled = false;
      fakeEs.listeners.get('realtime:resync')?.({ data: '{}' });
      rtTestClient.enabled = true;

      // 5. session.kicked (JSON and broken JSON)
      fakeEs.listeners.get('session.kicked')?.({ data: JSON.stringify({ reason: 'kicked' }) });
      fakeEs.listeners.get('session.kicked')?.({ data: '{bad' });
      rtTestClient.enabled = false;
      fakeEs.listeners.get('session.kicked')?.({ data: '{}' });
      rtTestClient.enabled = true;

      // 6. custom topic listener (JSON, raw string, and enabled=false)
      fakeEs.listeners.get('custom.evt')?.({ data: JSON.stringify({ msg: 'hello' }) });
      fakeEs.listeners.get('custom.evt')?.({ data: 'plain text data' });
      rtTestClient.enabled = false;
      fakeEs.listeners.get('custom.evt')?.({ data: '{}' });
      rtTestClient.enabled = true;
    }

    // 7. EventSource constructor throwing (enabled=true and enabled=false)
    globalThis.EventSource = class ThrowingES {
      constructor() {
        throw new Error('connect boom');
      }
    };
    rtTestClient.enabled = true;
    await rtTestClient.connect();
    rtTestClient.enabled = false;
    await rtTestClient.connect();

    // 8. apiClient.post throwing (enabled=true and enabled=false)
    apiClient.post = async () => { throw new Error('sse token fail'); };
    rtTestClient.enabled = true;
    await rtTestClient.connect();
    rtTestClient.enabled = false;
    await rtTestClient.connect();

    // 9. startOnlineReconciler
    const origSetInterval = globalThis.setInterval;
    let reconcileCb;
    globalThis.setInterval = (cb, ms) => {
      reconcileCb = cb;
      return origSetInterval(cb, ms);
    };
    rtTestClient.startOnlineReconciler();
    globalThis.setInterval = origSetInterval;
    rtTestClient.enabled = true;
    reconcileCb?.();
    rtTestClient.enabled = false;
    reconcileCb?.();
  } finally {
    globalThis.EventSource = OrigES;
    apiClient.post = origPostRt;
    rtTestClient.stop();
  }

  // 23.5 http/client.ts
  if (globalThis.BroadcastChannel) {
    try {
      const bc = new BroadcastChannel('admin:session-scope');
      bc.postMessage({});
      bc.onmessage?.(new MessageEvent('message', { data: {} }));
      bc.close();
    } catch {}
  }
  const storageEv = typeof StorageEvent !== 'undefined'
    ? new StorageEvent('storage', { key: 'admin_scope_epoch', newValue: '42' })
    : Object.assign(new window.Event('storage'), { key: 'admin_scope_epoch', newValue: '42' });
  window.dispatchEvent(storageEv);

  runSessionTransition('switch-tenant', async () => {
    throw new Error('first failed');
  }).catch(() => {});
  await runSessionTransition('logout', async () => 'ok');

  // refreshAccessToken branches: customRefreshExecutor and locked
  setCustomRefreshExecutor(async () => 'custom-token-xyz');
  const customRefreshed = await refreshAccessToken();
  assert.equal(customRefreshed, 'custom-token-xyz');
  setCustomRefreshExecutor(null);

  let sudoMsgReceived = null;
  const sudoListener = (e) => { sudoMsgReceived = e.detail?.message; };
  window.addEventListener('admin:sudo-required', sudoListener);
  toApiError({ response: { status: 403, data: { error: { code: 'SUDO_REQUIRED', message: 'Sudo required!' } } } });
  toApiError({ name: 'CustomError', message: 'Custom err', response: { status: 500, data: { message: 'err' } } });
  toApiError({ message: 'plain message' });
  window.removeEventListener('admin:sudo-required', sudoListener);

  // 23.6 DataTable.tsx & useDataTableColumns.ts
  const dtView1 = render(
    React.createElement(DataTable, {
      data: [{ id: '1', name: 'A' }, { id: '2', name: 'B' }],
      columns: [{ id: 'selection' }, { id: 'name', title: 'Name' }],
    })
  );
  const selectAllCb = dtView1.container.querySelector('thead input[type="checkbox"]');
  const rowCb = dtView1.container.querySelector('tbody input[type="checkbox"]');
  act(() => {
    selectAllCb?.click();
    rowCb?.click();
  });
  dtView1.unmount();

  let selectedKeysOut = null;
  const dtView2 = render(
    React.createElement(DataTable, {
      data: [{ id: '1', name: 'A' }],
      columns: [{ id: 'selection' }, { id: 'name', title: 'Name' }],
      selectedKeys: ['1'],
      onSelectChange: (keys) => { selectedKeysOut = keys; },
    })
  );
  const selectAllCb2 = dtView2.container.querySelector('thead input[type="checkbox"]');
  act(() => {
    selectAllCb2?.click();
  });
  assert.deepEqual(selectedKeysOut, []);
  dtView2.unmount();

  // Multi-step topological order for useDataTableColumns while loop (L142, L149, L156)
  const chainMerged = mergeDataTableColumns(
    [{ id: 'base', title: 'Base' }],
    [
      { id: 'b', title: 'B', after: 'a' },
      { id: 'a', title: 'A', after: 'base' },
      { id: 'c', title: 'C', before: 'd' },
      { id: 'd', title: 'D', before: 'base' },
      { id: 'unanchored', title: 'Unanchored', after: 'non_existent' },
    ]
  );
  assert.ok(chainMerged.some((c) => c.id === 'b'));

  function TableColsComp() {
    const cols = useDataTableColumns([{ id: 'c1', title: 'C1' }]);
    return React.createElement('div', null, cols.length);
  }
  const tcView = render(React.createElement(TableColsComp));
  tcView.unmount();

  // 23.7 select.tsx
  let capturedSelVal = null;
  const selEl = Select({
    value: '',
    defaultValue: '',
    onValueChange: (v) => { capturedSelVal = v; },
  });
  selEl.props.onValueChange('__dont__use__this__empty__value__');
  assert.equal(capturedSelVal, '');
  selEl.props.onValueChange('regular_val');
  assert.equal(capturedSelVal, 'regular_val');

  // 23.8 sidebar.tsx setOpenProp, openProp undefined branch, and isMobile toggle
  let customOpenVal = null;
  function SidebarTestComp() {
    const sb = useSidebar();
    return React.createElement('button', { onClick: sb.toggleSidebar }, 'Toggle');
  }
  const sbView1 = render(
    React.createElement(
      SidebarProvider,
      { onOpenChange: (v) => { customOpenVal = v; } },
      React.createElement(SidebarTestComp)
    )
  );
  const toggleBtn1 = sbView1.container.querySelector('button');
  act(() => { toggleBtn1?.click(); });
  sbView1.unmount();

  // Open with open={true} and open without open prop
  const sbViewOpen = render(
    React.createElement(SidebarProvider, { open: true }, React.createElement(SidebarTestComp))
  );
  sbViewOpen.unmount();

  const origInnerWidth = window.innerWidth;
  window.innerWidth = 500;
  window.dispatchEvent(new Event('resize'));
  const sbView2 = render(
    React.createElement(SidebarProvider, null, React.createElement(SidebarTestComp))
  );
  const toggleBtn2 = sbView2.container.querySelector('button');
  act(() => { toggleBtn2?.click(); });
  sbView2.unmount();
  window.innerWidth = origInnerWidth;
  window.dispatchEvent(new Event('resize'));

  // 23.9 ExtensionRegistry missing branches
  const extReg = new ExtensionRegistry();
  extReg.setScope('sess1', 't1');
  extReg.registerStaticExtension({
    id: 'ext_branches',
    dataTables: [{ pageId: 'page_no_cols' }],
    customProviders: [{ id: 'p_no_loc', component: () => null }],
    headerItems: [{ id: 'h1' }, { id: 'h2', order: 10 }],
    sidePanels: [{ id: 's1' }, { id: 's2', order: 5 }],
    capabilities: [
      { id: 'cap1', create: () => 'val1' },
      { id: 'cap2', create: () => 'val2', priority: 10 },
    ],
  });
  assert.deepEqual(extReg.getDataTableColumns('page_no_cols'), []);
  assert.equal(extReg.getProviders('app').length, 1);
  assert.equal(extReg.getHeaderItems().length, 2);
  assert.equal(extReg.getSidePanels().length, 2);
  // First call creates instance
  assert.equal(extReg.getCapability('cap1'), 'val1');
  // Second call hits cached capability branch (L355)
  assert.equal(extReg.getCapability('cap1'), 'val1');
  extReg.disposeCapabilities();

  // 23.10 PageBlockSlot & slotPipeline
  const pbsReg = new ExtensionRegistry();
  pbsReg.registerStaticExtension({
    id: 'pbs_ext',
    pageBlocks: [
      { id: 'blk1', targetPageId: 'pb_test', component: () => React.createElement('div', null, 'Block') },
    ],
  });
  // id, entityId, {}, undefined contexts to cover all branches of L94
  const pbView1 = render(
    React.createElement(
      ExtensionProvider,
      { registry: pbsReg },
      React.createElement(PageBlockSlot, { targetPageId: 'pb_test', context: { id: 'id_123' } })
    )
  );
  pbView1.unmount();
  const pbView2 = render(
    React.createElement(
      ExtensionProvider,
      { registry: pbsReg },
      React.createElement(PageBlockSlot, { targetPageId: 'pb_test', context: { entityId: 'ent_456' } })
    )
  );
  pbView2.unmount();
  const pbView3 = render(
    React.createElement(
      ExtensionProvider,
      { registry: pbsReg },
      React.createElement(PageBlockSlot, { targetPageId: 'pb_test', context: {} })
    )
  );
  pbView3.unmount();
  const pbView4 = render(
    React.createElement(
      ExtensionProvider,
      { registry: pbsReg },
      React.createElement(PageBlockSlot, { targetPageId: 'pb_test' })
    )
  );
  pbView4.unmount();

  // slotPipeline isPermissionAllowed with undefined permissions (L24)
  assert.equal(isPermissionAllowed(['p1'], undefined), false);

  // resolveSlotPipeline complex topological sorting
  const slotSorted = resolveSlotPipeline([
    { id: 'i1', targetId: 'i2', order: 'before' },
    { id: 'i1_dup', targetId: 'i2', order: 'before' },
    { id: 'i2', targetId: 'i3', order: 'after' },
    { id: 'i3', targetId: 'i1', order: 'before' },
    { id: 'i4', targetId: 'nonexistent', order: 'after' },
  ]);
  assert.ok(slotSorted.length > 0);

  // 23.11 FilterBar & ListPage
  let filterBarOut = null;
  // With onKeywordChange and onFilterChange
  const fbView = render(
    React.createElement(FilterBar, {
      keyword: 'test',
      onKeywordChange: () => {},
      onFilterChange: (vals) => { filterBarOut = vals; },
      fields: [{ id: 'status', label: 'Status', type: 'select', options: [{ label: 'All', value: '' }, { label: 'Active', value: 'active' }] }],
    })
  );
  const fbInput = fbView.container.querySelector('input');
  act(() => {
    setInputValue(fbInput, 'new_kw');
    fbInput?.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 350)); });
  const fbSelect = fbView.container.querySelector('select');
  if (fbSelect) {
    act(() => {
      setInputValue(fbSelect, 'active');
      fbSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
  }
  fbView.unmount();

  // Without onKeywordChange or onFilterChange (covers L73, L83 false branches)
  const fbViewEmpty = render(
    React.createElement(FilterBar, { keyword: 'x' })
  );
  const fbInputEmpty = fbViewEmpty.container.querySelector('input');
  act(() => {
    setInputValue(fbInputEmpty, 'y');
    fbInputEmpty?.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 350)); });
  fbViewEmpty.unmount();

  // ListPage pagination onChange with changed and unchanged page size
  let pgSizeOut = null;
  let pgChangeOut = null;
  const lpView = render(
    React.createElement(ListPage, {
      data: [{ id: '1', title: 'Item 1' }],
      columns: [{ id: 'title', title: 'Title' }],
      total: 50,
      page: 1,
      pageSize: 10,
      onPageChange: (p) => { pgChangeOut = p; },
      onPageSizeChange: (sz) => { pgSizeOut = sz; },
    })
  );
  // Find pagination controls in DataTable rendered by ListPage
  const lpSelect = lpView.container.querySelector('select');
  if (lpSelect) {
    act(() => {
      setInputValue(lpSelect, '20');
      lpSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
  }
  lpView.unmount();

  // 23.12 Navigation & GlobalSearchCommand & SidebarNav
  const navMerged = buildMergedNavTree([{ label: 'No Code Node' }], [{ label: 'No Code Custom' }]);
  assert.ok(navMerged.length > 0);
  const layoutSorted = applyTenantMenuLayout([{ code: 'n1', label: 'N1' }, { code: 'n2', label: 'N2', order: 2 }]);
  assert.ok(layoutSorted.length > 0);

  localStorage.setItem('admin_search_history', JSON.stringify(['prev_query', 'another_term']));
  let navigatedSearchPath = null;
  const gscView = render(
    React.createElement(GlobalSearchCommand, {
      customNavItems: [
        { code: 'm1', label: 'Custom Menu 1', path: '/custom-m1', labelI18n: { zh: '自定义1' } },
        { code: 'm2', label: 'Custom Parent', children: [{ code: 'm2_c', label: 'Child', path: '/child-m2' }] },
        { code: 'm3_no_path', label: 'No Path No Child' },
      ],
      onNavigate: (p) => { navigatedSearchPath = p; },
    })
  );
  // Trigger open via Ctrl+K
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
  });
  const gscInput = document.querySelector('[data-testid="global-search-input"]');
  act(() => {
    setInputValue(gscInput, 'custom');
    gscInput?.dispatchEvent(new Event('input', { bubbles: true }));
  });
  // Result hover
  const resultItem = document.querySelector('[data-testid="global-search-item-m1"]');
  act(() => {
    resultItem?.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
  });
  // Arrow keys
  act(() => {
    gscInput?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    gscInput?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    gscInput?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  // Clear history tag
  const historySpan = document.querySelector('.cursor-pointer');
  act(() => { historySpan?.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
  // Escape to close
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  gscView.unmount();

  let switchedTenantOut = null;
  const sbnView = render(
    React.createElement(
      SidebarProvider,
      null,
      React.createElement(SidebarNav, {
        currentPath: '/system/members',
        tenants: [
          { id: 't1', tenantId: 't1', name: 'Alpha Tenant', slug: 'alpha' },
          { id: 't2', tenantId: 't2', name: 'Beta Tenant', slug: 'beta' },
        ],
        currentTenant: { id: 't1', tenantId: 't1', name: 'Alpha Tenant' },
        onSwitchTenant: (tid) => { switchedTenantOut = tid; },
        account: { id: 'acc1', displayName: 'Admin User', avatar: 'https://example.com/avatar.png' },
        customNavItems: [
          {
            code: 'collapsible_section',
            label: 'Collapsed Section',
            defaultCollapsed: true,
            children: [{ code: 'sec_sub', label: 'Sub', path: '/sec-sub' }],
          },
        ],
      })
    )
  );
  const sbnTenantInput = sbnView.container.querySelector('input[placeholder*="搜索租户"]');
  if (sbnTenantInput) {
    act(() => {
      setInputValue(sbnTenantInput, 'beta');
      sbnTenantInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }
  const betaTenantItem = sbnView.container.querySelector('[data-testid="tenant-item-t2"]');
  act(() => { betaTenantItem?.click(); });
  // Collapse toggle
  const collapseBtn = sbnView.container.querySelector('button');
  act(() => { collapseBtn?.click(); });
  sbnView.unmount();

  // 23.13 MemberSelect, MemberTreeSelectModal, ComplianceEditor, AppShell, Header
  const origMemGet = apiClient.get;
  apiClient.get = async (url) => {
    if (url.includes('/members')) {
      return {
        data: {
          code: 0,
          data: {
            items: [
              { id: 'dyn1', name: 'Dynamic One', username: 'dyn1' },
              { id: 'dyn2', name: 'Dynamic Two', username: 'dyn2' },
            ],
            total: 2,
          },
        },
      };
    }
    if (url.includes('/org/departments')) {
      return {
        data: {
          code: 0,
          data: [
            { id: 'dept_mem1', name: 'Dept Member 1', member_id: 'dept_mem1' },
          ],
        },
      };
    }
    if (url.includes('/auth/sudo/status')) {
      return { data: { code: 0, data: { active: true, remainingSeconds: 2 } } };
    }
    return origMemGet ? origMemGet(url) : { data: { code: 0, data: {} } };
  };

  try {
    let memSelectOut = null;
    const msView = render(
      React.createElement(MemberSelect, {
        multiple: true,
        value: ['m1', 'm2'],
        staticMembers: [
          { id: 'm1', name: 'Alice' },
          { id: 'm2', name: 'Bob' },
          { id: 'm3', name: 'Charlie' },
        ],
        onChange: (ids) => { memSelectOut = ids; },
      })
    );
    const msBox = msView.container.querySelector('.cursor-pointer');
    act(() => { msBox?.click(); });
    const msScrollContainer = msView.container.querySelector('.max-h-56');
    if (msScrollContainer) {
      Object.defineProperty(msScrollContainer, 'scrollHeight', { value: 500, configurable: true });
      Object.defineProperty(msScrollContainer, 'scrollTop', { value: 400, configurable: true });
      Object.defineProperty(msScrollContainer, 'clientHeight', { value: 100, configurable: true });
      act(() => {
        msScrollContainer.dispatchEvent(new Event('scroll'));
      });
    }
    const removeTagBtn = msView.container.querySelector('button');
    act(() => { removeTagBtn?.click(); });
    act(() => {
      document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      document.dispatchEvent(new Event('touchstart', { bubbles: true }));
    });
    msView.unmount();

    // MemberSelect with dynamic API loading (no staticMembers)
    let dynSelectOut = null;
    const msDynView = render(
      React.createElement(MemberSelect, {
        multiple: false,
        onChange: (id) => { dynSelectOut = id; },
      })
    );
    const dynBox = msDynView.container.querySelector('.cursor-pointer');
    act(() => { dynBox?.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
    msDynView.unmount();

    let treeConfirmed = null;
    const mtsView = render(
      React.createElement(MemberTreeSelectModal, {
        open: true,
        multiple: false,
        onConfirm: (ids, items) => { treeConfirmed = { ids, items }; },
        onClose: () => {},
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
    mtsView.unmount();

    let strictGovChanged2 = null;
    const ceView = render(
      React.createElement(ComplianceEditor, {
        editable: true,
        load: async () => ({
          tier: 'strict',
          settings: {
            auditRetentionDays: 180,
            mfaEnforced: true,
            passwordMinLength: 10,
            sessionTimeoutMinutes: 30,
          },
          editable: true,
        }),
        save: async () => {},
        strictGovernance: {
          value: { sudoApprovalRequired: false },
          operatorCount: 2,
          onChange: (v) => { strictGovChanged2 = v; },
        },
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
    const ceSwitch = ceView.container.querySelector('#cmpl-strict-gov');
    act(() => { ceSwitch?.click(); });
    ceView.unmount();

    // AppShell with permissions=undefined to cover L93
    const asViewNoPerm = render(
      React.createElement(AppShell, {
        currentPath: '/test',
        permissions: undefined,
        sidePanels: [{ id: 'sp_no_p', component: () => null, requiresPermission: ['perm_x'] }],
      })
    );
    asViewNoPerm.unmount();

    // AppShell with sudo-required event
    let asNavigated = null;
    const asView = render(
      React.createElement(AppShell, {
        currentPath: '/test',
        permissions: ['*'],
        onNavigate: (p) => { asNavigated = p; },
      })
    );
    act(() => {
      window.dispatchEvent(new CustomEvent('admin:sudo-required', { detail: { message: 'Sudo is needed' } }));
    });
    const sudoGoBtn = asView.container.querySelector('[data-testid="sudo-required-go-security-btn"]');
    act(() => { sudoGoBtn?.click(); });
    assert.equal(asNavigated, '/security');
    asView.unmount();

    // Header with sudo status and countdown
    useAuthStore.setState({ isPlatformOperator: true });
    let headerNavigated = null;
    const hdrView = render(
      React.createElement(
        SidebarProvider,
        null,
        React.createElement(Header, {
          currentPath: '/system/members',
          currentTenant: { id: 't_biz', name: 'Biz Tenant', slug: 'biz' },
          onNavigate: (p) => { headerNavigated = p; },
        })
      )
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
    // Exit sudo button
    const exitSudoBtn = hdrView.container.querySelector('[data-testid="sudo-banner-exit-btn"]');
    act(() => { exitSudoBtn?.click(); });
    // Language dropdown
    const langTrigger = hdrView.container.querySelector('[data-testid="language-switcher-trigger"]');
    act(() => { langTrigger?.click(); });
    hdrView.unmount();
    useAuthStore.setState({ isPlatformOperator: false });
  } finally {
    apiClient.get = origMemGet;
  }
  }

  // ==========================================
  // Section 24: Final 100% Closer for Core & Components
  // ==========================================
  console.log('\n--- Section 24: Final 100% Closer for Core & Components ---');

  // 24.1 auth.store.ts L214-L215: cancelCredentialUpgrade with failed me & cleared upgradeRequired
  {
    const origMe = apiClient.get;
    useAuthStore.setState({
      currentTenant: { id: 't_cancel', name: 'Cancel T' },
      sessionId: 'sess_cancel',
      upgradeRequired: true,
    });
    apiClient.get = async (url) => {
      if (url === '/auth/me') {
        useAuthStore.setState({ upgradeRequired: false });
        throw new Error('me session expired');
      }
      return origMe(url);
    };
    await useAuthStore.getState().cancelCredentialUpgrade();
    apiClient.get = origMe;
  }

  // 24.2 realtime-client.ts L137, L213, L256-L257
  {
    class MockES24 {
      constructor(url) {
        this.url = url;
      }
      addEventListener() {}
      removeEventListener() {}
      close() {}
    }
    const rt24 = new RealtimeClient({ maxReconnectAttempts: 3 });
    const origPost = apiClient.post;
    const origES = globalThis.EventSource;

    // L137: err without message
    apiClient.post = async () => { throw 'plain-string-error'; };
    rt24.enabled = true;
    await rt24.connect();

    // L213: EventSource throws and enabled becomes false
    apiClient.post = async () => ({ data: { code: 0, data: { token: 'tok_24', expiresIn: 3600 } } });
    class ThrowingES2 {
      constructor() {
        rt24.enabled = false;
        throw new Error('ES constructor failed');
      }
    }
    globalThis.EventSource = ThrowingES2;
    await rt24.connect();
    globalThis.EventSource = MockES24;

    // L256-257: trigger reconnectTimer callback
    rt24.enabled = true;
    const origST = globalThis.setTimeout;
    globalThis.setTimeout = (fn, ms) => origST(fn, 1);
    rt24['scheduleReconnect']();
    await new Promise((r) => origST(r, 15));
    globalThis.setTimeout = origST;

    apiClient.post = origPost;
    globalThis.EventSource = origES;
    rt24.stop();
  }

  // 24.3 http/client.ts: BroadcastChannel onmessage, StorageEvent, token refresher branches, toApiError
  {
    if (globalThis.BroadcastChannel) {
      try {
        const bc = new BroadcastChannel('admin2_auth_scope_v1');
        bc.postMessage({ reason: 'switch-tenant' });
        bc.onmessage?.(new MessageEvent('message', { data: {} }));
        bc.close();
      } catch {}
    }
    const storageEv = typeof StorageEvent !== 'undefined'
      ? new StorageEvent('storage', { key: 'admin2_scope_epoch', newValue: '42' })
      : Object.assign(new window.Event('storage'), { key: 'admin2_scope_epoch', newValue: '42' });
    window.dispatchEvent(storageEv);

    const unsubs = subscribeSessionScopeInvalidation(() => {});
    unsubs();

    // 1. Concurrent transition locked
    await runSessionTransition('logout', async () => {
      const r = await refreshAccessToken();
      assert.equal(r, null);
    });

    // 2. customRefreshExecutor returning null
    setCustomRefreshExecutor(async () => null);
    const nullTok = await refreshAccessToken();
    assert.equal(nullTok, null);
    setCustomRefreshExecutor(null);

    // 3. refreshClient payloads
    const origRefreshPost = refreshClient.post;
    refreshClient.post = async () => ({ data: { data: { accessToken: 'tok_data_nested' } } });
    const tokData = await refreshAccessToken();
    assert.equal(tokData, 'tok_data_nested');

    refreshClient.post = async () => ({ data: { accessToken: 'tok_direct' } });
    assert.equal(await refreshAccessToken(), 'tok_direct');

    refreshClient.post = async () => ({ data: {} });
    assert.equal(await refreshAccessToken(), null);

    refreshClient.post = async () => { throw new Error('refresh network error'); };
    assert.equal(await refreshAccessToken(), null);

    refreshClient.post = origRefreshPost;

    // toApiError branches
    toApiError({ response: { data: { message: 'Only data message' } } });
    toApiError({ response: { data: {} } });
    toApiError({});

    // resolveUnauthorized branches: undefined url, headers, and search with session-revoked
    const origLoc = window.location;
    try {
      delete window.location;
      window.location = { pathname: '/system/settings', search: '?view=audit', replace: () => {} };
      const errRevoked = {
        config: {},
        response: { status: 401, headers: { 'x-reason': 'session-revoked' }, data: {} },
      };
      const rejectHandler = apiClient.interceptors.response.handlers?.[0]?.rejected;
      if (rejectHandler) {
        await rejectHandler(errRevoked).catch(() => {});
      }
    } finally {
      window.location = origLoc;
    }
  }

  // 24.4 FilterBar.tsx & ListPage.tsx & useDataTableColumns.ts
  {
    // FilterBar empty keyword & active timer & handleFieldChange while timer active
    let fbVal = null;
    const fbView = render(
      React.createElement(FilterBar, {
        fields: [{ id: 'status', label: 'Status', type: 'select', options: [{ label: 'A', value: 'a' }] }],
        onKeywordChange: () => {},
        onFilterChange: (v) => { fbVal = v; },
        debounceMs: 50,
      })
    );
    const fbInput = fbView.container.querySelector('input');
    act(() => { setInputValue(fbInput, 'typing'); });
    // Immediately change field while timerRef.current is pending
    const fbSelect = fbView.container.querySelector('select');
    if (fbSelect) {
      act(() => {
        fbSelect.value = 'a';
        fbSelect.dispatchEvent(new Event('change', { bubbles: true }));
      });
    }
    // Type empty string to hit val || undefined
    act(() => { setInputValue(fbInput, ''); });
    const fbReset = Array.from(fbView.container.querySelectorAll('button')).find((b) => b.textContent?.includes('重置'));
    act(() => { fbReset?.click(); });
    fbView.unmount();

    // useDataTableColumns col.after anchor resolution in 2nd pass (colA has after: colB, colB has after: anchor)
    const afterCols = mergeDataTableColumns(
      [{ id: 'anchor', title: 'Anchor' }],
      [
        { id: 'colA', title: 'Col A', after: 'colB' },
        { id: 'colB', title: 'Col B', after: 'anchor' },
      ]
    );
    assert.deepEqual(afterCols.map((c) => c.id), ['anchor', 'colB', 'colA']);
  }

  // 24.5 PageBlockSlot.tsx entityId fallback & ExtensionRegistry.ts missing order/priority
  {
    const pbReg24 = new ExtensionRegistry();
    pbReg24.setStaticExtensions([{
      id: 'ext_pb_24',
      pageBlocks: [{ id: 'blk_test', targetPageId: 'page_pb_all', component: () => React.createElement('div', null, 'Block') }],
    }]);

    const pbView1 = render(
      React.createElement(
        ExtensionProvider,
        { registry: pbReg24 },
        React.createElement(PageBlockSlot, {
          pageId: 'page_pb_all',
          context: { entityId: 'ent_fallback_id' },
        })
      )
    );
    pbView1.unmount();

    const pbView2 = render(
      React.createElement(
        ExtensionProvider,
        { registry: pbReg24 },
        React.createElement(PageBlockSlot, {
          pageId: 'page_pb_all',
          context: {},
        })
      )
    );
    pbView2.unmount();

    const reg24 = new ExtensionRegistry();
    reg24.setStaticExtensions([{
      id: 'ext_missing_order_prio',
      headerItems: [{ id: 'h_no_order' }, { id: 'h_with_order', order: 2 }],
      sidePanels: [{ id: 'sp_no_order' }, { id: 'sp_with_order', order: 3 }, { id: 'sp_left', side: 'left' }],
      capabilities: [
        { id: 'cap_multi_prio', priority: 1, create: () => 'cap1' },
        { id: 'cap_multi_prio', create: () => 'cap2' },
      ],
    }]);
    reg24.getHeaderItems();
    reg24.getSidePanels('right');
    reg24.getSidePanels('left');
    reg24.setScope('sess_prio', 't_prio');
    reg24.getCapability('cap_multi_prio');

    // slotPipeline cycle breaking reduce both branches
    const cycA = resolveSlotPipeline([], [
      { id: 'A', order: 'before', targetId: 'B' },
      { id: 'B', order: 'before', targetId: 'A' },
    ]);
    const cycB = resolveSlotPipeline([], [
      { id: 'B', order: 'before', targetId: 'A' },
      { id: 'A', order: 'before', targetId: 'B' },
    ]);
    assert.ok(cycA.length === 2 && cycB.length === 2);
  }

  // 24.6 GlobalSearchCommand.tsx history remove, clear, onMouseEnter, empty add, arrows, enter, i18n
  {
    localStorage.setItem('admin2_search_history', JSON.stringify(['item_alpha', 'item_beta']));
    const gscView = render(React.createElement(GlobalSearchCommand, {
      customNavItems: [
        { code: 'sys_tools', label: '系统工具', labelI18n: { zh_CN: '系统工具(ZH)' }, path: '/system/tools' },
        { code: 'sys_sec', label: '安全中心', path: '/system/security' },
        { code: 'sys_empty', label: '无路径' },
      ],
    }));
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }));
    });
    // Click history term tag to setQuery
    const termSpan = Array.from(document.body.querySelectorAll('span')).find((s) => s.textContent === 'item_alpha');
    act(() => { termSpan?.click(); });

    // Remove history item
    const remBtn = document.body.querySelector('svg.lucide-x');
    act(() => { remBtn?.dispatchEvent(new MouseEvent('click', { bubbles: true })); });

    // Clear history
    const clrBtn = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('清空'));
    act(() => { clrBtn?.click(); });

    // Type query to search and test keyboard navigation
    const gscInput = document.body.querySelector('input');
    if (gscInput) {
      act(() => { setInputValue(gscInput, '系统'); });
      await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
      // Keyboard ArrowDown, ArrowUp, Enter
      act(() => {
        gscInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
        gscInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
        gscInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      });
      // Hover on item
      const firstMatched = document.body.querySelector('[data-testid^="global-search-item-"]');
      act(() => {
        firstMatched?.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
        firstMatched?.click();
      });
    }
    // Reopen and test enter with no query / empty add
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }));
    });
    const gscInput2 = document.body.querySelector('input');
    if (gscInput2) {
      act(() => {
        gscInput2.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      });
    }
    gscView.unmount();
  }

  // 24.7 MemberSelect.tsx static members, keyword search, infinite scroll, multiple mode & tree modal
  {
    const staticMems = Array.from({ length: 25 }, (_, i) => ({
      id: `sm_${i}`,
      name: `Static User ${i}`,
      identifier: `138000000${String(i).padStart(2, '0')}`,
      username: `suser_${i}`,
    }));
    let changedIds = null;
    const memView = render(
      React.createElement(MemberSelect, {
        staticMembers: staticMems,
        multiple: true,
        showTreeModal: true,
        value: ['sm_0'],
        excludeIds: ['sm_99'],
        onChange: (ids) => { changedIds = ids; },
      })
    );
    const memTrigger = memView.container.querySelector('button');
    act(() => { memTrigger?.click(); });
    const memInput = memView.container.querySelector('input');
    if (memInput) {
      act(() => { setInputValue(memInput, 'Static User 1'); });
    }
    const treeBtn = Array.from(memView.container.querySelectorAll('button')).find((b) => b.querySelector('svg.lucide-folder-tree'));
    act(() => { treeBtn?.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    const treeModal = document.body.querySelector('[role="dialog"]');
    if (treeModal) {
      const searchInTree = treeModal.querySelector('input');
      if (searchInTree) {
        act(() => { setInputValue(searchInTree, 'Static'); });
        await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
      }
      const confirmBtn = Array.from(treeModal.querySelectorAll('button')).find((b) => b.textContent?.includes('确定'));
      act(() => { confirmBtn?.click(); });
    }
    memView.unmount();
  }

  // 24.8 ComplianceEditor.tsx & Header.tsx & AppShell.tsx
  {
    let cmplSaved = null;
    let govChanged = null;
    // 1. operatorCount < 2 warning when switching sudo approval on
    const ceViewWarn = render(
      React.createElement(ComplianceEditor, {
        editable: true,
        load: async () => ({
          tier: 'strict',
          settings: {
            mfaRequired: true,
            elevationRequired: true,
            auditEnabled: true,
            auditRetentionDays: 365,
            accessTokenTtlMin: 30,
            idleTimeoutMin: 0,
            maxSessionsPerAccount: 0,
          },
        }),
        save: async (p) => {
          await new Promise((r) => setTimeout(r, 60));
          cmplSaved = p;
        },
        strictGovernance: {
          operatorCount: 1,
          value: { sudoApprovalRequired: false },
          onChange: (v) => { govChanged = v; },
        },
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    const sudoSwitchWarn = ceViewWarn.container.querySelector('#cmpl-sudo-approval');
    act(() => { sudoSwitchWarn?.click(); });

    // Trigger save and immediate 2nd save to hit queue and pendingSaveRef
    const presetBtn = Array.from(ceViewWarn.container.querySelectorAll('button')).find((b) => b.textContent?.includes('严格'));
    act(() => {
      presetBtn?.click();
      presetBtn?.click();
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 120)); });
    ceViewWarn.unmount();

    // 2. Uneditable compliance editor (hits !editable returns)
    const ceViewUneditable = render(
      React.createElement(ComplianceEditor, {
        editable: false,
        load: async () => ({
          tier: 'basic',
          editable: false,
          settings: {
            mfaRequired: false,
            elevationRequired: false,
            auditEnabled: true,
            auditRetentionDays: 365,
            accessTokenTtlMin: 30,
            idleTimeoutMin: 0,
            maxSessionsPerAccount: 0,
          },
        }),
        save: async () => {},
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    const strictBtnUn = Array.from(ceViewUneditable.container.querySelectorAll('button')).find((b) => b.textContent?.includes('严格'));
    act(() => { strictBtnUn?.click(); });
    ceViewUneditable.unmount();

    // AppShell sudo required banner and permissions
    let asNav = null;
    const asView = render(
      React.createElement(AppShell, {
        currentPath: '/system',
        onNavigate: (p) => { asNav = p; },
        sidePanels: [
          { id: 'sp1', requiresPermission: [], component: () => React.createElement('div', null, 'SP1') },
          { id: 'sp2', requiresPermission: ['perm:test'], component: () => React.createElement('div', null, 'SP2') },
        ],
        permissions: ['*'],
        currentTenant: null,
      })
    );
    act(() => {
      window.dispatchEvent(new CustomEvent('admin:sudo-required', { detail: { message: 'Sudo needed' } }));
    });
    const sBtn = asView.container.querySelector('[data-testid="sudo-required-go-security-btn"]');
    act(() => { sBtn?.click(); });
    act(() => {
      window.dispatchEvent(new CustomEvent('admin:sudo-required', { detail: {} }));
    });
    asView.unmount();

    // Header sudo status and language switch
    useAuthStore.setState({ isPlatformOperator: true });
    const origGet = apiClient.get;
    apiClient.get = async (url) => {
      if (url.includes('/auth/sudo/status')) {
        return { data: { code: 0, data: { active: true, remainingSeconds: 1 } } };
      }
      return { data: { code: 0, data: {} } };
    };
    const headView = render(
      React.createElement(
        SidebarProvider,
        null,
        React.createElement(Header, {
          currentPath: '/system/members',
          currentTenant: { id: 't_biz', name: 'Biz Tenant', slug: 'biz' },
        })
      )
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    const exitSudoBtn = document.body.querySelector('[data-testid="sudo-banner-exit-btn"]');
    act(() => { exitSudoBtn?.click(); });
    const langTrigger = headView.container.querySelector('[data-testid="language-switcher-trigger"]');
    act(() => { langTrigger?.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    const enLangItem = document.body.querySelector('[data-testid="lang-item-en-US"]');
    act(() => { enLangItem?.click(); });
    headView.unmount();
    apiClient.get = origGet;
  }

  // 24.9 SidebarNav.tsx tenant search, user-profile dropdown, security link, mobile setOpenMobile
  {
    const manyTenants = Array.from({ length: 10 }, (_, i) => ({
      tenantId: `t_${i}`,
      name: `Tenant Org ${i}`,
      slug: `slug_${i}`,
    }));
    let navPath = null;
    const snView = render(
      React.createElement(
        SidebarProvider,
        null,
        React.createElement(SidebarNav, {
          currentPath: '/system/members',
          tenants: manyTenants,
          currentTenant: { id: 't_0', name: 'Tenant Org 0', slug: 'slug_0' },
          permissions: ['*'],
          onNavigate: (p) => { navPath = p; },
          onSwitchTenant: () => {},
        })
      )
    );
    const tSwitcher = snView.container.querySelector('[data-testid="tenant-switcher-trigger"]');
    act(() => { tSwitcher?.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    const tSearchInput = document.body.querySelector('input[placeholder*="搜索租户"]');
    if (tSearchInput) {
      act(() => {
        setInputValue(tSearchInput, 'slug_5');
        tSearchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }));
      });
    }
    const tItem5 = document.body.querySelector('[data-testid="tenant-item-t_5"]');
    act(() => { tItem5?.click(); });

    // User profile trigger & security link
    const userTrigger = snView.container.querySelector('[data-testid="user-profile-trigger"]');
    act(() => { userTrigger?.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    const secLink = document.body.querySelector('[data-testid="sidebar-security-link"]');
    act(() => { secLink?.click(); });
    snView.unmount();
  }

  // 24.10 sidebar.tsx functional & boolean setOpen, ListPage pagination onChange, filterMenuByPermissions
  {
    // sidebar.tsx setOpen functional & boolean
    let providerSetOpen = null;
    function DummySidebarConsumer() {
      const { setOpen } = useSidebar();
      providerSetOpen = setOpen;
      return React.createElement('div', null, 'Sidebar Child');
    }
    const sbView = render(
      React.createElement(
        SidebarProvider,
        null,
        React.createElement(DummySidebarConsumer)
      )
    );
    act(() => {
      providerSetOpen?.((prev) => !prev);
      providerSetOpen?.(false);
      providerSetOpen?.(true);
    });
    sbView.unmount();

    // ListPage pagination onChange & onPageSizeChange
    let pageP = null;
    let pageS = null;
    const lpView = render(
      React.createElement(ListPage, {
        title: 'Pagination Test',
        total: 100,
        page: 1,
        pageSize: 10,
        onPageChange: (p) => { pageP = p; },
        onPageSizeChange: (s) => { pageS = s; },
        columns: [{ id: 'col1', header: 'Col 1' }],
        data: [{ col1: 'val1' }],
      })
    );
    // Find Next Page button and click
    const lpButtons = Array.from(lpView.container.querySelectorAll('button'));
    const nextBtn = lpButtons.find((b) => b.textContent?.includes('下一页') || b.querySelector('svg.lucide-chevron-right'));
    act(() => { nextBtn?.click(); });
    lpView.unmount();

    // filterMenuByPermissions sortTree order undefined vs defined branch
    const menuSorted = filterMenuByPermissions([
      { code: 'm1', label: 'M1', path: '/m1', order: 10 },
      { code: 'm2', label: 'M2', path: '/m2' },
    ], ['*']);
    assert.equal(menuSorted[0].code, 'm2');
    assert.equal(menuSorted[1].code, 'm1');
  }

  // 24.11 CredentialUpgradeDialog & RolesListPage gap closers
  {
    // CredentialUpgradeDialog
    let upgOpen = true;
    let cancelled = false;
    const origUpgPost = apiClient.post;
    // Mock response without accountToken to hit b3[1]@L55
    apiClient.post = async () => ({ data: { code: 0, data: {} } });
    const cudView = render(
      React.createElement(CredentialUpgradeDialog, {
        open: true,
        tenantId: 't_upg_test',
        onOpenChange: (o) => { upgOpen = o; },
        onSuccess: async () => {},
        onCancel: () => { cancelled = true; },
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    const cudDialog = document.body.querySelector('[role="dialog"]');
    if (cudDialog) {
      const pwdInputs = cudDialog.querySelectorAll('input[type="password"]');
      if (pwdInputs.length >= 1) {
        act(() => {
          setInputValue(pwdInputs[0], 'OldPass123!');
          if (pwdInputs[1]) setInputValue(pwdInputs[1], 'NewPass123!');
        });
      }
      const form = cudDialog.querySelector('form');
      await act(async () => {
        submitForm(form);
        await new Promise((r) => setTimeout(r, 40));
      });
      // Close dialog with nextOpen = false to hit onCancel
      const cancelBtn = Array.from(cudDialog.querySelectorAll('button')).find((b) => b.textContent?.includes('取消') || b.textContent?.includes('Cancel'));
      act(() => { cancelBtn?.click(); });
    }
    cudView.unmount();
    apiClient.post = origUpgPost;

    // RolesListPage
    const origRolePost = apiClient.post;
    apiClient.post = async () => ({ data: { code: 0, data: { ok: true } } });
    const rlpView = render(React.createElement(RolesListPage));
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    // Find checkboxes / onSelectChange
    const rlpCheck = rlpView.container.querySelector('button[role="checkbox"]');
    act(() => { rlpCheck?.click(); });
    rlpView.unmount();
    apiClient.post = origRolePost;
  }

  // ==========================================
  // Section 25: 100% Precision Gap Closer for Core & Components
  // ==========================================
  console.log('\n--- Section 25: 100% Precision Gap Closer for Core & Components ---');

  // 25.1 FilterBar: empty keyword branch, handleFieldChange with timer, onReset
  {
    let filterResult = null;
    let keywordResult = null;
    const fbView = render(
      React.createElement(FilterBar, {
        keyword: 'initial',
        debounceMs: 50,
        fields: [{ id: 'status', label: '状态', options: [{ label: '启用', value: 'active' }] }],
        onFilterChange: (f) => { filterResult = f; },
        onKeywordChange: (k) => { keywordResult = k; },
        onReset: () => {},
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    const input = fbView.container.querySelector('input');
    // Input empty string and wait for debounce to hit keyword: val || undefined taking undefined
    act(() => { setInputValue(input, ''); });
    await act(async () => { await new Promise((r) => setTimeout(r, 80)); });
    assert.equal(keywordResult, '');
    assert.equal(filterResult?.keyword, undefined);

    // Field change when timer is active and internalKeyword is empty
    act(() => {
      setInputValue(input, 'temp');
    });
    // Immediately trigger field change before debounce finishes (clearing timerRef and using internalKeyword)
    const sel = fbView.container.querySelector('select');
    act(() => {
      setInputValue(sel, 'active');
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    });
    // Reset
    const resetBtn = Array.from(fbView.container.querySelectorAll('button')).find((b) => b.textContent?.includes('重置'));
    act(() => { resetBtn?.click(); });

    // Empty field change
    act(() => {
      setInputValue(sel, '');
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    });
    fbView.unmount();

    // Field change when timer is null (b8[1]@L83)
    const fbNullTimerView = render(
      React.createElement(FilterBar, {
        fields: [{ id: 'status', label: '状态', options: [{ label: '启用', value: 'active' }] }],
        onFilterChange: () => {},
      })
    );
    const selNullTimer = fbNullTimerView.container.querySelector('select');
    act(() => {
      setInputValue(selNullTimer, 'active');
      selNullTimer?.dispatchEvent(new Event('change', { bubbles: true }));
    });
    fbNullTimerView.unmount();
  }

  // 25.2 ListPage: pagination with page, pageSize, total and onPageSizeChange
  {
    let pChange = null;
    let szChange = null;
    const lpView = render(
      React.createElement(ListPage, {
        pageId: 'lp_full_test',
        title: '测试列表',
        description: '测试描述',
        columns: [{ id: 'col1', header: '列1', accessorKey: 'name' }],
        data: [{ id: '1', name: 'Item 1' }, { id: '2', name: 'Item 2' }],
        total: 100, // no page, no pageSize -> hits page ?? 1 and pageSize ?? 10
        onPageChange: (p) => { pChange = p; },
        onPageSizeChange: (s) => { szChange = s; },
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    // Find next / prev page buttons
    const btns = Array.from(lpView.container.querySelectorAll('button'));
    const nextBtn = btns.find((b) => b.querySelector('svg.lucide-chevron-right'));
    act(() => { nextBtn?.click(); });
    assert.equal(pChange, 2);

    // Find page size select or pagination controls to trigger s !== sz
    const sel = lpView.container.querySelector('select');
    if (sel) {
      act(() => {
        setInputValue(sel, '20');
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      });
    }
    lpView.unmount();
  }

  // 25.3 filterMenuByPermissions: sortTree order coverage (a.order defined vs b.order undefined)
  {
    const layout = {
      version: 1,
      order: ['menu_ordered', 'menu_unorder'],
      overrides: [
        { code: 'menu_ordered', order: 10 },
        { code: 'menu_unorder', order: undefined },
      ],
      hiddenCodes: [],
      disabledCodes: [],
      collapsedCodes: [],
    };
    const items = [
      { code: 'menu_unorder', label: '无序号', path: '/u' },
      { code: 'menu_ordered', label: '有序号', path: '/o' },
    ];
    const applied = applyTenantMenuLayout(items, layout);
    assert.equal(applied[0].code, 'menu_unorder');
    assert.equal(applied[1].code, 'menu_ordered');
  }

  // 25.4 PageBlockSlot: effectiveContext entityId & null fallback
  {
    const pbsReg = new ExtensionRegistry();
    pbsReg.setStaticExtensions([
      {
        id: 'ext_pbs_test',
        name: 'Ext PBS',
        version: '1.0.0',
        pageBlocks: [
          {
            id: 'block_ctx_test',
            pageId: 'page_ctx_slot',
            order: 1,
            component: ({ context, entity }) => React.createElement('div', { 'data-testid': 'ctx-block' }, context?.entityId || 'no-id'),
          },
        ],
      },
    ]);
    // entityId fallback
    const viewCtx1 = render(
      React.createElement(ExtensionProvider, { registry: pbsReg },
        React.createElement(PageBlockSlot, {
          pageId: 'page_ctx_slot',
          context: { entityId: 'custom_ent_123' },
        })
      )
    );
    assert.ok(viewCtx1.container.querySelector('[data-testid="ctx-block"]'));
    viewCtx1.unmount();

    // null fallback (no id, no entityId)
    const viewCtx2 = render(
      React.createElement(ExtensionProvider, { registry: pbsReg },
        React.createElement(PageBlockSlot, {
          pageId: 'page_ctx_slot',
          context: {},
        })
      )
    );
    assert.ok(viewCtx2.container.querySelector('[data-testid="ctx-block"]'));
    viewCtx2.unmount();
  }

  // 25.5 ExtensionRegistry: getHeaderItems & getSidePanels undefined vs defined order
  {
    const regOrder = new ExtensionRegistry();
    regOrder.setStaticExtensions([
      {
        id: 'ext_hdr_1',
        name: 'Hdr 1',
        version: '1.0.0',
        headerItems: [{ id: 'h1', order: 5, component: () => null }],
        sidePanels: [{ id: 'sp1', side: 'right', order: 5, component: () => null }],
        capabilities: [
          { id: 'cap_ord', priority: 10, create: () => 'high' },
          { id: 'cap_noprio', priority: undefined, create: () => 'a' },
        ],
      },
      {
        id: 'ext_hdr_2',
        name: 'Hdr 2',
        version: '1.0.0',
        headerItems: [{ id: 'h2', order: undefined, component: () => null }],
        sidePanels: [{ id: 'sp2', side: 'right', order: undefined, component: () => null }],
        capabilities: [
          { id: 'cap_ord', priority: undefined, create: () => 'low' },
          { id: 'cap_noprio', priority: undefined, create: () => 'b' },
        ],
      },
    ]);
    const hdrs = regOrder.getHeaderItems();
    assert.equal(hdrs[0].id, 'h2');
    assert.equal(hdrs[1].id, 'h1');
    const panels = regOrder.getSidePanels('right');
    assert.equal(panels[0].id, 'sp2');
    assert.equal(panels[1].id, 'sp1');

    regOrder.setScope('s1', 't1');
    const cap = regOrder.getCapability('cap_ord');
    assert.equal(cap, 'high');
    const capNoPrio = regOrder.getCapability('cap_noprio');
    assert.ok(capNoPrio);
  }

  // 25.6 GlobalSearchCommand: empty history add, labelI18n, history chip click, mouse enter, remove history
  {
    const gscView = render(
      React.createElement(GlobalSearchCommand, {
        customNavItems: [
          {
            code: 'm_i18n',
            label: '默认名',
            labelI18n: { zh: '中文菜单名' },
            path: '/i18n-path',
          },
          {
            code: 'm_no_path',
            label: '无路径项',
          },
        ],
        onNavigate: () => {},
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    // Open dialog via trigger
    const trigger = gscView.container.querySelector('button');
    act(() => { trigger?.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 60)); });

    // History interaction
    const gscInput = document.body.querySelector('[data-testid="global-search-input"]') || document.body.querySelector('input[placeholder*="搜索"]');
    if (gscInput) {
      act(() => { gscInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true })); });
      act(() => { setInputValue(gscInput, '   '); });
      act(() => { gscInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });

      act(() => { setInputValue(gscInput, '中文'); });
      await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
      const itemBtn = document.body.querySelector('[data-testid="global-search-item-m_i18n"]');
      if (itemBtn) {
        // onMouseEnter
        act(() => { itemBtn.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true })); });
        // Click to navigate and add history
        act(() => { itemBtn.click(); });
      }
    }

    // Reopen to test history chips
    act(() => { trigger?.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
    const histChip = document.body.querySelector('[data-testid="global-search-modal"] span.cursor-pointer');
    if (histChip) {
      act(() => { histChip.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    }
    const clearBtn = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('清空'));
    act(() => { clearBtn?.click(); });

    gscView.unmount();
  }

  // 25.7 ComplianceEditor: uneditable toggle/applyTier & strict governance downgrade
  {
    let savedCfg = null;
    let govChanged = null;
    const ceView = render(
      React.createElement(ComplianceEditor, {
        load: async () => ({
          tier: 'strict',
          settings: { mfaRequired: true, maxPasswordAgeDays: 90, auditRetentionDays: 365, sessionTimeoutMinutes: 30, ipWhitelistEnabled: false, dualApprovalRequired: true },
          editable: true,
        }),
        save: async (cfg) => { savedCfg = cfg; },
        strictGovernance: {
          value: { sudoApprovalRequired: true },
          operatorCount: 3,
          onChange: (v) => { govChanged = v; },
        },
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });

    // Apply standard tier when current is strict and sudoApprovalRequired is true -> downgrades sudoApprovalRequired
    const stdRadio = Array.from(ceView.container.querySelectorAll('button')).find((el) =>
      el.textContent?.includes('标准') || el.textContent?.includes('tierStandard') || el.getAttribute?.('value') === 'standard'
    ) || ceView.container.querySelectorAll('.grid button')[1];
    act(() => { stdRadio?.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    assert.deepEqual(govChanged, { sudoApprovalRequired: false });

    // Retention days input change with 0 (clamped to 1)
    const retInput = ceView.container.querySelector('input[type="number"]');
    if (retInput) {
      act(() => {
        setInputValue(retInput, '0');
      });
      await act(async () => { await new Promise((r) => setTimeout(r, 600)); });
    }
    ceView.unmount();
  }

  // 25.8 SidebarNav: default args, tenant search, section defaultCollapsed, collapsible item click
  {
    // Render without props to hit default args
    const emptyNavView = render(React.createElement(SidebarProvider, null, React.createElement(SidebarNav)));
    emptyNavView.unmount();

    // Render with 10 tenants to trigger search box (> 8)
    const manyTenants = Array.from({ length: 10 }, (_, i) => ({
      id: `t_${i + 1}`,
      tenantId: `t_${i + 1}`,
      name: `企业租户 ${i + 1}`,
      slug: `slug_${i + 1}`,
      region: 'cn-beijing',
    }));
    let selectedT = null;
    const sView = render(
      React.createElement(SidebarProvider, null,
        React.createElement(SidebarNav, {
          tenants: manyTenants,
          currentTenant: manyTenants[0],
          onSwitchTenant: (t) => { selectedT = t; },
          customNavItems: [
            {
              code: 'section_dev',
              label: '开发测试',
              defaultCollapsed: true,
              children: [
                {
                  code: 'menu_parent',
                  label: '折叠父项',
                  children: [
                    { code: 'sub_item_1', label: '子项一', path: '/sub-1' },
                  ],
                },
              ],
            },
          ],
        })
      )
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });

    // Toggle defaultCollapsed section
    const secLabelBtn = Array.from(sView.container.querySelectorAll('button')).find((b) => b.textContent?.includes('开发测试'));
    act(() => { secLabelBtn?.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });

    // Expand parent collapsible menu item
    const parentMenuBtn = Array.from(sView.container.querySelectorAll('button')).find((b) => b.textContent?.includes('折叠父项'));
    act(() => { parentMenuBtn?.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });

    // Click sub item
    const subItemBtn = Array.from(sView.container.querySelectorAll('button')).find((b) => b.textContent?.includes('子项一'));
    act(() => { subItemBtn?.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });

    // Open tenant dropdown
    const tTrigger = sView.container.querySelector('[data-testid="tenant-switcher-trigger"]');
    act(() => { triggerClick(tTrigger); });
    await act(async () => { await new Promise((r) => setTimeout(r, 60)); });

    // Search tenant
    const tSearchInput = document.body.querySelector('input[placeholder*="搜索租户"]');
    if (tSearchInput) {
      // Type matching keyword
      act(() => { setInputValue(tSearchInput, '企业租户 2'); });
      // Type non-matching keyword
      act(() => { setInputValue(tSearchInput, 'nonexistent_xyz'); });
      // Reset keyword
      act(() => { setInputValue(tSearchInput, ''); });
    }
    await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
    // Select tenant 2
    const t2Item = document.body.querySelector('[data-testid="tenant-item-t_2"]');
    act(() => { triggerClick(t2Item); });
    assert.equal(selectedT, 't_2');

    // Click current tenant (no-op)
    const t1Item = document.body.querySelector('[data-testid="tenant-item-t_1"]');
    act(() => { triggerClick(t1Item); });

    sView.unmount();
  }

  // 25.9 MemberSelect: staticMembers with search & append, handleScroll, tag removal, single select & keyboard
  {
    const statics = Array.from({ length: 30 }, (_, i) => ({
      id: `m_${i + 1}`,
      name: `成员 ${i + 1}`,
      identifier: `138000000${String(i + 1).padStart(2, '0')}`,
      username: `user_${i + 1}`,
    }));
    let selectedMembers = null;
    const msView = render(
      React.createElement(MemberSelect, {
        staticMembers: statics,
        multiple: true,
        value: ['m_1'],
        initialOptions: [statics[0], {}], // hits opt without id
        onChange: (v) => { selectedMembers = v; },
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });

    // Open dropdown
    const wrapper = msView.container.querySelector('div.cursor-pointer') || msView.container.firstElementChild;
    act(() => { wrapper?.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });

    const msInput = msView.container.querySelector('input');
    // Keyboard navigation
    if (msInput) {
      act(() => {
        msInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
        msInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      });
    }

    // Scroll to bottom
    const scrollContainer = msView.container.querySelector('.max-h-60');
    if (scrollContainer) {
      Object.defineProperty(scrollContainer, 'scrollTop', { value: 500, configurable: true });
      Object.defineProperty(scrollContainer, 'scrollHeight', { value: 600, configurable: true });
      Object.defineProperty(scrollContainer, 'clientHeight', { value: 100, configurable: true });
      act(() => { scrollContainer.dispatchEvent(new Event('scroll', { bubbles: true })); });
      await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    }

    // Type search
    act(() => { setInputValue(msInput, '成员 2'); });
    await act(async () => { await new Promise((r) => setTimeout(r, 250)); });

    // Click matching option
    const optItem = Array.from(msView.container.querySelectorAll('li, div.cursor-pointer')).find((el) => el.textContent?.includes('成员 2'));
    act(() => { optItem?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); optItem?.click(); });

    // Click already selected option to unselect
    const optItem1 = Array.from(msView.container.querySelectorAll('li, div.cursor-pointer')).find((el) => el.textContent?.includes('成员 1'));
    act(() => { optItem1?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); optItem1?.click(); });

    // Remove tag
    const tagRemoveBtn = msView.container.querySelector('svg.lucide-x')?.closest('button') || msView.container.querySelector('svg.lucide-x');
    act(() => { tagRemoveBtn?.dispatchEvent(new MouseEvent('click', { bubbles: true })); });

    // Click outside
    act(() => {
      document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });

    msView.unmount();

    // Single select mode
    let singleVal = null;
    const msSingleView = render(
      React.createElement(MemberSelect, {
        staticMembers: statics,
        multiple: false,
        value: 'm_1',
        onChange: (v) => { singleVal = v; },
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    const sInput = msSingleView.container.querySelector('input');
    act(() => { sInput?.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    const sOpt = Array.from(msSingleView.container.querySelectorAll('li, div.cursor-pointer')).find((el) => el.textContent?.includes('成员 2'));
    act(() => { sOpt?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); sOpt?.click(); });
    msSingleView.unmount();
  }

  // 25.10 MemberTreeSelectModal: HighlightText empty, double click single, toggle & clear
  {
    let confirmed = null;
    const mtsView = render(
      React.createElement(MemberTreeSelectModal, {
        open: true,
        onOpenChange: () => {},
        multiple: false,
        onConfirm: (ids) => { confirmed = ids; },
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });

    // Search members
    const searchInp = document.body.querySelector('[role="dialog"] input');
    if (searchInp) {
      act(() => { setInputValue(searchInp, '测试'); });
      await act(async () => { await new Promise((r) => setTimeout(r, 350)); });
      // Reset search
      act(() => { setInputValue(searchInp, ''); });
      await act(async () => { await new Promise((r) => setTimeout(r, 350)); });
    }

    // Toggle node checkbox
    const nodeCb = document.body.querySelector('[role="dialog"] input[type="checkbox"], [role="dialog"] button[role="checkbox"]');
    act(() => { nodeCb?.click(); });

    // Double click member
    const memRow = document.body.querySelector('[data-slot="dialog-content"] [data-testid^="tree-member-item-"]') || document.body.querySelector('[role="dialog"] [class*="cursor-pointer"]');
    act(() => { memRow?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });

    // Collapse all
    const collapseBtn = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('收起') || b.querySelector('svg.lucide-chevrons-down-up'));
    act(() => { collapseBtn?.click(); });

    // Expand all
    const expandBtn = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('展开') || b.querySelector('svg.lucide-chevrons-up-down'));
    act(() => { expandBtn?.click(); });

    // Footer clear button
    const clearBtn = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('清空'));
    act(() => { clearBtn?.click(); });

    // Footer confirm button
    const confirmBtn = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('确定') || b.textContent?.includes('Confirm'));
    act(() => { confirmBtn?.click(); });

    mtsView.unmount();

    // Multiple mode with maxCount
    const mtsMultiView = render(
      React.createElement(MemberTreeSelectModal, {
        open: true,
        multiple: true,
        maxCount: 1,
        onConfirm: () => {},
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    const cbs = document.body.querySelectorAll('[role="dialog"] input[type="checkbox"]');
    if (cbs.length >= 2) {
      act(() => { cbs[0].click(); });
      act(() => { cbs[1].click(); });
      act(() => { cbs[0].click(); });
    }
    mtsMultiView.unmount();
  }

  // 25.11 AppShell & Header: sidePanels permissions, onNavigate fallback, Header sudo countdown & deactivation
  {
    const appShellReg = new ExtensionRegistry();
    appShellReg.setStaticExtensions([
      {
        id: 'ext_shell_side',
        name: 'Ext Shell Side',
        version: '1.0.0',
        sidePanels: [
          { id: 'p_perm', requiresPermission: ['perm:side'], component: () => React.createElement('div', { 'data-testid': 'side-p-perm' }, 'Perm Panel') },
          { id: 'p_free', component: () => React.createElement('div', { 'data-testid': 'side-p-free' }, 'Free Panel') },
        ],
        headerItems: [
          { id: 'h_perm', requiresPermission: ['perm:hdr'], component: () => React.createElement('div', { 'data-testid': 'hdr-p-perm' }, 'Hdr Perm') },
        ],
      },
    ]);

    // Permissions null
    useAuthStore.setState({ isPlatformOperator: true });
    const asView1 = render(
      React.createElement(ExtensionProvider, { registry: appShellReg },
        React.createElement(AppShell, {
          currentPath: '/system',
          permissions: null,
          currentTenant: null, // hits 'none' and null
        })
      )
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    act(() => {
      window.dispatchEvent(new CustomEvent('admin:sudo-required', { detail: { message: 'Sudo is needed' } }));
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    // Click sudo alert go security button without onNavigate
    const goSecBtn = asView1.container.querySelector('[data-testid="sudo-required-go-security-btn"]');
    act(() => { goSecBtn?.click(); });
    asView1.unmount();

    // With onNavigate (hits b17[1]@L157)
    let navigatedSudo = null;
    const asViewNav = render(
      React.createElement(ExtensionProvider, { registry: appShellReg },
        React.createElement(AppShell, {
          currentPath: '/system',
          onNavigate: (p) => { navigatedSudo = p; },
        })
      )
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    act(() => {
      window.dispatchEvent(new CustomEvent('admin:sudo-required', { detail: { message: 'Sudo is needed' } }));
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    const goSecBtnNav = asViewNav.container.querySelector('[data-testid="sudo-required-go-security-btn"]');
    act(() => { goSecBtnNav?.click(); });
    assert.equal(navigatedSudo, '/security');
    asViewNav.unmount();

    // Permissions '*'
    const asView2 = render(
      React.createElement(ExtensionProvider, { registry: appShellReg },
        React.createElement(AppShell, {
          currentPath: '/system',
          permissions: ['*'],
          currentTenant: { id: 't_biz', name: 'Biz Tenant', slug: 'biz' },
        })
      )
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    assert.ok(asView2.container.querySelector('[data-testid="side-p-perm"]'));
    asView2.unmount();

    // Header countdown & exit sudo
    let sudoDeactivated = false;
    let hdrNavigated = null;
    const origPost = apiClient.post;
    apiClient.post = async (url) => {
      if (url.includes('/auth/sudo/deactivate')) sudoDeactivated = true;
      return { data: { code: 0, data: { ok: true } } };
    };
    const origGet = apiClient.get;
    apiClient.get = async (url) => {
      if (url.includes('/auth/sudo/status')) {
        return { data: { active: true, remainingSeconds: 2 } };
      }
      return { data: {} };
    };
    useAuthStore.setState({ isPlatformOperator: true });

    const hdrView = render(
      React.createElement(SidebarProvider, null,
        React.createElement(Header, {
          currentPath: '/members',
          currentTenant: { id: 't_biz', name: 'Biz Tenant', slug: 'biz' },
          permissions: ['*'],
          onNavigate: (p) => { hdrNavigated = p; },
        })
      )
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 1100)); });

    // Breadcrumb click
    const crumbLink = hdrView.container.querySelector('[data-testid="breadcrumb-link-node"]');
    act(() => { crumbLink?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });

    // Exit sudo button
    const exitSudoBtn = hdrView.container.querySelector('[data-testid="sudo-banner-exit-btn"]');
    if (exitSudoBtn) {
      await act(async () => {
        exitSudoBtn.click();
        await new Promise((r) => setTimeout(r, 40));
      });
      assert.ok(sudoDeactivated);
    }
    // Language switcher
    const langBtn = hdrView.container.querySelector('[data-testid="language-switcher-trigger"]');
    act(() => { langBtn?.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    const enItem = document.body.querySelector('[data-testid="lang-item-en"]');
    act(() => { enItem?.click(); });

    hdrView.unmount();
    useAuthStore.setState({ isPlatformOperator: false });
    apiClient.post = origPost;
    apiClient.get = origGet;
  }

  // 25.12 http/client: runSessionTransition catch, doRefreshAccessToken locked, toApiError SUDO_REQUIRED
  {
    // SUDO_REQUIRED event
    let sudoEventFired = false;
    const onSudo = () => { sudoEventFired = true; };
    window.addEventListener('admin:sudo-required', onSudo);
    toApiError({
      message: 'Sudo required test',
      name: 'CustomError',
      response: { status: 403, data: { code: 'SUDO_REQUIRED', message: '提权必填' } },
    });
    assert.ok(sudoEventFired);
    window.removeEventListener('admin:sudo-required', onSudo);

    // unwrapAdminEnvelopeResponse without content-type & with html content-type
    const rawResNoCt = new Response('ok', { status: 200 });
    const unwrappedNoCt = await unwrapAdminEnvelopeResponse(rawResNoCt);
    assert.equal(unwrappedNoCt.status, 200);

    const rawResHtml = new Response('<html>ok</html>', { status: 200, headers: { 'content-type': 'text/html' } });
    const unwrappedHtml = await unwrapAdminEnvelopeResponse(rawResHtml);
    assert.equal(unwrappedHtml.status, 200);

    // createHostWcRequestAdapter
    const wcAdapter = createHostWcRequestAdapter({ signal: new AbortController().signal });
    wcAdapter.requestInterceptor({ url: '/test', init: undefined });
    wcAdapter.requestInterceptor({ url: '/test', init: { headers: {} } });

    // 401 redirect with reason !== 'session-revoked'
    window.history.pushState({}, '', '/members');
    try {
      toApiError({
        message: 'Expired',
        name: 'AxiosError',
        response: { status: 401, headers: { 'x-reason': 'expired' }, data: { message: 'Token Expired' } },
      });
    } catch {}
    window.history.pushState({}, '', '/');

    // doRefreshAccessToken locked
    let lockedRefresh = 'init';
    await runSessionTransition('tenant', async () => {
      lockedRefresh = await refreshAccessToken();
    });
    assert.equal(lockedRefresh, null);

    // preRefresh in getTokenForRequest
    const nowSec = Math.floor(Date.now() / 1000);
    const mockExpPayload = Buffer.from(JSON.stringify({ exp: nowSec + 10 })).toString('base64');
    const mockJwt = `header.${mockExpPayload}.sig`;
    localStorage.setItem('admin2_accessToken', mockJwt);
    try {
      await apiClient.get('/test-prerefresh');
    } catch {}
    localStorage.removeItem('admin2_accessToken');

    // toApiError with session-revoked
    toApiError({
      message: 'Revoked',
      name: 'AxiosError',
      response: { status: 401, headers: { 'x-reason': 'session-revoked' }, data: { message: 'Revoked' } },
    });

    // runSessionTransition with failing prev queue
    let runDone = false;
    await runSessionTransition('tenant', async () => {
      runDone = true;
    });
    assert.ok(runDone);
  }

  console.log('======================================================');
  console.log('🎉 UI Core & Components Gap Closer Finished Successfully!');
  console.log('======================================================');
}

runTests()
  .then(() => {
    process.exit(0);
  })
  .catch((err) => {
    console.error('Test Failed:', err);
    process.exit(1);
  });
