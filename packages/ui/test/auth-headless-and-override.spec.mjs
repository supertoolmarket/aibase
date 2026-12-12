import './setup-env.mjs';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import {
  AdminApp,
  useLoginFlow,
  useRegisterFlow,
  useAuthStore,
} from '../dist/index.js';

function resetAuthForLoginView() {
  localStorage.clear();
  useAuthStore.setState({
    ready: true,
    account: null,
    currentTenant: null,
    member: null,
    roles: [],
    permissions: [],
    tenants: [],
    authStage: 'unauthenticated',
    passwordResetRequired: false,
    upgradeRequired: false,
    upgradeTargetTenantId: null,
    loginMethods: { phone: true, email: true, username: true },
    allowRegister: true,
  });
}

async function flush() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 30));
  });
}

async function run() {
  console.log('=== Testing Headless Auth Hooks & AdminApp Full-Page Override ===');

  const origFetch = global.fetch;
  global.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/setup/status')) {
      return new Response(JSON.stringify({ code: 200, data: { setupCompleted: true } }), { status: 200 });
    }
    if (u.includes('/platform-settings')) {
      return new Response(
        JSON.stringify({
          code: 200,
          data: {
            loginMethods: { phone: true, email: true, username: true },
            allowRegister: true,
            deploymentMode: 'singleTenant',
          },
        }),
        { status: 200 },
      );
    }
    return new Response(JSON.stringify({ code: 200, data: {} }), { status: 200 });
  };

  try {
    // 1. AdminAppProps LoginComponent override
    resetAuthForLoginView();
    window.history.replaceState({}, '', '/login');

    function CustomLoginViaProp({ onSuccess }) {
      const flow = useLoginFlow({ onSuccess });
      return React.createElement(
        'div',
        { 'data-testid': 'custom-prop-login' },
        React.createElement('span', { 'data-testid': 'custom-step' }, flow.step),
        React.createElement(
          'button',
          {
            type: 'button',
            'data-testid': 'custom-submit-empty',
            onClick: () => void flow.submitLogin(),
          },
          'Submit',
        ),
        flow.errorMessage
          ? React.createElement('div', { 'data-testid': 'custom-err' }, flow.errorMessage)
          : null,
      );
    }

    const container1 = document.createElement('div');
    document.body.appendChild(container1);
    const root1 = createRoot(container1);
    await act(async () => {
      root1.render(React.createElement(AdminApp, { LoginComponent: CustomLoginViaProp }));
    });
    await flush();

    assert.ok(container1.querySelector('[data-testid="custom-prop-login"]'), 'Custom LoginComponent should render');
    assert.equal(container1.querySelector('[data-testid="auth-portal-shell"]'), null, 'Default AuthPortalShell must not render');

    const submitBtn = container1.querySelector('[data-testid="custom-submit-empty"]');
    await act(async () => {
      submitBtn.click();
    });
    await flush();
    assert.ok(container1.querySelector('[data-testid="custom-err"]'), 'useLoginFlow should expose validation errorMessage');
    await act(async () => { root1.unmount(); });
    container1.remove();

    // 2. AdminDashboardExtensionConfig authPages override + RegisterComponent override
    resetAuthForLoginView();
    window.history.replaceState({}, '', '/register');

    function CustomRegisterViaExt() {
      const reg = useRegisterFlow();
      return React.createElement(
        'div',
        { 'data-testid': 'custom-ext-register' },
        String(reg.allowRegister),
      );
    }

    const container2 = document.createElement('div');
    document.body.appendChild(container2);
    const root2 = createRoot(container2);
    await act(async () => {
      root2.render(
        React.createElement(AdminApp, {
          customExtensions: [{ authPages: { RegisterComponent: CustomRegisterViaExt } }],
        }),
      );
    });
    await flush();
    assert.ok(container2.querySelector('[data-testid="custom-ext-register"]'), 'Extension RegisterComponent should render on /register');
    await act(async () => { root2.unmount(); });
    container2.remove();

    // 3. Default fallback when no override is supplied
    resetAuthForLoginView();
    window.history.replaceState({}, '', '/login');
    const container3 = document.createElement('div');
    document.body.appendChild(container3);
    const root3 = createRoot(container3);
    await act(async () => {
      root3.render(React.createElement(AdminApp));
    });
    await flush();
    assert.ok(container3.querySelector('form'), 'Default LoginPage form should render as fallback');
    await act(async () => { root3.unmount(); });
    container3.remove();

    console.log('✓ All headless auth hook and AdminApp full-page override tests passed!');
  } finally {
    global.fetch = origFetch;
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
