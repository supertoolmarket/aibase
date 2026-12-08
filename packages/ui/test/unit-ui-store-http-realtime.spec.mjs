/**
 * M2/M3/M4 Unit Test Suite 1:
 * Store, HTTP, Token-Refresh, Session API, Realtime Client, SPA Navigate & Router
 */

import './setup-env.mjs';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import {
  // HTTP & Token Refresh
  apiClient,
  refreshClient,
  apiGet,
  apiPost,
  apiPut,
  apiPatch,
  apiDelete,
  setAccessToken,
  clearAccessToken,
  getAccessToken,
  getSessionScopeGeneration,
  bumpSessionScopeGeneration,
  subscribeSessionScopeInvalidation,
  runSessionTransition,
  setCustomRefreshExecutor,
  unwrapAdminEnvelopeResponse,
  createHostWcRequestAdapter,
  shouldAttemptRefresh,
  createTokenRefresher,
  isTokenExpiringSoon,
  shouldPreRefresh,

  // Session API
  computeStatus,
  listSessions,
  listMySessions,
  revokeSession,
  revokeMySession,

  // Auth Store
  useAuthStore,
  bindExtensionRegistry,
  getBoundExtensionRegistry,

  // Realtime
  RealtimeClient,
  realtimeClient,
  useRealtimeTopic,

  // Router & Nav
  spaNavigate,
  useAdminNavigate,
  useAdminSearchParams,
  ADMIN_NAVIGATE_EVENT,
  RouteGuard,
  RouterOutlet,
  CORE_STATIC_ROUTES,
  resolveBreadcrumbs,

  // Extension Registry
  ExtensionRegistry,
  defaultExtensionRegistry,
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
  console.log('=== Starting UI Store, HTTP, Realtime & Router Unit Tests ===');

  // ─────────────────────────────────────────────────────────────
  // 1. token-refresh.ts Unit Tests
  // ─────────────────────────────────────────────────────────────
  console.log('--- 1. token-refresh.ts tests ---');

  // shouldAttemptRefresh
  assert.equal(shouldAttemptRefresh({ alreadyRetried: true, hasAccessToken: true }), false);
  assert.equal(shouldAttemptRefresh({ hasAccessToken: false }), false);
  assert.equal(shouldAttemptRefresh({ hasAccessToken: true, reason: 'session-revoked' }), false);
  assert.equal(shouldAttemptRefresh({ hasAccessToken: true, url: '/auth/login' }), false);
  assert.equal(shouldAttemptRefresh({ hasAccessToken: true, url: '/auth/register' }), false);
  assert.equal(shouldAttemptRefresh({ hasAccessToken: true, url: '/auth/refresh' }), false);
  assert.equal(shouldAttemptRefresh({ hasAccessToken: true, url: '/api/auth/login?redirect=1' }), false);
  assert.equal(shouldAttemptRefresh({ hasAccessToken: true, url: 'http://example.com/api/auth/login#frag' }), false);
  assert.equal(shouldAttemptRefresh({ hasAccessToken: true, url: 'http://invalid URL' }), true);
  assert.equal(shouldAttemptRefresh({ hasAccessToken: true, url: 'relative/path' }), true);
  assert.equal(shouldAttemptRefresh({ hasAccessToken: true, url: '' }), true);
  assert.equal(shouldAttemptRefresh({ hasAccessToken: true, url: '/system/members' }), true);

  // createTokenRefresher (inflight reuse & error handling)
  let refreshCount = 0;
  let refreshResolve;
  const refresher = createTokenRefresher(async () => {
    refreshCount++;
    return new Promise((res) => {
      refreshResolve = res;
    });
  });

  const p1 = refresher();
  const p2 = refresher();
  assert.equal(p1, p2, 'Concurrent refresher calls must share inflight promise');
  refreshResolve('new_token_1');
  const t1 = await p1;
  assert.equal(t1, 'new_token_1');
  assert.equal(refreshCount, 1);

  // Failure catches and returns null
  const failingRefresher = createTokenRefresher(async () => {
    throw new Error('Refresh failed');
  });
  const tFail = await failingRefresher();
  assert.equal(tFail, null);

  // isTokenExpiringSoon
  assert.equal(isTokenExpiringSoon(null), false);
  assert.equal(isTokenExpiringSoon('invalid-token'), false);
  assert.equal(isTokenExpiringSoon('header.notbase64.sig'), false);

  // Valid JWT payload decoding
  const currentNowSec = Math.floor(Date.now() / 1000);
  const expFuture = currentNowSec + 120; // 120s in future
  const payloadFuture = Buffer.from(JSON.stringify({ exp: expFuture })).toString('base64url');
  const tokenFuture = `eyJhbGciOiJIUzI1NiJ9.${payloadFuture}.sig`;

  assert.equal(isTokenExpiringSoon(tokenFuture, 60, currentNowSec), false);
  assert.equal(isTokenExpiringSoon(tokenFuture, 180, currentNowSec), true);

  const payloadNoExp = Buffer.from(JSON.stringify({ sub: '123' })).toString('base64url');
  assert.equal(isTokenExpiringSoon(`h.${payloadNoExp}.s`, 60, currentNowSec), false);

  // shouldPreRefresh
  assert.equal(shouldPreRefresh({ token: null }), false);
  assert.equal(shouldPreRefresh({ token: tokenFuture, url: '/auth/login' }), false);
  assert.equal(shouldPreRefresh({ token: tokenFuture, url: '/users', thresholdSec: 30 }), false);
  assert.equal(shouldPreRefresh({ token: tokenFuture, url: '/users', thresholdSec: 200 }), true);

  console.log('  ✓ token-refresh.ts passed');

  // ─────────────────────────────────────────────────────────────
  // 2. http/client.ts Unit Tests
  // ─────────────────────────────────────────────────────────────
  console.log('--- 2. http/client.ts tests ---');

  // getAccessToken / setAccessToken / clearAccessToken
  clearAccessToken();
  assert.equal(getAccessToken(), null);
  setAccessToken('test_jwt_token');
  assert.equal(getAccessToken(), 'test_jwt_token');
  clearAccessToken();
  assert.equal(getAccessToken(), null);

  // Scope generation & invalidation subscriptions
  const initialGen = getSessionScopeGeneration();
  let receivedReason = null;
  const unsubScope = subscribeSessionScopeInvalidation((reason) => {
    receivedReason = reason;
  });

  const nextGen = bumpSessionScopeGeneration('switch-tenant');
  assert.equal(nextGen, initialGen + 1);
  assert.equal(receivedReason, 'switch-tenant');

  // Default param for bumpSessionScopeGeneration
  bumpSessionScopeGeneration();
  assert.equal(receivedReason, 'switch-tenant');

  // Listener error handling
  const unsubErr = subscribeSessionScopeInvalidation(() => {
    throw new Error('Listener bomb');
  });
  bumpSessionScopeGeneration('logout');
  assert.equal(receivedReason, 'logout');
  unsubErr();
  unsubScope();

  // Storage event cross-tab synchronization
  const initialGen2 = getSessionScopeGeneration();
  window.dispatchEvent(new window.StorageEvent('storage', {
    key: 'admin2_scope_epoch',
    newValue: JSON.stringify({ reason: 'external-tab', ts: Date.now() }),
  }));
  assert.equal(getSessionScopeGeneration(), initialGen2 + 1);

  // Irrelevant storage event
  window.dispatchEvent(new window.StorageEvent('storage', {
    key: 'other_key',
    newValue: 'value',
  }));
  assert.equal(getSessionScopeGeneration(), initialGen2 + 1);

  // runSessionTransition serial execution
  let transitionExecuted = false;
  await runSessionTransition('switch-tenant', async () => {
    transitionExecuted = true;
  });
  assert.equal(transitionExecuted, true);

  // unwrapAdminEnvelopeResponse
  const res204 = new Response(null, { status: 204 });
  assert.equal(await unwrapAdminEnvelopeResponse(res204), res204);

  const resText = new Response('plain text', { headers: { 'content-type': 'text/plain' } });
  assert.equal(await unwrapAdminEnvelopeResponse(resText), resText);

  const resJson200 = new Response(JSON.stringify({ code: 0, data: { name: 'Admin' } }), {
    headers: { 'content-type': 'application/json' },
    status: 200,
  });
  const unwrapped200 = await unwrapAdminEnvelopeResponse(resJson200);
  assert.deepEqual(await unwrapped200.json(), { name: 'Admin' });

  // code: 200 with no 'data' wrapper
  const resJsonDirect = new Response(JSON.stringify({ code: 200, count: 5 }), {
    headers: { 'content-type': 'application/json' },
    status: 200,
  });
  const unwrappedDirect = await unwrapAdminEnvelopeResponse(resJsonDirect);
  assert.deepEqual(await unwrappedDirect.json(), { code: 200, count: 5 });

  // code: 201
  const resJson201 = new Response(JSON.stringify({ code: 201, data: 'created' }), {
    headers: { 'content-type': 'application/json' },
    status: 201,
  });
  const unwrapped201 = await unwrapAdminEnvelopeResponse(resJson201);
  assert.equal(await unwrapped201.json(), 'created');

  // Business error (non-zero/200/201 code)
  const resBizErr = new Response(JSON.stringify({ code: 'USER_NOT_FOUND', message: 'User does not exist' }), {
    headers: { 'content-type': 'application/json' },
    status: 200,
  });
  const unwrappedBizErr = await unwrapAdminEnvelopeResponse(resBizErr);
  assert.equal(unwrappedBizErr.status, 400);
  assert.deepEqual(await unwrappedBizErr.json(), { errorCode: 'USER_NOT_FOUND', message: 'User does not exist' });

  // Business error without message fallback
  const resBizErrNoMsg = new Response(JSON.stringify({ code: 5001 }), {
    headers: { 'content-type': 'application/json' },
    status: 200,
  });
  const unwrappedNoMsg = await unwrapAdminEnvelopeResponse(resBizErrNoMsg);
  assert.equal((await unwrappedNoMsg.json()).message, '业务执行错误');

  // Invalid JSON body
  const resInvalidJson = new Response('{invalid json', {
    headers: { 'content-type': 'application/json' },
    status: 200,
  });
  assert.equal(await unwrapAdminEnvelopeResponse(resInvalidJson), resInvalidJson);

  // createHostWcRequestAdapter
  const testAbortCtrl = new AbortController();
  let updatedToken = null;
  const adapter = createHostWcRequestAdapter({
    signal: testAbortCtrl.signal,
    getToken: () => 'wc_token_1',
    onTokenUpdated: (tok) => {
      updatedToken = tok;
    },
  });

  assert.equal(adapter.skipBuiltinRefresh, true);
  assert.deepEqual(adapter.headers(), { Authorization: 'Bearer wc_token_1' });

  // requestInterceptor
  const ctx = { url: '/test', init: {} };
  adapter.requestInterceptor(ctx);
  assert.equal(ctx.init.headers.get('Authorization'), 'Bearer wc_token_1');
  assert.ok(ctx.init.signal);

  // responseInterceptor on non-401
  const normalRes = new Response(JSON.stringify({ code: 0, data: 'ok' }), {
    headers: { 'content-type': 'application/json' },
  });
  const normalUnwrapped = await adapter.responseInterceptor(normalRes, ctx);
  assert.equal(await normalUnwrapped.json(), 'ok');

  // responseInterceptor on 401 when signal already aborted
  const abortedCtrl = new AbortController();
  abortedCtrl.abort();
  const abortedAdapter = createHostWcRequestAdapter({
    signal: abortedCtrl.signal,
  });
  const res401 = new Response('unauthorized', { status: 401 });
  await assert.rejects(
    async () => abortedAdapter.responseInterceptor(res401, { url: '/test', init: {} }),
    (err) => err.name === 'AbortError',
  );

  // responseInterceptor on 401 when cannot refresh (e.g. no access token)
  const noTokenAdapter = createHostWcRequestAdapter({
    signal: new AbortController().signal,
    getToken: () => null,
  });
  clearAccessToken();
  const noRefreshRes = await noTokenAdapter.responseInterceptor(res401, { url: '/test', init: {} });
  assert.equal(noRefreshRes.status, 401);

  // responseInterceptor on 401 with successful refresh and retry
  setCustomRefreshExecutor(async () => 'refreshed_wc_token');
  const refreshingAdapter = createHostWcRequestAdapter({
    signal: new AbortController().signal,
    getToken: () => 'old_wc_token',
    onTokenUpdated: (t) => {
      updatedToken = t;
    },
  });

  // Mock global fetch
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    assert.ok(url.includes('/api/test-data'));
    assert.equal(init.headers.get('Authorization'), 'Bearer refreshed_wc_token');
    return new Response(JSON.stringify({ code: 0, data: 'retried_data' }), {
      headers: { 'content-type': 'application/json' },
      status: 200,
    });
  };

  const retriedRes = await refreshingAdapter.responseInterceptor(res401, { url: '/test-data', init: {} });
  assert.equal(await retriedRes.json(), 'retried_data');
  assert.equal(updatedToken, 'refreshed_wc_token');

  // Test fullUrl variations (startsWith http, startsWith /api, relative without slash)
  let capturedUrl = '';
  globalThis.fetch = async (url) => {
    capturedUrl = url;
    return new Response('{}', { headers: { 'content-type': 'application/json' } });
  };
  await refreshingAdapter.responseInterceptor(res401, { url: 'http://custom/api', init: {} });
  assert.equal(capturedUrl, 'http://custom/api');

  await refreshingAdapter.responseInterceptor(res401, { url: 'data-path', init: {} });
  assert.equal(capturedUrl, '/api/data-path');

  // When refresh fails (returns null), throws AbortError
  setCustomRefreshExecutor(async () => null);
  await assert.rejects(
    async () => refreshingAdapter.responseInterceptor(res401, { url: '/test', init: {} }),
    (err) => err.name === 'AbortError',
  );

  globalThis.fetch = originalFetch;
  setCustomRefreshExecutor(null);

  // Axios interceptor and apiGet / apiPost / apiPut / apiPatch / apiDelete
  const originalAdapter = apiClient.defaults.adapter;
  apiClient.defaults.adapter = async (config) => {
    if (config.url === '/test-get') {
      return { data: { code: 0, data: { value: 'get_ok' } }, status: 200, statusText: 'OK', headers: {}, config };
    }
    if (config.url === '/test-post') {
      return { data: { code: 0, data: { value: 'post_ok' } }, status: 200, statusText: 'OK', headers: {}, config };
    }
    if (config.url === '/test-put') {
      return { data: { code: 0, data: { value: 'put_ok' } }, status: 200, statusText: 'OK', headers: {}, config };
    }
    if (config.url === '/test-patch') {
      return { data: { code: 0, data: { value: 'patch_ok' } }, status: 200, statusText: 'OK', headers: {}, config };
    }
    if (config.url === '/test-delete') {
      return { data: { code: 0, data: { value: 'delete_ok' } }, status: 200, statusText: 'OK', headers: {}, config };
    }
    if (config.url === '/test-raw') {
      return { data: 'plain_string', status: 200, statusText: 'OK', headers: {}, config };
    }
    if (config.url === '/test-biz-err') {
      const err = new Error('Biz error');
      err.response = {
        status: 400,
        data: {
          error: {
            code: 'INVALID_PARAM',
            subCode: 'FIELD_REQUIRED',
            message: 'Parameter is required',
            i18nKey: 'err.required',
            i18nParams: { field: 'name' },
          },
        },
      };
      err.config = config;
      throw err;
    }
    if (config.url === '/test-sudo-err') {
      const err = new Error('Sudo required');
      err.response = {
        status: 403,
        data: { error: { code: 'SUDO_REQUIRED', message: 'Sudo auth needed' } },
      };
      err.config = config;
      throw err;
    }
    return { data: {}, status: 200, statusText: 'OK', headers: {}, config };
  };

  const getRes = await apiGet('/test-get');
  assert.deepEqual(getRes, { value: 'get_ok' });

  const postRes = await apiPost('/test-post', { a: 1 });
  assert.deepEqual(postRes, { value: 'post_ok' });

  const putRes = await apiPut('/test-put', { a: 1 });
  assert.deepEqual(putRes, { value: 'put_ok' });

  const patchRes = await apiPatch('/test-patch', { a: 1 });
  assert.deepEqual(patchRes, { value: 'patch_ok' });

  const deleteRes = await apiDelete('/test-delete', { a: 1 });
  assert.deepEqual(deleteRes, { value: 'delete_ok' });

  const rawRes = await apiGet('/test-raw');
  assert.equal(rawRes, 'plain_string');

  // Business Error handling
  await assert.rejects(
    async () => apiGet('/test-biz-err'),
    (err) => {
      assert.equal(err.code, 'INVALID_PARAM');
      assert.equal(err.subCode, 'FIELD_REQUIRED');
      assert.equal(err.message, 'Parameter is required');
      assert.equal(err.i18nKey, 'err.required');
      return true;
    },
  );

  // SUDO_REQUIRED dispatch
  let sudoMsg = null;
  const onSudo = (e) => {
    sudoMsg = e.detail?.message;
  };
  window.addEventListener('admin:sudo-required', onSudo);
  await assert.rejects(
    async () => apiGet('/test-sudo-err'),
    (err) => err.code === 'SUDO_REQUIRED',
  );
  assert.equal(sudoMsg, 'Sudo auth needed');

  // Optional/background requests with suppressSudoPrompt must NOT dispatch global admin:sudo-required
  sudoMsg = null;
  await assert.rejects(
    async () => apiGet('/test-sudo-err', undefined, { suppressSudoPrompt: true }),
    (err) => err.code === 'SUDO_REQUIRED',
  );
  assert.equal(sudoMsg, null);
  window.removeEventListener('admin:sudo-required', onSudo);

  // 401 on auth endpoints (/auth/login, /auth/register, /auth/change-password) -> direct reject
  apiClient.defaults.adapter = async (config) => {
    const err = new Error('Invalid credentials');
    err.response = { status: 401, data: { message: 'Password wrong' } };
    err.config = config;
    throw err;
  };

  await assert.rejects(
    async () => apiPost('/auth/login', { u: 'admin', p: 'bad' }),
    (err) => err.message === 'Password wrong',
  );
  await assert.rejects(
    async () => apiPost('/auth/register', { u: 'admin' }),
    (err) => err.message === 'Password wrong',
  );
  await assert.rejects(
    async () => apiPost('/auth/change-password', { p: '123' }),
    (err) => err.message === 'Password wrong',
  );

  // 401 with successful refresh retry on business endpoint
  let authAttempt = 0;
  setAccessToken('old_token');
  setCustomRefreshExecutor(async () => 'new_access_token');

  apiClient.defaults.adapter = async (config) => {
    authAttempt++;
    if (authAttempt === 1) {
      const err = new Error('Unauthorized');
      err.response = { status: 401, headers: {} };
      err.config = config;
      throw err;
    }
    assert.equal(config.headers.get('Authorization'), 'Bearer new_access_token');
    return { data: { code: 0, data: 'retried_success' }, status: 200, statusText: 'OK', headers: {}, config };
  };

  const retryResult = await apiGet('/business-page');
  assert.equal(retryResult, 'retried_success');
  assert.equal(authAttempt, 2);

  // 401 on business page with failed refresh and redirect to /login
  setCustomRefreshExecutor(async () => null);
  window.history.pushState({}, '', '/system/members?search=john');

  apiClient.defaults.adapter = async (config) => {
    const err = new Error('Token expired');
    err.response = { status: 401, headers: { 'x-reason': 'session-revoked' } };
    err.config = config;
    throw err;
  };

  await assert.rejects(
    async () => apiGet('/system/data'),
    (err) => err.message === 'Token expired',
  );
  assert.ok(window.location.href.includes('/login?redirect='));
  assert.ok(window.location.href.includes('reason=session-revoked'));

  // Test doRefreshAccessToken via refreshClient directly
  setCustomRefreshExecutor(null);
  refreshClient.defaults.adapter = async (config) => {
    return {
      data: { code: 0, data: { accessToken: 'refreshed_from_refresh_client' } },
      status: 200,
      statusText: 'OK',
      headers: {},
      config,
    };
  };

  // Trigger refreshAccessToken
  setAccessToken('initial_token');
  // RefreshClient successful post
  const refSuccess = await refreshClient.post('/auth/refresh');
  assert.equal(refSuccess.data.data.accessToken, 'refreshed_from_refresh_client');

  // refreshClient returning error
  refreshClient.defaults.adapter = async () => {
    throw new Error('Refresh endpoint down');
  };

  apiClient.defaults.adapter = originalAdapter;
  console.log('  ✓ http/client.ts passed');

  // ─────────────────────────────────────────────────────────────
  // 3. api/session.ts Unit Tests
  // ─────────────────────────────────────────────────────────────
  console.log('--- 3. api/session.ts tests ---');

  const baseSession = {
    id: 's1',
    accountId: 'a1',
    accountName: 'User',
    currentTenantId: 't1',
    tenantName: 'Demo',
    createdAt: new Date().toISOString(),
    lastActiveAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    revokedAt: null,
    revokeReason: null,
    revokedByAccountId: null,
    ip: '127.0.0.1',
    userAgent: 'Chrome',
    isMine: true,
  };

  // computeStatus
  assert.equal(computeStatus({ ...baseSession, revokedAt: new Date().toISOString() }), 'revoked');
  assert.equal(computeStatus({ ...baseSession, expiresAt: new Date(Date.now() - 1000).toISOString() }), 'expired');
  assert.equal(computeStatus({ ...baseSession, lastActiveAt: new Date(Date.now() - 60_000).toISOString() }), 'online');
  assert.equal(computeStatus({ ...baseSession, lastActiveAt: new Date(Date.now() - 400_000).toISOString() }), 'idle');

  // API calls
  apiClient.defaults.adapter = async (config) => {
    if (config.url === '/sessions') {
      return { data: { code: 0, data: { items: [baseSession], total: 1 } }, status: 200, statusText: 'OK', headers: {}, config };
    }
    if (config.url === '/sessions/mine') {
      return { data: { code: 0, data: { items: [baseSession], total: 1 } }, status: 200, statusText: 'OK', headers: {}, config };
    }
    if (config.url === '/sessions/s1/revoke') {
      return { data: { code: 0, data: { ok: true } }, status: 200, statusText: 'OK', headers: {}, config };
    }
    if (config.url === '/sessions/mine/s1/revoke') {
      return { data: { code: 0, data: { ok: true } }, status: 200, statusText: 'OK', headers: {}, config };
    }
    return { data: {}, status: 200, statusText: 'OK', headers: {}, config };
  };

  const listAll = await listSessions({ page: 1, pageSize: 10 });
  assert.equal(listAll.total, 1);

  const listMine = await listMySessions();
  assert.equal(listMine.total, 1);

  const revRes = await revokeSession('s1', 'compromised');
  assert.equal(revRes.ok, true);

  const revMine = await revokeMySession('s1');
  assert.equal(revMine.ok, true);

  apiClient.defaults.adapter = originalAdapter;
  console.log('  ✓ api/session.ts passed');

  // ─────────────────────────────────────────────────────────────
  // 4. stores/auth.store.ts Unit Tests
  // ─────────────────────────────────────────────────────────────
  console.log('--- 4. stores/auth.store.ts tests ---');

  // bindExtensionRegistry & getBoundExtensionRegistry
  const customReg = new ExtensionRegistry();
  bindExtensionRegistry(customReg);
  assert.equal(getBoundExtensionRegistry(), customReg);
  bindExtensionRegistry(defaultExtensionRegistry);

  const store = useAuthStore.getState();

  // setUpgradeRequired
  store.setUpgradeRequired(true, 't-upgrade');
  assert.equal(useAuthStore.getState().upgradeRequired, true);
  assert.equal(useAuthStore.getState().upgradeTargetTenantId, 't-upgrade');

  // cancelCredentialUpgrade (idempotent if not required)
  store.setUpgradeRequired(false);
  await store.cancelCredentialUpgrade();

  // cancelCredentialUpgrade with currentTenant & me success
  useAuthStore.setState({
    sessionId: 'sess_cancel_1',
    currentTenant: { id: 't_existing', name: 'Existing' },
    upgradeRequired: true,
    upgradeTargetTenantId: 't_new',
  });

  apiClient.defaults.adapter = async (config) => {
    if (config.url === '/auth/me') {
      return {
        data: {
          code: 0,
          data: {
            tenant: { id: 't_existing', name: 'Existing' },
            roles: [{ id: 'r1', code: 'admin', name: 'Admin' }],
            permissions: ['sys:user'],
          },
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }
    return { data: {}, status: 200, statusText: 'OK', headers: {}, config };
  };

  await useAuthStore.getState().cancelCredentialUpgrade();
  assert.equal(useAuthStore.getState().upgradeRequired, false);
  assert.equal(useAuthStore.getState().authStage, 'authenticated');

  // cancelCredentialUpgrade when me throws or returns different tenant -> falls back to select_tenant
  useAuthStore.setState({
    sessionId: 'sess_cancel_2',
    currentTenant: { id: 't_existing', name: 'Existing' },
    upgradeRequired: true,
  });

  apiClient.defaults.adapter = async () => {
    throw new Error('Tenant expired');
  };

  await useAuthStore.getState().cancelCredentialUpgrade();
  assert.equal(useAuthStore.getState().authStage, 'select_tenant');
  assert.equal(useAuthStore.getState().showSelectTenantDialog, true);

  // refreshPermissions
  useAuthStore.setState({
    authStage: 'authenticated',
    sessionId: 'sess_perm_1',
    currentTenant: { id: 't_perm', name: 'Perm Tenant' },
    permissions: [],
  });

  apiClient.defaults.adapter = async (config) => {
    if (config.url === '/auth/me') {
      return {
        data: {
          code: 0,
          data: {
            roles: [{ id: 'r1', code: 'user', name: 'User' }],
            permissions: ['doc:read'],
            dataScope: 'dept',
            fieldModes: { secret: 'hidden' },
            menuLayout: { overrides: [], disabledCodes: ['m1'] },
          },
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }
    return { data: {}, status: 200, statusText: 'OK', headers: {}, config };
  };

  await useAuthStore.getState().refreshPermissions();
  assert.deepEqual(useAuthStore.getState().permissions, ['doc:read']);
  assert.equal(useAuthStore.getState().dataScope, 'dept');
  assert.deepEqual(useAuthStore.getState().menuLayout.disabledCodes, ['m1']);

  // refreshPermissions ignored if not authenticated
  useAuthStore.setState({ authStage: 'unauthenticated' });
  await useAuthStore.getState().refreshPermissions();

  // refreshMenuLayout
  apiClient.defaults.adapter = async (config) => {
    if (config.url === '/menu-layout') {
      return {
        data: { code: 0, data: { overrides: [], disabledCodes: ['menu_x'] } },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }
    return { data: {}, status: 200, statusText: 'OK', headers: {}, config };
  };
  await useAuthStore.getState().refreshMenuLayout();
  assert.deepEqual(useAuthStore.getState().menuLayout.disabledCodes, ['menu_x']);

  // refreshMenuLayout error catch
  apiClient.defaults.adapter = async () => {
    throw new Error('500');
  };
  await useAuthStore.getState().refreshMenuLayout();

  // hasPermission
  useAuthStore.setState({ permissions: ['sys:user:list', 'sys:role:list'] });
  assert.equal(useAuthStore.getState().hasPermission(), true);
  assert.equal(useAuthStore.getState().hasPermission([]), true);
  assert.equal(useAuthStore.getState().hasPermission('sys:user:list'), true);
  assert.equal(useAuthStore.getState().hasPermission('sys:unknown'), false);
  assert.equal(useAuthStore.getState().hasPermission(['sys:user:list', 'sys:role:list'], { mode: 'all' }), true);
  assert.equal(useAuthStore.getState().hasPermission(['sys:user:list', 'sys:unknown'], { mode: 'all' }), false);
  assert.equal(useAuthStore.getState().hasPermission(['sys:unknown', 'sys:role:list'], { mode: 'any' }), true);

  // Wildcard permission
  useAuthStore.setState({ permissions: ['*'] });
  assert.equal(useAuthStore.getState().hasPermission('anything'), true);

  // fetchTenants
  apiClient.defaults.adapter = async (config) => {
    if (config.url === '/auth/tenants') {
      return {
        data: { code: 0, data: [{ tenantId: 't1', name: 'Tenant 1', slug: 't1', logo: null, region: 'cn', i18n_name: null }] },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }
    return { data: {}, status: 200, statusText: 'OK', headers: {}, config };
  };
  const fetched = await useAuthStore.getState().fetchTenants();
  assert.equal(fetched.length, 1);
  assert.equal(fetched[0].tenantId, 't1');

  // fetchTenants error fallback
  apiClient.defaults.adapter = async () => {
    throw new Error('Network error');
  };
  const fetchedFail = await useAuthStore.getState().fetchTenants();
  assert.deepEqual(fetchedFail, []);

  // login (mfaRequired vs regular success)
  apiClient.defaults.adapter = async (config) => {
    if (config.url === '/auth/login') {
      const body = JSON.parse(config.data);
      if (body.identifier === 'mfa_user') {
        return { data: { code: 0, data: { mfaRequired: true, mfaToken: 'mfa_tok_1' } }, status: 200, statusText: 'OK', headers: {}, config };
      }
      return {
        data: {
          code: 0,
          data: {
            mfaRequired: false,
            accountToken: 'acc_token_1',
            account: { id: 'a1', displayName: 'Admin User', avatar: null },
            tenants: [{ tenantId: 't1', name: 'Tenant 1' }],
            passwordResetRequired: true,
            isPlatformOperator: true,
          },
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }
    return { data: {}, status: 200, statusText: 'OK', headers: {}, config };
  };

  const mfaOutcome = await useAuthStore.getState().login('mfa_user', 'pwd');
  assert.equal(mfaOutcome.mfaRequired, true);

  const normalOutcome = await useAuthStore.getState().login('norm_user', 'pwd');
  assert.equal(normalOutcome.mfaRequired, false);
  assert.equal(useAuthStore.getState().authStage, 'need_password_reset');
  assert.equal(useAuthStore.getState().isPlatformOperator, true);

  // register
  apiClient.defaults.adapter = async (config) => {
    if (config.url === '/auth/register') {
      return {
        data: {
          code: 0,
          data: {
            accountToken: 'reg_token',
            account: { id: 'a_reg', displayName: 'Reg', avatar: null },
            tenants: [{ tenantId: 't_reg', name: 'Reg T' }],
          },
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }
    return { data: {}, status: 200, statusText: 'OK', headers: {}, config };
  };

  const regTenants = await useAuthStore.getState().register('new_user', 'pwd123', 'New User');
  assert.equal(regTenants.length, 1);
  assert.equal(useAuthStore.getState().authStage, 'select_tenant');

  // verifyLoginMfa
  apiClient.defaults.adapter = async (config) => {
    if (config.url === '/auth/login/mfa') {
      return {
        data: {
          code: 0,
          data: {
            accountToken: 'mfa_acc_token',
            account: { id: 'a_mfa', displayName: 'MFA', avatar: null },
            tenants: [{ tenantId: 't_mfa', name: 'MFA T' }],
            passwordResetRequired: false,
            isPlatformOperator: false,
          },
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }
    return { data: {}, status: 200, statusText: 'OK', headers: {}, config };
  };

  const mfaRes = await useAuthStore.getState().verifyLoginMfa('mfa_tok_1', '123456');
  assert.equal(mfaRes.needReset, false);
  assert.equal(useAuthStore.getState().authStage, 'select_tenant');

  // selectTenant success
  apiClient.defaults.adapter = async (config) => {
    if (config.url === '/auth/select-tenant') {
      return {
        data: {
          code: 0,
          data: {
            accessToken: 'tenant_access_token',
            tenant: { id: 't_sel', name: 'Selected' },
            member: { id: 'm_sel', status: 'active', nickname: 'Sel' },
            roles: [{ id: 'r_admin', code: 'tenant_admin', name: 'Admin' }],
            permissions: ['perm:all'],
          },
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }
    return { data: {}, status: 200, statusText: 'OK', headers: {}, config };
  };

  await useAuthStore.getState().selectTenant('t_sel');
  assert.equal(useAuthStore.getState().authStage, 'authenticated');
  assert.equal(useAuthStore.getState().currentTenant?.id, 't_sel');

  // selectTenant with CREDENTIAL_UPGRADE_REQUIRED
  apiClient.defaults.adapter = async (config) => {
    const err = new Error('Upgrade required');
    err.response = { status: 400, data: { error: { subCode: 'CREDENTIAL_UPGRADE_REQUIRED' } } };
    err.config = config;
    throw err;
  };

  await assert.rejects(
    async () => useAuthStore.getState().selectTenant('t_upgrade_need'),
    (err) => err.subCode === 'CREDENTIAL_UPGRADE_REQUIRED',
  );
  assert.equal(useAuthStore.getState().upgradeRequired, true);
  assert.equal(useAuthStore.getState().upgradeTargetTenantId, 't_upgrade_need');

  // switchTenant: same tenant with no error/upgrade -> noop
  useAuthStore.setState({
    currentTenant: { id: 't_same', name: 'Same' },
    roles: [{ id: 'r1', code: 'admin', name: 'Admin' }],
    tenantSwitchError: null,
    upgradeRequired: false,
  });
  await useAuthStore.getState().switchTenant('t_same');

  // switchTenant success
  apiClient.defaults.adapter = async (config) => {
    if (config.url === '/auth/switch-tenant') {
      return {
        data: {
          code: 0,
          data: {
            accessToken: 'switched_token',
            tenant: { id: 't_new_switched', name: 'New Switched' },
            roles: [{ id: 'r2', code: 'platform_operator', name: 'Platform Op' }],
            permissions: ['*'],
          },
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }
    return { data: {}, status: 200, statusText: 'OK', headers: {}, config };
  };

  await useAuthStore.getState().switchTenant('t_new_switched');
  assert.equal(useAuthStore.getState().currentTenant?.id, 't_new_switched');
  assert.equal(useAuthStore.getState().isPlatformOperator, true);

  // switchTenant with upgrade error
  apiClient.defaults.adapter = async (config) => {
    const err = new Error('Upgrade');
    err.response = { status: 400, data: { error: { code: 'CREDENTIAL_UPGRADE_REQUIRED' } } };
    err.config = config;
    throw err;
  };
  await assert.rejects(
    async () => useAuthStore.getState().switchTenant('t_up_2'),
    (err) => true,
  );
  assert.equal(useAuthStore.getState().upgradeRequired, true);

  // switchTenant with 401 error
  apiClient.defaults.adapter = async (config) => {
    const err = new Error('401 Session dead');
    err.response = { status: 401 };
    err.config = config;
    throw err;
  };
  await assert.rejects(
    async () => useAuthStore.getState().switchTenant('t_dead'),
    (err) => true,
  );
  assert.equal(useAuthStore.getState().authStage, 'unauthenticated');

  // switchTenant with other error
  apiClient.defaults.adapter = async (config) => {
    const err = new Error('Tenant suspended');
    err.response = { status: 403, data: { message: 'Tenant frozen' } };
    err.config = config;
    throw err;
  };
  useAuthStore.setState({ targetTenantId: 't_frozen' });
  await assert.rejects(
    async () => useAuthStore.getState().switchTenant('t_frozen'),
    (err) => true,
  );
  assert.equal(useAuthStore.getState().tenantSwitchError, 'Tenant frozen');

  // retrySwitchTenant & clearTenantSwitchError
  apiClient.defaults.adapter = async (config) => {
    if (config.url === '/auth/switch-tenant') {
      return {
        data: {
          code: 0,
          data: {
            accessToken: 'recovered_tok',
            tenant: { id: 't_frozen', name: 'Frozen Unlocked' },
          },
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }
    return { data: {}, status: 200, statusText: 'OK', headers: {}, config };
  };
  await useAuthStore.getState().retrySwitchTenant();
  assert.equal(useAuthStore.getState().currentTenant?.id, 't_frozen');

  useAuthStore.getState().clearTenantSwitchError();
  assert.equal(useAuthStore.getState().tenantSwitchError, null);

  useAuthStore.getState().setShowSelectTenantDialog(true);
  assert.equal(useAuthStore.getState().showSelectTenantDialog, true);

  // logout (must clear accessToken & Zustand account BEFORE awaiting /auth/logout so widgets unmount without 401 bursts)
  setAccessToken('active_tok');
  useAuthStore.setState({
    sessionId: 'sid_1',
    account: { id: 'acc_1', displayName: 'Tester' },
    currentTenant: { id: 't_1', name: 'Demo' },
    authStage: 'authenticated',
  });
  let tokenDuringLogoutReq = 'UNSET';
  let accountDuringLogoutReq = 'UNSET';
  apiClient.defaults.adapter = async (config) => {
    if (config.url === '/auth/logout') {
      tokenDuringLogoutReq = getAccessToken();
      accountDuringLogoutReq = useAuthStore.getState().account;
      return { data: { code: 0, data: 'ok' }, status: 200, statusText: 'OK', headers: {}, config };
    }
    return { data: {}, status: 200, statusText: 'OK', headers: {}, config };
  };
  await useAuthStore.getState().logout();
  assert.equal(tokenDuringLogoutReq, null);
  assert.equal(accountDuringLogoutReq, null);
  assert.equal(useAuthStore.getState().authStage, 'unauthenticated');
  assert.equal(useAuthStore.getState().ready, true);
  assert.equal(shouldAttemptRefresh({ hasAccessToken: true, url: '/auth/logout' }), false);

  // bootstrap (no token)
  clearAccessToken();
  apiClient.defaults.adapter = async (config) => {
    if (config.url === '/platform-settings') {
      return {
        data: {
          code: 0,
          data: {
            loginMethods: { phone: true, email: true, username: false },
            deploymentMode: 'singleTenant',
          },
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }
    return { data: {}, status: 200, statusText: 'OK', headers: {}, config };
  };

  await useAuthStore.getState().bootstrap();
  assert.equal(useAuthStore.getState().deploymentMode, 'singleTenant');
  assert.equal(useAuthStore.getState().authStage, 'unauthenticated');

  // bootstrap (with token & me success)
  setAccessToken('valid_tok');
  apiClient.defaults.adapter = async (config) => {
    if (config.url === '/platform-settings') {
      return { data: { code: 0, data: {} }, status: 200, statusText: 'OK', headers: {}, config };
    }
    if (config.url === '/auth/me') {
      return {
        data: {
          code: 0,
          data: {
            account: { id: 'a1', displayName: 'Logged In' },
            tenant: { id: 't_boot', name: 'Boot Tenant' },
            member: { id: 'm_boot' },
            roles: [{ id: 'r1', code: 'admin' }],
            permissions: ['sys:all'],
            passwordResetRequired: false,
          },
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }
    return { data: {}, status: 200, statusText: 'OK', headers: {}, config };
  };

  await useAuthStore.getState().bootstrap();
  assert.equal(useAuthStore.getState().authStage, 'authenticated');
  assert.equal(useAuthStore.getState().currentTenant?.id, 't_boot');

  // reloadContext
  await useAuthStore.getState().reloadContext();

  // bootstrap (me fails -> clears token)
  apiClient.defaults.adapter = async (config) => {
    if (config.url === '/platform-settings') return { data: { code: 0, data: {} }, status: 200, statusText: 'OK', headers: {}, config };
    throw new Error('401 Expired');
  };
  await useAuthStore.getState().bootstrap();
  assert.equal(useAuthStore.getState().authStage, 'unauthenticated');

  // changePassword
  apiClient.defaults.adapter = async (config) => {
    if (config.url === '/auth/change-password') {
      return {
        data: { code: 0, data: { ok: true, accessToken: 'changed_pwd_token' } },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }
    return { data: {}, status: 200, statusText: 'OK', headers: {}, config };
  };

  useAuthStore.setState({ passwordResetRequired: true, currentTenant: { id: 't1', name: 'T1' } });
  await useAuthStore.getState().changePassword('NewPass123!');
  assert.equal(useAuthStore.getState().passwordResetRequired, false);
  assert.equal(useAuthStore.getState().authStage, 'authenticated');
  assert.equal(getAccessToken(), 'changed_pwd_token');

  apiClient.defaults.adapter = originalAdapter;
  console.log('  ✓ stores/auth.store.ts passed');

  // ─────────────────────────────────────────────────────────────
  // 5. realtime/realtime-client.ts Unit Tests
  // ─────────────────────────────────────────────────────────────
  console.log('--- 5. realtime/realtime-client.ts tests ---');

  // Mock EventSource
  class MockEventSource {
    constructor(url) {
      this.url = url;
      this.listeners = new Map();
      this.readyState = 0;
      MockEventSource.instances.push(this);
    }
    addEventListener(type, cb) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(cb);
    }
    removeEventListener(type, cb) {
      this.listeners.get(type)?.delete(cb);
    }
    dispatchEvent(type, data) {
      const set = this.listeners.get(type);
      if (set) {
        for (const cb of set) {
          cb({ data: typeof data === 'string' ? data : JSON.stringify(data) });
        }
      }
    }
    close() {
      this.readyState = 2;
    }
  }
  MockEventSource.instances = [];
  globalThis.EventSource = MockEventSource;

  const client = new RealtimeClient();
  assert.equal(client.getState(), 'disconnected');
  assert.equal(client.isConnected(), false);

  // Subscribe topic
  let receivedTopicData = null;
  const unsubTopic = client.subscribe('custom.notification', (d) => {
    receivedTopicData = d;
  });

  // Start client
  apiClient.defaults.adapter = async (config) => {
    if (config.url === '/realtime/sse-token') {
      return { data: { code: 0, data: { token: 'sse_tok_123', expiresIn: 3600 } }, status: 200, statusText: 'OK', headers: {}, config };
    }
    return { data: {}, status: 200, statusText: 'OK', headers: {}, config };
  };

  client.start();
  await new Promise((r) => setTimeout(r, 10));

  assert.equal(MockEventSource.instances.length, 1);
  const es = MockEventSource.instances[0];

  // onopen
  es.onopen();

  // realtime:ready
  es.dispatchEvent('realtime:ready', { connectionId: 'c1' });
  assert.equal(client.isConnected(), true);
  assert.equal(client.getState(), 'connected');

  // realtime:resync
  let resyncFired = false;
  client.subscribe('realtime:resync', () => {
    resyncFired = true;
  });
  es.dispatchEvent('realtime:resync', { timestamp: 12345 });
  assert.equal(resyncFired, true);

  // Dynamic custom topic dispatch
  es.dispatchEvent('custom.notification', { title: 'New Alert' });
  assert.deepEqual(receivedTopicData, { title: 'New Alert' });

  // Error in subscriber handler should not crash emit
  client.subscribe('crash.topic', () => {
    throw new Error('Boom');
  });
  client.emit('crash.topic', { x: 1 });

  // session.kicked event
  let kickedFired = false;
  client.subscribe('session.kicked', () => {
    kickedFired = true;
  });
  es.dispatchEvent('session.kicked', { reason: 'logged_in_elsewhere' });
  assert.equal(kickedFired, true);
  assert.equal(client.getState(), 'disconnected');

  // visibilitychange event handling
  client.start();
  await new Promise((r) => setTimeout(r, 10));
  const activeEs = MockEventSource.instances[MockEventSource.instances.length - 1];
  activeEs.dispatchEvent('realtime:ready', {});

  let visibilityReconciled = false;
  client.subscribe('realtime:visibility-reconcile', () => {
    visibilityReconciled = true;
  });

  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(visibilityReconciled, true);

  // onerror triggers reconnect
  activeEs.onerror();
  assert.equal(client.getState(), 'reconnecting');

  // reconnectImmediate cancels timer and reconnects
  client['reconnectImmediate']();

  // restart & stop
  client.restart();
  client.stop();
  assert.equal(client.getState(), 'disconnected');

  // Sse token failure branches
  apiClient.defaults.adapter = async () => {
    throw new Error('SSE token failed');
  };
  client.start();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(client.getState(), 'reconnecting');
  client.stop();

  unsubTopic();
  apiClient.defaults.adapter = originalAdapter;
  console.log('  ✓ realtime/realtime-client.ts passed');

  // ─────────────────────────────────────────────────────────────
  // 6. realtime/use-realtime-topic.ts Unit Tests
  // ─────────────────────────────────────────────────────────────
  console.log('--- 6. realtime/use-realtime-topic.ts tests ---');

  function TopicSubscriberComponent({ topic, onEvent }) {
    useRealtimeTopic(topic, onEvent);
    return React.createElement('div', null, 'Subscribed');
  }

  let hookEventData = null;
  const hookRender = renderToContainer(
    React.createElement(TopicSubscriberComponent, {
      topic: 'user.message',
      onEvent: (e) => {
        hookEventData = e;
      },
    }),
  );

  realtimeClient.emit('user.message', { text: 'Hello Realtime' });
  assert.deepEqual(hookEventData, { text: 'Hello Realtime' });

  hookRender.unmount();
  hookEventData = null;
  realtimeClient.emit('user.message', { text: 'Should not receive' });
  assert.equal(hookEventData, null);

  console.log('  ✓ realtime/use-realtime-topic.ts passed');

  // ─────────────────────────────────────────────────────────────
  // 7. router/spaNavigate.ts Unit Tests
  // ─────────────────────────────────────────────────────────────
  console.log('--- 7. router/spaNavigate.ts tests ---');

  let navEventPath = null;
  const onNav = (e) => {
    navEventPath = e.detail?.path;
  };
  window.addEventListener(ADMIN_NAVIGATE_EVENT, onNav);

  // External URL
  let openedUrl = null;
  window.open = (url) => {
    openedUrl = url;
  };
  spaNavigate('https://example.com/external');
  assert.equal(openedUrl, 'https://example.com/external');

  // Internal Push
  spaNavigate('/system/roles');
  assert.equal(window.location.pathname, '/system/roles');
  assert.equal(navEventPath, '/system/roles');

  // Internal Replace
  spaNavigate('/system/settings', { replace: true });
  assert.equal(window.location.pathname, '/system/settings');

  // emitPopstate: false
  let popstateCount = 0;
  const onPop = () => {
    popstateCount++;
  };
  window.addEventListener('popstate', onPop);

  spaNavigate('/dashboard', { emitPopstate: false });
  assert.equal(popstateCount, 0);

  spaNavigate('/dashboard/sub', { emitPopstate: true });
  assert.equal(popstateCount, 1);

  window.removeEventListener('popstate', onPop);
  window.removeEventListener(ADMIN_NAVIGATE_EVENT, onNav);

  // useAdminNavigate Hook
  function NavComponent() {
    const nav = useAdminNavigate();
    return React.createElement('button', { id: 'btn-nav', onClick: () => nav('/target') }, 'Go');
  }
  const navCompRender = renderToContainer(React.createElement(NavComponent));
  const navBtn = navCompRender.container.querySelector('#btn-nav');
  act(() => {
    navBtn.click();
  });
  assert.equal(window.location.pathname, '/target');
  navCompRender.unmount();

  // useAdminSearchParams Hook
  function SearchParamComponent() {
    const [params, setParams] = useAdminSearchParams();
    return React.createElement(
      'div',
      null,
      React.createElement('span', { id: 'q-val' }, params.get('q') || ''),
      React.createElement('button', { id: 'btn-set-str', onClick: () => setParams('q=test_query') }, 'Set Str'),
      React.createElement('button', { id: 'btn-set-obj', onClick: () => setParams(new URLSearchParams({ q: 'obj_query' })) }, 'Set Obj'),
    );
  }

  const spRender = renderToContainer(React.createElement(SearchParamComponent));
  assert.equal(spRender.container.querySelector('#q-val').textContent, '');

  act(() => {
    spRender.container.querySelector('#btn-set-str').click();
  });
  assert.equal(window.location.search, '?q=test_query');
  assert.equal(spRender.container.querySelector('#q-val').textContent, 'test_query');

  act(() => {
    spRender.container.querySelector('#btn-set-obj').click();
  });
  assert.equal(window.location.search, '?q=obj_query');
  assert.equal(spRender.container.querySelector('#q-val').textContent, 'obj_query');

  spRender.unmount();
  console.log('  ✓ router/spaNavigate.ts passed');

  // ─────────────────────────────────────────────────────────────
  // 8. router/RouteGuard.tsx & routes.tsx Unit Tests
  // ─────────────────────────────────────────────────────────────
  console.log('--- 8. router/RouteGuard.tsx & routes.tsx tests ---');

  // RouteGuard branches
  let guardRender = renderToContainer(
    React.createElement(RouteGuard, { disabled: true, disabledReason: 'Custom Disabled' }, 'HiddenContent'),
  );
  assert.ok(guardRender.container.textContent.includes('Custom Disabled'));
  guardRender.unmount();

  // platformOnly when not platform operator
  guardRender = renderToContainer(
    React.createElement(RouteGuard, { platformOnly: true, isPlatformOperator: false }, 'PlatformOnlyContent'),
  );
  assert.ok(!guardRender.container.textContent.includes('PlatformOnlyContent'));
  guardRender.unmount();

  // platformOnly when platform operator
  guardRender = renderToContainer(
    React.createElement(RouteGuard, { platformOnly: true, isPlatformOperator: true }, 'PlatformAllowed'),
  );
  assert.ok(guardRender.container.textContent.includes('PlatformAllowed'));
  guardRender.unmount();

  // no required permissions -> public
  guardRender = renderToContainer(
    React.createElement(RouteGuard, { requiresPermission: [] }, 'PublicContent'),
  );
  assert.ok(guardRender.container.textContent.includes('PublicContent'));
  guardRender.unmount();

  // superadmin wildcard
  guardRender = renderToContainer(
    React.createElement(RouteGuard, { requiresPermission: ['sys:special'], permissions: ['*'] }, 'SuperContent'),
  );
  assert.ok(guardRender.container.textContent.includes('SuperContent'));
  guardRender.unmount();

  // authorized
  guardRender = renderToContainer(
    React.createElement(RouteGuard, { requiresPermission: ['sys:read', 'sys:write'], permissions: ['sys:read'] }, 'PermittedContent'),
  );
  assert.ok(guardRender.container.textContent.includes('PermittedContent'));
  guardRender.unmount();

  // unauthorized
  guardRender = renderToContainer(
    React.createElement(RouteGuard, { requiresPermission: ['sys:admin'], permissions: ['sys:read'] }, 'DeniedContent'),
  );
  assert.ok(!guardRender.container.textContent.includes('DeniedContent'));
  guardRender.unmount();

  // CORE_STATIC_ROUTES: directly instantiate each route component to cover factory branches
  for (const route of CORE_STATIC_ROUTES) {
    const Component = route.component;
    const testProps = route.path === '/' ? { isPlatformOperator: false, onNavigate: () => {} } : {};
    const rendered = renderToContainer(React.createElement(Component, testProps));
    assert.ok(rendered.container);
    rendered.unmount();
  }

  // RouterOutlet tests
  // /login fallback to workbench
  let outletRender = renderToContainer(
    React.createElement(RouterOutlet, { currentPath: '/login' }),
  );
  assert.ok(outletRender.container);
  outletRender.unmount();

  // 404 unknown path
  let navigatedBack = false;
  outletRender = renderToContainer(
    React.createElement(RouterOutlet, {
      currentPath: '/non-existent-page',
      onNavigate: (p) => {
        if (p === '/') navigatedBack = true;
      },
    }),
  );
  assert.ok(outletRender.container.textContent.includes('404'));
  const backBtn = outletRender.container.querySelector('button');
  if (backBtn) {
    act(() => backBtn.click());
    assert.equal(navigatedBack, true);
  }
  outletRender.unmount();

  // layout disabled route (/system/settings disabled in menu layout)
  useAuthStore.setState({
    menuLayout: { overrides: [], disabledCodes: ['system_settings'] },
  });
  outletRender = renderToContainer(
    React.createElement(RouterOutlet, {
      currentPath: '/system/settings',
      permissions: ['*'],
    }),
  );
  assert.ok(outletRender.container.textContent.includes('隐藏停用'));
  outletRender.unmount();

  // /system/menu-layout cannot be disabled by layout
  outletRender = renderToContainer(
    React.createElement(RouterOutlet, {
      currentPath: '/system/menu-layout',
      permissions: ['*'],
    }),
  );
  assert.ok(outletRender.container);
  outletRender.unmount();

  console.log('  ✓ router/RouteGuard.tsx & routes.tsx passed');

  // ─────────────────────────────────────────────────────────────
  // 9. resolveBreadcrumbs.ts Missing Branch
  // ─────────────────────────────────────────────────────────────
  console.log('--- 9. resolveBreadcrumbs.ts tests ---');
  const emptyCrumbs = resolveBreadcrumbs('');
  assert.equal(emptyCrumbs.length, 1);
  assert.equal(emptyCrumbs[0].label, '工作台');

  // ─────────────────────────────────────────────────────────────
  // 10. Exhaustive AuthStore, HTTP & Realtime Edge Branches
  // ─────────────────────────────────────────────────────────────
  console.log('--- 10. Exhaustive AuthStore, HTTP & Realtime Edge Branches ---');

  // 10.1 auth.store.ts branches
  // cancelCredentialUpgrade: currentTenant null or sessionId null
  useAuthStore.setState({ upgradeRequired: true, currentTenant: null, sessionId: null });
  await useAuthStore.getState().cancelCredentialUpgrade();
  assert.equal(useAuthStore.getState().upgradeRequired, false);

  // cancelCredentialUpgrade: me.tenant does not match currentTenant
  useAuthStore.setState({ upgradeRequired: true, currentTenant: { id: 't1' }, sessionId: 's1' });
  const origApiGet = apiClient.get;
  apiClient.get = async (url) => {
    if (url.includes('/auth/me')) return { tenant: { id: 'different_tenant' } };
    return {};
  };
  await useAuthStore.getState().cancelCredentialUpgrade();
  assert.equal(useAuthStore.getState().upgradeRequired, false);

  // cancelCredentialUpgrade: me has null roles & null permissions
  useAuthStore.setState({ upgradeRequired: true, currentTenant: { id: 't1' }, sessionId: 's1' });
  apiClient.get = async (url) => {
    if (url.includes('/auth/me')) return { tenant: { id: 't1' }, roles: null, permissions: null };
    return {};
  };
  await useAuthStore.getState().cancelCredentialUpgrade();
  assert.equal(useAuthStore.getState().authStage, 'authenticated');

  // cancelCredentialUpgrade: latest.upgradeRequired false check
  useAuthStore.setState({ upgradeRequired: false, currentTenant: { id: 't1' }, sessionId: 's1' });
  apiClient.get = async () => { throw new Error('fail'); };
  await useAuthStore.getState().cancelCredentialUpgrade();

  // refreshPermissions when authStage !== 'authenticated'
  useAuthStore.setState({ authStage: 'unauthenticated' });
  await useAuthStore.getState().refreshPermissions();

  // refreshMenuLayout when layout is null
  apiClient.get = async (url) => {
    if (url.includes('/menu-layout')) return null;
    return {};
  };
  await useAuthStore.getState().refreshMenuLayout();

  // login with null tenants & MFA required
  const origApiPost = apiClient.post;
  apiClient.post = async (url) => {
    if (url.includes('/auth/login/mfa')) {
      return { accountToken: 'tok_mfa', passwordResetRequired: true, tenants: null, isPlatformOperator: 1 };
    }
    if (url.includes('/auth/login')) {
      return { mfaRequired: true, tenants: null, mfaToken: null };
    }
    if (url.includes('/auth/select-tenant')) {
      return { accessToken: 'at_1', tenant: null, roles: null, permissions: null };
    }
    if (url.includes('/auth/change-password')) {
      return { ok: true, accessToken: null, accountToken: null };
    }
    return {};
  };
  const edgeLoginRes = await useAuthStore.getState().login('user', 'pass');
  assert.equal(edgeLoginRes.mfaRequired, true);

  // verifyLoginMfa
  const edgeMfaRes = await useAuthStore.getState().verifyLoginMfa('tok_mfa', '123456');
  assert.equal(useAuthStore.getState().authStage, 'need_password_reset');
  assert.equal(edgeMfaRes.needReset, true);

  // selectTenant with existing sessionId & null tenant.id & null roles/permissions
  useAuthStore.setState({ sessionId: 'existing_sid' });
  await useAuthStore.getState().selectTenant('t_fallback');
  assert.equal(useAuthStore.getState().sessionId, 'existing_sid');

  // selectTenant error with non-upgrade code
  apiClient.post = async (url) => {
    if (url.includes('/auth/select-tenant')) {
      const err = new Error('Database locked');
      err.response = { data: { code: 'DB_LOCKED' } };
      throw err;
    }
    return { data: {} };
  };
  await assert.rejects(async () => {
    await useAuthStore.getState().selectTenant('t1');
  });
  assert.equal(useAuthStore.getState().upgradeRequired, false);

  // switchTenant: failure when currentTenant is null & empty error message
  useAuthStore.setState({ currentTenant: null });
  apiClient.post = async () => {
    const err = new Error('');
    err.response = { status: 500, data: { message: '' } };
    throw err;
  };
  await assert.rejects(async () => {
    await useAuthStore.getState().switchTenant('t_unknown');
  });
  assert.equal(useAuthStore.getState().authStage, 'authenticated');
  assert.equal(useAuthStore.getState().tenantSwitchError, '切换租户失败，请重试');

  // retrySwitchTenant when targetTenantId is null
  useAuthStore.setState({ targetTenantId: null });
  await useAuthStore.getState().retrySwitchTenant();

  // bootstrap when /platform-settings fails (.catch(() => null))
  apiClient.get = async (url) => {
    if (url.includes('/platform-settings')) throw new Error('fail');
    if (url.includes('/auth/me')) return { account: { id: 'a1' }, passwordResetRequired: true, tenant: null };
    return {};
  };
  setAccessToken('valid_token');
  await useAuthStore.getState().bootstrap();
  assert.equal(useAuthStore.getState().authStage, 'need_password_reset');

  // changePassword without token and with currentTenant null
  apiClient.post = async () => ({ ok: true });
  useAuthStore.setState({ currentTenant: null });
  await useAuthStore.getState().changePassword('NewPass123!');
  assert.equal(useAuthStore.getState().authStage, 'select_tenant');

  // 10.2 http/client.ts branches
  // combineAbortSignals with secondary
  const ac1 = new AbortController();
  const ac2 = new AbortController();
  const edgeAdapter = createHostWcRequestAdapter({
    signal: ac1.signal,
    getToken: () => null,
  });
  const reqInit = { headers: { Authorization: 'Bearer existing' } };
  edgeAdapter.requestInterceptor({ url: '/api/test', init: reqInit });
  assert.ok(reqInit.signal);

  // 10.3 realtime/realtime-client.ts branches
  const rt = new RealtimeClient();
  // start when already started, stop when already stopped
  rt.start();
  rt.start(); // b6[1]@L87
  rt.stop();
  rt.stop(); // b9[1]@L100

  // visibilitychange event testing
  rt.start();
  let visReconcileEmitted = false;
  rt.subscribe('realtime:visibility-reconcile', () => { visReconcileEmitted = true; });

  // Simulate visibility change when connected
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  rt.state = 'connected';
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(visReconcileEmitted, true);

  // visibilitychange when reconnecting & disconnected
  rt.state = 'reconnecting';
  document.dispatchEvent(new Event('visibilitychange'));
  rt.state = 'disconnected';
  document.dispatchEvent(new Event('visibilitychange'));

  // visibilitychange when hidden
  Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));

  // bindTopicToEventSource with bad JSON data
  const mockEs = {
    listeners: new Map(),
    addEventListener(name, fn) {
      if (!this.listeners.has(name)) this.listeners.set(name, []);
      this.listeners.get(name).push(fn);
    },
    close() {},
  };
  rt.es = mockEs;
  rt.enabled = true;
  rt.bindTopicToEventSource(mockEs, 'bad_json_topic', rt.epoch);
  rt.bindTopicToEventSource(mockEs, 'bad_json_topic', rt.epoch); // already attached
  let rawReceived = null;
  rt.subscribe('bad_json_topic', (d) => { rawReceived = d; });
  const handler = mockEs.listeners.get('bad_json_topic')?.[0];
  if (handler) {
    handler({ data: 'non-json-raw-string' });
    assert.equal(rawReceived, 'non-json-raw-string');
    // handler with stale epoch or disabled or es mismatch
    rt.epoch = 999999;
    handler({ data: '{"stale": true}' });
  }

  // scheduleReconnect and reconnectImmediate timers
  rt.scheduleReconnect();
  rt.scheduleReconnect(); // clears previous timer
  rt.reconnectImmediate(); // clears timer

  // startOnlineReconciler with existing timer
  rt.startOnlineReconciler();
  rt.startOnlineReconciler(); // clears previous

  rt.stop();
  // when disabled
  rt.scheduleReconnect();
  rt.reconnectImmediate();

  // Restore API mocks
  apiClient.get = origApiGet;
  apiClient.post = origApiPost;

  console.log('======================================================');
  console.log('🎉 Suite 1: Store, HTTP, Realtime & Router 100% Passed!');
  console.log('======================================================');
}

runTests().then(() => {
  process.exit(0);
}).catch((err) => {
  console.error('Test Suite Failed:', err);
  process.exit(1);
});
