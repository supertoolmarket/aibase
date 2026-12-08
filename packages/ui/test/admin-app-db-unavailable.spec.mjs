import './setup-env.mjs';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { AdminApp, useAuthStore, apiClient } from '../dist/index.js';

const wait = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

const container = document.createElement('div');
document.body.appendChild(container);
const root = createRoot(container);

const prevAdapter = apiClient.defaults.adapter;

try {
  // Case 1: /setup/status returns HTTP 503 DB_UNAVAILABLE -> must NOT redirect to /setup
  let setupCalls = 0;
  let recovered = false;

  useAuthStore.setState({
    ready: false,
    authStage: 'loading',
    account: null,
    currentTenant: null,
    upgradeRequired: false,
  });
  window.history.replaceState({}, '', '/login');

  apiClient.defaults.adapter = async (config) => {
    const url = config.url || '';
    if (url.includes('/setup/status')) {
      setupCalls += 1;
      if (!recovered) {
        const axiosErr = Object.assign(new Error('Request failed with status code 503'), {
          config,
          response: {
            status: 503,
            data: {
              code: 503,
              message: 'Database service is unavailable',
              error: {
                code: 'DB_UNAVAILABLE',
                message: 'Database service is unavailable',
              },
            },
          },
        });
        throw axiosErr;
      }
      return { status: 200, data: { code: 200, data: { setupCompleted: true }, message: 'ok' } };
    }
    if (url.includes('/platform-settings')) {
      return { status: 200, data: { code: 200, data: { loginMethods: { username: true, phone: true, email: true } } } };
    }
    if (url.includes('/auth/refresh')) {
      const err401 = Object.assign(new Error('Unauthorized'), { config, response: { status: 401, data: {} } });
      throw err401;
    }
    if (url.includes('/auth/me')) {
      const err401 = Object.assign(new Error('Unauthorized'), { config, response: { status: 401, data: {} } });
      throw err401;
    }
    return { status: 200, data: { code: 200, data: {} } };
  };

  await act(async () => {
    root.render(React.createElement(AdminApp));
  });
  await act(async () => {
    await wait(50);
  });

  // Explicit 503 DB_UNAVAILABLE breaks out immediately on attempt 1 without 10s delay
  assert.equal(setupCalls, 1);
  assert.equal(window.location.pathname, '/login');
  assert.ok(
    container.querySelector('[data-slot="service-unavailable"]'),
    'Must render service-unavailable view instead of setup wizard',
  );
  assert.ok(
    container.textContent?.includes('DB_UNAVAILABLE'),
    'Must show DB_UNAVAILABLE code in service-unavailable view',
  );

  // Case 2: Recover backend and click Retry Connection -> transitions cleanly to LoginPage
  recovered = true;
  const retryBtn = container.querySelector('[data-testid="retry-connection-btn"]');
  assert.ok(retryBtn, 'Retry button must be present');

  await act(async () => {
    retryBtn.click();
  });
  await act(async () => {
    await wait(80);
  });

  assert.equal(setupCalls, 2);
  assert.equal(container.querySelector('[data-slot="service-unavailable"]'), null);
  assert.equal(window.location.pathname, '/login');
  console.log('✓ AdminApp 503 DB_UNAVAILABLE & retry recovery test passed');
} finally {
  await act(async () => {
    root.unmount();
  });
  container.remove();
  apiClient.defaults.adapter = prevAdapter;
}
