/**
 * Unit Test Suite: Exhaustive 100% Coverage Suite for admin-plugin-audit
 * Covers AuditLogPage, AuditSummaryCard, audit.client, audit.controller,
 * audit.interceptor, audit.job, audit.module, audit.service, audit-chain,
 * audit-sanitizer, audit-exception.filter, audit-sink.adapter, and index.ts.
 */

import '../../../packages/ui/test/setup-env.mjs';

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { of, throwError } from 'rxjs';
import pg from 'pg';
import {
  AuditLogPage,
  AuditSummaryCard,
  auditDashboardExtension,
  auditFrontendPlugin,
} from '../dist/client/index.js';
import {
  AuditController,
  AuditLogInterceptor,
  extractTargetId,
  methodToAction,
  AuditRetentionJobHandler,
  AuditModule,
  AuditService,
  AuditSinkAdapter,
  AuditExceptionFilter,
  AUDIT_DATABASE_POOL,
  AUDIT_SCHEDULER_DATABASE_POOL,
  createAuditDatabasePool,
  createAuditSchedulerDatabasePool,
  sanitizeForAudit,
  computeChainHash,
  verifyEpochChain,
  GENESIS_HASH,
  getAuditPostInstallSql,
} from '../dist/server/index.js';
import {
  auditBackendPlugin,
  backendPlugin,
  frontendPlugin,
} from '../dist/index.js';
import { HttpException, HttpStatus } from '@nestjs/common';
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
      for (const p of Array.from(document.body.querySelectorAll('[role="dialog"], [data-radix-portal]'))) {
        p.remove();
      }
    },
  };
}

function setInputValue(element, value) {
  if (!element) return;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
  if (setter) {
    setter.call(element, value);
  } else {
    element.value = value;
  }
  element.dispatchEvent(new Event('input', { bubbles: true }));
  element.dispatchEvent(new Event('change', { bubbles: true }));
}

async function runTests() {
  console.log('=== [AUDIT PLUGIN DEEP UNIT SUITE] Starting Exhaustive Verification ===');

  // ─────────────────────────────────────────────────────────────
  // 1. Audit Plugin Entry (index.ts) & AuditSummaryCard
  // ─────────────────────────────────────────────────────────────
  console.log('--- 1. Testing Audit Plugin Entry & Client Declarations ---');
  assert.equal(auditFrontendPlugin.name, 'audit');
  assert.equal(auditFrontendPlugin.kind, 'fullstack');
  assert.equal(backendPlugin.name, 'audit');
  assert.equal(frontendPlugin.name, 'audit');
  assert.ok(auditDashboardExtension.navItems?.length > 0);
  assert.ok(auditDashboardExtension.routes?.length > 0);
  assert.ok(auditDashboardExtension.pageBlocks?.length > 0);

  // postInstallSql coverage
  const postSql = auditBackendPlugin.postInstallSql({
    runtimeRole: 'app_user',
    schedulerRole: 'sched_user',
    ownerRole: 'owner_user',
  });
  assert.ok(postSql.includes('app_user'));
  assert.ok(postSql.includes('sched_user'));

  // AuditSummaryCard tests
  // Hidden when showAuditSummary is falsy
  let cardView = render(React.createElement(AuditSummaryCard, { context: {} }));
  assert.equal(cardView.container.children.length, 0);
  cardView.unmount();

  cardView = render(React.createElement(AuditSummaryCard, { context: null }));
  assert.equal(cardView.container.children.length, 0);
  cardView.unmount();

  // Render with initial values (no fetch needed), covering diverse result badges and missing optional fields
  cardView = render(
    React.createElement(AuditSummaryCard, {
      context: { showAuditSummary: true },
      todayCount: 15,
      todayFailureCount: 2,
      recentLogs: [
        { id: 'l1', action: 'user:create', actorAccountId: 'acc_1', createdAt: new Date().toISOString(), result: 'success' },
        { id: 'l2', action: 'role:delete', actorAccountId: 'acc_2', createdAt: new Date().toISOString(), result: 'failure' },
        { id: 'l3', action: 'sudo:grant', result: 'denied' },
      ],
    }),
  );
  assert.ok(cardView.container.textContent.includes('合规审计安全视窗'));
  assert.ok(cardView.container.textContent.includes('15'));
  assert.ok(cardView.container.textContent.includes('role:delete'));
  cardView.unmount();

  // Render with token in localStorage
  localStorage.setItem('token', 'alt_jwt_token');
  localStorage.removeItem('admin2_accessToken');

  // Render with fetch (/api/audit/summary)
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).includes('/api/audit/summary')) {
      return {
        ok: true,
        json: async () => ({
          code: 0,
          data: {
            todayCount: 42,
            failureCount: 1,
            recentLogs: [
              { id: 'l_fetched', action: 'member:update', actorAccountId: 'acc_f', createdAt: new Date().toISOString(), result: 'success' },
            ],
          },
        }),
      };
    }
    return { ok: false, status: 500, json: async () => ({ message: 'Error' }) };
  };

  cardView = render(React.createElement(AuditSummaryCard, { context: { showAuditSummary: true } }));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 40));
  });
  assert.ok(cardView.container.textContent.includes('42'));
  cardView.unmount();

  // Fetch error branch
  globalThis.fetch = async () => {
    throw new Error('Network error');
  };
  cardView = render(React.createElement(AuditSummaryCard, { context: { showAuditSummary: true } }));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
  cardView.unmount();

  // Test AuditSummaryCard with token empty (localStorage cleared) and zero values
  localStorage.clear();
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({
      todayCount: 0,
      failureCount: 0,
      recentLogs: null,
    }),
  });
  const emptyTokenCard = render(React.createElement(AuditSummaryCard, { context: { showAuditSummary: true } }));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 30));
  });
  emptyTokenCard.unmount();

  // Test AuditSummaryCard when res.ok === false
  globalThis.fetch = async () => ({ ok: false, status: 500 });
  const failCard = render(React.createElement(AuditSummaryCard, { context: { showAuditSummary: true } }));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
  failCard.unmount();

  // Test AuditSummaryCard unmounted while fetch in progress (isMounted=false branches)
  let delayedResolve;
  globalThis.fetch = () => new Promise((resolve) => { delayedResolve = resolve; });
  const unmountedCard = render(React.createElement(AuditSummaryCard, { context: { showAuditSummary: true } }));
  unmountedCard.unmount();
  delayedResolve({ ok: true, json: async () => ({ todayCount: 1, failureCount: 0, recentLogs: [] }) });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 30));
  });

  // Test AuditSummaryCard when localStorage is undefined
  const savedLocalStorage = globalThis.localStorage;
  delete globalThis.localStorage;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ todayCount: 0 }) });
  const noStorageCard = render(React.createElement(AuditSummaryCard, { context: { showAuditSummary: true } }));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
  noStorageCard.unmount();
  globalThis.localStorage = savedLocalStorage;

  console.log('  ✓ AuditSummaryCard 100% verified');

  // ─────────────────────────────────────────────────────────────
  // 2. AuditLogPage (AuditLogPage.tsx)
  // ─────────────────────────────────────────────────────────────
  console.log('--- 2. Testing AuditLogPage ---');
  const sampleLogs = [
    {
      id: 'log_001',
      epoch_id: 'ep_1',
      chain_seq: 1,
      tenant_id: 't_demo',
      actor_account_id: 'acc_01',
      actor_account_name: 'SuperAdmin',
      actor_member_id: 'mem_01',
      actor_member_name: '张三',
      action: 'user:create',
      audit_type: 'business',
      target_table: 'admin_accounts',
      target_id: 'tar_01',
      actor_ip: '127.0.0.1',
      actor_user_agent: 'Mozilla/5.0 Chrome',
      session_id: 'sess_01',
      request_id: 'req_01',
      event_id: 'evt_01',
      detail: { method: 'POST', path: '/api/users', username: 'testuser', role: 'admin' },
      result: 'success',
      error_message: null,
      chain_hash: 'hash_abc1234567890abcdef1234567890abcdef',
      prev_hash: 'hash_genesis00000000000000000000000000',
      is_break_glass: true,
      created_at: new Date().toISOString(),
    },
    {
      id: 'log_002',
      epoch_id: 'ep_1',
      chain_seq: 2,
      tenant_id: 't_demo',
      action: 'role:delete',
      audit_type: 'security',
      result: 'failure',
      error_message: 'Permission Denied',
      chain_hash: 'hash_def4561234567890abcdef1234567890abcdef',
      prev_hash: 'hash_abc1234567890abcdef1234567890abcdef',
      is_break_glass: false,
      created_at: new Date().toISOString(),
    },
    {
      id: 'log_003',
      epoch_id: 'ep_1',
      chain_seq: 3,
      tenant_id: 't_demo',
      action: 'sudo:grant',
      audit_type: 'business',
      result: 'denied',
      chain_hash: 'hash_ghi7891234567890abcdef1234567890abcdef',
      prev_hash: 'hash_def4561234567890abcdef1234567890abcdef',
      is_break_glass: false,
      created_at: new Date().toISOString(),
    },
    {
      id: 'log_004',
      epoch_id: 'ep_1',
      tenant_id: 't_demo',
      action: 'role:assign',
      audit_type: 'business',
      result: 'success',
      chain_hash: 'hash_0041234567890abcdef1234567890abcdef',
      prev_hash: 'hash_0031234567890abcdef1234567890abcdef',
      is_break_glass: false,
      created_at: new Date().toISOString(),
    },
    {
      id: 'log_005',
      epoch_id: 'ep_1',
      chain_seq: 5,
      tenant_id: 't_demo',
      actor_account_id: 'acc_no_name',
      action: 'role:check',
      audit_type: 'business',
      result: 'success',
      chain_hash: 'hash_0051234567890abcdef1234567890abcdef',
      prev_hash: 'hash_0041234567890abcdef1234567890abcdef',
      is_break_glass: false,
      created_at: new Date().toISOString(),
    },
  ];

  localStorage.setItem('admin2_accessToken', 'test_jwt_token');

  let exportedCsvBody = null;
  globalThis.fetch = async (url, opts = {}) => {
    const sUrl = String(url);
    if (sUrl.includes('/api/audit/logs/export')) {
      exportedCsvBody = opts.body;
      return {
        ok: true,
        blob: async () => new Blob(['id,action\n1,test'], { type: 'text/csv' }),
      };
    }
    if (sUrl.includes('/api/audit/chain/verify')) {
      return {
        ok: true,
        json: async () => ({
          code: 0,
          data: {
            intact: true,
            checkedEpochs: 2,
            totalVerified: 150,
          },
        }),
      };
    }
    if (sUrl.includes('/api/audit/logs')) {
      return {
        ok: true,
        json: async () => ({
          code: 0,
          data: {
            items: sampleLogs,
            total: 3,
          },
        }),
      };
    }
    return { ok: false, status: 400, json: async () => ({ message: 'Bad request' }) };
  };

  // Mock objectURL
  window.URL.createObjectURL = () => 'blob:mock-url';
  window.URL.revokeObjectURL = () => {};

  const pageView = render(React.createElement(AuditLogPage));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });

  // Verify list rendered
  assert.ok(pageView.container.textContent.includes('user:create'));
  assert.ok(pageView.container.textContent.includes('role:delete'));
  assert.ok(pageView.container.textContent.includes('sudo:grant'));

  // Test Pagination & Readable Action Labels (multi-page total=45)
  const fetchedUrls = [];
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    fetchedUrls.push(String(url));
    if (String(url).includes('/api/audit/logs?')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: {
            items: [
              {
                ...sampleLogs[0],
                id: 'log_sudo_dmn',
                action: 'SUDO_CROSS_TENANT_WRITE',
                audit_type: 'break_glass',
                is_break_glass: true,
                detail: { method: 'POST', path: '/api/dmn/deployments', reason: 'test' },
              },
            ],
            total: 45,
          },
        }),
      };
    }
    return prevFetch(url, opts);
  };
  const pgView = render(React.createElement(AuditLogPage));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 40));
  });
  assert.ok(
    pgView.container.textContent.includes('/ 3') || pgView.container.textContent.includes('of 3'),
    'total=45, pageSize=20 should show 3 pages',
  );
  assert.ok(
    pgView.container.textContent.includes('Sudo 跨租户变更操作') ||
      pgView.container.textContent.includes('Sudo Cross-Tenant Write'),
    'Readable label should render for SUDO_CROSS_TENANT_WRITE',
  );
  assert.ok(pgView.container.textContent.includes('/api/dmn/deployments'), 'Target request path should render in Action column');

  const nextPageBtn = Array.from(pgView.container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('下一页') || b.textContent?.includes('Next'),
  );
  assert.ok(nextPageBtn && !nextPageBtn.disabled, 'Next page button must be enabled when totalPages > 1');
  await act(async () => {
    nextPageBtn.click();
    await new Promise((r) => setTimeout(r, 30));
  });
  assert.ok(fetchedUrls.some((u) => u.includes('page=2')), 'Clicking Next must fetch page=2');

  const lastPageBtn = pgView.container.querySelector('button[aria-label="Last"], button[aria-label="末页"]');
  assert.ok(lastPageBtn && !lastPageBtn.disabled, 'Last page button must be enabled on page 2/3');
  await act(async () => {
    lastPageBtn.click();
    await new Promise((r) => setTimeout(r, 30));
  });
  assert.ok(fetchedUrls.some((u) => u.includes('page=3')), 'Clicking Last must fetch page=3');

  const firstPageBtn = pgView.container.querySelector('button[aria-label="First"], button[aria-label="首页"]');
  assert.ok(firstPageBtn && !firstPageBtn.disabled, 'First page button must be enabled on page 3/3');
  await act(async () => {
    firstPageBtn.click();
    await new Promise((r) => setTimeout(r, 30));
  });
  assert.ok(fetchedUrls.filter((u) => u.includes('page=1')).length >= 2, 'Clicking First must fetch page=1');

  fetchedUrls.length = 0;
  const jumpInput = pgView.container.querySelector('input[aria-label="jumpPage"]');
  const jumpBtn = Array.from(pgView.container.querySelectorAll('button')).find(
    (b) => b.textContent?.trim() === 'Go' || b.textContent?.trim() === '跳转',
  );
  assert.ok(jumpInput && jumpBtn, 'Expected jump-to-page input and confirm button');
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
    if (setter) setter.call(jumpInput, '2');
    else jumpInput.value = '2';
    jumpInput.dispatchEvent(new Event('input', { bubbles: true }));
    jumpInput.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await act(async () => {
    jumpBtn.click();
    await new Promise((r) => setTimeout(r, 30));
  });
  assert.ok(fetchedUrls.some((u) => u.includes('page=2')), 'Jumping to page 2 must fetch page=2');

  const pageSizeSel = pgView.container.querySelector('select[aria-label="pageSize"]');
  assert.ok(pageSizeSel, 'Expected pageSize selector');
  await act(async () => {
    pageSizeSel.value = '50';
    pageSizeSel.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 30));
  });
  assert.ok(fetchedUrls.some((u) => u.includes('pageSize=50') && u.includes('page=1')), 'Changing pageSize must reset to page=1 with new pageSize');
  pgView.unmount();
  globalThis.fetch = prevFetch;

  // Test Search Inputs & Selects
  const textInput = pageView.container.querySelector('input[type="text"]');
  if (textInput) {
    act(() => { setInputValue(textInput, 'SuperAdmin'); });
  }

  const selects = pageView.container.querySelectorAll('select');
  if (selects.length >= 2) {
    act(() => {
      selects[0].value = 'business';
      selects[0].dispatchEvent(new Event('change', { bubbles: true }));
      selects[1].value = 'success';
      selects[1].dispatchEvent(new Event('change', { bubbles: true }));
    });
  }

  const dateInputs = pageView.container.querySelectorAll('input[type="date"]');
  if (dateInputs.length >= 2) {
    act(() => {
      setInputValue(dateInputs[0], '2026-01-01');
      setInputValue(dateInputs[1], '2026-01-31');
    });
  }

  const searchForm = pageView.container.querySelector('form');
  if (searchForm) {
    await act(async () => {
      searchForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 20));
    });
  }

  // Test Reset button
  const resetBtn = Array.from(pageView.container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('重置'),
  );
  if (resetBtn) {
    act(() => { resetBtn.click(); });
  }

  // Test Chain Verify button
  const verifyBtn = Array.from(pageView.container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('自检') || b.textContent?.includes('校验防篡改链'),
  );
  if (verifyBtn) {
    await act(async () => {
      verifyBtn.click();
      await new Promise((r) => setTimeout(r, 30));
    });
  }

  // Test Export CSV button
  const exportBtn = Array.from(pageView.container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('导出'),
  );
  if (exportBtn) {
    await act(async () => {
      exportBtn.click();
      await new Promise((r) => setTimeout(r, 30));
    });
    assert.ok(exportedCsvBody);
  }

  const triggerRadixTab = async (btn) => {
    if (!btn) return;
    btn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    btn.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    btn.click();
    btn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await new Promise((r) => setTimeout(r, 30));
  };

  // Click row 1 '详情' to open detail modal
  const detailBtns = Array.from(pageView.container.querySelectorAll('button')).filter((b) =>
    b.textContent?.includes('详情'),
  );
  if (detailBtns.length > 0) {
    await act(async () => {
      detailBtns[0].click();
      await new Promise((r) => setTimeout(r, 30));
    });

    // Test tab: Overview (active by default)
    const ovTrigger = Array.from(document.body.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('基础概览'),
    );
    if (ovTrigger) {
      await act(async () => { await triggerRadixTab(ovTrigger); });
    }

    // Test tab: Payload
    const payloadTrigger = Array.from(document.body.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('请求报文快照'),
    );
    if (payloadTrigger) {
      await act(async () => {
        await triggerRadixTab(payloadTrigger);
      });
      // Click '复制 JSON'
      const copyJsonBtn = Array.from(document.body.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('复制 JSON') || b.textContent?.includes('已复制'),
      );
      if (copyJsonBtn) {
        await act(async () => {
          copyJsonBtn.click();
          await new Promise((r) => setTimeout(r, 20));
        });
        // Click again while copiedKey is active
        await act(async () => {
          copyJsonBtn.click();
          await new Promise((r) => setTimeout(r, 20));
        });
      }
    }

    // Test tab: Security
    const secTrigger = Array.from(document.body.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('防篡改存证凭据'),
    );
    if (secTrigger) {
      await act(async () => {
        await triggerRadixTab(secTrigger);
      });
      // Click '复制' buttons
      const secCopyBtns = Array.from(document.body.querySelectorAll('button')).filter((b) =>
        b.textContent?.trim() === '复制' || b.textContent?.trim() === '已复制',
      );
      for (const btn of secCopyBtns) {
        await act(async () => {
          btn.click();
          await new Promise((r) => setTimeout(r, 20));
        });
      }

      // Click again while copiedKey is active
      for (const btn of secCopyBtns) {
        await act(async () => {
          btn.click();
          await new Promise((r) => setTimeout(r, 20));
        });
      }

      // Advance timer for setTimeout
      await act(async () => {
        await new Promise((r) => setTimeout(r, 1600));
      });

      // Test copy when clipboard is undefined
      const savedClipboard = globalThis.navigator.clipboard;
      delete globalThis.navigator.clipboard;
      for (const btn of secCopyBtns) {
        await act(async () => {
          btn.click();
          await new Promise((r) => setTimeout(r, 10));
        });
      }
      Object.defineProperty(globalThis.navigator, 'clipboard', { value: savedClipboard, configurable: true });
    }

    // Test Close X button (triggers Dialog onOpenChange(false))
    const closeXBtn = Array.from(document.body.querySelectorAll('button')).find((b) =>
      b.textContent === 'Close',
    );
    if (closeXBtn) {
      await act(async () => {
        closeXBtn.click();
        await new Promise((r) => setTimeout(r, 20));
      });
    }
  }

  // Click row 2 '详情' (has error_message and result=failure)
  if (detailBtns.length > 1) {
    await act(async () => {
      detailBtns[1].click();
      await new Promise((r) => setTimeout(r, 20));
    });
    const closeBtn = Array.from(document.body.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('关闭'),
    );
    if (closeBtn) {
      act(() => { closeBtn.click(); });
    }
  }

  // Click row 3 '详情' (result=denied)
  if (detailBtns.length > 2) {
    await act(async () => {
      detailBtns[2].click();
      await new Promise((r) => setTimeout(r, 20));
    });
    const closeBtn = Array.from(document.body.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('关闭'),
    );
    if (closeBtn) {
      act(() => { closeBtn.click(); });
    }
  }

  // Click row 4 '详情' (item with chain_seq=undefined, actor_account_id=undefined)
  if (detailBtns.length > 3) {
    await act(async () => {
      detailBtns[3].click();
      await new Promise((r) => setTimeout(r, 20));
    });
    const closeBtn = Array.from(document.body.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('关闭'),
    );
    if (closeBtn) {
      act(() => { closeBtn.click(); });
    }
  }

  pageView.unmount();

  // Test error responses in AuditLogPage
  // 1. json() parse failure on fetchLogs
  globalThis.fetch = async () => ({
    ok: false,
    status: 500,
    json: async () => { throw new Error('Parse error'); },
  });
  const errJsonView = render(React.createElement(AuditLogPage));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 30));
  });
  errJsonView.unmount();

  // 2. json() parse failure on export and verify
  globalThis.fetch = async (url) => {
    const sUrl = String(url);
    if (sUrl.includes('/export')) {
      return { ok: false, json: async () => { throw new Error('Export json fail'); } };
    }
    if (sUrl.includes('/verify')) {
      return {
        ok: true,
        json: async () => ({
          code: 0,
          data: {
            valid: true,
            checkedRecords: 10,
          },
        }),
      };
    }
    return { ok: true, json: async () => ({ data: { items: [], total: 0 } }) };
  };
  const errExportJsonView = render(React.createElement(AuditLogPage));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 30));
  });
  const errExpBtn = Array.from(errExportJsonView.container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('导出'),
  );
  if (errExpBtn) {
    await act(async () => {
      errExpBtn.click();
      await new Promise((r) => setTimeout(r, 20));
    });
  }
  const testVrfBtn = Array.from(errExportJsonView.container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('校验防篡改链'),
  );
  if (testVrfBtn) {
    await act(async () => {
      testVrfBtn.click();
      await new Promise((r) => setTimeout(r, 20));
    });
  }
  errExportJsonView.unmount();

  // Test error responses in AuditLogPage
  globalThis.fetch = async (url) => {
    const sUrl = String(url);
    if (sUrl.includes('/export')) {
      return { ok: false, json: async () => ({ message: 'Export failed' }) };
    }
    if (sUrl.includes('/verify')) {
      return { ok: false, json: async () => ({ message: 'Verify failed' }) };
    }
    return { ok: false, status: 500, json: async () => ({ message: 'Server down' }) };
  };

  const errPageView = render(React.createElement(AuditLogPage));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 30));
  });

  const errExportBtn = Array.from(errPageView.container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('导出'),
  );
  if (errExportBtn) {
    await act(async () => {
      errExportBtn.click();
      await new Promise((r) => setTimeout(r, 20));
    });
  }

  const errVerifyBtn = Array.from(errPageView.container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('校验防篡改链'),
  );
  if (errVerifyBtn) {
    await act(async () => {
      errVerifyBtn.click();
      await new Promise((r) => setTimeout(r, 20));
    });
  }

  // Network exception on export and verify
  globalThis.fetch = async () => {
    throw new Error('Network exploded');
  };
  if (errExportBtn) {
    await act(async () => {
      errExportBtn.click();
      await new Promise((r) => setTimeout(r, 20));
    });
  }
  if (errVerifyBtn) {
    await act(async () => {
      errVerifyBtn.click();
      await new Promise((r) => setTimeout(r, 20));
    });
  }

  errPageView.unmount();

  // Network exception on fetchLogs with Error
  globalThis.fetch = async () => {
    throw new Error('Network crash on fetchLogs');
  };
  const fetchErrView1 = render(React.createElement(AuditLogPage));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 30));
  });
  fetchErrView1.unmount();

  // Network exception on fetchLogs with empty/non-Error
  globalThis.fetch = async () => {
    throw {};
  };
  const fetchErrView2 = render(React.createElement(AuditLogPage));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 30));
  });
  fetchErrView2.unmount();

  // Fallback body without data and without items
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({
      items: null,
      total: 0,
    }),
  });
  const fallbackPayloadView = render(React.createElement(AuditLogPage));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 30));
  });
  fallbackPayloadView.unmount();

  // Verify chain with intact: false and no message
  globalThis.fetch = async (url) => {
    const sUrl = String(url);
    if (sUrl.includes('/verify')) {
      return {
        ok: true,
        json: async () => ({
          code: 0,
          data: {
            intact: false,
          },
        }),
      };
    }
    return { ok: true, json: async () => ({ data: { items: [], total: 0 } }) };
  };
  const verifyIntactFalseView = render(React.createElement(AuditLogPage));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 30));
  });
  const vrfFalseBtn = Array.from(verifyIntactFalseView.container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('校验防篡改链'),
  );
  if (vrfFalseBtn) {
    await act(async () => {
      vrfFalseBtn.click();
      await new Promise((r) => setTimeout(r, 20));
    });
  }
  verifyIntactFalseView.unmount();

  // Non-Error exception throw on verify and export
  globalThis.fetch = async (url) => {
    const sUrl = String(url);
    if (sUrl.includes('/logs') && !sUrl.includes('/export')) {
      return { ok: true, json: async () => ({ data: { items: [], total: 0 } }) };
    }
    throw {};
  };
  const nonErrorThrowView = render(React.createElement(AuditLogPage));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 30));
  });
  const nonErrExpBtn = Array.from(nonErrorThrowView.container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('导出'),
  );
  if (nonErrExpBtn) {
    await act(async () => {
      nonErrExpBtn.click();
      await new Promise((r) => setTimeout(r, 20));
    });
  }
  const nonErrVrfBtn = Array.from(nonErrorThrowView.container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('校验防篡改链'),
  );
  if (nonErrVrfBtn) {
    await act(async () => {
      nonErrVrfBtn.click();
      await new Promise((r) => setTimeout(r, 20));
    });
  }
  nonErrorThrowView.unmount();

  // Test getAuthHeaders branches:
  // 1. token from localStorage.getItem('token')
  localStorage.removeItem('admin2_accessToken');
  localStorage.setItem('token', 'fallback_token');
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ data: { items: [], total: 0 } }) });
  const tokenFallbackView = render(React.createElement(AuditLogPage));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 30));
  });
  tokenFallbackView.unmount();

  // 2. no token at all
  localStorage.removeItem('token');
  const noTokenView = render(React.createElement(AuditLogPage));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 30));
  });
  noTokenView.unmount();

  // 3. typeof localStorage === 'undefined'
  const savedStorage = globalThis.localStorage;
  delete globalThis.localStorage;
  const noLocalStorageView = render(React.createElement(AuditLogPage));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 30));
  });
  noLocalStorageView.unmount();
  globalThis.localStorage = savedStorage;

  // Restore fetch
  globalThis.fetch = originalFetch;
  console.log('  ✓ AuditLogPage 100% verified');

  // ─────────────────────────────────────────────────────────────
  // 3. AuditRetentionJobHandler (audit.job.ts)
  // ─────────────────────────────────────────────────────────────
  console.log('--- 3. Testing AuditRetentionJobHandler ---');
  assert.throws(
    () => new AuditRetentionJobHandler({}, null),
    /必须注入专用作业连接池 AUDIT_SCHEDULER_DATABASE_POOL/,
  );

  let cleanupCalled = false;
  const mockAuditServiceForJob = {
    cleanupTenantEpochs: async () => {
      cleanupCalled = true;
      return { totalPurgedEpochs: 5, totalArchivedEpochs: 5, tenantSummaries: [] };
    },
  };
  const mockSchedulerPool = { query: async () => ({ rows: [] }) };

  const job = new AuditRetentionJobHandler(mockAuditServiceForJob, mockSchedulerPool);
  assert.equal(job.type, 'platform-audit-retention');

  const res = await job.execute({});
  assert.equal(cleanupCalled, true);
  assert.equal(res.outcome, 'COMPLETED');
  assert.equal(job.executedCount, 1);

  await job.afterExecute();

  // Test job execution error
  const failingJob = new AuditRetentionJobHandler(
    {
      cleanupTenantEpochs: async () => {
        throw new Error('Scheduler purge exploded');
      },
    },
    mockSchedulerPool,
  );
  await assert.rejects(
    async () => failingJob.execute(),
    /Scheduler purge exploded/,
  );

  console.log('  ✓ AuditRetentionJobHandler 100% verified');

  // ─────────────────────────────────────────────────────────────
  // 4. AuditController (audit.controller.ts)
  // ─────────────────────────────────────────────────────────────
  console.log('--- 4. Testing AuditController ---');
  const mockAuditServiceForController = {
    list: async (opts) => ({ items: [], total: 0, opts }),
    getSummary: async (tenantId) => ({ tenantId, todayCount: 10 }),
    getById: async (tenantId, id) => ({ tenantId, id }),
    exportCsv: async (opts) => `id,action\n1,mock`,
    verifyChain: async (tenantId) => ({ tenantId, intact: true }),
    getRetentionRule: async (tenantId) => ({ tenantId, retentionDays: 90 }),
    updateRetentionRule: async (tenantId, days, act) => ({ tenantId, days, act }),
  };

  const controller = new AuditController(mockAuditServiceForController);

  let listRes = await controller.listLogs({ tenantId: 't1' }, '2', '50', 'business', 'success', 'admin', 'create', 'tbl', '2026-01-01', '2026-01-02');
  assert.equal(listRes.opts.tenantId, 't1');
  assert.equal(listRes.opts.page, 2);
  assert.equal(listRes.opts.pageSize, 50);

  listRes = await controller.listLogs(null);
  assert.equal(listRes.opts.tenantId, '');
  assert.equal(listRes.opts.page, 1);
  assert.equal(listRes.opts.pageSize, 20);

  assert.equal((await controller.getSummary({ tenantId: 't1' })).tenantId, 't1');
  assert.equal((await controller.getSummary(null)).tenantId, '');

  assert.equal((await controller.getLogDetail({ tenantId: 't1' }, 'log_1')).id, 'log_1');
  assert.equal((await controller.getLogDetail(null, 'log_1')).tenantId, '');

  const mockRes = {
    headers: {},
    setHeader(k, v) { this.headers[k] = v; },
    status(code) { this.statusCode = code; return this; },
    send(data) { this.sentData = data; return this; },
  };
  await controller.exportLogs({ tenantId: 't1' }, mockRes, { from: '2026-01-01' }, { to: '2026-01-31' });
  assert.equal(mockRes.statusCode, 200);
  assert.ok(mockRes.sentData.includes('id,action'));

  await controller.exportLogs(null, mockRes, null, null);
  assert.equal(mockRes.statusCode, 200);

  assert.equal((await controller.verifyChain({ tenantId: 't1' })).intact, true);
  assert.equal((await controller.verifyChain(null)).intact, true);

  assert.equal((await controller.getRetentionRules({ tenantId: 't1' })).tenantId, 't1');
  assert.equal((await controller.getRetentionRules(null)).tenantId, '');

  assert.equal((await controller.updateRetentionRules({ tenantId: 't1' }, 180, 'archive')).act, 'archive');
  assert.equal((await controller.updateRetentionRules(null, 90)).act, 'delete');

  console.log('  ✓ AuditController 100% verified');

  // ─────────────────────────────────────────────────────────────
  // 5. AuditLogInterceptor (audit.interceptor.ts)
  // ─────────────────────────────────────────────────────────────
  console.log('--- 5. Testing AuditLogInterceptor ---');
  let recordedInput = null;
  const mockAuditServiceForInterceptor = {
    record: async (input) => {
      recordedInput = input;
    },
  };
  const interceptor = new AuditLogInterceptor(mockAuditServiceForInterceptor);

  // Non-HTTP / missing req
  let nextCalled = false;
  let sub = interceptor.intercept({ switchToHttp: () => ({ getRequest: () => null }) }, {
    handle: () => { nextCalled = true; return of('ok'); },
  }).subscribe();
  assert.equal(nextCalled, true);
  sub.unsubscribe();

  // Non-write method (GET)
  nextCalled = false;
  sub = interceptor.intercept({
    switchToHttp: () => ({
      getRequest: () => ({ method: 'GET', url: '/api/users' }),
    }),
  }, {
    handle: () => { nextCalled = true; return of('ok'); },
  }).subscribe();
  assert.equal(nextCalled, true);
  sub.unsubscribe();

  // Exempted paths (/health, /metrics, /check-phone)
  for (const path of ['/health', '/metrics', '/check-phone', '/check-username']) {
    nextCalled = false;
    sub = interceptor.intercept({
      switchToHttp: () => ({
        getRequest: () => ({ method: 'POST', path }),
      }),
    }, {
      handle: () => { nextCalled = true; return of('ok'); },
    }).subscribe();
    assert.equal(nextCalled, true);
    sub.unsubscribe();
  }

  // Direct helper method tests
  assert.equal(methodToAction('POST', '/api/users'), 'user:create');
  assert.equal(methodToAction('PUT', '/api/members'), 'member:update');
  assert.equal(methodToAction('PATCH', '/api/roles'), 'role:update');
  assert.equal(methodToAction('DELETE', '/api/tasks'), 'task:delete');
  assert.equal(methodToAction('OPTIONS', '/status'), 'status:options');
  assert.equal(methodToAction('POST', '/api/business'), 'business:create');
  assert.equal(methodToAction('GET', ''), 'resource:get');
  assert.equal(methodToAction('POST', '/api/auth/switch-tenant'), 'auth:switch-tenant');
  assert.equal(methodToAction('POST', '/api/auth/sudo/activate'), 'auth:sudo-activate');
  assert.equal(methodToAction('POST', '/api/auth/sudo/deactivate'), 'auth:sudo-deactivate');
  assert.equal(methodToAction('POST', '/api/dmn/deployments'), 'dmn:deploy');

  recordedInput = null;
  interceptor.intercept(
    { switchToHttp: () => ({ getRequest: () => ({ method: 'POST', path: '/api/realtime/sse-token' }) }) },
    { handle: () => of({ ok: true }) },
  ).subscribe();
  assert.equal(recordedInput, null, '/api/realtime/sse-token must be exempted from audit logs');

  assert.equal(extractTargetId(null, { id: 'p1' }, null), 'p1');
  assert.equal(extractTargetId({ id: 'b2' }, null, null), 'b2');
  assert.equal(extractTargetId(null, null, { id: 'r3' }), 'r3');
  assert.equal(extractTargetId(null, null, { data: { id: 'd4' } }), 'd4');
  assert.equal(extractTargetId(null, null, null), null);

  // Target ID extract & action derivations via Interceptor (POST, PUT, PATCH, DELETE)
  const testCases = [
    { method: 'POST', path: '/api/users', params: { id: 'p1' }, body: {}, result: {}, expectedAction: 'user:create', expectedTarget: 'p1' },
    { method: 'PUT', path: '/api/members/123', params: {}, body: { id: 'b2' }, result: {}, expectedAction: 'member:update', expectedTarget: 'b2' },
    { method: 'PATCH', path: '/api/roles/456', params: {}, body: {}, result: { id: 'r3' }, expectedAction: 'role:update', expectedTarget: 'r3' },
    { method: 'DELETE', path: '/api/tasks/789', params: {}, body: {}, result: { data: { id: 'd4' } }, expectedAction: 'task:delete', expectedTarget: 'd4' },
  ];

  for (const tc of testCases) {
    const req = {
      method: tc.method,
      path: tc.path,
      params: tc.params,
      body: tc.body,
      user: { tenantId: 't_user', accountId: 'acc_1', membershipId: 'm_1', sessionId: 's_1' },
      ip: '10.0.0.1',
      headers: { 'user-agent': 'Jest', 'x-request-id': 'req_xyz', 'x-tenant-id': 'untrusted_t' },
    };
    interceptor.intercept(
      { switchToHttp: () => ({ getRequest: () => req }) },
      { handle: () => of(tc.result) },
    ).subscribe();

    assert.equal(recordedInput?.action, tc.expectedAction);
    assert.equal(recordedInput?.targetId, tc.expectedTarget);
    assert.equal(recordedInput?.tenantId, 't_user');
    assert.equal(recordedInput?.result, 'success');
  }

  // Interceptor with fallback path from url, existing __auditEventId, no user accountId, path without segment
  const edgeReq = {
    method: 'POST',
    url: '/short',
    __auditEventId: 'evt_existing_001',
    user: { currentTenantId: 'cur_tenant' },
    headers: {},
  };
  interceptor.intercept(
    { switchToHttp: () => ({ getRequest: () => edgeReq }) },
    { handle: () => of({ ok: true }) },
  ).subscribe();
  assert.equal(recordedInput?.eventId, 'evt_existing_001');
  assert.equal(recordedInput?.tenantId, 'cur_tenant');
  assert.equal(recordedInput?.targetTable, null);

  // Already dispatched branch
  const alreadyReq = {
    method: 'POST',
    path: '/api/items',
    __auditDispatched: true,
  };
  interceptor.intercept(
    { switchToHttp: () => ({ getRequest: () => alreadyReq }) },
    { handle: () => of({ ok: true }) },
  ).subscribe();

  // Failure flow (catchError)
  const failReq = {
    method: 'POST',
    path: '/api/error-test',
    socket: { remoteAddress: '127.0.0.1' },
    headers: {},
  };
  interceptor.intercept(
    { switchToHttp: () => ({ getRequest: () => failReq }) },
    { handle: () => throwError(() => new Error('Business fail')) },
  ).subscribe({
    error: (e) => {
      assert.equal(e.message, 'Business fail');
    },
  });
  assert.equal(recordedInput?.result, 'failure');
  assert.equal(recordedInput?.tenantId, '__PLATFORM__');

  // Interceptor with empty path and empty url
  interceptor.intercept(
    { switchToHttp: () => ({ getRequest: () => ({ method: 'POST', path: '', url: '', headers: {} }) }) },
    { handle: () => of({ ok: true }) },
  ).subscribe();

  // Failure flow when already dispatched and error has no message
  const failAlreadyReq = {
    method: 'POST',
    path: '/api/error-test2',
    __auditDispatched: true,
  };
  interceptor.intercept(
    { switchToHttp: () => ({ getRequest: () => failAlreadyReq }) },
    { handle: () => throwError(() => ({})) },
  ).subscribe({
    error: () => {},
  });

  // Failure flow with user present but no accountId, path without 2nd segment, and error without message
  const failNoAccReq = {
    method: 'POST',
    path: '/api',
    user: { tenantId: 't_user' },
    headers: {},
  };
  interceptor.intercept(
    { switchToHttp: () => ({ getRequest: () => failNoAccReq }) },
    { handle: () => throwError(() => ({})) },
  ).subscribe({
    error: () => {},
  });

  console.log('  ✓ AuditLogInterceptor 100% verified');

  // ─────────────────────────────────────────────────────────────
  // 6. AuditService Edge Branches & Fallbacks (audit.service.ts)
  // ─────────────────────────────────────────────────────────────
  console.log('--- 6. Testing AuditService Fallback Branches ---');
  const queryLogs = [];
  let rollbackThrow = true;
  const fakeClient = {
    query: async (sql, params) => {
      queryLogs.push({ sql, params });
      if (sql === 'ROLLBACK' && rollbackThrow) {
        rollbackThrow = false;
        throw new Error('Rollback DB error');
      }
      if (sql.includes('AND l.id = $2')) {
        if (params && params[1] === 'found_id') {
          return { rowCount: 1, rows: [{ id: 'found_id', action: 'test' }] };
        }
        return { rowCount: 0, rows: [] };
      }
      if (sql.includes('cnt FROM admin_audit_logs')) {
        return { rowCount: 1, rows: [{ cnt: fakeClient.cntValue ?? 12 }] };
      }
      if (sql.includes('ORDER BY created_at DESC LIMIT 5')) {
        return {
          rowCount: 1,
          rows: [{ id: 'l_sum', action: 'login', actor_account_id: 'a1', created_at: new Date(), result: 'success' }],
        };
      }
      if (sql.includes('SELECT * FROM fn_admin_audit_get_my_rule()')) {
        return { rowCount: 1, rows: [{ retention_days: 90, archive_action: 'delete' }] };
      }
      if (sql.includes('INSERT INTO admin_audit_retention_rules')) {
        return { rowCount: 1, rows: [{ tenant_id: 't_fallback', retention_days: params[2], archive_action: params[3] }] };
      }
      if (sql.includes('FROM admin_audit_logs') && sql.includes('ORDER BY created_at ASC')) {
        return {
          rowCount: 2,
          rows: [
            {
              id: 'l1',
              epoch_id: 'ep1',
              chain_seq: 1,
              created_at: new Date(),
              actor_account_id: 'acc1',
              action: 'act',
              audit_type: 'biz',
              target_table: 'tbl',
              target_id: 'id1',
              actor_ip: '127.0.0.1',
              result: 'success',
              is_break_glass: true,
              chain_hash: 'hash1',
              prev_hash: 'prev1',
              detail: { foo: 'bar' },
            },
            {
              id: 'l_nulls',
              epoch_id: 'ep1',
              chain_seq: 2,
              created_at: null,
              actor_account_id: null,
              action: 'act2',
              audit_type: 'biz2',
              target_table: null,
              target_id: null,
              actor_ip: null,
              result: 'failure',
              is_break_glass: false,
              chain_hash: 'hash2',
              prev_hash: 'prev2',
              detail: null,
            },
          ],
        };
      }
      return { rowCount: 1, rows: [{ id: 'res_1' }] };
    },
    release: () => {},
  };
  const fakePool = {
    connect: async () => fakeClient,
    query: async (sql, params) => {
      queryLogs.push({ sql, params });
      return { rows: [{ total: '1' }] };
    },
  };

  const auditService = new AuditService(fakePool, null);

  // READ COMMITTED fallback
  let executedFn = false;
  await auditService.withTenantContext('t_fallback', async (client) => {
    executedFn = true;
    return client.query('SELECT 1');
  }, { isolationLevel: 'READ COMMITTED' });
  assert.equal(executedFn, true);

  // REPEATABLE READ fallback
  await auditService.withTenantContext('t_fallback', async (client) => {
    return client.query('SELECT 2');
  }, { isolationLevel: 'REPEATABLE READ' });

  // Error rollback branch in withTenantContext (also triggers ROLLBACK error branch fn2@L93)
  await assert.rejects(
    async () => auditService.withTenantContext('t_fallback', async () => {
      throw new Error('Tx Exploded');
    }),
    /Tx Exploded/,
  );

  // rolloverEpoch with default argument
  await auditService.rolloverEpoch('t_fallback');

  // List with all query conditions
  await auditService.list({
    tenantId: 't_fallback',
    auditType: 'security',
    result: 'failure',
    action: 'delete',
    actorKeyword: 'admin',
    targetTable: 'users',
    from: '2026-01-01',
    to: '2026-01-31',
  });

  // List without optional filters (covers else branches)
  await auditService.list({ tenantId: 't_fallback' });

  // getById found and not found
  const foundLog = await auditService.getById('t_fallback', 'found_id');
  assert.equal(foundLog.id, 'found_id');

  await assert.rejects(
    async () => auditService.getById('t_fallback', 'nonexistent'),
    /审计日志记录不存在或无权访问/,
  );

  // getSummary
  const summaryRes = await auditService.getSummary('t_fallback');
  assert.equal(summaryRes.todayCount, 12);
  assert.equal(summaryRes.recentLogs.length, 1);

  // getSummary with 0 count
  fakeClient.cntValue = 0;
  const zeroSummary = await auditService.getSummary('t_fallback');
  assert.equal(zeroSummary.todayCount, 0);
  assert.equal(zeroSummary.failureCount, 0);
  fakeClient.cntValue = undefined;

  // exportCsv range required
  await assert.rejects(
    async () => auditService.exportCsv({ tenantId: 't_fallback' }),
    /必须明确指定起止时间/,
  );

  // exportCsv validations
  await assert.rejects(
    async () => auditService.exportCsv({ tenantId: 't_fallback', from: 'invalid', to: '2026-01-01' }),
    /起止时间格式不正确/,
  );
  await assert.rejects(
    async () => auditService.exportCsv({ tenantId: 't_fallback', from: '2026-02-01', to: '2026-01-01' }),
    /结束时间不得早于起始时间/,
  );
  await assert.rejects(
    async () => auditService.exportCsv({ tenantId: 't_fallback', from: '2026-01-01', to: '2026-06-01' }),
    /单次导出时间跨度不得超过 90 天/,
  );

  // exportCsv with valid filters
  const csvRes = await auditService.exportCsv({
    tenantId: 't_fallback',
    from: '2026-01-01',
    to: '2026-01-10',
    auditType: 'biz',
    result: 'success',
    action: 'act',
    actorKeyword: 'admin',
  });
  assert.ok(csvRes.includes('Log ID'));
  assert.ok(csvRes.includes('hash1'));

  // updateRetentionRule validations
  await assert.rejects(
    async () => auditService.updateRetentionRule('t_fallback', 5),
    /不得小于 7 天/,
  );
  await assert.rejects(
    async () => auditService.updateRetentionRule('t_fallback', 30, 'archive'),
    /暂未开放外部冷存储归档能力/,
  );
  const updatedRule = await auditService.updateRetentionRule('t_fallback', 30, 'delete');
  assert.equal(updatedRule.retention_days, 30);
  const fetchedRule = await auditService.getRetentionRule('t_fallback');
  assert.equal(fetchedRule.retention_days, 90);

  // cleanupTenantEpochs error without scheduler pool
  await assert.rejects(
    async () => auditService.cleanupTenantEpochs(),
    /缺少专用作业调度连接池/,
  );

  // cleanupTenantEpochs with mock scheduler pool
  const mockSchedClient = {
    query: async (sql, params) => {
      if (sql.includes('get_active_tenants')) {
        return { rows: [{ tenant_id: 't_1' }, { tenant_id: 't_2' }] };
      }
      if (sql.includes('cleanup_epoch')) {
        if (params && params[0] === 't_null_res') {
          return { rows: [{ result: null }] };
        }
        return { rows: [{ result: { purgedEpochCount: 2, archivedEpochCount: 1 } }] };
      }
      return { rows: [] };
    },
    release: () => {},
  };
  const mockSchedPool = { connect: async () => mockSchedClient };
  const serviceWithSched = new AuditService(fakePool, mockSchedPool);

  const purgeTargetRes = await serviceWithSched.cleanupTenantEpochs('t_target');
  assert.equal(purgeTargetRes.totalPurgedEpochs, 2);

  const purgeNullRes = await serviceWithSched.cleanupTenantEpochs('t_null_res');
  assert.equal(purgeNullRes.totalPurgedEpochs, 0);

  const purgeAllRes = await serviceWithSched.cleanupTenantEpochs();
  assert.equal(purgeAllRes.totalPurgedEpochs, 4);

  // cleanupTenantEpochs error in loop branch
  const failingSchedClient = {
    query: async (sql) => {
      if (sql.includes('get_active_tenants')) {
        return { rows: [{ tenant_id: 't_fail' }] };
      }
      throw new Error('Tenant Cleanup Failure');
    },
    release: () => {},
  };
  const failSchedPool = { connect: async () => failingSchedClient };
  const serviceWithFailSched = new AuditService(fakePool, failSchedPool);
  const failPurgeRes = await serviceWithFailSched.cleanupTenantEpochs();
  assert.equal(failPurgeRes.details[0].error, 'Tenant Cleanup Failure');

  // verifyChain branches in AuditService
  // Case 1: 0 epochs
  const emptyEpochPool = {
    connect: async () => ({
      query: async (sql) => {
        if (sql.includes('BEGIN') || sql.includes('COMMIT')) return {};
        if (sql.includes('FROM admin_sys_chain_epoch')) return { rowCount: 0, rows: [] };
        return { rows: [] };
      },
      release: () => {},
    }),
  };
  const emptyEpochService = new AuditService(emptyEpochPool, null);
  const verifyEmptyRes = await emptyEpochService.verifyChain('t_empty');
  assert.equal(verifyEmptyRes.intact, true);
  assert.ok(verifyEmptyRes.message.includes('尚未创建任何审计纪元'));

  // Case 2: Cross epoch meta hash mismatch
  const brokenGenesisEpochPool = {
    connect: async () => ({
      query: async (sql) => {
        if (sql.includes('BEGIN') || sql.includes('COMMIT')) return {};
        if (sql.includes('FROM admin_sys_chain_epoch')) {
          return {
            rowCount: 2,
            rows: [
              { id: 'ep1', status: 'archived', genesis_hash: 'g1', terminal_hash: 'g1', latest_hash: 'g1', record_count: 0 },
              { id: 'ep2', status: 'active', genesis_hash: 'wrong_genesis', record_count: 0 },
            ],
          };
        }
        if (sql.includes('FROM admin_audit_logs')) return { rowCount: 0, rows: [] };
        return { rows: [] };
      },
      release: () => {},
    }),
  };
  const brokenGenesisService = new AuditService(brokenGenesisEpochPool, null);
  const verifyBrokenGenesisRes = await brokenGenesisService.verifyChain('t_broken_genesis');
  assert.equal(verifyBrokenGenesisRes.intact, false);
  assert.ok(verifyBrokenGenesisRes.message.includes('跨纪元元哈希断裂'));

  // Case 3: Purged epoch checks
  // Missing archived_digest
  const purgedNoDigestPool = {
    connect: async () => ({
      query: async (sql) => {
        if (sql.includes('BEGIN') || sql.includes('COMMIT')) return {};
        if (sql.includes('FROM admin_sys_chain_epoch')) {
          return {
            rowCount: 1,
            rows: [{ id: 'ep_p', status: 'purged', genesis_hash: 'g1', archived_digest: null }],
          };
        }
        return { rows: [] };
      },
      release: () => {},
    }),
  };
  const verifyPurgedNoDigest = await new AuditService(purgedNoDigestPool, null).verifyChain('t_p');
  assert.equal(verifyPurgedNoDigest.intact, false);
  assert.ok(verifyPurgedNoDigest.message.includes('缺少合法截断存证摘要'));

  // Digest terminalHash mismatch
  const purgedDigestMismatchPool = {
    connect: async () => ({
      query: async (sql) => {
        if (sql.includes('BEGIN') || sql.includes('COMMIT')) return {};
        if (sql.includes('FROM admin_sys_chain_epoch')) {
          return {
            rowCount: 1,
            rows: [{ id: 'ep_p', status: 'purged', genesis_hash: 'g1', terminal_hash: 't_real', archived_digest: { terminalHash: 't_fake' } }],
          };
        }
        return { rows: [] };
      },
      release: () => {},
    }),
  };
  const verifyDigestMismatch = await new AuditService(purgedDigestMismatchPool, null).verifyChain('t_p');
  assert.equal(verifyDigestMismatch.intact, false);
  assert.ok(verifyDigestMismatch.message.includes('存证摘要终态哈希与权威终态哈希不一致'));

  // Retained break glass count mismatch
  const purgedBgCountMismatchPool = {
    connect: async () => ({
      query: async (sql) => {
        if (sql.includes('BEGIN') || sql.includes('COMMIT')) return {};
        if (sql.includes('FROM admin_sys_chain_epoch')) {
          return {
            rowCount: 1,
            rows: [{
              id: 'ep_p',
              status: 'purged',
              genesis_hash: 'g1',
              terminal_hash: 'term1',
              archived_digest: { terminalHash: 'term1', retainedBreakGlassCount: 5 },
            }],
          };
        }
        if (sql.includes('is_break_glass = true')) {
          return { rowCount: 2, rows: [] };
        }
        return { rows: [] };
      },
      release: () => {},
    }),
  };
  const verifyBgCountMismatch = await new AuditService(purgedBgCountMismatchPool, null).verifyChain('t_p');
  assert.equal(verifyBgCountMismatch.intact, false);
  assert.ok(verifyBgCountMismatch.message.includes('保留永久日志 5 条，实际读出 2 条'));

  // Invalid breakGlassDigest format
  const purgedInvalidBgDigestPool = {
    connect: async () => ({
      query: async (sql) => {
        if (sql.includes('BEGIN') || sql.includes('COMMIT')) return {};
        if (sql.includes('FROM admin_sys_chain_epoch')) {
          return {
            rowCount: 1,
            rows: [{
              id: 'ep_p',
              status: 'purged',
              genesis_hash: 'g1',
              terminal_hash: 'term1',
              archived_digest: { terminalHash: 'term1', retainedBreakGlassCount: 0, breakGlassDigest: 'short' },
            }],
          };
        }
        if (sql.includes('is_break_glass = true')) {
          return { rowCount: 0, rows: [] };
        }
        return { rows: [] };
      },
      release: () => {},
    }),
  };
  const verifyInvalidBgDigest = await new AuditService(purgedInvalidBgDigestPool, null).verifyChain('t_p');
  assert.equal(verifyInvalidBgDigest.intact, false);
  assert.ok(verifyInvalidBgDigest.message.includes('缺失合法 breakGlassDigest 存证根'));

  // BreakGlassDigest mismatch
  const purgedBgDigestMismatchPool = {
    connect: async () => ({
      query: async (sql) => {
        if (sql.includes('BEGIN') || sql.includes('COMMIT')) return {};
        if (sql.includes('FROM admin_sys_chain_epoch')) {
          return {
            rowCount: 1,
            rows: [{
              id: 'ep_p',
              status: 'purged',
              genesis_hash: 'g1',
              terminal_hash: 'term1',
              archived_digest: {
                terminalHash: 'term1',
                retainedBreakGlassCount: 0,
                breakGlassDigest: 'a'.repeat(64),
              },
            }],
          };
        }
        if (sql.includes('is_break_glass = true')) {
          return { rowCount: 0, rows: [] };
        }
        return { rows: [] };
      },
      release: () => {},
    }),
  };
  const verifyBgDigestMismatch = await new AuditService(purgedBgDigestMismatchPool, null).verifyChain('t_p');
  assert.equal(verifyBgDigestMismatch.intact, false);
  assert.ok(verifyBgDigestMismatch.message.includes('保留的永久日志存证根被篡改'));

  // Break glass row hash tampered
  const bgRowTampered = {
    id: 'l_bg',
    chain_seq: 1,
    prev_hash: 'prev_bg',
    chain_hash: 'tampered_bg_hash',
    action: 'emergency:bypass',
    is_break_glass: true,
  };
  const computedSha = createHash('sha256').update(Buffer.from('tampered_bg_hash', 'utf8')).digest('hex');
  const purgedBgTamperedPool = {
    connect: async () => ({
      query: async (sql) => {
        if (sql.includes('BEGIN') || sql.includes('COMMIT')) return {};
        if (sql.includes('FROM admin_sys_chain_epoch')) {
          return {
            rowCount: 1,
            rows: [{
              id: 'ep_p',
              status: 'purged',
              genesis_hash: 'g1',
              terminal_hash: 'term1',
              archived_digest: {
                terminalHash: 'term1',
                retainedBreakGlassCount: 1,
                breakGlassDigest: computedSha,
              },
            }],
          };
        }
        if (sql.includes('is_break_glass = true')) {
          return { rowCount: 1, rows: [bgRowTampered] };
        }
        return { rows: [] };
      },
      release: () => {},
    }),
  };
  const verifyBgTampered = await new AuditService(purgedBgTamperedPool, null).verifyChain('t_p');
  assert.equal(verifyBgTampered.intact, false);
  assert.ok(verifyBgTampered.message.includes('哈希被篡改'));

  // Valid purged epoch and archived epoch
  const goodBgHash = computeChainHash('ep_p', 1, 'prev_bg', bgRowTampered);
  bgRowTampered.chain_hash = goodBgHash;
  const goodSha = createHash('sha256').update(Buffer.from(goodBgHash, 'utf8')).digest('hex');
  const purgedValidPool = {
    connect: async () => ({
      query: async (sql) => {
        if (sql.includes('BEGIN') || sql.includes('COMMIT')) return {};
        if (sql.includes('FROM admin_sys_chain_epoch')) {
          return {
            rowCount: undefined,
            rows: [
              {
                id: 'ep_p',
                status: 'purged',
                genesis_hash: 'g1',
                terminal_hash: null,
                latest_hash: 'term1',
                archived_digest: {
                  terminalHash: 'term1',
                  retainedBreakGlassCount: undefined,
                  breakGlassDigest: '0'.repeat(64),
                },
              },
              {
                id: 'ep_arch',
                status: 'archived',
                genesis_hash: 'term1',
                terminal_hash: null,
                latest_hash: 'term1',
                record_count: 0,
              },
            ],
          };
        }
        if (sql.includes('is_break_glass = true')) {
          return { rowCount: 0, rows: [] };
        }
        if (sql.includes('FROM admin_audit_logs')) {
          return { rowCount: 0, rows: [] };
        }
        return { rows: [] };
      },
      release: () => {},
    }),
  };
  const verifyPurgedValid = await new AuditService(purgedValidPool, null).verifyChain('t_p');
  if (!verifyPurgedValid.intact) console.error('verifyPurgedValid failed:', verifyPurgedValid);
  assert.equal(verifyPurgedValid.intact, true);

  // Active epoch chain broken
  const brokenActivePool = {
    connect: async () => ({
      query: async (sql) => {
        if (sql.includes('BEGIN') || sql.includes('COMMIT')) return {};
        if (sql.includes('FROM admin_sys_chain_epoch')) {
          return {
            rowCount: undefined,
            rows: [{ id: 'ep_act', status: 'active', genesis_hash: GENESIS_HASH, latest_hash: 'latest', record_count: 1 }],
          };
        }
        if (sql.includes('FROM admin_audit_logs')) {
          return {
            rowCount: 1,
            rows: [{ id: 'l1', chain_seq: 1, prev_hash: GENESIS_HASH, chain_hash: 'wrong', action: 'act' }],
          };
        }
        return { rows: [] };
      },
      release: () => {},
    }),
  };
  const verifyBrokenActive = await new AuditService(brokenActivePool, null).verifyChain('t_broken_act');
  assert.equal(verifyBrokenActive.intact, false);
  assert.ok(verifyBrokenActive.message.includes('校验失败'));

  console.log('  ✓ AuditService fallback branches 100% verified');

  // ─────────────────────────────────────────────────────────────
  // 7. AuditModule & Provider Factories (audit.module.ts)
  // ─────────────────────────────────────────────────────────────
  console.log('--- 7. Testing AuditModule Lifecycle & Factories ---');
  let registeredListener = null;
  const mockListenerRegistry = {
    register: (fn) => {
      registeredListener = fn;
      return () => { registeredListener = null; };
    },
  };

  let serviceRecorded = null;
  const mockAuditServiceForModule = {
    record: async (rec) => { serviceRecorded = rec; },
  };

  let poolEnded = false;
  let schedPoolEnded = false;
  const testPool = { end: async () => { poolEnded = true; } };
  const testSchedPool = { end: async () => { schedPoolEnded = true; } };

  const moduleInstance = new AuditModule(
    mockAuditServiceForModule,
    testPool,
    testSchedPool,
    mockListenerRegistry,
  );

  moduleInstance.onModuleInit();
  assert.ok(registeredListener);

  // Test listener with 401 & 403
  const host401 = {
    switchToHttp: () => ({
      getRequest: () => ({
        method: 'POST',
        url: '/protected/endpoint',
        headers: {},
      }),
    }),
  };
  registeredListener(new HttpException('Unauthorized', HttpStatus.UNAUTHORIZED), host401);
  assert.equal(serviceRecorded?.action, 'auth:unauthorized');

  const host403 = {
    switchToHttp: () => ({
      getRequest: () => ({
        method: 'DELETE',
        url: '/protected/admin',
        user: { tenantId: 't_auth', accountId: 'acc_denied' },
        headers: {},
      }),
    }),
  };
  registeredListener(new HttpException('Forbidden', HttpStatus.FORBIDDEN), host403);
  assert.equal(serviceRecorded?.action, 'auth:forbidden');

  // Listener with non-auth exception (ignores)
  serviceRecorded = null;
  registeredListener(new HttpException('Not Found', HttpStatus.NOT_FOUND), host403);
  assert.equal(serviceRecorded, null);

  // Listener with non-auth status (400)
  registeredListener(new HttpException('Bad Request', 400), host401);
  assert.equal(serviceRecorded, null);

  // Listener with non-HttpException generic error
  registeredListener(new Error('Generic system error'), host403);
  assert.equal(serviceRecorded, null);

  // Test listener with BusinessException (401/403)
  registeredListener(new BusinessException('UNAUTHORIZED', 'Biz Auth Err', 401), host401);
  assert.equal(serviceRecorded?.action, 'auth:unauthorized');

  // Test listener with empty message
  registeredListener(new BusinessException('FORBIDDEN', '', 403), host401);
  assert.equal(serviceRecorded?.action, 'auth:forbidden');

  // Test listener when req already has __auditEventId
  registeredListener(new HttpException('Auth Event Existing', 401), {
    switchToHttp: () => ({ getRequest: () => ({ __auditEventId: 'evt_exists' }) }),
  });

  // Test listener when req is null or already dispatched
  registeredListener(new HttpException('Auth Error', 401), { switchToHttp: () => ({ getRequest: () => null }) });
  registeredListener(new HttpException('Auth Error', 401), { switchToHttp: () => ({ getRequest: () => ({ __auditDispatched: true }) }) });

  // onApplicationShutdown
  await moduleInstance.onApplicationShutdown();
  assert.equal(poolEnded, true);
  assert.equal(schedPoolEnded, true);
  assert.equal(registeredListener, null);

  // AuditModule with empty options & null listenerRegistry
  const emptyMod = new AuditModule({}, null, null, null);
  emptyMod.onModuleInit();
  await emptyMod.onApplicationShutdown();

  // AuditModule.forRoot
  const dynMod = AuditModule.forRoot({
    pool: {},
    schedulerPool: {},
  });
  assert.ok(dynMod.providers?.length > 0);
  assert.ok(AuditModule.forRoot());
  assert.ok(AuditModule.forRoot({ pool: {} }));
  assert.ok(AuditModule.forRoot({ schedulerPool: {} }));

  // Test createAuditDatabasePool and createAuditSchedulerDatabasePool
  const originalEnv = { ...process.env };
  const originalConnect = pg.Pool.prototype.connect;

  try {
    process.env.DB_APP_USER = 'same_user';
    process.env.DB_SCHEDULER_USER = 'same_user';

    await assert.rejects(
      async () => createAuditDatabasePool(),
      /AUDIT_SECURITY_VIOLATION: 业务连接角色 \(same_user\) 与调度连接角色 \(same_user\) 禁止相同/,
    );

    await assert.rejects(
      async () => createAuditSchedulerDatabasePool(),
      /AUDIT_SECURITY_VIOLATION: 业务连接角色 \(same_user\) 与调度连接角色 \(same_user\) 禁止相同/,
    );

    // Reset env to distinct users (and test default env vars)
    delete process.env.DB_APP_USER;
    delete process.env.DB_SCHEDULER_USER;

    // 1. Mock: row missing
    pg.Pool.prototype.connect = async () => ({
      query: async () => ({ rows: [] }),
      release: () => {},
    });
    await assert.rejects(
      async () => createAuditDatabasePool(),
      /AUDIT_SECURITY_VIOLATION: 业务连接用户未在 pg_roles 中找到记录/,
    );
    await assert.rejects(
      async () => createAuditSchedulerDatabasePool(),
      /AUDIT_SECURITY_VIOLATION: 调度连接用户未在 pg_roles 中找到记录/,
    );

    // 2. Mock: privileged rolsuper
    pg.Pool.prototype.connect = async () => ({
      query: async () => ({ rows: [{ rolname: 'admin2_app_user', rolsuper: true }] }),
      release: () => {},
    });
    await assert.rejects(
      async () => createAuditDatabasePool(),
      /具备特权属性/,
    );
    await assert.rejects(
      async () => createAuditSchedulerDatabasePool(),
      /具备特权属性/,
    );

    // 3. Mock: rolname mismatch
    pg.Pool.prototype.connect = async () => ({
      query: async () => ({ rows: [{ rolname: 'other_user', rolsuper: false }] }),
      release: () => {},
    });
    await assert.rejects(
      async () => createAuditDatabasePool(),
      /AUDIT_RUNTIME_ROLE_MISMATCH/,
    );
    await assert.rejects(
      async () => createAuditSchedulerDatabasePool(),
      /AUDIT_SCHEDULER_ROLE_MISMATCH/,
    );

    // 4. Mock: app role inherits sched role
    pg.Pool.prototype.connect = async () => ({
      query: async (sql) => {
        if (sql.includes('FROM pg_roles r')) {
          return { rows: [{ rolname: 'admin2_app_user', rolsuper: false, rolbypassrls: false }] };
        }
        return { rows: [{ has_sched_membership: true, has_cleanup_priv: false }] };
      },
      release: () => {},
    });
    await assert.rejects(
      async () => createAuditDatabasePool(),
      /不得直接或间接继承调度角色/,
    );

    // 5. Mock: app role has cleanup priv
    pg.Pool.prototype.connect = async () => ({
      query: async (sql) => {
        if (sql.includes('FROM pg_roles r')) {
          return { rows: [{ rolname: 'admin2_app_user', rolsuper: false, rolbypassrls: false }] };
        }
        return { rows: [{ has_sched_membership: false, has_cleanup_priv: true }] };
      },
      release: () => {},
    });
    await assert.rejects(
      async () => createAuditDatabasePool(),
      /具备清理函数执行权/,
    );

    // 6. Mock: sched role inherits app role
    pg.Pool.prototype.connect = async () => ({
      query: async (sql) => {
        if (sql.includes('FROM pg_roles r')) {
          return { rows: [{ rolname: 'admin2_scheduler_worker', rolsuper: false, rolbypassrls: false }] };
        }
        return { rows: [{ has_app_membership: true }] };
      },
      release: () => {},
    });
    await assert.rejects(
      async () => createAuditSchedulerDatabasePool(),
      /不得直接或间接继承业务角色/,
    );

    // 7. Mock: valid successful creation
    pg.Pool.prototype.connect = async () => ({
      query: async (sql) => {
        if (sql.includes('FROM pg_roles r')) {
          return { rows: [{ rolname: 'admin2_app_user', rolsuper: false, rolbypassrls: false }] };
        }
        return { rows: [{ has_sched_membership: false, has_cleanup_priv: false }] };
      },
      release: () => {},
    });
    const validAppPool = await createAuditDatabasePool();
    assert.ok(validAppPool);

    pg.Pool.prototype.connect = async () => ({
      query: async (sql) => {
        if (sql.includes('FROM pg_roles r')) {
          return { rows: [{ rolname: 'admin2_scheduler_worker', rolsuper: false, rolbypassrls: false }] };
        }
        return { rows: [{ has_app_membership: false }] };
      },
      release: () => {},
    });
    const validSchedPool = await createAuditSchedulerDatabasePool();
    assert.ok(validSchedPool);
  } finally {
    process.env = originalEnv;
    pg.Pool.prototype.connect = originalConnect;
  }

  // ─────────────────────────────────────────────────────────────
  // 8. Sanitizer & Chain Validator (audit-sanitizer.ts, audit-chain.ts)
  // ─────────────────────────────────────────────────────────────
  console.log('--- 8. Testing Sanitizer & Chain Validator ---');
  const sanitized = sanitizeForAudit({
    password: 'p1',
    token: 't1',
    secret: 's1',
    nested: {
      credential: 'c1',
      credit_card: 'cc1',
      safe: 'keep_me',
      custom_col: 'hide_me',
    },
    array: [
      { apikey: '1234', note: 'hello' },
    ],
  }, ['custom_col']);
  assert.equal(sanitized.password, '******');
  assert.equal(sanitized.token, '******');
  assert.equal(sanitized.secret, '******');
  assert.equal(sanitized.nested.credential, '******');
  assert.equal(sanitized.nested.custom_col, '******');
  assert.equal(sanitized.nested.safe, 'keep_me');
  assert.equal(sanitized.array[0].apikey, '******');
  assert.equal(sanitized.array[0].note, 'hello');

  assert.equal(sanitizeForAudit(null), null);
  assert.equal(sanitizeForAudit('plain_string'), 'plain_string');

  // Chain Hash computation with variations
  const h1 = computeChainHash('ep1', 1, GENESIS_HASH, { action: 'test', detail: 'raw_string' });
  const h2 = computeChainHash('ep1', 2, h1, { action: 'test', detail_text: 'raw_text' });
  const h3 = computeChainHash('ep1', 3, h2, { action: 'test', detail: null });
  const h4 = computeChainHash('ep1', 4, h3, { detail: { a: 1 }, action: undefined });
  assert.ok(h1);
  assert.ok(h2);
  assert.ok(h3);
  assert.ok(h4);

  // verifyEpochChain
  const rows = [
    { id: '1', chain_seq: 1, prev_hash: GENESIS_HASH, chain_hash: h1, action: 'test', detail: 'raw_string' },
    { id: '2', chain_seq: 2, prev_hash: h1, chain_hash: h2, action: 'test', detail_text: 'raw_text' },
  ];
  let vRes = verifyEpochChain('ep1', GENESIS_HASH, h2, 2, rows);
  assert.equal(vRes.intact, true);

  // Count mismatch
  vRes = verifyEpochChain('ep1', GENESIS_HASH, h2, 5, rows);
  assert.equal(vRes.intact, false);

  // Empty rows with genesis mismatch
  vRes = verifyEpochChain('ep1', GENESIS_HASH, 'mismatch', 0, []);
  assert.equal(vRes.intact, false);

  // Empty rows intact
  vRes = verifyEpochChain('ep1', GENESIS_HASH, GENESIS_HASH, 0, []);
  assert.equal(vRes.intact, true);

  // Broken chain hash
  const badRows = [
    { id: '1', chain_seq: 1, prev_hash: GENESIS_HASH, chain_hash: 'tampered', action: 'test', detail: 'raw_string' },
  ];
  vRes = verifyEpochChain('ep1', GENESIS_HASH, 'tampered', 1, badRows);
  assert.equal(vRes.intact, false);

  // Sequence broken (seq !== i + 1)
  const brokenSeqRows = [
    { id: '1', chain_seq: 99, prev_hash: GENESIS_HASH, chain_hash: h1, action: 'test' },
  ];
  vRes = verifyEpochChain('ep1', GENESIS_HASH, h1, 1, brokenSeqRows);
  assert.equal(vRes.intact, false);
  assert.ok(vRes.errorMessage.includes('日志序列号断裂'));

  // Prev hash broken (r.prev_hash !== prev)
  const brokenPrevRows = [
    { id: '1', chain_seq: 1, prev_hash: 'wrong_prev', chain_hash: h1, action: 'test' },
  ];
  vRes = verifyEpochChain('ep1', GENESIS_HASH, h1, 1, brokenPrevRows);
  assert.equal(vRes.intact, false);
  assert.ok(vRes.errorMessage.includes('前序哈希不匹配'));

  // Terminal anchor broken (lastCalculatedHash !== expectedLatestHash)
  vRes = verifyEpochChain('ep1', GENESIS_HASH, 'expected_different_terminal', 2, rows);
  assert.equal(vRes.intact, false);
  assert.ok(vRes.errorMessage.includes('纪元链尾锚定失败'));

  console.log('  ✓ Sanitizer & Chain Validator 100% verified');

  // ─────────────────────────────────────────────────────────────
  // 9. AuditSinkAdapter (audit-sink.adapter.ts)
  // ─────────────────────────────────────────────────────────────
  console.log('--- 9. Testing AuditSinkAdapter ---');
  let sinkRecorded = null;
  const mockServiceForSink = {
    record: async (data) => {
      sinkRecorded = data;
    },
  };
  const sinkAdapter = new AuditSinkAdapter(mockServiceForSink);

  // logOperation SUCCESS with full ctx and isBreakGlass
  await sinkAdapter.logOperation({
    action: 'order:create',
    targetType: 'orders',
    targetId: 'order_123',
    details: { amount: 100 },
    status: 'SUCCESS',
    isBreakGlass: true,
    ctx: {
      tenantId: 'tenant_ops',
      actorAccount: 'acc_ops',
      actorMemberId: 'mem_ops',
      clientIp: '192.168.1.1',
      userAgent: 'AgentX',
      requestId: 'req_ops',
    },
  });
  assert.equal(sinkRecorded.action, 'order:create');
  assert.equal(sinkRecorded.auditType, 'break_glass');
  assert.equal(sinkRecorded.targetTable, 'orders');
  assert.equal(sinkRecorded.result, 'success');
  assert.equal(sinkRecorded.tenantId, 'tenant_ops');

  // logOperation FAILURE without ctx, without isBreakGlass, with error message
  await sinkAdapter.logOperation({
    action: 'order:delete',
    targetType: 'orders',
    status: 'FAILURE',
    errorMessage: 'Order lock failed',
    ctx: null,
  });
  assert.equal(sinkRecorded.action, 'order:delete');
  assert.equal(sinkRecorded.auditType, 'operation');
  assert.equal(sinkRecorded.result, 'failure');
  assert.equal(sinkRecorded.tenantId, '__PLATFORM__');
  assert.equal(sinkRecorded.errorMessage, 'Order lock failed');

  // logOperation catch error block
  const failingSinkAdapter = new AuditSinkAdapter({
    record: async () => { throw new Error('Sink DB Down'); },
  });
  await failingSinkAdapter.logOperation({
    action: 'noop',
    targetType: 'test',
    status: 'SUCCESS',
    ctx: null,
  });

  // logLogin LOGIN_SUCCESS
  await sinkAdapter.logLogin({
    eventType: 'LOGIN_SUCCESS',
    account: 'admin_user',
    ctx: {
      tenantId: 't_login',
      actorAccount: 'acc_login',
      clientIp: '10.0.0.2',
    },
  });
  assert.equal(sinkRecorded.action, 'LOGIN_SUCCESS');
  assert.equal(sinkRecorded.auditType, 'auth');
  assert.equal(sinkRecorded.result, 'success');

  // logLogin LOGIN_FAILURE
  await sinkAdapter.logLogin({
    eventType: 'LOGIN_FAILURE',
    account: 'bad_user',
    reason: 'Bad credentials',
    ctx: null,
  });
  assert.equal(sinkRecorded.action, 'LOGIN_FAILURE');
  assert.equal(sinkRecorded.result, 'failure');
  assert.equal(sinkRecorded.errorMessage, 'Bad credentials');

  // logLogin catch error block
  await failingSinkAdapter.logLogin({
    eventType: 'LOGIN_SUCCESS',
    account: 'admin_user',
    ctx: null,
  });

  console.log('  ✓ AuditSinkAdapter 100% verified');

  // ─────────────────────────────────────────────────────────────
  // 10. AuditExceptionFilter (audit-exception.filter.ts)
  // ─────────────────────────────────────────────────────────────
  console.log('--- 10. Testing AuditExceptionFilter ---');
  let filterRecorded = null;
  const mockServiceForFilter = {
    record: async (data) => {
      filterRecorded = data;
    },
  };
  const filter = new AuditExceptionFilter(mockServiceForFilter);

  // Status 401 with no __auditEventId
  let resStatus = 0;
  let resJsonData = null;
  const mockHttpRes = {
    status: (s) => { resStatus = s; return mockHttpRes; },
    json: (d) => { resJsonData = d; return mockHttpRes; },
  };

  const req401 = {
    method: 'GET',
    url: '/api/v1/secure',
    headers: { 'x-tenant-id': 'untrusted_client_tenant' },
    user: { tenantId: 't_auth_verified', accountId: 'acc_auth' },
  };
  const hostFilter401 = {
    switchToHttp: () => ({
      getRequest: () => req401,
      getResponse: () => mockHttpRes,
    }),
  };
  filter.catch(new HttpException('Token Expired', HttpStatus.UNAUTHORIZED), hostFilter401);
  assert.equal(resStatus, 401);
  assert.equal(filterRecorded?.action, 'auth:unauthorized');
  assert.equal(filterRecorded?.tenantId, 't_auth_verified');

  // Status 403 with existing __auditEventId
  const req403 = {
    method: 'POST',
    url: '/api/v1/manage',
    __auditEventId: 'evt_custom_filter',
    headers: {},
  };
  const hostFilter403 = {
    switchToHttp: () => ({
      getRequest: () => req403,
      getResponse: () => mockHttpRes,
    }),
  };
  filter.catch(new HttpException('Forbidden Access', HttpStatus.FORBIDDEN), hostFilter403);
  assert.equal(resStatus, 403);
  assert.equal(filterRecorded?.action, 'auth:forbidden');
  assert.equal(filterRecorded?.eventId, 'evt_custom_filter');
  assert.equal(filterRecorded?.tenantId, '__PLATFORM__');

  // Status 500 (bypasses record, formats response)
  filterRecorded = null;
  const req500 = { method: 'GET', url: '/api/crash' };
  const hostFilter500 = {
    switchToHttp: () => ({
      getRequest: () => req500,
      getResponse: () => mockHttpRes,
    }),
  };
  filter.catch(new HttpException('Internal Fail', HttpStatus.INTERNAL_SERVER_ERROR), hostFilter500);
  assert.equal(resStatus, 500);
  assert.equal(filterRecorded, null);

  // Status 401 with req.__auditDispatched = true
  filter.catch(new HttpException('Auth Dispatched', HttpStatus.UNAUTHORIZED), {
    switchToHttp: () => ({
      getRequest: () => ({ __auditDispatched: true }),
      getResponse: () => mockHttpRes,
    }),
  });

  // String error response branch (errRes not object)
  class StringHttpException extends HttpException {
    constructor() {
      super('Plain Text Error', 400);
    }
    getResponse() {
      return 'Plain Text Error';
    }
  }
  filter.catch(new StringHttpException(), hostFilter500);
  assert.equal(resStatus, 400);
  assert.equal(resJsonData.message, 'Plain Text Error');

  console.log('  ✓ AuditExceptionFilter 100% verified');

  console.log('======================================================');
  console.log('🎉 [AUDIT PLUGIN DEEP UNIT SUITE] All Tests Finished Successfully!');
  console.log('======================================================');
}

runTests().catch((err) => {
  console.error('Audit Deep Test Suite Failed:', err);
  process.exit(1);
});
