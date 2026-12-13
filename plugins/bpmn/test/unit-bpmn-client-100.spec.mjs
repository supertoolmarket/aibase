import 'reflect-metadata';
import '../../../packages/ui/test/setup-env.mjs';
import assert from 'node:assert/strict';
import React, { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';
import {
  apiClient,
  useAuthStore,
  i18n,
  Badge,
  bumpSessionScopeGeneration,
  defaultExtensionRegistry,
  setCustomRefreshExecutor,
  setAccessToken,
  clearAccessToken,
} from '@supertoolmarket/admin-ui';
import { realtimeClient } from '../../../packages/ui/dist/realtime/realtime-client.js';
import { ORG_IDENTITY_PICKER_CAPABILITY } from '@supertoolmarket/admin-common';
import {
  ApprovalTimelineBlock,
} from '../dist/client/ApprovalTimelineBlock.js';
import {
  HeaderTodoBadge,
} from '../dist/client/HeaderTodoBadge.js';
import {
  ensureWcAssets,
  loadCss,
  loadScript,
  getWcJsUrl,
  getWcCssUrl,
  resetWcLoaderForTest,
} from '../dist/client/bpmn-wc-loader.js';
import {
  WorkbenchBpmnActionBar,
  WorkbenchBpmnDashboard,
  QuickTaskViewModal,
  DelegationRulesDialog,
  formatRelativeTime,
  getProcessCategoryIcon,
} from '../dist/client/WorkbenchBpmnBlocks.js';
import {
  flattenDepts,
  HostMemberSelectField,
  HostDepartmentSelectField,
  registerAdminCustomFields,
  resetAdminCustomFields,
} from '../dist/client/custom-forms/bpmn-custom-fields.js';
import {
  SudoApplyForm,
  CustomLeaveForm,
  registerAdminCustomForms,
  resetAdminCustomForms,
} from '../dist/client/custom-forms/bpmn-custom-forms.js';
import {
  DelegationRuleModal,
} from '../dist/client/task-governance/components/DelegationRuleModal.js';
import {
  DelegationRules,
} from '../dist/client/task-governance/components/DelegationRules.js';
import {
  HandoffConsole,
} from '../dist/client/task-governance/components/HandoffConsole.js';
import {
  HandoffDetailDialog,
} from '../dist/client/task-governance/components/HandoffDetailDialog.js';
import {
  HandoffWizardSheet,
} from '../dist/client/task-governance/components/HandoffWizardSheet.js';
import {
  PaginationBar,
} from '../dist/client/task-governance/components/PaginationBar.js';
import {
  PendingTaskList,
} from '../dist/client/task-governance/components/PendingTaskList.js';
import {
  TaskReassignModal,
} from '../dist/client/task-governance/components/TaskReassignModal.js';
import {
  TaskUrgeModal,
} from '../dist/client/task-governance/components/TaskUrgeModal.js';
import {
  Checkbox,
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
  Table,
  TableHeader,
  TableBody,
  TableRow,
  TableHead,
  TableCell,
  Textarea,
} from '../dist/client/task-governance/ui.js';
import {
  TaskGovernancePage,
} from '../dist/client/task-governance/TaskGovernancePage.js';
import {
  taskGovernanceApi,
} from '../dist/client/task-governance/task-governance.api.js';
import BpmnEmbed, {
  createBpmnWcPage,
} from '../dist/client/BpmnEmbed.js';

if (!globalThis.crypto) {
  globalThis.crypto = {
    randomUUID: () => 'uuid-' + Math.random().toString(36).slice(2, 10),
  };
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
    root,
    rerender(el) {
      act(() => {
        root.render(el);
      });
    },
    unmount() {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

async function runClientTests() {
  console.log('>>> [START] admin-plugin-bpmn Client 100% Coverage Suite');
  await i18n.changeLanguage('zh');

  // Setup auth store
  useAuthStore.setState({
    token: 'test_token_123',
    user: { id: 'u_test_1', name: 'Test User' },
    tenants: [
      { id: 't_demo', tenantId: 't_demo', name: 'Demo Tenant', slug: 'demo' },
      { id: 't_plat', tenantId: 't_plat', name: 'Platform', slug: 'platform' },
    ],
    currentTenant: { id: 't_demo', tenantId: 't_demo', name: 'Demo Tenant', slug: 'demo' },
  });
  localStorage.setItem('admin2_accessToken', 'test_token_123');

  // Setup global customElements mock
  const customElementsMap = new Map();
  globalThis.customElements = {
    get: (tag) => customElementsMap.get(tag),
    define: (tag, cls) => customElementsMap.set(tag, cls),
    whenDefined: async (tag) => customElementsMap.get(tag),
  };

  // Setup apiClient mock to return deterministic data
  const origGet = apiClient.get;
  const origPost = apiClient.post;
  const origPut = apiClient.put;
  const origDelete = apiClient.delete;

  apiClient.get = async (url) => {
    if (url.includes('/members')) {
      return {
        items: [
          { id: 'u_src_1', name: '离职人员Alice', username: 'alice', identifier: 'alice_01' },
          { id: 'u_tgt_1', name: '承接人Bob', username: 'bob', identifier: 'bob_01' },
          { id: 'u_extra_1', name: '备用承接人Charlie', username: 'charlie' },
        ],
        total: 3,
      };
    }
    if (url.includes('/items') && url.includes('/handoff/batches')) {
      return {
        code: 0,
        data: [
          { id: 'item_1', batchId: 'hb_1', assetType: 'TASK', assetId: 'tk_1', assetName: '审批合同', targetAssigneeName: 'Bob' },
          { id: 'item_2', batchId: 'hb_1', assetType: 'CANDIDATE', assetId: 'tk_2', assetName: '候选认领任务', targetAssigneeName: 'Bob' },
          { id: 'item_3', batchId: 'hb_1', assetType: 'INSTANCE', assetId: 'inst_1', assetName: '出差报销单', targetAssigneeName: 'Bob' },
        ],
      };
    }
    if (url.includes('/bpmn/ops/handoff/batches')) {
      return {
        code: 0,
        data: {
          items: [
            {
              id: 'hb_1',
              batchNo: 'HB20260101001',
              sourceUserId: 'u_src_1',
              sourceUserName: 'Alice',
              sourceUserCode: 'alice_01',
              targetUserId: 'u_tgt_1',
              targetUserName: 'Bob',
              targetUserCode: 'bob_01',
              totalTasksCount: 5,
              totalInstancesCount: 2,
              status: 'COMPLETED',
              createdAt: '2026-01-01T12:00:00Z',
            },
            {
              id: 'hb_2',
              batchNo: 'HB20260102002',
              sourceUserId: 'u_src_2',
              sourceUserCode: 'src_only_code',
              targetUserId: 'u_tgt_2',
              targetUserCode: 'tgt_only_code',
              totalTasksCount: 1,
              totalInstancesCount: 0,
              status: 'FAILED',
              createdAt: '2026-01-02T12:00:00Z',
            },
            {
              id: 'hb_3',
              batchNo: 'HB20260103003',
              totalTasksCount: 0,
              totalInstancesCount: 0,
              status: 'PARTIAL_FAILED',
              createdAt: '2026-01-03T12:00:00Z',
            },
          ],
          total: 3,
        },
      };
    }
    if (url.includes('/bpmn/ops/task/pending')) {
      return {
        code: 0,
        data: {
          items: [
            {
              id: 'tk_pending_1',
              name: '采购合同审核',
              processInstanceId: 'inst_p1',
              processDefinitionKey: 'proc_contract',
              businessKey: 'PO-2026-001',
              assignee: 'u_1',
              assigneeName: '李经办',
              priority: 50,
              createTime: new Date(Date.now() - 3600000).toISOString(),
              stayDurationHours: 1.5,
              stayDurationDesc: '1.5小时',
              stalenessLevel: 'NORMAL',
              urgingCooldownRemainingSeconds: 0,
              urgingCountToday: 0,
            },
            {
              id: 'tk_pending_2',
              name: '差旅报销初审',
              processInstanceId: 'inst_p2',
              processDefinitionKey: 'proc_expense',
              businessKey: 'EXP-2026-002',
              assignee: 'u_2',
              assigneeName: '张审核',
              priority: 60,
              createTime: new Date(Date.now() - 90000000).toISOString(),
              stayDurationHours: 25,
              stayDurationDesc: '25小时',
              stalenessLevel: 'WARN_24H',
              urgingCooldownRemainingSeconds: 120,
              urgingCountToday: 1,
            },
            {
              id: 'tk_pending_3',
              name: '年假申请待批',
              processInstanceId: 'inst_p3',
              processDefinitionKey: 'proc_leave',
              businessKey: 'LV-2026-003',
              assignee: null,
              candidateCount: 3,
              candidateUserIds: ['u_3', 'u_4'],
              priority: 40,
              createTime: new Date(Date.now() - 180000000).toISOString(),
              stayDurationHours: 50,
              stayDurationDesc: '50小时',
              stalenessLevel: 'ALERT_48H',
              urgingCooldownRemainingSeconds: 0,
              urgingCountToday: 2,
            },
            {
              id: 'tk_pending_4',
              name: '服务器提权审批',
              processInstanceId: 'inst_p4',
              processDefinitionKey: 'proc_sudo',
              businessKey: 'SUDO-2026-004',
              assignee: 'u_admin',
              assigneeName: '赵主管',
              priority: 80,
              createTime: new Date(Date.now() - 300000000).toISOString(),
              stayDurationHours: 83,
              stayDurationDesc: '83小时',
              stalenessLevel: 'CRITICAL_72H',
              isDelegated: true,
              delegationOwner: 'u_orig',
              delegationOwnerName: '原审批人王五',
              urgingCooldownRemainingSeconds: 0,
              urgingCountToday: 3,
            },
          ],
          total: 4,
          page: 1,
          pageSize: 20,
          counts: { total: 4, warn24h: 1, alert48h: 1, critical72h: 1 },
        },
      };
    }
    if (url.includes('/bpmn/ops/delegation/rules')) {
      return {
        code: 0,
        data: {
          items: [
            {
              id: 'rule_1',
              delegatorId: 'u_1',
              delegatorName: '李四',
              delegateeId: 'u_2',
              delegateeName: '王五',
              status: 'ACTIVE',
              scopeType: 'ALL',
              startTime: '2026-01-01T00:00:00Z',
              endTime: '2026-12-31T23:59:59Z',
              reason: '出差全权代理',
            },
            {
              id: 'rule_2',
              delegatorId: 'u_1',
              delegatorName: '李四',
              delegateeId: 'u_3',
              delegateeName: '赵六',
              status: 'PAUSED',
              scopeType: 'CATEGORY',
              scopeValues: ['finance'],
              startTime: '2026-02-01T00:00:00Z',
              endTime: '2026-02-28T23:59:59Z',
              reason: '财务报销专门委托',
            },
          ],
          total: 2,
        },
      };
    }
    if (url.includes('/bpmn/ops/delegation/my-rules')) {
      return {
        code: 0,
        data: [
          {
            id: 'my_rule_1',
            delegatorId: 'u_test_1',
            delegatorName: 'Test User',
            delegateeId: 'u_2',
            delegateeName: '王五',
            status: 'ACTIVE',
            enabled: true,
            scopeType: 'ALL',
            startTime: '2026-01-01T00:00:00Z',
            endTime: '2026-12-31T23:59:59Z',
            reason: '年假代理',
          },
        ],
      };
    }
    if (url.includes('/bpmn/ops/handoff/scan')) {
      return {
        code: 0,
        data: {
          tasks: [{ id: 'tk_scan_1', name: '在途采购任务', stayDurationDesc: '2天' }],
          candidateTasks: [
            { id: 'cand_1', name: '独占候选任务', isSoleCandidate: true, isSoloRisk: true },
            { id: 'cand_2', name: '普通候选任务', isSoleCandidate: false },
          ],
          startedInstances: [{ id: 'inst_scan_1', title: '在途请假单', businessKey: 'LV001' }],
        },
      };
    }
    if (url.includes('/org/departments')) {
      return [
        { id: 'dept_root', name: '总经办', parentId: null },
        { id: 'dept_tech', name: '技术部', parentId: 'dept_root' },
        { id: 'dept_dev', name: '研发组', parentId: 'dept_tech' },
      ];
    }
    if (url.includes('/bpmn/my-todo')) {
      return {
        items: [
          {
            id: 'tk_wb_1',
            name: '采购付款审批',
            instName: '采购审批单',
            defName: '采购流程',
            starterName: '张三',
            createTime: new Date(Date.now() - 3600000).toISOString(),
          },
          {
            id: 'tk_wb_2',
            name: '加班调休核验',
            taskName: '核验节点',
            processName: '调休申请',
            starterName: '李四',
            createTime: new Date(Date.now() - 86400000).toISOString(),
          },
        ],
        total: 2,
      };
    }
    if (url.includes('/bpmn/my-applications')) {
      return {
        items: [
          { id: 'app_1', name: '我的报销单', status: 'RUNNING', createTime: new Date().toISOString() },
        ],
        total: 1,
      };
    }
    if (url.includes('/bpmn/cc/mine')) {
      return {
        items: [
          { id: 'cc_1', title: '通知：部门年度规划已发布', createTime: new Date().toISOString() },
        ],
        total: 1,
      };
    }
    if (url.includes('/bpmn/defs/launchable')) {
      return {
        items: [
          { id: 'def_1', name: '通用请假流程', code: 'leave_flow', description: '员工日常请假申请' },
          { id: 'def_2', name: '差旅报销流程', code: 'expense_flow', description: '员工出差差旅报销' },
        ],
      };
    }
    if (url.includes('/message/unread-count')) {
      return { count: 3 };
    }
    return { code: 0, data: {} };
  };

  apiClient.post = async () => ({ code: 0, data: { success: true, id: 'res_post_1', batchNo: 'HB999' } });
  apiClient.put = async () => ({ code: 0, data: { success: true } });
  apiClient.delete = async () => ({ code: 0, data: { success: true } });

  // Global fetch mock
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.includes('/api/bpmn/badges')) {
      return {
        ok: true,
        json: async () => ({ todoCount: 8, data: { todoCount: 8 } }),
      };
    }
    if (url.includes('/api/timeline')) {
      return {
        ok: true,
        json: async () => ({ instanceId: 'inst_tl_001' }),
      };
    }
    return {
      ok: true,
      status: 200,
      text: async () => '{"code":0,"data":{"ok":true}}',
      json: async () => ({ code: 0, data: { ok: true } }),
      headers: new Map(),
    };
  };

  // =========================================================================
  // 1. PaginationBar (100% coverage)
  // =========================================================================
  {
    let pChanged = 0;
    let sChanged = 0;
    const pBar = render(
      h(PaginationBar, {
        page: 2,
        pageSize: 20,
        total: 100,
        onPageChange: (p) => { pChanged = p; },
        onPageSizeChange: (s) => { sChanged = s; },
      })
    );
    const pBtns = Array.from(pBar.container.querySelectorAll('button'));
    assert.ok(pBtns.length >= 2);
    // Click prev (page 2 -> 1)
    act(() => pBtns[pBtns.length - 2].click());
    assert.equal(pChanged, 1);
    // Click next (page 2 -> 3)
    act(() => pBtns[pBtns.length - 1].click());
    assert.equal(pChanged, 3);

    // Page 1 disabled prev
    pBar.rerender(
      h(PaginationBar, {
        page: 1,
        pageSize: 100,
        total: 50,
        onPageChange: () => {},
      })
    );
    pBar.unmount();
  }

  // =========================================================================
  // 2. task-governance/ui.tsx components (100% coverage)
  // =========================================================================
  {
    let chkVal = false;
    let chkClicked = false;
    // Checkbox with default props, disabled, onCheckedChange, onClick
    const chk = render(
      h(Checkbox, {
        onCheckedChange: (v) => { chkVal = v; },
        onClick: () => { chkClicked = true; },
      })
    );
    const btn = chk.container.querySelector('button');
    act(() => btn.click());
    assert.equal(chkVal, true);
    assert.equal(chkClicked, true);

    // Disabled checkbox
    chk.rerender(
      h(Checkbox, {
        checked: true,
        disabled: true,
        onCheckedChange: (v) => { chkVal = v; },
      })
    );
    act(() => chk.container.querySelector('button').click());
    assert.equal(chkVal, true); // not changed
    chk.unmount();

    // Select with outside click, default value, SelectValue fallback
    let selVal = '';
    const sel = render(
      h(
        Select,
        {
          onValueChange: (v) => { selVal = v; },
        },
        h(SelectTrigger, null, h(SelectValue, { placeholder: '选择选项' })),
        h(
          SelectContent,
          null,
          h(SelectItem, { value: 'opt1' }, '选项 1'),
          h(SelectItem, { value: 'opt2' }, '选项 2'),
          'Plain text child to test collectSelectLabels non-element branch',
        ),
      )
    );
    const trg = sel.container.querySelector('button');
    act(() => trg.click()); // open
    // Outside click
    act(() => {
      document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    // Click SelectItem
    act(() => trg.click());
    const itemBtn = Array.from(sel.container.querySelectorAll('button')).find((b) => b.textContent?.includes('选项 1'));
    if (itemBtn) act(() => itemBtn.click());
    assert.equal(selVal, 'opt1');

    // SelectValue without placeholder and without context value
    const emptyVal = render(h(SelectValue));
    emptyVal.unmount();
    sel.unmount();

    // Table & Textarea & Badge coverage
    const tableEl = render(
      h(
        Table,
        { className: 'custom-table' },
        h(
          TableHeader,
          null,
          h(TableRow, null, h(TableHead, null, '表头')),
        ),
        h(
          TableBody,
          null,
          h(TableRow, null, h(TableCell, null, h(Badge, { variant: 'destructive' }, '标签'))),
        ),
      )
    );
    tableEl.unmount();

    let txt = '';
    const txtEl = render(
      h(Textarea, {
        value: txt,
        onChange: (e) => { txt = e.target.value; },
      })
    );
    const ta = txtEl.container.querySelector('textarea');
    act(() => {
      const nativeSetter = Object.getOwnPropertyDescriptor(globalThis.HTMLTextAreaElement.prototype, 'value')?.set;
      if (nativeSetter) {
        nativeSetter.call(ta, 'hello');
      } else {
        ta.value = 'hello';
      }
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      ta.dispatchEvent(new Event('change', { bubbles: true }));
    });
    txtEl.unmount();
  }

  // =========================================================================
  // 3. ApprovalTimelineBlock (100% coverage)
  // =========================================================================
  {
    // Normal instance id
    const tl1 = render(h(ApprovalTimelineBlock, { entityType: 'ORDER', entityId: 'ord_1' }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    tl1.unmount();

    // Array response & items response & null response
    const origFetch = globalThis.fetch;
    globalThis.fetch = async () => ({
      ok: true,
      json: async () => [{ id: 'inst_arr_1' }],
    });
    const tl2 = render(h(ApprovalTimelineBlock, { entityType: 'LEAVE', entityId: 'lv_1' }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    tl2.unmount();

    // Items array response
    globalThis.fetch = async () => ({
      ok: true,
      json: async () => ({ items: [{ id: 'inst_item_1' }] }),
    });
    const tl3 = render(h(ApprovalTimelineBlock, { entityType: 'EXP', entityId: 'exp_1' }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    tl3.unmount();

    // AbortError branch (L60)
    globalThis.fetch = async () => {
      const err = new Error('Aborted');
      err.name = 'AbortError';
      throw err;
    };
    const tl4 = render(h(ApprovalTimelineBlock, { entityType: 'ABORT', entityId: 'ab_1' }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    tl4.unmount();

    // Network error branch
    globalThis.fetch = async () => {
      const err = new Error('Network error');
      err.name = 'TypeError';
      throw err;
    };
    const tl5 = render(h(ApprovalTimelineBlock, { entityType: 'NET_ERR', entityId: 'ne_1' }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    tl5.unmount();

    // 404 response
    globalThis.fetch = async () => ({
      ok: false,
      status: 404,
      json: async () => null,
    });
    const tl6 = render(h(ApprovalTimelineBlock, { entityType: 'NF', entityId: 'nf_1' }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    tl6.unmount();

    globalThis.fetch = origFetch;
  }

  // =========================================================================
  // 4. HeaderTodoBadge (100% coverage)
  // =========================================================================
  {
    // Normal with >99 count
    const origFetch = globalThis.fetch;
    globalThis.fetch = async () => ({
      ok: true,
      json: async () => ({ data: { todoCount: 150 } }),
    });
    const badge1 = render(h(HeaderTodoBadge));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    assert.ok(badge1.container.textContent?.includes('99+'));

    // Visibility change when hidden and visible (L71)
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    // Without token (L27)
    localStorage.removeItem('admin2_accessToken');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    localStorage.setItem('admin2_accessToken', 'test_token_123');

    // Data without count fallback to 0 (L33)
    globalThis.fetch = async () => ({
      ok: true,
      json: async () => ({ data: {} }),
    });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    // With sseClient prop
    let sseUnsubCalled = false;
    const mockSse = {
      subscribe: (_topic, _fn) => () => { sseUnsubCalled = true; },
    };
    const badge2 = render(h(HeaderTodoBadge, { sseClient: mockSse }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    badge2.unmount();
    assert.equal(sseUnsubCalled, true);
    badge1.unmount();

    globalThis.fetch = origFetch;
  }

  // =========================================================================
  // 5. bpmn-wc-loader.ts (100% coverage)
  // =========================================================================
  {
    assert.equal(getWcJsUrl(), '/api/bpmn/wc/stm-bpmn-wc.js');
    assert.equal(getWcCssUrl(), '/api/bpmn/wc/stm-bpmn-wc.css');

    // Existing link & script tags
    document.head.querySelectorAll('link[data-stm-bpmn-wc], script[data-stm-bpmn-wc]').forEach((el) => el.remove());

    // 1) loadCss when not existing -> triggers onload via happyDOM success setting
    window.happyDOM.settings.handleDisabledFileLoadingAsSuccess = true;
    await loadCss();
    const linkEl = document.head.querySelector('link[data-stm-bpmn-wc]');
    assert.ok(linkEl);

    // 2) loadCss when existing
    await loadCss();

    // 3) loadCss error
    document.head.querySelectorAll('link[data-stm-bpmn-wc]').forEach((el) => el.remove());
    window.happyDOM.settings.handleDisabledFileLoadingAsSuccess = false;
    await assert.rejects(loadCss(), /加载样式失败/);

    // 4) loadScript with customElements already defined (L37)
    window.happyDOM.settings.handleDisabledFileLoadingAsSuccess = true;
    const origGet = customElements.get.bind(customElements);
    customElements.get = (name) => name === 'stm-bpmn-process-manage' ? class {} : origGet(name);
    await loadScript();
    customElements.get = origGet;

    // 5) loadScript when script does not exist -> triggers onload
    document.head.querySelectorAll('script[data-stm-bpmn-wc]').forEach((el) => el.remove());
    window.happyDOM.settings.handleDisabledFileLoadingAsSuccess = true;
    await loadScript();
    const scriptEl = document.head.querySelector('script[data-stm-bpmn-wc]');
    assert.ok(scriptEl);

    // 6) loadScript when script already exists
    await loadScript();

    // 7) loadScript error
    document.head.querySelectorAll('script[data-stm-bpmn-wc]').forEach((el) => el.remove());
    window.happyDOM.settings.handleDisabledFileLoadingAsSuccess = false;
    await assert.rejects(loadScript(), /加载脚本失败/);

    // 8) ensureWcAssets and resetWcLoaderForTest
    resetWcLoaderForTest();
    // Simulate link and script tags to make ensureWcAssets succeed immediately
    window.happyDOM.settings.handleDisabledFileLoadingAsSuccess = true;
    const lSuccess = document.createElement('link');
    lSuccess.setAttribute('data-stm-bpmn-wc', '');
    document.head.appendChild(lSuccess);
    const sSuccess = document.createElement('script');
    sSuccess.setAttribute('data-stm-bpmn-wc', '');
    document.head.appendChild(sSuccess);

    await ensureWcAssets();
    // second call hits cache (L58)
    await ensureWcAssets();
    resetWcLoaderForTest();

    // 9) ensureWcAssets failure branch (L62-65)
    document.head.querySelectorAll('link[data-stm-bpmn-wc], script[data-stm-bpmn-wc]').forEach((el) => el.remove());
    window.happyDOM.settings.handleDisabledFileLoadingAsSuccess = false;
    await assert.rejects(ensureWcAssets(), /加载样式失败|加载脚本失败/);
    resetWcLoaderForTest();

    // Restore default for subsequent tests
    window.happyDOM.settings.handleDisabledFileLoadingAsSuccess = true;
    const lFinal = document.createElement('link');
    lFinal.setAttribute('data-stm-bpmn-wc', '');
    document.head.appendChild(lFinal);
    const sFinal = document.createElement('script');
    sFinal.setAttribute('data-stm-bpmn-wc', '');
    document.head.appendChild(sFinal);
  }

  // =========================================================================
  // 6. WorkbenchBpmnBlocks helpers & QuickTaskViewModal (100% coverage)
  // =========================================================================
  {
    // formatRelativeTime
    assert.equal(formatRelativeTime(''), '-');
    assert.equal(formatRelativeTime('invalid-date'), 'invalid-date');
    const now = Date.now();
    assert.equal(formatRelativeTime(new Date(now + 10000).toISOString()), '刚刚');
    assert.equal(formatRelativeTime(new Date(now - 10000).toISOString()), '10 秒前');
    assert.equal(formatRelativeTime(new Date(now - 120000).toISOString()), '2 分钟前');
    assert.equal(formatRelativeTime(new Date(now - 7200000).toISOString()), '2 小时前');
    assert.equal(formatRelativeTime(new Date(now - 172800000).toISOString()), '2 天前');
    const oldD = new Date(now - 864000000);
    assert.equal(formatRelativeTime(oldD.toISOString()), `${oldD.getMonth() + 1}月${oldD.getDate()}日`);

    // getProcessCategoryIcon
    assert.ok(getProcessCategoryIcon('财务报销'));
    assert.ok(getProcessCategoryIcon('请假出差'));
    assert.ok(getProcessCategoryIcon('采购物品'));
    assert.ok(getProcessCategoryIcon('合同法务'));
    assert.ok(getProcessCategoryIcon('其他未分类'));
    assert.ok(getProcessCategoryIcon());

    // QuickTaskViewModal null task
    const qNull = render(h(QuickTaskViewModal, { task: null, onClose: () => {}, onActionComplete: () => {} }));
    assert.equal(qNull.container.innerHTML, '');
    qNull.unmount();

    // QuickTaskViewModal with valid task & agree
    let qClosed = false;
    let qDone = false;
    const qValid = render(
      h(QuickTaskViewModal, {
        task: {
          id: 'tk_quick_1',
          taskId: 'tk_quick_1',
          name: '财务复核',
          instName: '差旅报销单',
          starterName: '赵六',
          createTime: new Date(Date.now() - 60000).toISOString(),
        },
        onClose: () => { qClosed = true; },
        onActionComplete: () => { qDone = true; },
      })
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    const commentInput = qValid.container.querySelector('input');
    if (commentInput) {
      act(() => {
        commentInput.value = '审核无误';
        commentInput.dispatchEvent(new Event('input', { bubbles: true }));
      });
    }

    const qBtns = Array.from(qValid.container.querySelectorAll('button'));
    const fullBtn = qBtns.find((b) => b.textContent?.includes('全屏'));
    if (fullBtn) act(() => fullBtn.click());

    const agreeBtn = qBtns.find((b) => b.textContent?.includes('同意'));
    if (agreeBtn) {
      await act(async () => {
        agreeBtn.click();
        await new Promise((r) => setTimeout(r, 800)); // wait > 700ms timer
      });
      assert.equal(qDone, true);
      assert.equal(qClosed, true);
    }
    qValid.unmount();

    // QuickTaskViewModal reject & error branch
    const qReject = render(
      h(QuickTaskViewModal, {
        task: { id: 'tk_reject_1', name: '待审任务' },
        onClose: () => {},
        onActionComplete: () => {},
      })
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    const rejBtn = Array.from(qReject.container.querySelectorAll('button')).find((b) => b.textContent?.includes('驳回'));
    if (rejBtn) {
      await act(async () => {
        rejBtn.click();
        await new Promise((r) => setTimeout(r, 800));
      });
    }
    // Simulate error
    apiClient.post = async () => { throw new Error('Simulated reject error'); };
    if (rejBtn) {
      await act(async () => {
        rejBtn.click();
        await new Promise((r) => setTimeout(r, 20));
      });
    }
    apiClient.post = async () => ({ code: 0, data: { success: true } });
    qReject.unmount();
  }

  // =========================================================================
  // 7. WorkbenchBpmnActionBar & WorkbenchBpmnDashboard (100% coverage)
  // =========================================================================
  {
    // ActionBar button clicks
    const bar = render(h(WorkbenchBpmnActionBar));
    const barBtns = Array.from(bar.container.querySelectorAll('button'));
    assert.ok(barBtns.length >= 3);
    const delBtn = bar.container.querySelector('[data-testid="workbench-delegation-btn"]');
    if (delBtn) act(() => delBtn.click());
    const launchBtn = bar.container.querySelector('[data-testid="workbench-launch-btn"]');
    if (launchBtn) act(() => launchBtn.click());
    const todoBtn = bar.container.querySelector('[data-testid="workbench-todo-btn"]');
    if (todoBtn) act(() => todoBtn.click());
    const closeBtn = bar.container.querySelectorAll('button')[3];
    if (closeBtn) act(() => closeBtn.click());
    bar.unmount();

    // Dashboard with normal data
    const dsh = render(h(WorkbenchBpmnDashboard));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 40));
    });

    // KPI cards click
    const kpiCards = Array.from(dsh.container.querySelectorAll('div[class*="cursor-pointer"]'));
    kpiCards.forEach((c) => act(() => c.click()));

    // Search input
    const sInput = dsh.container.querySelector('input');
    if (sInput) {
      act(() => {
        sInput.value = '采购';
        sInput.dispatchEvent(new Event('input', { bubbles: true }));
      });
      act(() => {
        sInput.value = '核验';
        sInput.dispatchEvent(new Event('input', { bubbles: true }));
      });
      act(() => {
        sInput.value = '李四';
        sInput.dispatchEvent(new Event('input', { bubbles: true }));
      });
      act(() => {
        sInput.value = 'nomatchxyz';
        sInput.dispatchEvent(new Event('input', { bubbles: true }));
      });
      act(() => {
        sInput.value = '';
        sInput.dispatchEvent(new Event('input', { bubbles: true }));
      });
    }

    // Switch tabs: applied, cc, catalog, todo
    const tabBtns = Array.from(dsh.container.querySelectorAll('button'));
    const appliedTab = tabBtns.find((b) => b.textContent?.includes('我发起的'));
    if (appliedTab) act(() => appliedTab.click());
    const ccTab = tabBtns.find((b) => b.textContent?.includes('抄送我的'));
    if (ccTab) act(() => ccTab.click());
    const catalogTab = tabBtns.find((b) => b.textContent?.includes('服务目录'));
    if (catalogTab) act(() => catalogTab.click());
    const todoTab = tabBtns.find((b) => b.textContent?.includes('待办任务'));
    if (todoTab) act(() => todoTab.click());

    // Quick review button on first todo row
    const quickRevBtn = Array.from(dsh.container.querySelectorAll('button')).find((b) => b.textContent?.includes('快速办理'));
    if (quickRevBtn) act(() => quickRevBtn.click());

    // Refresh button
    const rfBtn = Array.from(dsh.container.querySelectorAll('button')).find((b) => b.textContent?.includes('刷新'));
    if (rfBtn) act(() => rfBtn.click());

    dsh.unmount();
  }

  // =========================================================================
  // 8. custom-forms: fields and registered forms (100% coverage)
  // =========================================================================
  {
    // flattenDepts branches
    const depts = [
      { id: 'd1', name: '总经办', parentId: null },
      { id: 'd2', name: '技术部', parentId: 'd1' },
      { id: 'd3', name: '前端组', parentId: 'd2' },
    ];
    const flat = flattenDepts(depts);
    assert.equal(flat.length, 3);
    assert.equal(flat[2].label, '总经办 / 技术部 / 前端组');
    // Rootless fallback (L36)
    const flatRootless = flattenDepts([{ id: 'd_solo', name: '孤立部门', parentId: 'non_exist' }]);
    assert.equal(flatRootless[0].label, '孤立部门');

    // HostMemberSelectField single & multiple
    let memVal = null;
    const memF = render(
      h(HostMemberSelectField, {
        value: memVal,
        field: { multiple: false, description: '选人' },
        onChange: (v) => { memVal = v; },
      })
    );
    memF.unmount();

    // HostMemberSelectField multiple
    const memFMulti = render(
      h(HostMemberSelectField, {
        value: ['u1'],
        field: { multiple: true },
        onChange: (v) => { memVal = v; },
      })
    );
    memFMulti.unmount();

    // HostDepartmentSelectField readonly & edit
    let deptVal = 'dept_tech';
    const deptReadonly = render(
      h(HostDepartmentSelectField, {
        value: deptVal,
        readonly: true,
        onChange: (v) => { deptVal = v; },
      })
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    deptReadonly.unmount();

    // HostDepartmentSelectField single select (DepartmentSelect)
    const deptSingle = render(
      h(HostDepartmentSelectField, {
        value: 'dept_tech',
        onChange: (v) => { deptVal = v; },
      })
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    const dTrigger = deptSingle.container.querySelector('div[class*="cursor-pointer"]');
    if (dTrigger) {
      act(() => { dTrigger.click(); });
      const devOption = Array.from(deptSingle.container.querySelectorAll('div[class*="cursor-pointer"]')).find((el) =>
        el.textContent?.includes('开发') || el.textContent?.includes('技术'),
      );
      if (devOption) act(() => { devOption.click(); });
    }
    deptSingle.unmount();

    // HostDepartmentSelectField multiple select (DepartmentSelect)
    const deptMulti = render(
      h(HostDepartmentSelectField, {
        value: ['dept_tech'],
        field: { multiple: true },
        onChange: (v) => { deptVal = v; },
      })
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    const dClearBtn = deptMulti.container.querySelector('button[title]');
    if (dClearBtn) {
      act(() => { dClearBtn.click(); });
    }
    deptMulti.unmount();

    // registerAdminCustomFields
    resetAdminCustomFields();
    const regHostFields = {};
    globalThis.window.registerHostFormField = (type, def) => {
      regHostFields[type] = def;
    };
    registerAdminCustomFields();
    registerAdminCustomFields(); // duplicate call guard
    assert.ok(regHostFields.userSelect);
    assert.ok(regHostFields.deptSelect);

    const userDiv = document.createElement('div');
    const userM = regHostFields.userSelect.mount(userDiv, { value: 'u1', onChange: () => {} });
    userM.update({ value: 'u2', onChange: () => {} });
    userM.unmount();

    const deptDiv = document.createElement('div');
    const deptM = regHostFields.deptSelect.mount(deptDiv, { value: 'd1', onChange: () => {} });
    deptM.update({ value: 'd2', onChange: () => {} });
    deptM.unmount();
    resetAdminCustomFields();

    // registerAdminCustomForms
    resetAdminCustomForms();
    delete globalThis.window.registerHostForm;
    await registerAdminCustomForms(); // line 214 branch

    const regForms = {};
    globalThis.window.registerHostForm = (key, def) => {
      regForms[key] = def;
    };
    await registerAdminCustomForms();
    await registerAdminCustomForms(); // duplicate call guard (line 210)

    // SudoApplyForm apply & view
    let sudoVal = { reason: '紧急处理生产缺陷', requestedMinutes: 30 };
    const sudoApply = render(
      h(SudoApplyForm, {
        context: { usage: 'apply' },
        value: sudoVal,
        onChange: (v) => { sudoVal = v; },
      })
    );
    const sudoTa = sudoApply.container.querySelector('textarea');
    if (sudoTa) {
      act(() => {
        sudoTa.value = '紧急修复线上网络故障';
        sudoTa.dispatchEvent(new Event('change', { bubbles: true }));
      });
    }
    const sudoMin = sudoApply.container.querySelector('input[type="number"]');
    if (sudoMin) {
      act(() => {
        sudoMin.value = '45';
        sudoMin.dispatchEvent(new Event('change', { bubbles: true }));
      });
    }
    sudoApply.unmount();

    // SudoApplyForm readonly & targetTenant non-platform
    const sudoView = render(
      h(SudoApplyForm, {
        context: { usage: 'view' },
        value: { reason: '', targetTenantId: 't_demo', requestedMinutes: null },
        readonly: true,
        onChange: () => {},
      })
    );
    sudoView.unmount();

    // CustomLeaveForm apply & view
    let leaveVal = { days: 2, reason: '个人事假' };
    const leaveApply = render(
      h(CustomLeaveForm, {
        context: { usage: 'apply' },
        value: leaveVal,
        onChange: (v) => { leaveVal = v; },
      })
    );
    const leaveDays = leaveApply.container.querySelector('input[type="number"]');
    if (leaveDays) {
      act(() => {
        leaveDays.value = '3';
        leaveDays.dispatchEvent(new Event('change', { bubbles: true }));
      });
    }
    const leaveTa = leaveApply.container.querySelector('textarea');
    if (leaveTa) {
      act(() => {
        leaveTa.value = '家庭事务请假';
        leaveTa.dispatchEvent(new Event('change', { bubbles: true }));
      });
    }
    leaveApply.unmount();

    // CustomLeaveForm readonly
    const leaveView = render(
      h(CustomLeaveForm, {
        context: { usage: 'view' },
        value: { days: 1, reason: '调休' },
        readonly: true,
        onChange: () => {},
      })
    );
    leaveView.unmount();

    // Test mount & prepareSubmit on registered forms
    for (const key of ['sudo_apply', 'custom_leave_flow', 'leave_apply_demo', 'leave_hr_demo']) {
      const def = regForms[key];
      assert.ok(def, `Form ${key} should be registered`);
      const c = document.createElement('div');
      const m = def.mount(c, {
        context: { usage: 'apply' },
        value: { reason: '申请临时运维提权合规验证', requestedMinutes: 30, days: 2, requestedDays: 2, hrApprovedDays: 2 },
        onChange: () => {},
      });
      assert.equal(m.handle.prepareSubmit('agree').ok, true);
      assert.equal(m.handle.prepareSubmit('reject').ok, true);
      m.handle.update({
        context: { usage: 'view' },
        value: { requestedDays: 3, days: 3 },
        readonly: true,
        onChange: () => {},
      });
      m.unmount();
    }

    // Test error validations in prepareSubmit
    // 1) sudo_apply errors
    {
      const c = document.createElement('div');
      const mEmpty = regForms['sudo_apply'].mount(c, { context: { usage: 'apply' }, value: { reason: '' }, onChange: () => {} });
      assert.equal(mEmpty.handle.prepareSubmit('agree').ok, false);
      mEmpty.unmount();
      const mShort = regForms['sudo_apply'].mount(c, { context: { usage: 'apply' }, value: { reason: '短原因' }, onChange: () => {} });
      assert.equal(mShort.handle.prepareSubmit('agree').ok, false);
      mShort.unmount();
    }
    // 2) custom_leave_flow errors
    {
      const c = document.createElement('div');
      const mZero = regForms['custom_leave_flow'].mount(c, { context: { usage: 'apply' }, value: { days: 0, reason: '事假' }, onChange: () => {} });
      assert.equal(mZero.handle.prepareSubmit('agree').ok, false);
      mZero.unmount();
      const mNoReason = regForms['custom_leave_flow'].mount(c, { context: { usage: 'apply' }, value: { days: 2, reason: '' }, onChange: () => {} });
      assert.equal(mNoReason.handle.prepareSubmit('agree').ok, false);
      mNoReason.unmount();
    }
    // 3) leave_apply_demo errors
    {
      const c = document.createElement('div');
      const mZero = regForms['leave_apply_demo'].mount(c, { context: { usage: 'apply' }, value: { requestedDays: 0, reason: '事假' }, onChange: () => {} });
      assert.equal(mZero.handle.prepareSubmit('agree').ok, false);
      mZero.unmount();
      const mNoReason = regForms['leave_apply_demo'].mount(c, { context: { usage: 'apply' }, value: { requestedDays: 2, reason: '' }, onChange: () => {} });
      assert.equal(mNoReason.handle.prepareSubmit('agree').ok, false);
      mNoReason.unmount();
    }
    resetAdminCustomForms();
  }

  // =========================================================================
  // 9. Task Governance: TaskReassignModal (100% coverage)
  // =========================================================================
  {
    // Step 1: submit without target user -> error
    const r1 = render(
      h(TaskReassignModal, {
        open: true,
        tasks: [{ id: 't1', name: 'Task 1', businessKey: 'BK01', assignee: 'u1', assigneeName: 'Alice' }],
        onOpenChange: () => {},
        onSuccess: () => {},
      })
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    const rConfirm = () => Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('确认改派') || b.textContent?.includes('Confirm Reassign'));
    await act(async () => {
      rConfirm()?.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    assert.ok(document.body.textContent?.includes('请选择改派接收人') || document.body.textContent?.includes('Select User'));
    r1.unmount();

    // Step 2: submit without reason -> error
    const r2 = render(
      h(TaskReassignModal, {
        open: true,
        tasks: [{ id: 't1', name: 'Task 1', assignee: 'u1' }],
        initialTargetUserId: 'user_new',
        onOpenChange: () => {},
        onSuccess: () => {},
      })
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    await act(async () => {
      rConfirm()?.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    assert.ok(document.body.textContent?.includes('至少 5 个字符'));
    r2.unmount();

    // Step 3: valid submit with batch tasks
    let rSuccess = false;
    let rClosed = false;
    const r3 = render(
      h(TaskReassignModal, {
        open: true,
        tasks: [
          { id: 't1', name: 'Task 1', assignee: 'u1' },
          { id: 't2', name: 'Task 2', candidateCount: 2 },
        ],
        initialTargetUserId: 'user_new',
        initialReason: '员工离职正常改派审批',
        onOpenChange: (op) => { if (!op) rClosed = true; },
        onSuccess: () => { rSuccess = true; },
      })
    );
    await act(async () => {
      rConfirm()?.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    assert.equal(rSuccess, true);
    assert.equal(rClosed, true);
    r3.unmount();

    // Step 4: API failure
    apiClient.post = async () => { throw new Error('Reassign lock conflict'); };
    const r4 = render(
      h(TaskReassignModal, {
        open: true,
        tasks: [{ id: 't1', name: 'Task 1' }],
        initialTargetUserId: 'user_new',
        initialReason: '员工离职正常改派审批',
        onOpenChange: () => {},
        onSuccess: () => {},
      })
    );
    await act(async () => {
      rConfirm()?.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    assert.ok(document.body.textContent?.includes('Reassign lock conflict'));
    const cancelBtn = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('取消'));
    if (cancelBtn) act(() => cancelBtn.click());
    r4.unmount();
    apiClient.post = async () => ({ code: 0, data: { success: true } });
  }

  // =========================================================================
  // 10. Task Governance: TaskUrgeModal (100% coverage)
  // =========================================================================
  {
    // Single task cooling down
    const uCool = render(
      h(TaskUrgeModal, {
        open: true,
        tasks: [{ id: 'tc1', name: 'Cooling Task', urgingCooldownRemainingSeconds: 300 }],
        onOpenChange: () => {},
        onSuccess: () => {},
      })
    );
    assert.ok(document.body.textContent?.includes('频控防骚扰保护中'));
    const uCoolBtn = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('推送催办') || b.textContent?.includes('催办'));
    if (uCoolBtn) {
      act(() => uCoolBtn.click());
      assert.ok(document.body.textContent?.includes('防骚扰保护期'));
    }
    uCool.unmount();

    // Single task normal submit
    let uSuccess = false;
    let uClosed = false;
    const uNorm = render(
      h(TaskUrgeModal, {
        open: true,
        tasks: [{ id: 'tn1', name: 'Normal Task', stayDurationHours: 85, urgingCooldownRemainingSeconds: 0 }],
        onOpenChange: (op) => { if (!op) uClosed = true; },
        onSuccess: () => { uSuccess = true; },
      })
    );
    const chkEscalate = document.body.querySelector('input[type="checkbox"], button[role="checkbox"]');
    if (chkEscalate) act(() => chkEscalate.click());
    const uTa = document.body.querySelector('textarea');
    if (uTa) {
      act(() => {
        uTa.value = '请尽快审批该任务';
        uTa.dispatchEvent(new Event('input', { bubbles: true }));
      });
    }
    const uSub = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('推送催办') || b.textContent?.includes('催办'));
    if (uSub) {
      await act(async () => {
        uSub.click();
        await new Promise((r) => setTimeout(r, 20));
      });
      assert.equal(uSuccess, true);
      assert.equal(uClosed, true);
    }
    uNorm.unmount();

    // Batch mode with cooling skip & partial failure
    let urgedTaskCount = 0;
    apiClient.post = async (url) => {
      if (url.includes('/urge')) {
        urgedTaskCount++;
        if (urgedTaskCount >= 2) throw new Error('Urge network timeout');
      }
      return { code: 0, data: { success: true } };
    };

    const uBatch = render(
      h(TaskUrgeModal, {
        open: true,
        tasks: [
          { id: 'tb1', name: 'Batch 1', stayDurationHours: 100, urgingCooldownRemainingSeconds: 120 },
          { id: 'tb2', name: 'Batch 2', stayDurationHours: 80, urgingCooldownRemainingSeconds: 0 },
          { id: 'tb3', name: 'Batch 3', stayDurationHours: 75, urgingCooldownRemainingSeconds: 0 },
          { id: 'tb4', name: 'Batch 4', stayDurationHours: 75, urgingCooldownRemainingSeconds: 0 },
        ],
        onOpenChange: () => {},
        onSuccess: () => {},
      })
    );
    const uBatchSub = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('批量推送') || b.textContent?.includes('推送') || b.textContent?.includes('催办'));
    if (uBatchSub) {
      await act(async () => {
        uBatchSub.click();
        await new Promise((r) => setTimeout(r, 40));
      });
      assert.ok(document.body.textContent?.includes('本次处理清单'));
    }
    uBatch.unmount();
    apiClient.post = async () => ({ code: 0, data: { success: true } });
  }

  // =========================================================================
  // 11. Task Governance: DelegationRuleModal & DelegationRules (100% coverage)
  // =========================================================================
  {
    // DelegationRuleModal: same delegator & delegatee
    const d1 = render(
      h(DelegationRuleModal, {
        open: true,
        initialDelegatorId: 'del_1',
        initialDelegateeId: 'del_1',
        initialReason: 'Delegation test',
        onOpenChange: () => {},
        onSuccess: () => {},
      })
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    const dSub = () => Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('保存') || b.textContent?.includes('确定'));
    act(() => dSub()?.click());
    assert.ok(document.body.textContent?.includes('委托人与受托人不能为同一人'));
    d1.unmount();

    // DelegationRuleModal: edit mode with CATEGORY
    let dSuccess = false;
    let dClosed = false;
    const d2 = render(
      h(DelegationRuleModal, {
        open: true,
        editingRule: {
          id: 'rule_edit_1',
          delegatorId: 'del_1',
          delegatorName: 'Alice',
          delegateeId: 'del_2',
          delegateeName: 'Bob',
          status: 'ACTIVE',
          scopeType: 'CATEGORY',
          scopeValues: ['finance'],
          startTime: '2026-01-01T00:00:00Z',
          endTime: '2026-12-31T00:00:00Z',
          reason: '出差代理',
        },
        onOpenChange: (op) => { if (!op) dClosed = true; },
        onSuccess: () => { dSuccess = true; },
      })
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
      dSub()?.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    assert.equal(dSuccess, true);
    assert.equal(dClosed, true);
    d2.unmount();

    // DelegationRules: admin view & personal view
    const drAdmin = render(h(DelegationRules, { selfOnly: false }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    const drBtns = Array.from(drAdmin.container.querySelectorAll('button'));
    drBtns.forEach((b) => act(() => b.click()));
    const drInput = drAdmin.container.querySelector('input');
    if (drInput) {
      act(() => {
        drInput.value = 'Alice';
        drInput.dispatchEvent(new Event('input', { bubbles: true }));
        drInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      });
    }
    drAdmin.unmount();

    const drSelf = render(h(DelegationRules, { selfOnly: true }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    const drSelfBtns = Array.from(drSelf.container.querySelectorAll('button'));
    drSelfBtns.forEach((b) => act(() => b.click()));
    drSelf.unmount();
  }

  // =========================================================================
  // 12. Task Governance: HandoffConsole, HandoffDetailDialog & HandoffWizardSheet (100% coverage)
  // =========================================================================
  {
    // HandoffDetailDialog with asset items
    const hDetail = render(
      h(HandoffDetailDialog, {
        open: true,
        batch: {
          id: 'hb_1',
          batchNo: 'HB20260101001',
          sourceUserName: 'Alice',
          sourceUserCode: 'alice_01',
          targetUserName: 'Bob',
          targetUserCode: 'bob_01',
          totalTasksCount: 3,
          totalInstancesCount: 1,
          status: 'COMPLETED',
          createdAt: '2026-01-01',
        },
        onOpenChange: () => {},
      })
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    const dTabs = Array.from(document.body.querySelectorAll('button[role="tab"], button'));
    dTabs.forEach((t) => act(() => t.click()));
    hDetail.unmount();

    // HandoffWizardSheet walking through 4 steps
    // Step 1: without user -> error
    const hWizard1 = render(
      h(HandoffWizardSheet, {
        open: true,
        onOpenChange: () => {},
        onSuccess: () => {},
      })
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    const wNext = () => Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('下一步') || b.textContent?.includes('智能扫描'));
    act(() => wNext()?.click());
    assert.ok(document.body.textContent?.includes('请选择离职或调岗移交员工'));
    hWizard1.unmount();

    // Full multi-step success flow
    let wizSuccess = false;
    let wizClosed = false;
    const hWizard = render(
      h(HandoffWizardSheet, {
        open: true,
        initialSourceUserId: 'u_src_1',
        initialTargetUserId: 'u_tgt_1',
        initialReason: '员工调岗全面交接手续核准完成',
        onOpenChange: (op) => { if (!op) wizClosed = true; },
        onSuccess: () => { wizSuccess = true; },
      })
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    // Scan assets -> step 2
    await act(async () => {
      wNext()?.click();
      await new Promise((r) => setTimeout(r, 40));
    });

    // Step 2 -> step 3
    const step2Next = () => Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('指定接收策略'));
    await act(async () => {
      step2Next()?.click();
      await new Promise((r) => setTimeout(r, 30));
    });

    // Step 3 -> step 4
    const step3Next = () => Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('确认清单'));
    await act(async () => {
      step3Next()?.click();
      await new Promise((r) => setTimeout(r, 30));
    });

    // Step 4: execute handoff
    const step4Exec = () => Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('立即执行原子交接'));
    await act(async () => {
      step4Exec()?.click();
      await new Promise((r) => setTimeout(r, 40));
    });
    assert.equal(wizSuccess, true);
    assert.equal(wizClosed, true);
    hWizard.unmount();

    // HandoffConsole
    const hConsole = render(h(HandoffConsole));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    const cBtns = Array.from(hConsole.container.querySelectorAll('button'));
    cBtns.forEach((b) => act(() => b.click()));
    const cInput = hConsole.container.querySelector('input');
    if (cInput) {
      act(() => {
        cInput.value = 'HB2026';
        cInput.dispatchEvent(new Event('input', { bubbles: true }));
        cInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      });
    }
    hConsole.unmount();
  }

  // =========================================================================
  // 13. Task Governance: PendingTaskList & TaskGovernancePage (100% coverage)
  // =========================================================================
  {
    const pList = render(h(PendingTaskList));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    // Toggle row checkboxes & select all
    const chks = Array.from(pList.container.querySelectorAll('button[role="checkbox"], input[type="checkbox"]'));
    chks.forEach((c) => act(() => c.click()));

    // Filter tabs
    const fTabs = Array.from(pList.container.querySelectorAll('button')).filter((b) =>
      b.textContent?.includes('小时') || b.textContent?.includes('全部待办')
    );
    fTabs.forEach((t) => act(() => t.click()));

    // Search input
    const pInput = pList.container.querySelector('input');
    if (pInput) {
      act(() => {
        pInput.value = '采购';
        pInput.dispatchEvent(new Event('input', { bubbles: true }));
      });
    }

    // Action buttons (single urge, single reassign)
    const rowBtns = Array.from(pList.container.querySelectorAll('button'));
    const urgeBtn = rowBtns.find((b) => b.textContent?.includes('催办'));
    if (urgeBtn) act(() => urgeBtn.click());
    const reassignBtn = rowBtns.find((b) => b.textContent?.includes('改派'));
    if (reassignBtn) act(() => reassignBtn.click());

    pList.unmount();

    // TaskGovernancePage with tabs and KPI card clicks
    const govPage = render(h(TaskGovernancePage));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    // KPI cards click
    const cards = Array.from(govPage.container.querySelectorAll('div[class*="cursor-pointer"]'));
    cards.forEach((c) => act(() => c.click()));

    // Tabs switch: handoff, delegation, tasks
    const govTabs = Array.from(govPage.container.querySelectorAll('button[role="tab"], button'));
    const hTab = govTabs.find((b) => b.textContent?.includes('离职人员在途交接'));
    if (hTab) act(() => hTab.click());
    const dTab = govTabs.find((b) => b.textContent?.includes('代理委托'));
    if (dTab) act(() => dTab.click());
    const tTab = govTabs.find((b) => b.textContent?.includes('待办治理'));
    if (tTab) act(() => tTab.click());

    // Refresh all button
    const rfGov = govTabs.find((b) => b.textContent?.includes('刷新'));
    if (rfGov) act(() => rfGov.click());

    govPage.unmount();
  }

  // =========================================================================
  // 14. BpmnEmbed component & createBpmnWcPage (100% coverage)
  // =========================================================================
  {
    let navPath = '';
    const onAdminNav = (e) => { navPath = e.detail?.path || ''; };
    window.addEventListener('admin:navigate', onAdminNav);

    const embed = render(
      h(BpmnEmbed, {
        tag: 'stm-bpmn-process-manage',
        attributes: {
          'user-id': 'u_embed_1',
          'process-key': 'proc_leave',
        },
        properties: {
          customHostHandler: () => 'host-ok',
        },
      })
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 40));
    });

    // Dispatch stm-nav with all query params
    act(() => {
      window.dispatchEvent(
        new CustomEvent('stm-nav', {
          detail: {
            path: '/bpm/manage',
            tab: 'jobs',
            jobId: 'job_123',
            incidentId: 'inc_456',
            instanceId: 'inst_789',
            procInstId: 'pi_001',
            activityId: 'act_002',
            planId: 'plan_003',
            batchId: 'batch_004',
            sourceDefId: 's_005',
            targetDefId: 't_006',
          },
        })
      );
    });
    assert.ok(navPath.includes('jobId=job_123'));
    assert.ok(navPath.includes('incidentId=inc_456'));

    // Unknown stm-nav path
    act(() => {
      window.dispatchEvent(
        new CustomEvent('stm-nav', {
          detail: { path: '/unknown/custom-path' },
        })
      );
    });
    assert.equal(navPath, '/unknown/custom-path');

    // customRequest adapter test
    const wcEl = embed.container.querySelector('stm-bpmn-process-manage');
    if (wcEl && wcEl.customRequest) {
      assert.equal(wcEl.customRequest.skipBuiltinRefresh, true);
      const headers = typeof wcEl.customRequest.headers === 'function' ? wcEl.customRequest.headers() : wcEl.customRequest.headers;
      assert.ok(headers);
      const ctx = { url: '/api/test', init: {} };
      wcEl.customRequest.requestInterceptor?.(ctx);
      assert.ok(ctx.init);
    }

    embed.unmount();
    window.removeEventListener('admin:navigate', onAdminNav);

    // createBpmnWcPage helper
    const PageComp = createBpmnWcPage('stm-bpmn-my-todo', {});
    const pageInst = render(h(PageComp));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    pageInst.unmount();
  }

  // =========================================================================
  // 15. PaginationBar Complete Branches
  // =========================================================================
  {
    let changedPage = 0;
    let changedSize = 0;
    const pag = render(
      h(PaginationBar, {
        page: 1,
        pageSize: 10,
        total: 55,
        onPageChange: (p) => { changedPage = p; },
        onPageSizeChange: (s) => { changedSize = s; },
      }),
    );
    const btns = pag.container.querySelectorAll('button');
    const nextBtn = Array.from(btns).find((b) => b.querySelector('svg.lucide-chevron-right'));
    if (nextBtn) {
      act(() => { nextBtn.click(); });
      assert.equal(changedPage, 2);
    }
    const selectTrigger = pag.container.querySelector('[role="combobox"]');
    if (selectTrigger) {
      act(() => { selectTrigger.click(); });
    }
    pag.unmount();

    const pagSimple = render(
      h(PaginationBar, {
        page: 2,
        pageSize: 10,
        total: 55,
        onPageChange: (p) => { changedPage = p; },
      }),
    );
    const prevBtn = Array.from(pagSimple.container.querySelectorAll('button')).find((b) => b.querySelector('svg.lucide-chevron-left'));
    if (prevBtn) {
      act(() => { prevBtn.click(); });
      assert.equal(changedPage, 1);
    }
    pagSimple.unmount();
  }

  // =========================================================================
  // 16. HeaderTodoBadge Complete Branches
  // =========================================================================
  {
    const origFetch = globalThis.fetch;
    globalThis.fetch = async () => ({
      ok: false,
      json: async () => ({}),
    });
    const badgeErr = render(h(HeaderTodoBadge, { initialCount: 5 }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    assert.ok(badgeErr.container.textContent?.includes('5'));
    badgeErr.unmount();

    let sseHandler = null;
    const sseClientMock = {
      subscribe: (evt, handler) => {
        sseHandler = handler;
        return () => {};
      },
    };
    globalThis.fetch = async () => ({
      ok: true,
      json: async () => ({ todoCount: 8 }),
    });
    const badgeSse = render(h(HeaderTodoBadge, { initialCount: 3, sseClient: sseClientMock }));
    await act(async () => {
      sseHandler?.({ todoCount: 8 });
      await new Promise((r) => setTimeout(r, 20));
    });
    badgeSse.unmount();
    globalThis.fetch = origFetch;
  }

  // =========================================================================
  // 17. TaskReassignModal Complete Branches
  // =========================================================================
  {
    let modalOpen = true;
    const tasks = [
      { id: 't1', name: '审批任务1', stayDurationHours: 10 },
      { id: 't2', name: '审批任务2', stayDurationHours: 80 },
    ];
    const modal = render(
      h(TaskReassignModal, {
        open: modalOpen,
        onOpenChange: (o) => { modalOpen = o; },
        tasks,
        onSuccess: () => {},
        initialSourceUserId: '',
        initialTargetUserId: '',
        initialReason: '',
      }),
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    const confirmBtn = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('确认改派'));
    if (confirmBtn) {
      await act(async () => { confirmBtn.click(); });
      assert.ok(document.body.textContent?.includes('请选择改派接收人'));
    }
    modal.unmount();

    const modalShort = render(
      h(TaskReassignModal, {
        open: true,
        onOpenChange: () => {},
        tasks,
        onSuccess: () => {},
        initialTargetUserId: 'u_target_1',
        initialReason: '短',
      }),
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    const confirmShort = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('确认改派'));
    if (confirmShort) {
      await act(async () => { confirmShort.click(); });
      assert.ok(document.body.textContent?.includes('请输入改派原因'));
    }
    modalShort.unmount();

    apiClient.post = async (url) => {
      if (url.includes('/reassign')) {
        const err = new Error('');
        err.message = '';
        throw err;
      }
      return {};
    };
    const modalFail = render(
      h(TaskReassignModal, {
        open: true,
        onOpenChange: () => {},
        tasks,
        onSuccess: () => {},
        initialTargetUserId: 'u_target_1',
        initialReason: '因岗位调动工作全面移交',
      }),
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    const confirmFail = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('确认改派'));
    if (confirmFail) {
      await act(async () => { confirmFail.click(); });
      assert.ok(document.body.textContent?.includes('改派操作执行失败'));
    }
    modalFail.unmount();
  }

  // =========================================================================
  // 18. TaskUrgeModal Complete Branches
  // =========================================================================
  {
    const singleCoolingTask = {
      id: 't_cool',
      name: '冷却中任务',
      urgingCooldownRemainingSeconds: 300,
      stayDurationHours: 10,
      stayDurationDesc: '10 小时',
    };
    const urgeCool = render(
      h(TaskUrgeModal, {
        open: true,
        onOpenChange: () => {},
        tasks: [singleCoolingTask],
        onSuccess: () => {},
      }),
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    const urgeBtn = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('立即发送催办') || b.textContent?.includes('催办'));
    if (urgeBtn) {
      await act(async () => { urgeBtn.click(); });
      assert.ok(document.body.textContent?.includes('保护期') || document.body.textContent?.includes('分钟'));
    }
    urgeCool.unmount();

    const batchTasks = [
      { id: 't_b1', name: '严重滞留任务1', urgingCooldownRemainingSeconds: 0, stayDurationHours: 80, stayDurationDesc: '80 小时' },
      { id: 't_b2', name: '冷却跳过任务2', urgingCooldownRemainingSeconds: 120, stayDurationHours: 20, stayDurationDesc: '20 小时' },
    ];
    let urgedTaskIds = [];
    apiClient.post = async (url, data) => {
      if (url.includes('/urge')) {
        urgedTaskIds.push(data.taskId);
        return { success: true };
      }
      return {};
    };
    const urgeBatch = render(
      h(TaskUrgeModal, {
        open: true,
        onOpenChange: () => {},
        tasks: batchTasks,
        onSuccess: () => {},
      }),
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    const escalateCheckbox = Array.from(document.body.querySelectorAll('button[role="checkbox"]')).find((c) =>
      c.parentElement?.textContent?.includes('越级升级'),
    );
    if (escalateCheckbox) {
      await act(async () => { escalateCheckbox.click(); });
    }
    const batchSendBtn = Array.from(document.body.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('立即发送催办') || b.textContent?.includes('确认催办'),
    );
    if (batchSendBtn) {
      await act(async () => { batchSendBtn.click(); });
      assert.ok(urgedTaskIds.includes('t_b1'));
    }
    urgeBatch.unmount();

    apiClient.post = async (url) => {
      if (url.includes('/urge')) {
        throw new Error('网络波动催办发送失败');
      }
      return {};
    };
    const urgeErrBatch = render(
      h(TaskUrgeModal, {
        open: true,
        onOpenChange: () => {},
        tasks: [{ id: 't_err', name: '报错任务', urgingCooldownRemainingSeconds: 0, stayDurationHours: 10 }],
        onSuccess: () => {},
      }),
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    const errSendBtn = Array.from(document.body.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('立即发送催办') || b.textContent?.includes('确认催办'),
    );
    if (errSendBtn) {
      await act(async () => { errSendBtn.click(); });
      assert.ok(document.body.textContent?.includes('失败'));
    }
    urgeErrBatch.unmount();
  }

  // =========================================================================
  // 19. PendingTaskList Complete Branches
  // =========================================================================
  {
    const mockTasks = [
      {
        id: 'pt_1',
        name: '采购审批单审批',
        processDefinitionKey: 'proc_buy',
        assignee: 'u1',
        assigneeName: '张三',
        stayDurationHours: 30,
        stayDurationDesc: '30 小时',
        stalenessLevel: 'WARN_24H',
        urgingCooldownRemainingSeconds: 0,
      },
      {
        id: 'pt_2',
        name: '财务复核',
        processDefinitionKey: 'proc_fin',
        assignee: 'u2',
        assigneeName: '李四',
        stayDurationHours: 80,
        stayDurationDesc: '80 小时',
        stalenessLevel: 'CRITICAL_72H',
        urgingCooldownRemainingSeconds: 150,
      },
    ];
    apiClient.get = async (url) => {
      if (url.includes('/task/pending')) {
        return {
          items: mockTasks,
          total: 2,
          page: 1,
          pageSize: 20,
          counts: { total: 2, warn24h: 1, alert48h: 0, critical72h: 1 },
        };
      }
      return {};
    };

    const taskList = render(h(PendingTaskList, { refreshKey: 1 }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    assert.ok(taskList.container.textContent?.includes('采购审批单审批'));

    const checkboxes = taskList.container.querySelectorAll('button[role="checkbox"]');
    if (checkboxes.length > 0) {
      await act(async () => { checkboxes[0].click(); });
      await act(async () => { checkboxes[1].click(); });
    }

    const searchInput = taskList.container.querySelector('input[placeholder*="搜索"]');
    if (searchInput) {
      act(() => {
        searchInput.value = '采购';
        searchInput.dispatchEvent(new Event('input', { bubbles: true }));
        searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      });
    }

    const urgeBtns = Array.from(taskList.container.querySelectorAll('button')).filter((b) =>
      b.textContent?.includes('催办') || b.textContent?.includes('冷却中'),
    );
    if (urgeBtns.length > 0) {
      await act(async () => { urgeBtns[0].click(); });
    }

    taskList.unmount();
  }

  // =========================================================================
  // 20. DelegationRules & DelegationRuleModal Complete Branches
  // =========================================================================
  {
    const mockRules = [
      {
        id: 'rule_1',
        delegatorId: 'del_1',
        delegatorName: '王五',
        delegateeId: 'tgt_1',
        delegateeName: '赵六',
        scopeType: 'ALL',
        status: 'ACTIVE',
        dynamicStatus: 'ACTIVE',
        startTime: '2026-11-20T00:00:00Z',
        endTime: '2026-11-30T00:00:00Z',
        reason: '出差全权交接',
      },
      {
        id: 'rule_2',
        delegatorId: 'del_1',
        delegateeId: 'tgt_2',
        scopeType: 'CATEGORY',
        scopeValues: ['finance', 'hr'],
        status: 'DISABLED',
        dynamicStatus: 'DISABLED',
        startTime: '2026-11-01T00:00:00Z',
        endTime: '2026-11-10T00:00:00Z',
      },
      {
        id: 'rule_3',
        delegatorId: 'del_1',
        delegateeId: 'tgt_3',
        scopeType: 'PROCESS',
        scopeValues: ['leave_flow'],
        excludedProcessKeys: ['salary_flow'],
        status: 'ACTIVE',
        dynamicStatus: 'EXPIRED',
        startTime: '2026-10-01T00:00:00Z',
        endTime: '2026-10-10T00:00:00Z',
      },
      {
        id: 'rule_4',
        delegatorId: 'del_1',
        delegateeId: 'tgt_4',
        scopeType: 'ALL',
        status: 'ACTIVE',
        dynamicStatus: 'PENDING',
        startTime: '2026-12-01T00:00:00Z',
        endTime: '2026-12-10T00:00:00Z',
      },
    ];

    apiClient.get = async (url) => {
      if (url.includes('/delegation/rules') || url.includes('/delegation/my-rules')) {
        return { items: mockRules, total: 4 };
      }
      if (url.includes('/defs/launchable')) {
        return [{ procDefKey: 'salary_flow', name: '薪资调整流程' }, { procDefKey: 'leave_flow', name: '请假流程' }];
      }
      return {};
    };

    let updatedStatus = null;
    let deletedRuleId = null;
    apiClient.put = async (url, data) => {
      if (url.includes('/status')) updatedStatus = data?.status || 'UPDATED';
      return { success: true };
    };
    apiClient.delete = async (url) => {
      deletedRuleId = url;
      return { success: true };
    };

    const origConfirm = globalThis.confirm;
    globalThis.confirm = () => true;
    window.confirm = () => true;

    const delRulesSelf = render(h(DelegationRules, { selfOnly: true }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 40));
    });
    assert.ok(delRulesSelf.container.textContent?.includes('王五') || delRulesSelf.container.textContent?.includes('生效中'));

    const actionBtns = delRulesSelf.container.querySelectorAll('button');
    for (const b of actionBtns) {
      if (b.title?.includes('停用') || b.title?.includes('启用') || b.querySelector('svg.lucide-power-off, svg.lucide-power')) {
        await act(async () => {
          b.click();
          await new Promise((r) => setTimeout(r, 20));
        });
      }
      if (b.title?.includes('删除') || b.className?.includes('text-destructive') || b.querySelector('svg.lucide-trash-2')) {
        await act(async () => {
          b.click();
          await new Promise((r) => setTimeout(r, 20));
        });
      }
    }
    await act(async () => {
      await new Promise((r) => setTimeout(r, 40));
    });
    assert.ok(deletedRuleId);

    delRulesSelf.unmount();
    globalThis.confirm = origConfirm;

    let modalSaved = false;
    const modalMissing = render(
      h(DelegationRuleModal, {
        open: true,
        onOpenChange: () => {},
        selfOnly: true,
        onSuccess: () => { modalSaved = true; },
        initialDelegateeId: '',
      }),
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    const saveBtn = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('保存') || b.textContent?.includes('确定'));
    if (saveBtn) {
      await act(async () => { saveBtn.click(); });
      assert.ok(document.body.textContent?.includes('请选择受托人'));
    }
    modalMissing.unmount();

    apiClient.post = async () => ({ success: true });
    const modalValid = render(
      h(DelegationRuleModal, {
        open: true,
        onOpenChange: () => {},
        selfOnly: false,
        onSuccess: () => { modalSaved = true; },
        initialDelegatorId: 'del_1',
        initialDelegateeId: 'tgt_2',
        initialScopeType: 'ALL',
        initialReason: '出差一周工作全权委托交接',
      }),
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    const saveValid = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('保存') || b.textContent?.includes('确定'));
    if (saveValid) {
      await act(async () => { saveValid.click(); });
      assert.equal(modalSaved, true);
    }
    modalValid.unmount();
  }

  // =========================================================================
  // 21. HandoffConsole, HandoffDetailDialog & HandoffWizardSheet
  // =========================================================================
  {
    const mockBatches = [
      {
        id: 'batch_1',
        batchNo: 'HO-20261124-001',
        sourceUserId: 's1',
        sourceUserName: '离职员工张三',
        sourceUserCode: 'zhangsan',
        targetUserId: 't1',
        targetUserName: '接手人李四',
        targetUserCode: 'lisi',
        totalTasksCount: 3,
        totalInstancesCount: 2,
        status: 'COMPLETED',
        createdAt: '2026-11-24T00:00:00Z',
      },
    ];
    const mockBatchItems = [
      {
        id: 'item_1',
        assetType: 'TASK',
        processDefinitionKey: 'proc_leave',
        taskName: '请假初审',
        targetUserName: '李四',
        targetUserCode: 'lisi',
        previousState: '待审批',
        resultStatus: 'SUCCESS',
      },
      {
        id: 'item_2',
        assetType: 'CANDIDATE',
        processDefinitionKey: 'proc_fin',
        taskName: '财务候选复核',
        targetUserName: null,
        targetUserCode: 'lisi',
        resultStatus: 'FAILED',
      },
      {
        id: 'item_3',
        assetType: 'INSTANCE',
        processDefinitionKey: 'proc_admin',
        procInstId: 'inst_admin_1',
        resultStatus: 'SUCCESS',
      },
    ];

    apiClient.get = async (url) => {
      if (url.includes('/items')) {
        return mockBatchItems;
      }
      if (url.includes('/handoff/batches')) {
        return { items: mockBatches, total: 1 };
      }
      return {};
    };

    const handoffConsole = render(h(HandoffConsole));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    assert.ok(handoffConsole.container.textContent?.includes('HO-20261124-001'));

    const detailBtn = Array.from(handoffConsole.container.querySelectorAll('button')).find((b) => b.textContent?.includes('详情'));
    if (detailBtn) {
      await act(async () => { detailBtn.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      assert.ok(document.body.textContent?.includes('交接资产明细快照'));
    }
    handoffConsole.unmount();

    const nullDialog = render(h(HandoffDetailDialog, { open: true, onOpenChange: () => {}, batch: null }));
    assert.equal(nullDialog.container.firstChild, null);
    nullDialog.unmount();
  }

  // =========================================================================
  // 22. TaskGovernancePage Complete Tabs & Stats Rejection
  // =========================================================================
  {
    apiClient.get = async (url) => {
      if (url.includes('/task/pending')) return { counts: { total: 12, warn24h: 3, alert48h: 2, critical72h: 1 }, total: 12 };
      if (url.includes('/handoff/batches')) return { total: 5 };
      if (url.includes('/delegation/rules')) return { total: 8 };
      return {};
    };
    const govPage = render(h(TaskGovernancePage));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 40));
    });
    assert.ok(govPage.container.textContent?.includes('12'));

    const tabs = govPage.container.querySelectorAll('[role="tab"]');
    for (const tab of tabs) {
      await act(async () => { tab.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    }
    govPage.unmount();

    apiClient.get = async () => { throw new Error('Stats failure'); };
    const govPageErr = render(h(TaskGovernancePage));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    govPageErr.unmount();
  }

  // =========================================================================
  // 23. task-governance/ui.tsx Checkbox disabled & Select outside click
  // =========================================================================
  {
    let checked = false;
    const chk = render(
      h(Checkbox, {
        checked: false,
        disabled: true,
        onCheckedChange: (v) => { checked = v; },
      }),
    );
    const chkEl = chk.container.querySelector('button[role="checkbox"]');
    if (chkEl) {
      act(() => { chkEl.click(); });
      assert.equal(checked, false);
    }
    chk.unmount();

    const sel = render(
      h(Select, { value: 'opt1', onValueChange: () => {} }, [
        h(SelectTrigger, { key: 'trig' }, h(SelectValue, { key: 'val' })),
        h(SelectContent, { key: 'cnt' }, [
          h(SelectItem, { key: 'i1', value: 'opt1' }, '选项1'),
          h(SelectItem, { key: 'i2', value: 'opt2' }, '选项2'),
        ]),
      ]),
    );
    const trig = sel.container.querySelector('[role="combobox"]');
    if (trig) {
      act(() => { trig.click(); });
      act(() => {
        document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      });
    }
    sel.unmount();
  }

  // =========================================================================
  // 24. Custom Forms & Fields Complete Interactive Coverage
  // =========================================================================
  {
    let memVal = null;
    const memSelectMul = render(
      h(HostMemberSelectField, {
        value: ['u1'],
        onChange: (v) => { memVal = v; },
        field: { multiple: true, description: '多选人员' },
      }),
    );
    memSelectMul.unmount();

    const memSelectSingle = render(
      h(HostMemberSelectField, {
        value: 'u1',
        onChange: (v) => { memVal = v; },
        field: { multiple: false },
      }),
    );
    memSelectSingle.unmount();

    apiClient.get = async (url) => {
      if (url.includes('/org/departments')) {
        return [
          { id: 'dept_root', name: '总经办', parent_id: null },
          { id: 'dept_sub', name: '人事部', parent_id: 'dept_root' },
        ];
      }
      return {};
    };
    const deptField = render(
      h(HostDepartmentSelectField, {
        value: 'dept_sub',
        onChange: () => {},
        field: { multiple: false },
      }),
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    deptField.unmount();

    resetAdminCustomForms();
    const registeredForms = {};
    window.registerHostForm = (key, def) => {
      registeredForms[key] = def;
    };
    await registerAdminCustomForms();

    const sudoDef = registeredForms['sudo_apply'];
    assert.ok(sudoDef);
    const sudoDiv = document.createElement('div');
    document.body.appendChild(sudoDiv);
    let sudoData = null;
    const sudoInst = sudoDef.mount(sudoDiv, {
      value: { reason: '申请临时运维提权合规核验', requestedMinutes: 30 },
      onChange: (v) => { sudoData = v; },
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    const sudoSubmitOk = sudoInst.handle.prepareSubmit('approve');
    assert.equal(sudoSubmitOk.ok, true);
    const sudoSubmitReject = sudoInst.handle.prepareSubmit('reject');
    assert.equal(sudoSubmitReject.ok, true);
    sudoInst.handle.update({ value: { reason: '短' } });
    const sudoSubmitErr = sudoInst.handle.prepareSubmit('approve');
    assert.equal(sudoSubmitErr.ok, false);
    sudoInst.unmount();
    sudoDiv.remove();

    const leaveDef = registeredForms['custom_leave_flow'];
    assert.ok(leaveDef);
    const leaveDiv = document.createElement('div');
    document.body.appendChild(leaveDiv);
    let leaveData = null;
    const leaveInst = leaveDef.mount(leaveDiv, {
      context: { usage: 'apply' },
      value: { days: 3, reason: '个人年假休假出行' },
      onChange: (v) => { leaveData = v; },
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    const leaveSubmitOk = leaveInst.handle.prepareSubmit('approve');
    assert.equal(leaveSubmitOk.ok, true);
    const leaveSubmitReject = leaveInst.handle.prepareSubmit('reject');
    assert.equal(leaveSubmitReject.ok, true);
    leaveInst.handle.update({ value: { days: 0, reason: '' } });
    const leaveSubmitErr = leaveInst.handle.prepareSubmit('approve');
    assert.equal(leaveSubmitErr.ok, false);
    leaveInst.unmount();
    leaveDiv.remove();

    const applyDemoDef = registeredForms['leave_apply_demo'];
    assert.ok(applyDemoDef);
    const applyDiv = document.createElement('div');
    document.body.appendChild(applyDiv);
    const applyInst = applyDemoDef.mount(applyDiv, {
      context: { usage: 'apply', data: { requestedDays: 2, reason: '调休申请' } },
      value: {},
      onChange: () => {},
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    const applySubmitOk = applyInst.handle.prepareSubmit('approve');
    assert.equal(applySubmitOk.ok, true);
    const applySubmitReject = applyInst.handle.prepareSubmit('reject');
    assert.equal(applySubmitReject.ok, true);
    applyInst.handle.update({ value: { requestedDays: 0, reason: '' } });
    const applySubmitErr = applyInst.handle.prepareSubmit('approve');
    assert.equal(applySubmitErr.ok, false);
    applyInst.unmount();
    applyDiv.remove();

    const hrDemoDef = registeredForms['leave_hr_demo'];
    assert.ok(hrDemoDef);
    const hrDiv = document.createElement('div');
    document.body.appendChild(hrDiv);
    const hrInst = hrDemoDef.mount(hrDiv, {
      context: { usage: 'apply', data: { leaveDays: 2, managerRemark: '同意调休' } },
      value: {},
      onChange: () => {},
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    const hrSubmitOk = hrInst.handle.prepareSubmit();
    assert.equal(hrSubmitOk.ok, true);
    hrInst.handle.update({ value: { hrRemark: '核算无误通过' } });
    hrInst.unmount();
    hrDiv.remove();
  }

  // =========================================================================
  // 25. WorkbenchBpmnBlocks Comprehensive Interactive Coverage
  // =========================================================================
  {
    apiClient.get = async (url) => {
      if (url.includes('/my-todo')) {
        return {
          items: [
            { id: 'wb_t1', name: '总监复核', instName: '出差申请单', starterName: '赵员工', createTime: '2026-11-20T10:00:00Z' },
          ],
          total: 1,
        };
      }
      if (url.includes('/my-applications')) {
        return {
          items: [
            { id: 'wb_app1', name: '办公耗材采购', startTime: '2026-11-22T10:00:00Z', currentNodeName: '财务审核' },
          ],
          total: 1,
        };
      }
      if (url.includes('/cc/mine')) {
        return {
          items: [
            { id: 'wb_cc1', title: '组织架构调整抄送', starterName: '人事主管', createTime: '2026-11-23T10:00:00Z' },
          ],
          total: 1,
        };
      }
      if (url.includes('/defs/launchable')) {
        return [
          { id: 'def_wb1', code: 'leave-req', name: '员工请假流程', description: '带薪年假请示' },
        ];
      }
      if (url.includes('/message/unread-count')) {
        return { count: 3 };
      }
      if (url.includes('/delegation/my-rules')) {
        return [{ id: 'wb_r1', enabled: true }];
      }
      return {};
    };

    const dshFull = render(h(WorkbenchBpmnDashboard, { context: { tenant: { id: 't_wb' } } }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 40));
    });
    assert.ok(dshFull.container.textContent?.includes('出差申请单'));

    const myTabBtn = Array.from(dshFull.container.querySelectorAll('button')).find((b) => b.textContent?.includes('我发起的'));
    if (myTabBtn) {
      await act(async () => { myTabBtn.click(); });
      assert.ok(dshFull.container.textContent?.includes('办公耗材采购'));
    }
    const ccTabBtn = Array.from(dshFull.container.querySelectorAll('button')).find((b) => b.textContent?.includes('抄送知会'));
    if (ccTabBtn) {
      await act(async () => { ccTabBtn.click(); });
      assert.ok(dshFull.container.textContent?.includes('组织架构调整抄送'));
    }

    const todoTabBtn = Array.from(dshFull.container.querySelectorAll('button')).find((b) => b.textContent?.includes('待我审批'));
    if (todoTabBtn) {
      await act(async () => { todoTabBtn.click(); });
    }

    const searchInp = dshFull.container.querySelector('input[placeholder*="搜索"]');
    if (searchInp) {
      act(() => {
        searchInp.value = '出差';
        searchInp.dispatchEvent(new Event('input', { bubbles: true }));
      });
      act(() => {
        searchInp.value = '无匹配项目';
        searchInp.dispatchEvent(new Event('input', { bubbles: true }));
      });
    }

    const launchItemBtn = Array.from(dshFull.container.querySelectorAll('button')).find((b) => b.textContent?.includes('员工请假流程'));
    if (launchItemBtn) {
      act(() => { launchItemBtn.click(); });
    }

    const openDelBtn = Array.from(dshFull.container.querySelectorAll('button')).find((b) => b.textContent?.includes('设置审批委托规则'));
    if (openDelBtn) {
      await act(async () => { openDelBtn.click(); });
      assert.ok(document.body.textContent?.includes('个人审批委托规则'));
    }

    dshFull.unmount();
  }

  // =========================================================================
  // 26. BpmnEmbed & createBpmnWcPage Edge Cases
  // =========================================================================
  {
    const embedErr = render(
      h(BpmnEmbed, {
        tag: 'stm-bpmn-custom-embed',
        dark: true,
        theme: 'emerald',
        attributes: { 'custom-attr': 'v1', 'null-attr': null },
      }),
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    embedErr.unmount();

    const FullPage = createBpmnWcPage('stm-bpmn-full-options', {
      refreshOnTopic: 'bpm:full:refresh',
      injectTenantId: true,
      injectJobPermissions: true,
      searchParamAttrs: ['taskId', 'procDefKey'],
      searchParamAliases: { procDefKey: ['key', 'defKey'] },
      orgPickerMode: 'manage',
      handleNavigationEvents: true,
      cardContainer: true,
    });
    const fullPageInst = render(h(FullPage));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    fullPageInst.unmount();
  }

  // =========================================================================
  // 27. ui.tsx inside click & PaginationBar PageSize Change
  // =========================================================================
  function setInputValue(element, value) {
    if (!element) return;
    const proto = element instanceof globalThis.HTMLTextAreaElement
      ? globalThis.HTMLTextAreaElement.prototype
      : globalThis.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) {
      setter.call(element, value);
    } else {
      element.value = value;
    }
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  }

  {
    let pSizeChanged = 0;
    const pBar = render(
      h(PaginationBar, {
        page: 1,
        pageSize: 10,
        total: 100,
        onPageChange: () => {},
        onPageSizeChange: (s) => { pSizeChanged = s; },
      })
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    const trigger = pBar.container.querySelector('button');
    if (trigger) {
      act(() => trigger.click());
      act(() => {
        trigger.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      });
      const opt50 = Array.from(pBar.container.querySelectorAll('button')).find((b) => b.textContent?.includes('50'));
      if (opt50) act(() => opt50.click());
    }
    assert.equal(pSizeChanged, 50);
    pBar.unmount();
  }

  // =========================================================================
  // 28. TaskReassignModal & TaskUrgeModal Complete Input & Branch Hits
  // =========================================================================
  {
    apiClient.post = async () => ({});
    let reassignSuccess = false;
    const reass = render(
      h(TaskReassignModal, {
        open: true,
        tasks: [{ id: 't_input_1', name: '任务测试', stayDurationHours: 10 }],
        initialTargetUserId: 'u_target_99',
        initialReason: '业务调岗全面交接说明测试',
        onOpenChange: () => {},
        onSuccess: () => { reassignSuccess = true; },
      })
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    const txtArea = document.body.querySelector('textarea');
    if (txtArea) {
      act(() => {
        setInputValue(txtArea, '业务调岗全面交接说明更新测试');
      });
    }
    const subBtn = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('确认改派'));
    await act(async () => {
      subBtn?.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    assert.equal(reassignSuccess, true);
    reass.unmount();

    // TaskUrgeModal: radio change, manager select, textarea change, cooling down skip
    let urgeClosed = false;
    const urgeModal = render(
      h(TaskUrgeModal, {
        open: true,
        tasks: [
          { id: 't_c1', name: '冷却任务1', urgingCooldownRemainingSeconds: 300, stayDurationHours: 80 },
          { id: 't_c2', name: '正常任务2', urgingCooldownRemainingSeconds: 0, stayDurationHours: 90 },
        ],
        onOpenChange: (o) => { if (!o) urgeClosed = true; },
        onSuccess: () => {},
      })
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    const radio = document.body.querySelector('input[type="radio"][name="urge_channel"]');
    if (radio) {
      act(() => {
        radio.dispatchEvent(new Event('change', { bubbles: true }));
      });
    }
    const chk = document.body.querySelector('button[role="checkbox"]');
    if (chk) act(() => chk.click());
    const urgeTxt = document.body.querySelector('textarea');
    if (urgeTxt) {
      act(() => {
        setInputValue(urgeTxt, '请尽快处理审批');
      });
    }
    const urgeSubBtn = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('推送'));
    await act(async () => {
      urgeSubBtn?.click();
      await new Promise((r) => setTimeout(r, 30));
    });
    urgeModal.unmount();

    // TaskUrgeModal with all cooling tasks -> hits noUrgeable branch
    const urgeAllCool = render(
      h(TaskUrgeModal, {
        open: true,
        tasks: [
          { id: 't_c3', name: '全冷却任务', urgingCooldownRemainingSeconds: 500, stayDurationHours: 20 },
          { id: 't_c4', name: '全冷却任务2', urgingCooldownRemainingSeconds: 600, stayDurationHours: 20 },
        ],
        onOpenChange: () => {},
        onSuccess: () => {},
      })
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    const subAllCool = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('推送'));
    await act(async () => {
      subAllCool?.click();
      await new Promise((r) => setTimeout(r, 30));
    });
    assert.ok(document.body.textContent?.includes('处于冷却期或无法催办'));
    urgeAllCool.unmount();

    // TaskUrgeModal with empty tasks -> line 88 return branch
    const urgeEmpty = render(
      h(TaskUrgeModal, {
        open: true,
        tasks: [],
        onOpenChange: () => {},
        onSuccess: () => {},
      })
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    const subEmpty = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('立即推送') || b.textContent?.includes('推送'));
    await act(async () => {
      subEmpty?.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    urgeEmpty.unmount();

    // TaskUrgeModal with 1 cooling task + 1 failing task -> skippedCount > 0 and errors.length > 0 (Line 142)
    let urgeCallCount = 0;
    apiClient.post = async () => {
      urgeCallCount++;
      if (urgeCallCount === 1) return {};
      throw new Error('网络超时');
    };
    const urgePartialFail = render(
      h(TaskUrgeModal, {
        open: true,
        tasks: [
          { id: 't_sk1', name: '冷却任务', urgingCooldownRemainingSeconds: 200, stayDurationHours: 80 },
          { id: 't_ok2', name: '成功任务', urgingCooldownRemainingSeconds: 0, stayDurationHours: 80 },
          { id: 't_fl1', name: '失败任务', urgingCooldownRemainingSeconds: 0, stayDurationHours: 80 },
        ],
        onOpenChange: () => {},
        onSuccess: () => {},
      })
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    const subPartial = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('推送'));
    await act(async () => {
      subPartial?.click();
      await new Promise((r) => setTimeout(r, 30));
    });
    assert.ok(document.body.textContent?.includes('冷却跳过'));
    urgePartialFail.unmount();

    // Single task cooling down
    const urgeSingleCool = render(
      h(TaskUrgeModal, {
        open: true,
        tasks: [{ id: 's_c1', name: '单任务冷却', urgingCooldownRemainingSeconds: 120, stayDurationHours: 10 }],
        onOpenChange: () => {},
        onSuccess: () => {},
      })
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    const subSingleCool = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('推送'));
    await act(async () => {
      subSingleCool?.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    assert.ok(document.body.textContent?.includes('处于催办防骚扰保护期'));
    urgeSingleCool.unmount();

    // Single task with error & empty message fallback
    apiClient.post = async () => { const e = new Error(''); e.message = ''; throw e; };
    const urgeSingleFail = render(
      h(TaskUrgeModal, {
        open: true,
        tasks: [{ id: 's_f1', name: '单任务失败', urgingCooldownRemainingSeconds: 0, stayDurationHours: 10 }],
        onOpenChange: () => {},
        onSuccess: () => {},
      })
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    const subSingleFail = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('推送'));
    await act(async () => {
      subSingleFail?.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    assert.ok(document.body.textContent?.includes('催办失败'));
    urgeSingleFail.unmount();

    apiClient.post = async () => ({});
  }

  // =========================================================================
  // 29. HandoffDetailDialog & HandoffConsole Complete Branches
  // =========================================================================
  {
    apiClient.get = async (url) => {
      if (url.includes('/items')) throw new Error('API load items failed');
      return { items: [], total: 0 };
    };
    const dlgErr = render(
      h(HandoffDetailDialog, {
        open: true,
        batch: {
          id: 'b_err',
          batchNo: 'HB-ERR',
          sourceUserName: '',
          sourceUserCode: 'src_code_only',
          targetUserName: '',
          targetUserCode: 'tgt_code_only',
          totalTasksCount: 0,
          totalInstancesCount: 0,
          status: 'COMPLETED',
          createdAt: new Date().toISOString(),
        },
        onOpenChange: () => {},
      })
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    dlgErr.unmount();

    apiClient.get = async (url) => {
      if (url.includes('/items')) {
        return [
          {
            id: 'item_cand',
            assetType: 'CANDIDATE',
            processDefinitionKey: 'leave_proc',
            taskName: '',
            procInstId: 'inst_fallback_id',
            targetUserName: '',
            targetUserCode: '',
            status: 'COMPLETED',
          },
          {
            id: 'item_same_code',
            assetType: 'TASK',
            processDefinitionKey: 'task_proc',
            taskName: '测试任务',
            procInstId: 'inst_3',
            targetUserName: 'SameCodeName',
            targetUserCode: 'SameCodeName',
            status: 'COMPLETED',
          },
        ];
      }
      return { items: [], total: 0 };
    };
    const dlgEmptyNames = render(
      h(HandoffDetailDialog, {
        open: true,
        batch: {
          id: 'b_unknown',
          batchNo: 'HB-UNKNOWN',
          sourceUserName: '',
          sourceUserCode: '',
          targetUserName: '',
          targetUserCode: '',
          totalTasksCount: 1,
          totalInstancesCount: 1,
          status: 'COMPLETED',
          createdAt: new Date().toISOString(),
        },
        onOpenChange: () => {},
      })
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    assert.ok(document.body.textContent?.includes('未知人员'));
    dlgEmptyNames.unmount();

    // HandoffConsole search input change & PaginationBar pageSize change
    apiClient.get = async (url) => {
      if (url.includes('/handoff/batches')) {
        return {
          items: [
            {
              id: 'batch_hc_1',
              batchNo: 'HB-CONSOLE-1',
              sourceUserName: '移交人1',
              targetUserName: '承接人1',
              totalTasksCount: 3,
              totalInstancesCount: 1,
              status: 'COMPLETED',
              createdAt: new Date().toISOString(),
            },
          ],
          total: 50,
        };
      }
      return { items: [], total: 0 };
    };
    const hc = render(h(HandoffConsole));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    const hcInput = hc.container.querySelector('input');
    if (hcInput) {
      act(() => {
        setInputValue(hcInput, 'HB-CONSOLE');
        hcInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      });
    }
    // PaginationBar select size change & page next/prev
    const hcTriggers = Array.from(hc.container.querySelectorAll('button')).filter((b) => b.querySelector('svg.lucide-chevron-down'));
    if (hcTriggers.length > 0) {
      act(() => hcTriggers[0].click());
      const opt50 = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent === '50');
      if (opt50) act(() => opt50.click());
    }
    const hcPageNext = hc.container.querySelector('button svg.lucide-chevron-right')?.closest('button');
    const hcPagePrev = hc.container.querySelector('button svg.lucide-chevron-left')?.closest('button');
    act(() => hcPageNext?.click());
    act(() => hcPagePrev?.click());
    hc.unmount();

    // HandoffConsole null items/total fallback branches
    apiClient.get = async () => ({ items: null, total: null });
    const hcNull = render(h(HandoffConsole));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    hcNull.unmount();
  }

  // =========================================================================
  // 30. DelegationRules & DelegationRuleModal Complete Branches
  // =========================================================================
  {
    let statusUpdated = false;
    let ruleDeleted = false;
    apiClient.get = async (url) => {
      if (url.includes('/delegation/rules') || url.includes('/delegation/my-rules')) {
        return {
          items: [
            {
              id: 'rule_toggle_1',
              delegatorId: 'u1',
              delegatorName: 'Delegator 1',
              delegateeId: 'u2',
              delegateeName: 'Delegatee 2',
              status: 'ACTIVE',
              scopeType: 'ALL',
              startTime: new Date().toISOString(),
              endTime: new Date(Date.now() + 86400000).toISOString(),
              reason: '出差',
            },
            {
              id: 'rule_toggle_2',
              delegatorId: 'u1',
              delegatorName: 'Delegator 1',
              delegateeId: 'u3',
              delegateeName: 'Delegatee 3',
              status: 'DISABLED',
              scopeType: 'PROCESS',
              scopeValues: ['leave_req'],
              startTime: new Date().toISOString(),
              endTime: new Date(Date.now() + 86400000).toISOString(),
              reason: '休假',
            },
          ],
          total: 50,
        };
      }
      return { items: [], total: 0 };
    };
    apiClient.put = async () => { statusUpdated = true; return {}; };
    apiClient.delete = async () => { ruleDeleted = true; return {}; };

    const dr = render(h(DelegationRules, { selfOnly: false }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    const drInput = dr.container.querySelector('input');
    if (drInput) {
      await act(async () => {
        setInputValue(drInput, '出差');
        drInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        await new Promise((r) => setTimeout(r, 50));
      });
    }

    // Status select trigger & PageSize select trigger
    const drTriggers = Array.from(dr.container.querySelectorAll('button')).filter((b) => b.querySelector('svg.lucide-chevron-down'));
    if (drTriggers.length > 0) {
      act(() => drTriggers[0].click());
      const optActive = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('生效中'));
      if (optActive) act(() => optActive.click());
    }
    if (drTriggers.length > 1) {
      act(() => drTriggers[1].click());
      const opt50 = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent === '50');
      if (opt50) act(() => opt50.click());
    }
    const drPageNext = dr.container.querySelector('button svg.lucide-chevron-right')?.closest('button');
    const drPagePrev = dr.container.querySelector('button svg.lucide-chevron-left')?.closest('button');
    act(() => drPageNext?.click());
    act(() => drPagePrev?.click());
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });

    const rowButtons = dr.container.querySelectorAll('tbody tr button');
    const editBtn = rowButtons[0];
    const powerBtn = rowButtons[1];
    const trashBtn = rowButtons[2];

    act(() => editBtn?.click());
    await act(async () => {
      powerBtn?.click();
      await new Promise((r) => setTimeout(r, 50));
    });
    assert.equal(statusUpdated, true);

    globalThis.confirm = () => false;
    act(() => trashBtn?.click());
    assert.equal(ruleDeleted, false);

    globalThis.confirm = () => true;
    await act(async () => {
      trashBtn?.click();
      await new Promise((r) => setTimeout(r, 50));
    });
    assert.equal(ruleDeleted, true);

    // DelegationRules toggle error & delete error with empty message fallback
    apiClient.put = async () => { const e = new Error(''); e.message = ''; throw e; };
    await act(async () => {
      powerBtn?.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    apiClient.delete = async () => { const e = new Error(''); e.message = ''; throw e; };
    await act(async () => {
      trashBtn?.click();
      await new Promise((r) => setTimeout(r, 20));
    });

    dr.unmount();

    // DelegationRuleModal: validations & categories & processes
    let savedRule = false;
    apiClient.post = async () => { savedRule = true; return {}; };
    apiClient.get = async (url) => {
      if (url.includes('/categories')) return [{ id: 'cat1', code: 'finance', name: '财务类' }];
      if (url.includes('/defs')) return [{ id: 'd1', code: 'leave_req', procDefKey: 'leave_req', name: '请假申请' }];
      return [];
    };

    // Category button click & toggle
    const modalCat = render(
      h(DelegationRuleModal, {
        open: true,
        initialDelegatorId: 'del_1',
        initialDelegateeId: 'del_2',
        initialScopeType: 'CATEGORY',
        onOpenChange: () => {},
        onSuccess: () => {},
      })
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    const catBtn = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('财务类'));
    if (catBtn) {
      act(() => catBtn.click()); // select
      act(() => catBtn.click()); // deselect
    }
    const subCat = () => Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('保存') || b.textContent?.includes('确定'));
    act(() => subCat()?.click());
    assert.ok(document.body.textContent?.includes('请至少选择或指定一个审批分类'));
    modalCat.unmount();

    // Process button click & toggle
    const modalProc = render(
      h(DelegationRuleModal, {
        open: true,
        initialDelegatorId: 'del_1',
        initialDelegateeId: 'del_2',
        initialScopeType: 'PROCESS',
        onOpenChange: () => {},
        onSuccess: () => {},
      })
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    const procBtn = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('请假申请'));
    if (procBtn) {
      act(() => procBtn.click()); // select
      act(() => procBtn.click()); // deselect
    }
    act(() => subCat()?.click());
    assert.ok(document.body.textContent?.includes('请至少指定一项适用流程标识'));
    modalProc.unmount();

    // Missing delegator in admin mode
    const modalNoDel = render(
      h(DelegationRuleModal, {
        open: true,
        selfOnly: false,
        initialDelegatorId: '',
        initialDelegateeId: 'del_2',
        onOpenChange: () => {},
        onSuccess: () => {},
      })
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
      subCat()?.click();
    });
    assert.ok(document.body.textContent?.includes('请选择委托人'));
    modalNoDel.unmount();

    // Start time >= End time validation
    const modalBadTime = render(
      h(DelegationRuleModal, {
        open: true,
        selfOnly: true,
        initialDelegateeId: 'del_2',
        initialScopeType: 'ALL',
        onOpenChange: () => {},
        onSuccess: () => {},
      })
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    const dateInputs = Array.from(document.body.querySelectorAll('input[type="datetime-local"]'));
    if (dateInputs.length >= 2) {
      act(() => {
        setInputValue(dateInputs[0], '2026-12-31T10:00');
        setInputValue(dateInputs[1], '2026-01-01T10:00');
      });
      act(() => subCat()?.click());
      assert.ok(document.body.textContent?.includes('生效起始时间必须早于失效截止时间'));
    }
    modalBadTime.unmount();

    // Confidential checkbox toggle & excluded input change
    const modalConf = render(
      h(DelegationRuleModal, {
        open: true,
        selfOnly: true,
        initialDelegateeId: 'del_2',
        initialScopeType: 'ALL',
        onOpenChange: () => {},
        onSuccess: () => {},
      })
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    const confChk = Array.from(document.body.querySelectorAll('button[role="checkbox"]'))[0];
    if (confChk) {
      act(() => confChk.click()); // toggle off
      act(() => confChk.click()); // toggle on
    }
    const confInput = Array.from(document.body.querySelectorAll('input')).find((i) => i.placeholder?.includes('排除的流程 Key'));
    if (confInput) {
      act(() => setInputValue(confInput, 'sensitive_flow_1, sensitive_flow_2'));
    }
    modalConf.unmount();
  }

  // =========================================================================
  // 31. HandoffWizardSheet Multi-step Complete Branches
  // =========================================================================
  {
    apiClient.get = async (url) => {
      if (url.includes('/scan')) {
        const e = new Error('');
        e.message = '';
        throw e;
      }
      return {};
    };
    const hwFail = render(
      h(HandoffWizardSheet, {
        open: true,
        initialSourceUserId: 'src_fail',
        onOpenChange: () => {},
        onSuccess: () => {},
      })
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    const scanBtn = () => Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('扫描在途资产'));
    await act(async () => {
      scanBtn()?.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    assert.ok(document.body.textContent?.includes('扫描员工在途资产失败'));
    hwFail.unmount();

    // Full Asset Summary for multi-step tests
    const fullAssetSummary = {
      directTasks: [
        { id: 'dt1', name: '待办任务1', stayDurationHours: 10, stayDurationDesc: '10 小时', processDefinitionKey: 'leave' },
        { id: 'dt2', name: '待办任务2', stayDurationHours: 30, processDefinitionKey: 'purchase' },
      ],
      startedInstances: [
        { id: 'inst1', processDefinitionKey: 'leave', businessKey: 'BK-001' },
        { id: 'inst2', processDefinitionKey: 'purchase' },
      ],
      candidateTasks: [
        { id: 'ct1', name: '候选任务1', isSoleCandidate: true, groupIds: ['g1'], processInstanceId: 'pi1' },
        { id: 'ct2', name: '候选任务2', isSoleCandidate: false, groupIds: ['g2'], processInstanceId: 'pi2' },
      ],
      counts: {
        directTasksCount: 2,
        candidateTasksCount: 2,
        startedInstancesCount: 2,
        soleCandidateIslandCount: 1,
      },
    };

    // Step 1: empty sourceUser scan
    const hwEmptySource = render(
      h(HandoffWizardSheet, {
        open: true,
        initialSourceUserId: '',
        onOpenChange: () => {},
        onSuccess: () => {},
      })
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
      scanBtn()?.click();
    });
    assert.ok(document.body.textContent?.includes('请选择离职或调岗移交员工'));
    const cancelBtn = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('取消'));
    act(() => cancelBtn?.click());
    hwEmptySource.unmount();

    // Step 2 with Custom Scope & Checkbox Toggles
    const hwStep2Custom = render(
      h(HandoffWizardSheet, {
        open: true,
        initialStep: 2,
        initialSourceUserId: 'src_u1',
        initialAssetSummary: fullAssetSummary,
        initialHandoffScope: 'CUSTOM',
        onOpenChange: () => {},
        onSuccess: () => {},
      })
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    // Custom scope action buttons
    const actBtnsStep2 = Array.from(document.body.querySelectorAll('button'));
    const btnSelectAllTasks = actBtnsStep2.find((b) => b.textContent?.includes('全选待办'));
    const btnClearTasks = actBtnsStep2.find((b) => b.textContent?.includes('清空待办'));
    const btnSelectAllInst = actBtnsStep2.find((b) => b.textContent?.includes('全选单据'));
    const btnClearInst = actBtnsStep2.find((b) => b.textContent?.includes('清空单据'));

    act(() => btnClearTasks?.click());
    act(() => btnSelectAllTasks?.click());
    act(() => btnClearInst?.click());
    act(() => btnSelectAllInst?.click());

    // Toggle row checkboxes in table
    const step2Chks = Array.from(document.body.querySelectorAll('button[role="checkbox"]'));
    step2Chks.forEach((c) => act(() => c.click()));
    step2Chks.forEach((c) => act(() => c.click()));

    // Scope toggle: ALL -> CUSTOM
    const allScopeBtn = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('全量交接'));
    const customScopeBtn = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('自定义勾选'));
    act(() => allScopeBtn?.click());
    act(() => customScopeBtn?.click());

    // Navigation back and forward
    const prevBtn = () => Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('上一步'));
    const nextBtn = () => Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('下一步'));
    act(() => prevBtn()?.click());
    hwStep2Custom.unmount();

    // Step 2 empty custom validation
    const emptySummary = {
      directTasks: [{ id: 'd1', name: 'T1' }],
      startedInstances: [],
      candidateTasks: [],
      counts: { directTasksCount: 1, candidateTasksCount: 0, startedInstancesCount: 0, soleCandidateIslandCount: 0 },
    };
    const hwStep2Empty = render(
      h(HandoffWizardSheet, {
        open: true,
        initialStep: 2,
        initialSourceUserId: 'src_u1',
        initialAssetSummary: emptySummary,
        initialHandoffScope: 'CUSTOM',
        onOpenChange: () => {},
        onSuccess: () => {},
      })
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    const btnClearTasksEmpty = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('清空待办'));
    act(() => btnClearTasksEmpty?.click());
    act(() => nextBtn()?.click());
    assert.ok(document.body.textContent?.includes('自定义交接模式下'));
    hwStep2Empty.unmount();

    // Step 3 with Split Assets & Policy Toggles
    const hwStep3 = render(
      h(HandoffWizardSheet, {
        open: true,
        initialStep: 3,
        initialSourceUserId: 'src_u1',
        initialTargetUserId: 'tgt_u2',
        initialReason: '员工离职在途工作资产全面交接批复说明',
        initialAssetSummary: fullAssetSummary,
        initialHandoffScope: 'CUSTOM',
        onOpenChange: () => {},
        onSuccess: () => {},
      })
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    // Policy checkboxes toggle in Step 3
    const step3Chks = Array.from(document.body.querySelectorAll('button[role="checkbox"]'));
    step3Chks.forEach((c) => act(() => c.click()));

    // Return to Step 2 via link button
    const linkStep2 = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('返回上一步'));
    act(() => linkStep2?.click());
    act(() => nextBtn()?.click());

    // Reason change
    const reasonTxt = document.body.querySelector('textarea');
    if (reasonTxt) {
      act(() => setInputValue(reasonTxt, '新修改的详细工作交接说明凭据'));
    }

    // Go to Step 4
    act(() => nextBtn()?.click());
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    hwStep3.unmount();

    // Step 4 Snapshot & Execution failure + success
    let handoffExecuted = false;
    apiClient.post = async (url) => {
      if (url.includes('/handoff/execute')) throw new Error('交接数据库事务死锁');
      return {};
    };
    const hwStep4 = render(
      h(HandoffWizardSheet, {
        open: true,
        initialStep: 4,
        initialSourceUserId: 'src_u1',
        initialTargetUserId: 'tgt_u2',
        initialReason: '员工离职在途工作资产全面交接批复说明',
        initialAssetSummary: fullAssetSummary,
        initialHandoffScope: 'CUSTOM',
        onOpenChange: () => {},
        onSuccess: () => { handoffExecuted = true; },
      })
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    // Step 4 back to Step 3 and forward
    act(() => prevBtn()?.click());
    act(() => nextBtn()?.click());

    const confirmExecBtn = () => Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('立即执行') || b.textContent?.includes('原子交接') || b.textContent?.includes('执行交接'));
    await act(async () => {
      confirmExecBtn()?.click();
      await new Promise((r) => setTimeout(r, 30));
    });
    assert.ok(document.body.textContent?.includes('交接数据库事务死锁'));

    // Step 4: execute success
    apiClient.post = async (url) => {
      if (url.includes('/handoff/execute')) {
        return { batchId: 'b_done', batchNo: 'HB-ALL-OK' };
      }
      return {};
    };
    await act(async () => {
      confirmExecBtn()?.click();
      await new Promise((r) => setTimeout(r, 30));
    });
    assert.equal(handoffExecuted, true);
    hwStep4.unmount();
  }

  // =========================================================================
  // 32. PendingTaskList Complete Tabs, Filters & Batch Actions
  // =========================================================================
  {
    apiClient.get = async (url) => {
      if (url.includes('/task/pending')) {
        return {
          items: [
            { id: 'p_t1', name: '待办任务1', instName: '单据1', stayDurationHours: 10, stalenessLevel: 'NORMAL', claimStatus: 'CLAIMED', isDelegated: true, delegationOwnerName: '原审批人' },
            { id: 'p_t2', name: '待办任务2', instName: '单据2', stayDurationHours: 80, stalenessLevel: 'CRITICAL_72H', claimStatus: 'UNCLAIMED' },
          ],
          total: 50,
          counts: { total: 50, warn24h: 10, alert48h: 5, critical72h: 2 },
        };
      }
      return { items: [], total: 0 };
    };

    let reportedCounts = null;
    const taskList = render(h(PendingTaskList, {
      onCountsUpdate: (c) => { reportedCounts = c; },
      externalStalenessLevel: 'WARN_24H',
    }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    // Inputs: keyword and processDefinitionKey
    const inputs = Array.from(taskList.container.querySelectorAll('input'));
    if (inputs.length >= 2) {
      act(() => {
        setInputValue(inputs[0], '采购审批');
        inputs[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        setInputValue(inputs[1], 'proc_purchase');
        inputs[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      });
    }

    // Toggle select all (select all -> deselect all)
    const selectAllChk = taskList.container.querySelector('thead button[role="checkbox"]');
    act(() => selectAllChk?.click()); // select all
    act(() => selectAllChk?.click()); // deselect all (hits b15[0])

    // Select and deselect row 0
    const rowChks = Array.from(taskList.container.querySelectorAll('tbody button[role="checkbox"]'));
    if (rowChks.length > 0) {
      act(() => rowChks[0].click()); // select
      act(() => rowChks[0].click()); // deselect (hits b15[1])
      act(() => rowChks[0].click()); // select again
    }

    // Filter select triggers & PageSize trigger
    const taskTriggers = Array.from(taskList.container.querySelectorAll('button')).filter((b) => b.querySelector('svg.lucide-chevron-down'));
    if (taskTriggers.length > 0) {
      act(() => taskTriggers[0].click());
      const optWarn = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('滞留 > 24h'));
      if (optWarn) act(() => optWarn.click());
    }
    if (taskTriggers.length > 1) {
      act(() => taskTriggers[1].click());
      const optClaimed = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('已认领'));
      if (optClaimed) act(() => optClaimed.click());
    }
    if (taskTriggers.length > 2) {
      act(() => taskTriggers[2].click());
      const opt50 = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent === '50');
      if (opt50) act(() => opt50.click());
    }

    // BatchActionBar: batch reassign, batch urge, clear selection
    const batchReassignBtn = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('批量改派'));
    const batchUrgeBtn = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('批量催办'));
    const clearSelectionBtn = document.body.querySelector('button[title*="取消选中"]');

    act(() => batchReassignBtn?.click());
    act(() => batchUrgeBtn?.click());
    act(() => clearSelectionBtn?.click());

    // Single action buttons on row
    const rowBtns = Array.from(taskList.container.querySelectorAll('tbody button'));
    const singleUrgeBtn = rowBtns.find((b) => b.textContent?.includes('催办'));
    const singleReassignBtn = rowBtns.find((b) => b.textContent?.includes('改派'));
    act(() => singleUrgeBtn?.click());
    act(() => singleReassignBtn?.click());

    // PaginationBar: ChevronRight and ChevronLeft
    const pageNextBtn = taskList.container.querySelector('button svg.lucide-chevron-right')?.closest('button');
    const pagePrevBtn = taskList.container.querySelector('button svg.lucide-chevron-left')?.closest('button');
    act(() => pageNextBtn?.click());
    act(() => pagePrevBtn?.click());

    taskList.unmount();

    // Fetch error handling in PendingTaskList
    apiClient.get = async () => { throw new Error('API query network failure'); };
    const taskListErr = render(h(PendingTaskList));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    taskListErr.unmount();
    apiClient.get = async () => ({ items: [], total: 0 });
  }

  // =========================================================================
  // 33. WorkbenchBpmnBlocks, BpmnEmbed & custom-forms Deep Branches
  // =========================================================================
  {
    apiClient.get = async (url) => {
      if (url.includes('/my-todo')) return { items: [{ id: 't_w1', name: '待办任务', instName: '采购单', starterName: '张三' }], total: 1 };
      if (url.includes('/my-applications')) return { items: [{ id: 'inst_w1', name: '请假申请', startTime: new Date().toISOString() }], total: 1 };
      if (url.includes('/defs/launchable')) return { items: [{ id: 'def1', code: 'leave', name: '出差请假' }] };
      if (url.includes('/cc/mine')) return { items: [{ id: 'cc1', title: '抄送通知', createTime: new Date().toISOString() }], total: 1 };
      if (url.includes('/message/unread-count')) return { count: 3 };
      if (url.includes('/delegation/my-rules')) return { items: [{ id: 'r1', status: 'ACTIVE' }] };
      if (url.includes('/context')) return { variables: { applicant: 'Alice', amount: 5000 } };
      return { items: [], total: 0 };
    };
    const wb = render(h(WorkbenchBpmnDashboard));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    // Search input
    const searchInput = wb.container.querySelector('input');
    if (searchInput) {
      act(() => {
        setInputValue(searchInput, '采购');
      });
    }

    // KPI cards click
    const kpiCards = Array.from(wb.container.querySelectorAll('.cursor-pointer.group'));
    kpiCards.forEach((k) => act(() => k.click()));

    // Quick launch item click
    const launchItem = Array.from(wb.container.querySelectorAll('div, button')).find((el) => el.textContent?.includes('出差请假'));
    act(() => launchItem?.click());

    // Todo preview modal
    const todoTitle = wb.container.querySelector('.font-semibold.text-xs.truncate');
    act(() => todoTitle?.click());
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    const agreeBtn = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('同意并流转'));
    await act(async () => {
      agreeBtn?.click();
      await new Promise((r) => setTimeout(r, 30));
    });

    // QuickTaskViewModal reject
    const rejectModal = render(
      h(QuickTaskViewModal, {
        task: { id: 'task_rej', name: '驳回测试任务', instName: '报销单', starterName: '李四' },
        onClose: () => {},
        onActionComplete: () => {},
      })
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    const rejectBtn = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('直接驳回'));
    await act(async () => {
      rejectBtn?.click();
      await new Promise((r) => setTimeout(r, 30));
    });
    rejectModal.unmount();

    // Empty state render of WorkbenchBpmnDashboard
    apiClient.get = async () => ({ items: [], total: 0 });
    const wbEmpty = render(h(WorkbenchBpmnDashboard));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    wbEmpty.unmount();
    wb.unmount();

    // BpmnEmbed navigation events & theme swap
    const embedNav = render(
      h(BpmnEmbed, {
        tag: 'stm-bpmn-nav-embed',
        attributes: { 'user-id': 'u_embed_1' },
      })
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    const elEmbed = document.querySelector('stm-bpmn-nav-embed');
    if (elEmbed) {
      act(() => {
        elEmbed.dispatchEvent(
          new CustomEvent('stm-nav', {
            bubbles: true,
            detail: {
              path: '/bpm/runtime',
              tab: 'jobs',
              jobId: 'job_1',
              incidentId: 'inc_1',
              instanceId: 'inst_1',
              procInstId: 'proc_1',
              activityId: 'act_1',
              planId: 'plan_1',
              batchId: 'batch_1',
              sourceDefId: 's_def',
              targetDefId: 't_def',
            },
          })
        );
      });
    }
    embedNav.unmount();

    // Custom Forms: SudoApplyForm
    const sudoForm = render(
      h(SudoApplyForm, {
        value: { reason: '提权说明测试', requestedMinutes: 30 },
        readonly: false,
        onChange: () => {},
      })
    );
    const sudoTxt = sudoForm.container.querySelector('textarea');
    const sudoNum = sudoForm.container.querySelector('input[type="number"]');
    if (sudoTxt) act(() => setInputValue(sudoTxt, '更新后的提权原因详细说明'));
    if (sudoNum) act(() => setInputValue(sudoNum, '45'));
    sudoForm.unmount();

    // CustomLeaveForm
    const leaveForm = render(
      h(CustomLeaveForm, {
        value: { days: 2, reason: '个人事假' },
        context: { usage: 'apply' },
        readonly: false,
        onChange: () => {},
      })
    );
    const leaveNum = leaveForm.container.querySelector('input[type="number"]');
    const leaveTxt = leaveForm.container.querySelector('textarea');
    if (leaveNum) act(() => setInputValue(leaveNum, '3'));
    if (leaveTxt) act(() => setInputValue(leaveTxt, '因家庭事务请假 3 天'));
    leaveForm.unmount();

    // HostMemberSelectField: handleChange with isMultiple = true (array, single, empty), and isMultiple = false
    let memVal = null;
    const multiMem = render(
      h(HostMemberSelectField, {
        value: ['m1'],
        onChange: (v) => { memVal = v; },
        field: { multiple: true, description: '多选人员' },
      })
    );
    multiMem.unmount();

    const singleMem = render(
      h(HostMemberSelectField, {
        value: 'm1',
        onChange: (v) => { memVal = v; },
        field: { multiple: false, description: '单选人员' },
      })
    );
    singleMem.unmount();

    // HostDepartmentSelectField readonly & edit select
    const deptReadonly = render(
      h(HostDepartmentSelectField, {
        value: ['d1', 'd2'],
        readonly: true,
        onChange: () => {},
        field: { multiple: true },
      })
    );
    deptReadonly.unmount();
  }

  // =========================================================================
  // 34. Task Governance Complete Coverage Suite
  // =========================================================================
  {
    // 1. DelegationRules error handling & empty delegator/delegatee fallbacks
    apiClient.get = async () => { throw new Error('Simulated rules network error'); };
    const drErr = render(h(DelegationRules, { selfOnly: false }));
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    drErr.unmount();

    apiClient.get = async () => ({
      items: [{
        id: 'rule_no_del',
        delegatorId: 'del_x',
        delegatorName: '',
        delegateeId: 'tgt_x',
        delegateeName: '',
        status: 'ACTIVE',
        scopeType: 'ALL',
        startTime: new Date().toISOString(),
        endTime: new Date(Date.now() + 86400000).toISOString(),
      }],
      total: 1,
    });
    const drEmptyNames = render(h(DelegationRules, { selfOnly: false }));
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    assert.ok(drEmptyNames.container.textContent?.includes('未知人员'));
    drEmptyNames.unmount();

    // 2. HandoffConsole error handling
    apiClient.get = async () => { throw new Error('Simulated batches network error'); };
    const hcErr = render(h(HandoffConsole));
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    hcErr.unmount();

    // 3. TaskGovernancePage empty responses, KPI cards click, tab switching
    apiClient.get = async () => ({});
    const tgPage = render(h(TaskGovernancePage));
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    // Click KPI cards
    const kpiCards = Array.from(tgPage.container.querySelectorAll('.cursor-pointer'));
    kpiCards.forEach((c) => act(() => c.click()));
    // Click refresh all
    const refreshBtn = Array.from(tgPage.container.querySelectorAll('button')).find((b) => b.querySelector('svg.lucide-rotate-ccw'));
    if (refreshBtn) act(() => refreshBtn.click());
    // Click tab triggers with PointerEvent + keyboard + click
    const tgTabs = Array.from(tgPage.container.querySelectorAll('button[role="tab"]'));
    tgTabs.forEach((tab) => {
      act(() => {
        tab.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }));
        tab.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        tab.click();
      });
    });
    tgPage.unmount();

    // 4. PendingTaskList deep branches: selection toggles, invalid ids cleanup, batch clear, empty counts
    apiClient.get = async (url) => {
      if (url.includes('/pending')) {
        return {
          items: [
            {
              id: 'task_p1',
              name: '采购合同审核',
              taskDefinitionKey: 'ContractAudit',
              assignee: 'u1',
              assigneeName: '',
              isDelegated: true,
              delegationOwnerName: '',
              stalenessLevel: 'WARN_24H',
              stayDurationHours: 25,
              stayDurationDesc: '停留 25 小时',
              urgingCooldownRemainingSeconds: 120,
            },
            {
              id: 'task_p2',
              name: '差旅报销初审',
              taskDefinitionKey: 'ExpenseAudit',
              assignee: null,
              candidateCount: 3,
              stalenessLevel: 'CRITICAL_72H',
              stayDurationHours: 80,
              stayDurationDesc: '停留 80 小时',
              urgingCooldownRemainingSeconds: 0,
            },
          ],
          total: 40,
          page: 1,
          pageSize: 20,
          counts: { total: 40, warn24h: 1, alert48h: 0, critical72h: 1 },
        };
      }
      return { items: [], total: 0 };
    };
    const plDeep = render(h(PendingTaskList));
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });

    // Select row on and off
    const rowCheckboxes = Array.from(plDeep.container.querySelectorAll('tbody button[role="checkbox"], tbody input[type="checkbox"]'));
    if (rowCheckboxes.length > 0) {
      act(() => rowCheckboxes[0].click());
    }

    // While item is selected, BatchActionBar is in the DOM:
    const batchReassignBtn = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('批量改派'));
    if (batchReassignBtn) act(() => batchReassignBtn.click());
    const batchUrgeBtn = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('批量催办'));
    if (batchUrgeBtn) act(() => batchUrgeBtn.click());

    // Next page and prev page in PaginationBar
    const nextBtn = plDeep.container.querySelector('button svg.lucide-chevron-right')?.closest('button');
    if (nextBtn) act(() => nextBtn.click());
    const prevBtn = plDeep.container.querySelector('button svg.lucide-chevron-left')?.closest('button');
    if (prevBtn) act(() => prevBtn.click());

    // Clear selection
    const clearBtn = Array.from(document.body.querySelectorAll('button')).find(
      (b) => b.getAttribute('title')?.includes('取消选中') || b.querySelector('svg.lucide-x'),
    );
    if (clearBtn) act(() => clearBtn.click());

    // Re-select row to test re-fetch invalidation
    if (rowCheckboxes.length > 0) {
      act(() => rowCheckboxes[0].click());
    }

    // Trigger re-fetch where previous selected item is NOT in new item list to test validIds.has(id) === false
    apiClient.get = async () => ({
      items: [{ id: 'task_only_new', name: '新任务', stalenessLevel: 'WARN_24H' }],
      total: 1,
      page: 1,
      pageSize: 20,
    });
    const plRefreshBtn = Array.from(plDeep.container.querySelectorAll('button')).find((b) => b.querySelector('svg.lucide-rotate-ccw'));
    if (plRefreshBtn) {
      await act(async () => {
        plRefreshBtn.click();
        await new Promise((r) => setTimeout(r, 40));
      });
    }

    // Pagination callbacks
    const plPagingButtons = Array.from(plDeep.container.querySelectorAll('button')).filter(
      (b) => b.textContent?.includes('下一页') || b.querySelector('svg.lucide-chevron-right'),
    );
    if (plPagingButtons.length > 0) act(() => plPagingButtons[0].click());

    // Empty res (b7, b8, b11 missing branches)
    apiClient.get = async () => ({ items: [{ id: 'task_other_id' }] });
    const plSearchInput = plDeep.container.querySelector('input');
    if (plSearchInput) {
      await act(async () => {
        setInputValue(plSearchInput, '刷新触发');
        plSearchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        await new Promise((r) => setTimeout(r, 50));
      });
    }
    plDeep.unmount();

    // 5. DelegationRuleModal complete branches
    // 5a. Bad date in editing rule
    apiClient.get = async (url) => {
      if (url.includes('/proc-categories') || url.includes('/defs')) throw new Error('API load fail');
      return [];
    };
    const drmBadDate = render(
      h(DelegationRuleModal, {
        open: true,
        editingRule: {
          id: 'rule_bad_date',
          delegatorId: 'del_1',
          delegateeId: 'tgt_1',
          startTime: 'not-a-valid-date',
          endTime: 'also-invalid-date',
          scopeType: 'ALL',
          reason: '测试异常时间解析',
        },
        selfOnly: false,
        onOpenChange: () => {},
        onSuccess: () => {},
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    const drmCancelBtn = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('取消'));
    if (drmCancelBtn) act(() => drmCancelBtn.click());
    drmBadDate.unmount();

    // 5b. All interactive elements in DelegationRuleModal
    apiClient.get = async (url) => {
      if (url.includes('/proc-categories')) return [{ id: 'cat1', code: 'finance', name: '财务类' }];
      if (url.includes('/defs')) return [{ id: 'd1', code: 'personnel_hire', procDefKey: 'personnel_hire', name: '人事招聘' }];
      return [];
    };
    apiClient.post = async () => ({ success: true });
    apiClient.put = async () => ({ success: true });

    let drmClosed = false;
    const drmFull = render(
      h(DelegationRuleModal, {
        open: true,
        selfOnly: false,
        initialDelegatorId: 'del_full',
        initialDelegateeId: 'tgt_full',
        initialScopeType: 'CATEGORY',
        initialReason: '全面业务审批委托',
        onOpenChange: (op) => { if (!op) drmClosed = true; },
        onSuccess: () => {},
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });

    // Radio scope buttons
    const scopeRadios = Array.from(document.body.querySelectorAll('input[type="radio"][name="scope_type"]'));
    if (scopeRadios.length >= 3) {
      act(() => scopeRadios[0].click()); // ALL
      act(() => scopeRadios[2].click()); // PROCESS
      act(() => scopeRadios[1].click()); // CATEGORY
    }

    // Category button toggle
    const drmCatBtn = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('财务类'));
    if (drmCatBtn) {
      act(() => drmCatBtn.click()); // select
      act(() => drmCatBtn.click()); // unselect
      act(() => drmCatBtn.click()); // reselect
    }
    const drmCatInput = Array.from(document.body.querySelectorAll('input')).find((i) => i.placeholder?.includes('手动输入分类编码'));
    if (drmCatInput) act(() => setInputValue(drmCatInput, 'hr, admin'));

    // Switch to PROCESS scope
    if (scopeRadios.length >= 3) act(() => scopeRadios[2].click());
    const drmProcBtn = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('人事招聘'));
    if (drmProcBtn) {
      act(() => drmProcBtn.click()); // add
      act(() => drmProcBtn.click()); // remove
      act(() => drmProcBtn.click()); // re-add
    }
    const drmProcInput = Array.from(document.body.querySelectorAll('input')).find((i) => i.placeholder?.includes('适用流程 Key'));
    if (drmProcInput) act(() => setInputValue(drmProcInput, 'leave_flow, purchase_req'));

    // Confidential checkbox & exclusions
    const drmConfChk = document.body.querySelector('button[role="checkbox"]#exclude_confidential, button[role="checkbox"]');
    if (drmConfChk) {
      act(() => drmConfChk.click()); // toggle to true
    }
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    const allExclBtns = Array.from(document.body.querySelectorAll('button')).filter((b) => b.textContent?.includes('人事招聘'));
    allExclBtns.forEach((btn) => {
      act(() => btn.click());
      act(() => btn.click());
    });
    const drmExclInput = Array.from(document.body.querySelectorAll('input')).find((i) => i.placeholder?.includes('排除的流程 Key'));
    if (drmExclInput) act(() => setInputValue(drmExclInput, 'executive_salary, secret_flow'));

    // Reason textarea
    const drmReasonTxt = document.body.querySelector('textarea');
    if (drmReasonTxt) act(() => setInputValue(drmReasonTxt, '更新委托事由说明'));

    // Submit admin mode create
    const drmSaveBtn = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('保存') || b.textContent?.includes('确定'));
    await act(async () => {
      drmSaveBtn?.click();
      await new Promise((r) => setTimeout(r, 40));
    });
    drmFull.unmount();

    // 5c. Submit failure branch in DelegationRuleModal
    apiClient.post = async () => { throw new Error('Simulated submit conflict failure'); };
    const drmFail = render(
      h(DelegationRuleModal, {
        open: true,
        selfOnly: true,
        initialDelegateeId: 'tgt_fail',
        initialScopeType: 'ALL',
        initialReason: '测试保存异常捕获',
        onOpenChange: () => {},
        onSuccess: () => {},
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    const drmFailSave = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('保存') || b.textContent?.includes('确定'));
    await act(async () => {
      drmFailSave?.click();
      await new Promise((r) => setTimeout(r, 40));
    });
    assert.ok(document.body.textContent?.includes('Simulated submit conflict failure'));
    drmFail.unmount();

    // 5d. DelegationRuleModal: selfOnly edit with PROCESS scope and reason
    let drmSelfSaved = false;
    apiClient.put = async () => ({ success: true });
    const drmSelfEdit = render(
      h(DelegationRuleModal, {
        open: true,
        selfOnly: true,
        editingRule: {
          id: 'rule_self_p1',
          delegatorId: 'del_me',
          delegateeId: 'tgt_him',
          startTime: new Date().toISOString(),
          endTime: new Date(Date.now() + 86400000).toISOString(),
          scopeType: 'PROCESS',
          scopeValues: ['leave_req'],
          excludedProcessKeys: ['salary_review'],
          reason: '休假代理',
        },
        onOpenChange: () => {},
        onSuccess: () => { drmSelfSaved = true; },
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    const drmSaveBtnSelf = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('保存') || b.textContent?.includes('确定'));
    await act(async () => {
      drmSaveBtnSelf?.click();
      await new Promise((r) => setTimeout(r, 30));
    });
    assert.equal(drmSelfSaved, true);
    drmSelfEdit.unmount();

    // 5e. Missing time error
    const drmBadTime = render(
      h(DelegationRuleModal, {
        open: true,
        selfOnly: true,
        initialDelegateeId: 'tgt_him',
        onOpenChange: () => {},
        onSuccess: () => {},
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    const timeInputs = Array.from(document.body.querySelectorAll('input[type="datetime-local"]'));
    timeInputs.forEach((inp) => act(() => setInputValue(inp, '')));
    const drmSaveBtnTime = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('保存') || b.textContent?.includes('确定'));
    act(() => drmSaveBtnTime?.click());
    assert.ok(document.body.textContent?.includes('请完整填写委托生效与截止时间'));
    drmBadTime.unmount();

    // 6. HandoffWizardSheet complete multi-step transitions and split user assignments
    const fullScanSummary = {
      directTasks: [{ id: 'dt_1', name: '待办任务1', taskDefinitionKey: 'k1', stayDurationDesc: '停留2小时' }],
      startedInstances: [{ id: 'inst_1', name: '流程1', procDefKey: 'p1', startTime: new Date().toISOString() }],
      candidateTasks: [
        { id: 'ct_sole', name: '孤岛任务', taskDefinitionKey: 'k2', isSoleCandidate: true, candidateGroupDesc: '组1' },
        { id: 'ct_norm', name: '候选任务2', taskDefinitionKey: 'k3', isSoleCandidate: false, candidateGroupDesc: '组2' },
      ],
      counts: { directTasksCount: 1, candidateTasksCount: 2, startedInstancesCount: 1, soleCandidateIslandCount: 1 },
    };

    apiClient.get = async (url) => {
      if (url.includes('/scan')) return fullScanSummary;
      return {};
    };
    apiClient.post = async (url) => {
      if (url.includes('/handoff/execute')) return { batchId: 'b_done', success: true };
      return {};
    };

    let hwFinished = false;
    const hwFullFlow = render(
      h(HandoffWizardSheet, {
        open: true,
        initialStep: 2,
        initialSourceUserId: 'src_full',
        initialAssetSummary: fullScanSummary,
        initialHandoffScope: 'CUSTOM',
        initialTargetUserId: 'tgt_full',
        initialReason: '员工离职在途工作资产全面移交批复凭证',
        onOpenChange: () => {},
        onSuccess: () => { hwFinished = true; },
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });

    // Step 2 table header and item checkboxes
    const hwNextBtn = () => Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('下一步') || b.textContent?.includes('确认'));
    const step2TableChks = Array.from(document.body.querySelectorAll('table button[role="checkbox"], div.space-y-1 button[role="checkbox"]'));
    step2TableChks.forEach((chk) => {
      act(() => chk.click());
      act(() => chk.click());
    });

    act(() => hwNextBtn()?.click()); // Go to Step 3
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });

    // Toggle allowSplit switch
    const allowSplitLabel = Array.from(document.body.querySelectorAll('label, div')).find((el) => el.textContent?.includes('差异化指定'));
    const allowSplitChk = allowSplitLabel?.querySelector('button[role="checkbox"]') || document.body.querySelectorAll('button[role="checkbox"]')[0];
    if (allowSplitChk) {
      act(() => allowSplitChk.click());
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    }

    act(() => hwNextBtn()?.click()); // Go to Step 4
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });

    // Step 4: Toggle autoJoinCandidateGroups if available
    const step4Chk = document.body.querySelector('button[role="checkbox"]:not([disabled])');
    if (step4Chk) {
      act(() => step4Chk.click());
      act(() => step4Chk.click());
    }

    const hwExecBtn = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('立即执行') || b.textContent?.includes('原子交接') || b.textContent?.includes('执行交接'));
    await act(async () => {
      hwExecBtn?.click();
      await new Promise((r) => setTimeout(r, 40));
    });
    assert.equal(hwFinished, true);
    hwFullFlow.unmount();

    // Test Step 3 validations separately:
    // a. Empty target user
    const hwStep3Empty = render(
      h(HandoffWizardSheet, {
        open: true,
        initialStep: 3,
        initialSourceUserId: 'src_u1',
        initialTargetUserId: '',
        initialReason: '完整交接说明凭据',
        onOpenChange: () => {},
        onSuccess: () => {},
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    const emptyNext = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('下一步'));
    act(() => emptyNext?.click());
    assert.ok(document.body.textContent?.includes('请选择资产接收承接人'));
    hwStep3Empty.unmount();

    // b. Same user
    const hwStep3Same = render(
      h(HandoffWizardSheet, {
        open: true,
        initialStep: 3,
        initialSourceUserId: 'same_user',
        initialTargetUserId: 'same_user',
        initialReason: '交接测试说明凭据完整',
        onOpenChange: () => {},
        onSuccess: () => {},
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    const sameNextBtn = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('下一步'));
    act(() => sameNextBtn?.click());
    assert.ok(document.body.textContent?.includes('接收承接人不能与离职移交人为同一人'));
    hwStep3Same.unmount();

    // c. Short reason
    const hwStep3Short = render(
      h(HandoffWizardSheet, {
        open: true,
        initialStep: 3,
        initialSourceUserId: 'src_u1',
        initialTargetUserId: 'tgt_u2',
        initialReason: '短',
        onOpenChange: () => {},
        onSuccess: () => {},
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    const shortNextBtn = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('下一步'));
    act(() => shortNextBtn?.click());
    assert.ok(document.body.textContent?.includes('不少于 5 个字符'));
    hwStep3Short.unmount();

    // d. HandoffWizardSheet Step 1 & Step 3 MemberSelect direct onChange calls & Split mapping
    const hwWizFullMock = render(
      h(HandoffWizardSheet, {
        open: true,
        initialStep: 2,
        initialSourceUserId: 'src_u1',
        initialTargetUserId: 'tgt_u2',
        initialReason: '完整交接凭据手续',
        initialAssetSummary: {
          directTasks: [{ id: 'dt_1', name: '待办1' }],
          startedInstances: [{ id: 'inst_1', name: '流程1' }],
          candidateTasks: [
            { id: 'ct_sole', name: '唯一孤岛', isSoleCandidate: true },
            { id: 'ct_norm', name: '普通候选', isSoleCandidate: false },
          ],
          counts: { directTasksCount: 1, candidateTasksCount: 2, startedInstancesCount: 1, soleCandidateIslandCount: 1 },
        },
        initialHandoffScope: 'CUSTOM',
        initialItemTargetUserMap: {
          dt_1: 'user_a',
          invalid_key: 'user_x',
          ct_norm: '',
          inst_1: '  user_c  ',
        },
        onOpenChange: () => {},
        onSuccess: () => {},
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });

    // Step 2: Uncheck sole candidate, then click Next -> handleGoStep3 should auto re-add missing solo candidate
    const soleChk = Array.from(document.body.querySelectorAll('div.space-y-1 button[role="checkbox"]'));
    soleChk.forEach((c) => act(() => c.click()));
    const step2Next = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('下一步'));
    act(() => step2Next?.click()); // Go to Step 3, auto re-adding missing solo
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });

    // Step 3 MemberSelect targetUserId onChange calls
    const memberSelectEls = Array.from(document.body.querySelectorAll('.w-full .cursor-pointer'));
    if (memberSelectEls.length > 0) {
      act(() => memberSelectEls[0].click());
    }

    // Go to Step 4 and back
    const step3Next = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('下一步'));
    act(() => step3Next?.click());
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });

    hwWizFullMock.unmount();

    // Step 1 MemberSelect user selection & clearing
    apiClient.get = async (url) => {
      if (url.includes('/members')) {
        return { items: [{ id: 'user_src_m1', name: '离职人员' }], total: 1 };
      }
      return {};
    };
    const hwStep1Sel = render(h(HandoffWizardSheet, { open: true }));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    const msContainer1 = hwStep1Sel.container.querySelector('.cursor-pointer');
    act(() => msContainer1?.click());
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    const mItem = Array.from(document.body.querySelectorAll('div.cursor-pointer')).find((el) => el.textContent?.includes('离职人员'));
    act(() => mItem?.click());
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    const removeBtn = hwStep1Sel.container.querySelector('button');
    act(() => removeBtn?.click());
    hwStep1Sel.unmount();

    // e. DelegationRuleModal remaining edge branches
    apiClient.get = async (url) => {
      if (url.includes('/proc-categories')) return null;
      if (url.includes('/defs')) return [
        { id: 'd_code_only', code: 'salary_only_key', name: '薪酬处分流程' },
        { id: 'd_key_only', procDefKey: 'confidential_key', name: '保密流程' },
      ];
      return null;
    };
    apiClient.put = async () => { throw new Error(''); }; // empty error message

    const drmEdge = render(
      h(DelegationRuleModal, {
        open: true,
        selfOnly: false,
        initialDelegatorId: 'del_1',
        initialDelegateeId: 'tgt_1',
        initialScopeType: 'ALL',
        initialReason: '   ', // whitespace only
        editingRule: {
          id: 'rule_edge_1',
          delegatorId: 'del_1',
          delegateeId: 'tgt_1',
          startTime: new Date().toISOString(),
          endTime: new Date(Date.now() + 86400000).toISOString(),
          scopeType: 'ALL',
          scopeValues: undefined,
          reason: undefined,
          excludedProcessKeys: ['salary_only_key'],
        },
        onOpenChange: () => {},
        onSuccess: () => {},
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    // Toggle exclude confidential on and off
    const confChkEdge = document.body.querySelector('button[role="checkbox"]#exclude_confidential, button[role="checkbox"]');
    if (confChkEdge) {
      act(() => confChkEdge.click());
      act(() => confChkEdge.click());
    }
    const saveEdgeBtn = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('保存'));
    await act(async () => {
      saveEdgeBtn?.click();
      await new Promise((r) => setTimeout(r, 30));
    });
    assert.ok(document.body.textContent?.includes('委托规则保存失败'));
    drmEdge.unmount();
  }

  // =========================================================================
  // 35. Custom Forms & Fields Deep Branches
  // =========================================================================
  {
    // HostMemberSelectField handleChange direct and component calls
    let multiResult = null;
    const vnodeMulti = HostMemberSelectField({
      value: null,
      onChange: (v) => { multiResult = v; },
      field: { multiple: true },
    });
    const msMultiProps = vnodeMulti.props.children.props;
    msMultiProps.onChange(['u1', 'u2']);
    assert.deepEqual(multiResult, ['u1', 'u2']);
    msMultiProps.onChange('u3');
    assert.deepEqual(multiResult, ['u3']);
    msMultiProps.onChange(null);
    assert.deepEqual(multiResult, []);

    let singleResult = null;
    const vnodeSingle = HostMemberSelectField({
      value: null,
      onChange: (v) => { singleResult = v; },
      field: { multiple: false },
    });
    const msSingleProps = vnodeSingle.props.children.props;
    msSingleProps.onChange(['u1']);
    assert.equal(singleResult, 'u1');
    msSingleProps.onChange('u2');
    assert.equal(singleResult, 'u2');
    msSingleProps.onChange(null);
    assert.equal(singleResult, null);

    // HostMemberSelectField seeds current logged-in member into initialOptions
    const prevAuthState = useAuthStore.getState();
    useAuthStore.setState({
      member: { id: 'mem_cur_1', name: '李肖', username: 'lixiao', identifier: '13800000001' },
      account: { id: 'acc_cur_1', displayName: '李肖', username: 'lixiao' },
    });
    const vnodeWithAuth = HostMemberSelectField({
      value: 'mem_cur_1',
      onChange: () => {},
      field: { multiple: false },
    });
    assert.deepEqual(vnodeWithAuth.props.children.props.initialOptions, [
      { id: 'mem_cur_1', name: '李肖', username: 'lixiao', identifier: '13800000001' },
    ]);
    useAuthStore.setState(prevAuthState);

    // HostDepartmentSelectField error branch
    apiClient.get = async (url) => {
      if (url.includes('/departments')) throw new Error('Dept network fail');
      return [];
    };
    const fDeptErr = render(
      h(HostDepartmentSelectField, {
        value: 'non_existing_dept_id',
        readonly: true,
        onChange: () => {},
        field: { multiple: false },
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    assert.ok(fDeptErr.container.textContent?.includes('non_existing_dept_id'));
    fDeptErr.unmount();

    // Department select edit onChange (DepartmentSelect)
    apiClient.get = async (url) => {
      if (url.includes('/departments')) return [{ id: 'dept_a', name: '行政部' }];
      return [];
    };
    let deptSelected = null;
    const fDeptEdit = render(
      h(HostDepartmentSelectField, {
        value: '',
        readonly: false,
        onChange: (v) => { deptSelected = v; },
        field: { multiple: false },
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    const deptTrigger = fDeptEdit.container.querySelector('div[class*="cursor-pointer"]');
    assert.ok(deptTrigger);
    act(() => { deptTrigger.click(); });
    const deptItem = Array.from(fDeptEdit.container.querySelectorAll('div[class*="cursor-pointer"]')).find((el) =>
      el !== deptTrigger && el.textContent?.includes('行政部'),
    );
    assert.ok(deptItem);
    act(() => { deptItem.click(); });
    assert.equal(deptSelected, 'dept_a');
    fDeptEdit.unmount();

    // HostDepartmentSelectField resolves ${currentDept} fallback from auth store primaryDeptId
    const prevAuthDeptState = useAuthStore.getState();
    useAuthStore.setState({
      member: { id: 'mem_cur_2', name: '李肖', status: 'active', nickname: '研发主管', primaryDeptId: 'dept_a' },
    });
    const fDeptCur = render(
      h(HostDepartmentSelectField, {
        value: '${currentDept}',
        readonly: false,
        onChange: () => {},
        field: { multiple: false },
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    assert.ok(fDeptCur.container.textContent?.includes('行政部'));
    fDeptCur.unmount();
    useAuthStore.setState(prevAuthDeptState);

    // HostDepartmentSelectField object response { items: [...] } and empty response
    apiClient.get = async (url) => {
      if (url.includes('/departments')) return { items: [{ id: 'dept_obj_1', name: '研发一部' }] };
      return null;
    };
    const fDeptObj = render(
      h(HostDepartmentSelectField, {
        value: 'dept_obj_1',
        readonly: false,
        onChange: (v) => { deptSelected = v; },
        field: { multiple: false },
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    assert.ok(fDeptObj.container.textContent?.includes('研发一部'));
    const clearObjBtn = fDeptObj.container.querySelector('button');
    if (clearObjBtn) {
      act(() => { clearObjBtn.click(); });
      assert.equal(deptSelected, null);
    }
    fDeptObj.unmount();

    // HostDepartmentSelectField readonly empty text
    const fDeptEmptyReadonly = render(
      h(HostDepartmentSelectField, {
        value: [],
        readonly: true,
        onChange: () => {},
        field: { multiple: true },
      })
    );
    assert.ok(fDeptEmptyReadonly.container.textContent?.includes('—'));
    fDeptEmptyReadonly.unmount();

    // HostDepartmentSelectField multiple select edit
    let multiDeptVals = null;
    const fDeptMultiEdit = render(
      h(HostDepartmentSelectField, {
        value: ['dept_obj_1'],
        readonly: false,
        onChange: (v) => { multiDeptVals = v; },
        field: { multiple: true },
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    const multiSelEl = fDeptMultiEdit.container.querySelector('select');
    if (multiSelEl) {
      act(() => {
        multiSelEl.dispatchEvent(new Event('change', { bubbles: true }));
      });
    }
    fDeptMultiEdit.unmount();

    // SudoApplyForm edge branches: empty minutes, readonly empty values, custom slug tenant
    useAuthStore.setState({
      tenants: [
        { tenantId: 'tnt_custom_1', name: '', slug: 'custom-tenant-slug' },
      ],
    });
    const sudoEdge = render(
      h(SudoApplyForm, {
        context: { usage: 'view' },
        value: { reason: '', requestedMinutes: null, targetTenantId: 'tnt_custom_1' },
        readonly: true,
        onChange: () => {},
      })
    );
    assert.ok(sudoEdge.container.textContent?.includes('默认上限（60 分钟）'));
    assert.ok(sudoEdge.container.textContent?.includes('custom-tenant-slug'));
    sudoEdge.unmount();

    // SudoApplyForm edit without minutes
    const sudoEditNoMin = render(
      h(SudoApplyForm, {
        context: { usage: 'apply' },
        value: { reason: '申请提权验证空分钟', requestedMinutes: null },
        readonly: false,
        onChange: () => {},
      })
    );
    sudoEditNoMin.unmount();

    // CustomLeaveForm empty values and input change to empty
    let leaveValOut = null;
    const leaveEmpty = render(
      h(CustomLeaveForm, {
        context: { usage: 'apply' },
        value: { days: null, reason: '' },
        readonly: false,
        onChange: (v) => { leaveValOut = v; },
      })
    );
    const daysInp = leaveEmpty.container.querySelector('input[type="number"]');
    if (daysInp) {
      act(() => setInputValue(daysInp, ''));
    }
    leaveEmpty.unmount();

    // CustomLeaveForm readonly empty
    const leaveReadonlyEmpty = render(
      h(CustomLeaveForm, {
        context: { usage: 'view' },
        value: { days: null, reason: '' },
        readonly: true,
        onChange: () => {},
      })
    );
    assert.ok(leaveReadonlyEmpty.container.textContent?.includes('—'));
    leaveReadonlyEmpty.unmount();

    // registerAdminCustomFields RtmForms fallback branch
    resetAdminCustomFields();
    delete window.registerHostFormField;
    const registeredFields = {};
    window.RtmForms = {
      registerHostFormField: (key, def) => { registeredFields[key] = def; },
    };
    registerAdminCustomFields();
    assert.ok(registeredFields['userSelect']);
    assert.ok(registeredFields['deptSelect']);
    resetAdminCustomFields();

    // registerAdminCustomForms all forms mount & handles
    resetAdminCustomForms();
    const registeredHostForms = {};
    window.registerHostForm = (key, def) => { registeredHostForms[key] = def; };
    await registerAdminCustomForms();

    // 1. sudo_apply
    const sudoFormDef = registeredHostForms['sudo_apply'];
    const sudoContainer = document.createElement('div');
    document.body.appendChild(sudoContainer);
    let sudoDataOutput = null;
    const sudoInst = sudoFormDef.mount(sudoContainer, {
      value: { reason: '短', requestedMinutes: 10 },
      context: { usage: 'apply' },
      onChange: (d) => { sudoDataOutput = d; },
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    const sudoTa = sudoContainer.querySelector('textarea');
    if (sudoTa) {
      act(() => {
        setInputValue(sudoTa, '详细生产运维合规处置排障验证');
      });
    }
    const sudoNum = sudoContainer.querySelector('input[type="number"]');
    if (sudoNum) {
      act(() => {
        setInputValue(sudoNum, '');
        setInputValue(sudoNum, '45');
      });
    }
    const sudoBad = sudoInst.handle.prepareSubmit();
    assert.equal(sudoBad.ok, false);
    const sudoReject = sudoInst.handle.prepareSubmit('reject');
    assert.equal(sudoReject.ok, true);
    sudoInst.handle.update({ value: { reason: '详细生产运维合规处置排障', requestedMinutes: 30 } });
    const sudoOk = sudoInst.handle.prepareSubmit();
    assert.equal(sudoOk.ok, true);
    sudoInst.unmount();

    // 2. custom_leave_flow
    const leaveFormDef = registeredHostForms['custom_leave_flow'];
    const leaveContainer = document.createElement('div');
    document.body.appendChild(leaveContainer);
    let leaveDataOutput = null;
    const leaveInst = leaveFormDef.mount(leaveContainer, {
      value: { days: 0, reason: '' },
      context: { usage: 'apply' },
      onChange: (d) => { leaveDataOutput = d; },
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    const leaveBad1 = leaveInst.handle.prepareSubmit();
    assert.equal(leaveBad1.ok, false);
    leaveInst.handle.update({ value: { days: 3, reason: '' } });
    const leaveBad2 = leaveInst.handle.prepareSubmit();
    assert.equal(leaveBad2.ok, false);
    const leaveReject = leaveInst.handle.prepareSubmit('reject');
    assert.equal(leaveReject.ok, true);

    // Click quick day buttons [1, 3, 5]
    const leaveQuickBtns = Array.from(leaveContainer.querySelectorAll('button')).filter((b) => /\d+/.test(b.textContent || ''));
    leaveQuickBtns.forEach((b) => act(() => b.click()));
    const leaveInput = leaveContainer.querySelector('input[type="number"]');
    if (leaveInput) {
      act(() => {
        setInputValue(leaveInput, '');
        setInputValue(leaveInput, '3');
      });
    }
    const leaveTa = leaveContainer.querySelector('textarea');
    if (leaveTa) {
      act(() => {
        setInputValue(leaveTa, '事假就医检查');
      });
    }
    leaveInst.handle.update({ value: { days: 3, reason: '身体不适就诊' } });
    const leaveOk = leaveInst.handle.prepareSubmit();
    assert.equal(leaveOk.ok, true);
    leaveInst.unmount();

    // 3. leave_apply_demo
    const applyDemoDef = registeredHostForms['leave_apply_demo'];
    const applyDemoContainer = document.createElement('div');
    document.body.appendChild(applyDemoContainer);
    const applyDemoInst = applyDemoDef.mount(applyDemoContainer, {
      value: { requestedDays: 3, reason: '旅行' },
      context: { usage: 'apply' },
      onChange: () => {},
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    const applyInput = applyDemoContainer.querySelector('input[type="number"]');
    if (applyInput) {
      act(() => {
        setInputValue(applyInput, '');
        setInputValue(applyInput, '4');
      });
    }
    const applyTxt = applyDemoContainer.querySelector('textarea');
    if (applyTxt) {
      act(() => {
        setInputValue(applyTxt, '家庭事务旅行请假');
      });
    }
    applyDemoInst.handle.update({ value: { requestedDays: 0, reason: '' } });
    const applyBad1 = applyDemoInst.handle.prepareSubmit();
    assert.equal(applyBad1.ok, false);
    applyDemoInst.handle.update({ value: { requestedDays: 2, reason: '' } });
    const applyBad2 = applyDemoInst.handle.prepareSubmit();
    assert.equal(applyBad2.ok, false);
    const applyReject = applyDemoInst.handle.prepareSubmit('reject');
    assert.equal(applyReject.ok, true);
    applyDemoInst.handle.update({ value: { requestedDays: 2, reason: '事假' } });
    const applyOk = applyDemoInst.handle.prepareSubmit();
    assert.equal(applyOk.ok, true);
    applyDemoInst.unmount();

    // 4. leave_hr_demo
    const hrDemoDef = registeredHostForms['leave_hr_demo'];
    const hrDemoContainer = document.createElement('div');
    document.body.appendChild(hrDemoContainer);
    const hrDemoInst = hrDemoDef.mount(hrDemoContainer, {
      context: { data: { leaveDays: 3, requestedDays: 3, managerRemark: '部门主管同意' } },
      value: { hrRemark: '人事初审' },
      onChange: () => {},
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    const hrTxt = hrDemoContainer.querySelector('textarea');
    if (hrTxt) {
      act(() => {
        setInputValue(hrTxt, '年假扣减核算完成');
      });
    }
    hrDemoInst.handle.update({ value: { hrRemark: '核准' } });
    const hrOk = hrDemoInst.handle.prepareSubmit();
    assert.equal(hrOk.ok, true);
    hrDemoInst.unmount();
  }

  // =========================================================================
  // 36. BpmnEmbed & WorkbenchBpmnBlocks Full Event Branches
  // =========================================================================
  {
    // BpmnEmbed stm-nav without path & full fields
    const embedFull = render(
      h(BpmnEmbed, {
        tag: 'stm-bpmn-full-embed',
        attributes: { 'user-id': 'u1' },
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    window.dispatchEvent(new CustomEvent('stm-nav', { detail: {} }));
    window.dispatchEvent(new CustomEvent('stm-nav', {
      detail: {
        path: '/bpm/todo',
        tab: 'history',
        jobId: 'j1',
        incidentId: 'inc1',
        instanceId: 'inst1',
        procInstId: 'pi1',
        activityId: 'act1',
        planId: 'plan1',
        batchId: 'batch1',
        sourceDefId: 's1',
        targetDefId: 't1',
      },
    }));
    act(() => {
      bumpSessionScopeGeneration('switch-tenant');
    });
    embedFull.unmount();

    // createBpmnWcPage permissions & navigation
    const rolesBackup = useAuthStore.getState().roles;
    const permissionsBackup = useAuthStore.getState().permissions;

    useAuthStore.setState({
      roles: [{ id: 'r_super', code: 'admin', isSuperAdmin: true }],
      permissions: ['*'],
    });

    const WcSuperPage = createBpmnWcPage('stm-bpmn-super-wc', {
      injectJobPermissions: true,
      injectTenantId: true,
      cardContainer: true,
      searchParamAttrs: ['tab'],
      searchParamAliases: { 'instance-id': ['instId', 'instanceId'] },
      orgPickerMode: 'manage',
      handleNavigationEvents: true,
    });
    const superPage = render(h(WcSuperPage));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    const wcEl = superPage.container.querySelector('stm-bpmn-super-wc');
    if (wcEl) {
      wcEl.dispatchEvent(new CustomEvent('navigate-launch'));
      wcEl.dispatchEvent(new CustomEvent('navigate-todo', { detail: {} }));
      wcEl.dispatchEvent(new CustomEvent('navigate-todo', { detail: { restoredTaskId: 'restored_t1' } }));
    }
    superPage.unmount();

    // Platform operator role
    useAuthStore.setState({
      roles: [{ id: 'r_op', code: 'platform_operator', isSuperAdmin: false }],
      permissions: ['bpmn:process:monitor'],
    });
    const WcOperatorPage = createBpmnWcPage('stm-bpmn-op-wc', {
      injectJobPermissions: true,
      orgPickerMode: 'simple',
    });
    const opPage = render(h(WcOperatorPage));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    opPage.unmount();

    // Restore auth state
    useAuthStore.setState({ roles: rolesBackup, permissions: permissionsBackup });

    // WorkbenchBpmnBlocks button clicks
    apiClient.get = async (url) => {
      if (url.includes('/my-todo')) {
        return {
          items: [{
            id: 'task_wb_1',
            name: '年度预算方案审议',
            instName: '财务预算申请',
            starterName: '李总',
            createTime: new Date().toISOString(),
          }],
          total: 1,
        };
      }
      if (url.includes('/my-applications')) {
        return {
          items: [{
            id: 'my_wb_1',
            name: '年假出游申报',
            startTime: new Date().toISOString(),
          }],
          total: 1,
        };
      }
      if (url.includes('/cc/mine')) {
        return {
          items: [{
            id: 'cc_wb_1',
            title: '全员加薪通知抄送',
            createTime: new Date().toISOString(),
          }],
          total: 1,
        };
      }
      if (url.includes('/defs/launchable')) {
        return [{ id: 'def_1', key: 'leave_flow', name: '员工请假流程', category: '人事行政' }];
      }
      if (url.includes('/message/unread-count')) return { unreadCount: 2 };
      if (url.includes('/delegation/my-rules')) return { items: [], total: 0 };
      if (url.includes('/tasks/task_wb_1')) {
        return {
          taskId: 'task_wb_1',
          taskName: '年度预算方案审议',
          variables: { amount: 50000 },
        };
      }
      return {};
    };

    let wbActCalled = null;
    apiClient.post = async (url, data) => {
      if (url.includes('/act')) { wbActCalled = data; }
      return { success: true };
    };

    const wbDash = render(h(WorkbenchBpmnDashboard));
    await act(async () => { await new Promise((r) => setTimeout(r, 60)); });

    const viewDetailBtn = Array.from(wbDash.container.querySelectorAll('button')).find((b) => b.textContent?.includes('查看详情'));
    if (viewDetailBtn) {
      await act(async () => {
        viewDetailBtn.click();
        await new Promise((r) => setTimeout(r, 50));
      });

      const modalCommentInput = document.body.querySelector('input[placeholder*="审批签署意见"]');
      if (modalCommentInput) {
        act(() => {
          setInputValue(modalCommentInput, '核准通过');
        });
      }
      const agreeBtn = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('同意'));
      if (agreeBtn) {
        await act(async () => {
          agreeBtn.click();
          await new Promise((r) => setTimeout(r, 40));
        });
        assert.equal(wbActCalled?.action, 'agree');
      }
    }

    const handleNowBtn = Array.from(wbDash.container.querySelectorAll('button')).find((b) => b.textContent?.includes('立即办理'));
    if (handleNowBtn) act(() => handleNowBtn.click());

    const tabButtons = Array.from(wbDash.container.querySelectorAll('button')).filter((b) => b.textContent?.includes('我的申请') || b.textContent?.includes('抄送'));
    if (tabButtons.length > 0) {
      act(() => tabButtons[0].click());
      const myProgressBtn = Array.from(wbDash.container.querySelectorAll('button')).find((b) => b.textContent?.includes('查看流转进度'));
      if (myProgressBtn) act(() => myProgressBtn.click());
    }

    if (tabButtons.length > 1) {
      act(() => tabButtons[1].click());
    }

    const launchAllBtn = Array.from(wbDash.container.querySelectorAll('button')).find((b) => b.textContent?.includes('全部 (1)'));
    if (launchAllBtn) act(() => launchAllBtn.click());

    wbDash.unmount();

    const wbActionBar = render(h(WorkbenchBpmnActionBar));
    const delegBtn = Array.from(wbActionBar.container.querySelectorAll('button')).find((b) => b.textContent?.includes('审批委托') || b.textContent?.includes('委托'));
    if (delegBtn) {
      act(() => delegBtn.click());
      const closeBtn = document.body.querySelector('button svg.lucide-x')?.closest('button');
      if (closeBtn) act(() => closeBtn.click());
    }
    wbActionBar.unmount();
  }

  // =========================================================================
  // 37. Complete BPMN Client 100% Branches & Consolidations
  // =========================================================================
  {
    // 1. DelegationRulesDialog
    const dlgNone = render(h(DelegationRulesDialog, { open: false, onClose: () => {} }));
    assert.equal(dlgNone.container.innerHTML, '');
    dlgNone.unmount();

    let dlgClosed = false;
    let totalCnt = 0;
    const dlgOpen = render(
      h(DelegationRulesDialog, {
        open: true,
        onClose: () => { dlgClosed = true; },
        onTotalUpdate: (t) => { totalCnt = t; },
      })
    );
    const dlgBackdrop = dlgOpen.container.querySelector('.fixed');
    if (dlgBackdrop) {
      act(() => dlgBackdrop.click());
      assert.ok(dlgClosed);
    }
    const dlgBox = dlgOpen.container.querySelector('.max-w-4xl');
    if (dlgBox) {
      act(() => dlgBox.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    }
    const closeBtn = dlgOpen.container.querySelector('button');
    if (closeBtn) act(() => closeBtn.click());
    dlgOpen.unmount();

    // 2. QuickTaskViewModal Error & Agree/Reject variations
    apiClient.get = async () => { throw new Error(''); };
    apiClient.post = async () => { throw new Error(''); };

    const qModal = render(
      h(QuickTaskViewModal, {
        task: { id: 'task_err_view' },
        onClose: () => {},
        onActionComplete: () => {},
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });

    const rejectBtn = Array.from(qModal.container.querySelectorAll('button')).find((b) => b.textContent?.includes('驳回'));
    if (rejectBtn) {
      await act(async () => {
        rejectBtn.click();
        await new Promise((r) => setTimeout(r, 30));
      });
      assert.ok(document.body.textContent?.includes('操作失败') || qModal.container.textContent?.includes('失败'));
    }
    qModal.unmount();

    // QuickTaskViewModal with empty comment agree and reject
    apiClient.post = async () => ({ success: true });
    const qvAgree = render(
      h(QuickTaskViewModal, {
        task: { id: 't_agree_blank' },
        onClose: () => {},
        onActionComplete: () => {},
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    const qvInput = qvAgree.container.querySelector('input');
    if (qvInput) act(() => setInputValue(qvInput, ''));
    const qvAgreeBtn = Array.from(qvAgree.container.querySelectorAll('button')).find((b) => b.textContent?.includes('同意'));
    if (qvAgreeBtn) await act(async () => { qvAgreeBtn.click(); await new Promise((r) => setTimeout(r, 20)); });
    qvAgree.unmount();

    const qvReject = render(
      h(QuickTaskViewModal, {
        task: { id: 't_reject_blank' },
        onClose: () => {},
        onActionComplete: () => {},
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    const qvInput2 = qvReject.container.querySelector('input');
    if (qvInput2) act(() => setInputValue(qvInput2, ''));
    const qvRejBtn = Array.from(qvReject.container.querySelectorAll('button')).find((b) => b.textContent?.includes('驳回'));
    if (qvRejBtn) await act(async () => { qvRejBtn.click(); await new Promise((r) => setTimeout(r, 20)); });
    qvReject.unmount();

    // QuickTaskViewModal with task null
    const qvNull = render(h(QuickTaskViewModal, { task: null, onClose: () => {}, onActionComplete: () => {} }));
    assert.equal(qvNull.container.innerHTML, '');
    qvNull.unmount();

    // 3. WorkbenchBpmnDashboard full tabs, quick launches & buttons
    apiClient.get = async () => { throw new Error('safeGet simulated network failure'); };
    const errDash = render(h(WorkbenchBpmnDashboard));
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    errDash.unmount();

    apiClient.get = async (url) => {
      if (url.includes('/my-todo')) {
        return {
          items: [{
            id: 't_preview_1',
            name: '待办单据标题',
            instName: '审批实例',
            starterName: '发起人A',
            createTime: new Date().toISOString(),
          }],
          total: 1,
        };
      }
      if (url.includes('/my-applications')) {
        return {
          items: [{
            id: 'a1',
            name: '年假申请单',
            currentNodeName: '主管初审',
            createTime: new Date().toISOString(),
          }],
          total: 1,
        };
      }
      if (url.includes('/cc/mine')) {
        return {
          items: [{
            id: 'c1',
            title: '知会公文通告',
            starterName: '行政部',
            createTime: new Date().toISOString(),
          }],
          total: 1,
        };
      }
      if (url.includes('/defs/launchable')) {
        return [
          { id: 'def_has_code', name: '请假流程', code: 'leave_flow' },
          { id: 'def_no_code', name: '无编码流程', code: '' },
        ];
      }
      return {};
    };
    const fullDash = render(h(WorkbenchBpmnDashboard));
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });

    // Click title to preview
    const titleSpan = fullDash.container.querySelector('span.hover\\:text-primary');
    if (titleSpan) {
      act(() => titleSpan.click());
      const modalClose = document.body.querySelector('button.lucide-x') || document.body.querySelector('button svg.lucide-x')?.closest('button');
      if (modalClose) act(() => modalClose.click());
    }

    // Click quick launch item with code
    const hasCodeLaunchBtn = Array.from(fullDash.container.querySelectorAll('button')).find((b) => b.textContent?.includes('请假流程'));
    if (hasCodeLaunchBtn) act(() => hasCodeLaunchBtn.click());

    // Click quick launch item with empty code
    const noCodeLaunchBtn = Array.from(fullDash.container.querySelectorAll('button')).find((b) => b.textContent?.includes('无编码流程'));
    if (noCodeLaunchBtn) act(() => noCodeLaunchBtn.click());

    const allDefsBtn = Array.from(fullDash.container.querySelectorAll('button')).find((b) => b.textContent?.includes('全部 (2)'));
    if (allDefsBtn) act(() => allDefsBtn.click());

    // Tab 2: My Applications
    const myTabBtn = Array.from(fullDash.container.querySelectorAll('button')).find((b) => b.textContent?.includes('我的申请'));
    if (myTabBtn) {
      act(() => myTabBtn.click());
      const progBtn = Array.from(fullDash.container.querySelectorAll('button')).find((b) => b.textContent?.includes('查看流转进度'));
      if (progBtn) act(() => progBtn.click());
      const btmMyBtn = Array.from(fullDash.container.querySelectorAll('button')).find((b) => b.textContent?.includes('前往我的申请'));
      if (btmMyBtn) act(() => btmMyBtn.click());
    }

    // Tab 3: CC
    const ccTabBtn = Array.from(fullDash.container.querySelectorAll('button')).find((b) => b.textContent?.includes('抄送'));
    if (ccTabBtn) {
      act(() => ccTabBtn.click());
      const btmCcBtn = Array.from(fullDash.container.querySelectorAll('button')).find((b) => b.textContent?.includes('前往抄送中心'));
      if (btmCcBtn) act(() => btmCcBtn.click());
    }

    // Tab 1: Back to Todo
    const todoTabBtn = Array.from(fullDash.container.querySelectorAll('button')).find((b) => b.textContent?.includes('我的待办'));
    if (todoTabBtn) {
      act(() => todoTabBtn.click());
      const btmTodoBtn = Array.from(fullDash.container.querySelectorAll('button')).find((b) => b.textContent?.includes('前往待办中心'));
      if (btmTodoBtn) act(() => btmTodoBtn.click());
    }

    // Search filter tests
    const searchInput = fullDash.container.querySelector('input');
    if (searchInput) {
      act(() => setInputValue(searchInput, '待办单据标题'));
      act(() => setInputValue(searchInput, '发起人A'));
      act(() => setInputValue(searchInput, ''));
    }

    // Click KPI Card 4 (Delegation)
    const kpiCards = Array.from(fullDash.container.querySelectorAll('.grid > div'));
    if (kpiCards[3]) {
      act(() => kpiCards[3].click());
    }

    fullDash.unmount();

    // CC empty list branch
    apiClient.get = async (url) => {
      if (url.includes('/cc/mine')) return { items: [], total: 0 };
      return {};
    };
    const ccEmptyDash = render(h(WorkbenchBpmnDashboard));
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    const ccTabEmptyBtn = Array.from(ccEmptyDash.container.querySelectorAll('button')).find((b) => b.textContent?.includes('抄送'));
    if (ccTabEmptyBtn) {
      act(() => ccTabEmptyBtn.click());
      assert.ok(ccEmptyDash.container.textContent?.includes('暂无抄送'));
    }
    ccEmptyDash.unmount();

    // 4. BpmnEmbed theme & onTokenUpdated & reuse element & scope clear
    const embedTheme = render(h(BpmnEmbed, { tag: 'stm-bpmn-violet', theme: 'violet' }));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    embedTheme.unmount();

    const embedReuse = render(h(BpmnEmbed, { tag: 'stm-bpmn-reuse-wc', attributes: { k1: 'v1' } }));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    const elReuse = embedReuse.container.querySelector('stm-bpmn-reuse-wc');
    if (elReuse && elReuse.customRequest) {
      setCustomRefreshExecutor(async () => 'tok_refreshed_from_adapter');
      const origFetch = globalThis.fetch;
      globalThis.fetch = async () => new Response(JSON.stringify({ code: 0, data: 'ok' }), {
        headers: { 'content-type': 'application/json' },
        status: 200,
      });
      elReuse.setAttribute('auth-token', 'old_tok');
      await elReuse.customRequest.responseInterceptor(new Response(null, { status: 401 }), { url: '/test', init: {} });
      assert.equal(elReuse.getAttribute('auth-token'), 'tok_refreshed_from_adapter');
      setCustomRefreshExecutor(null);
      globalThis.fetch = origFetch;
    }
    // Rerender same tag with updated attributes / refresh-key MUST NOT abort in-flight requests
    const inFlightCtx = { url: '/api/bpmn/tasks/t_1/act', init: {} };
    elReuse?.customRequest?.requestInterceptor?.(inFlightCtx);
    const inFlightSignal = inFlightCtx.init?.signal;
    assert.ok(inFlightSignal && inFlightSignal.aborted === false, 'initial request signal must not be aborted');

    embedReuse.rerender(
      h(BpmnEmbed, {
        tag: 'stm-bpmn-reuse-wc',
        attributes: { k1: 'v2', 'refresh-key': '1' },
        properties: { hostPropA: 'valA' },
        events: { 'custom-ev': () => {} },
      }),
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    assert.equal(elReuse?.getAttribute('k1'), 'v2');
    assert.equal(elReuse?.getAttribute('refresh-key'), '1');
    assert.equal(elReuse?.hostPropA, 'valA');
    assert.equal(inFlightSignal.aborted, false, 'refresh-key / attribute rerender must NOT abort in-flight request');

    embedReuse.rerender(
      h(BpmnEmbed, {
        tag: 'stm-bpmn-reuse-wc',
        attributes: { 'refresh-key': '2' },
        properties: {},
      }),
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    assert.equal(elReuse?.getAttribute('k1'), null, 'removed attribute should be cleared');
    assert.equal(elReuse?.hostPropA, undefined, 'removed property should be cleared');
    assert.equal(inFlightSignal.aborted, false, 'incremental cleanup must still preserve in-flight signal');

    embedReuse.unmount();
    assert.equal(inFlightSignal.aborted, true, 'unmount must abort in-flight signal');

    // BpmnEmbed scope invalidation with token cleared
    clearAccessToken();
    const embedTokenClear = render(h(BpmnEmbed, { tag: 'stm-bpmn-token-clear' }));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    const elTok = embedTokenClear.container.querySelector('stm-bpmn-token-clear');
    if (elTok && elTok.customRequest) {
      assert.equal(elTok.customRequest.headers()?.Authorization, undefined);
    }
    act(() => {
      bumpSessionScopeGeneration('scope-test-clear');
    });
    embedTokenClear.unmount();

    // 5. createBpmnWcPage orgPicker manage and simple modes & realtimeTopic
    defaultExtensionRegistry.setScope('sess_test', 'tenant_test');
    defaultExtensionRegistry.registerStaticExtension({
      pluginId: 'org',
      capabilities: [
        {
          id: ORG_IDENTITY_PICKER_CAPABILITY,
          create: () => ({
            starterPicker: () => {},
            approverPicker: () => {},
            reassignPicker: () => {},
            assignmentUIExtensions: {},
            ccEditor: {},
          }),
        },
      ],
    });
    const WcManagePage = createBpmnWcPage('stm-wc-manage-p', { orgPickerMode: 'manage' });
    const pManage = render(h(WcManagePage));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    pManage.unmount();

    const WcSimplePage = createBpmnWcPage('stm-wc-simple-p', { orgPickerMode: 'simple' });
    const pSimple = render(h(WcSimplePage));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    pSimple.unmount();

    const WcTopicPage = createBpmnWcPage('stm-wc-topic-p', { refreshOnTopic: 'bpmn.refresh' });
    const pTopic = render(h(WcTopicPage));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    act(() => {
      realtimeClient.emit('bpmn.refresh', { data: 'test' });
    });
    pTopic.unmount();

    const defOptsPage = createBpmnWcPage('stm-def-opts-tag');
    const dp = render(h(defOptsPage));
    dp.unmount();

    // 6. custom-forms/bpmn-custom-fields
    const msRoot = document.createElement('div');
    document.body.appendChild(msRoot);
    let msVal = null;
    const ms1 = render(
      h(HostMemberSelectField, {
        value: null,
        onChange: (v) => { msVal = v; },
        field: { multiple: false },
      }),
      { container: msRoot }
    );
    ms1.unmount();

    // HostDepartmentSelectField readonly and empty items
    apiClient.get = async (url) => {
      if (url.includes('/org/departments')) return { items: null };
      return {};
    };
    const ds1 = render(h(HostDepartmentSelectField, { value: ['d_none'], readonly: true, onChange: () => {} }));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    assert.ok(ds1.container.textContent?.includes('d_none'));
    ds1.unmount();

    const ds2 = render(h(HostDepartmentSelectField, { value: [], readonly: true, onChange: () => {} }));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    assert.ok(ds2.container.textContent?.includes('—'));
    ds2.unmount();

    apiClient.get = async () => { throw new Error('dept error'); };
    const ds3 = render(h(HostDepartmentSelectField, { value: '', readonly: false, field: { multiple: false }, onChange: () => {} }));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    ds3.unmount();

    // 7. custom-forms/bpmn-custom-forms mount variations
    const sudoApplyEmpty = render(h(SudoApplyForm, { context: { usage: 'apply' }, value: undefined, onChange: () => {} }));
    sudoApplyEmpty.unmount();

    const sudoViewEmptyReason = render(h(SudoApplyForm, { context: { usage: 'view' }, value: { reason: '' }, readonly: true, onChange: () => {} }));
    assert.ok(sudoViewEmptyReason.container.textContent?.includes('—'));
    sudoViewEmptyReason.unmount();

    const clf = render(h(CustomLeaveForm, { context: { usage: 'apply' }, value: { days: 2.5, reason: '旅行' }, onChange: () => {} }));
    const clfDaysInput = clf.container.querySelector('input[type="number"]');
    if (clfDaysInput) act(() => setInputValue(clfDaysInput, ''));
    clf.unmount();

    const regHostForms37 = {};
    window.registerHostForm = (k, d) => { regHostForms37[k] = d; };
    resetAdminCustomForms();
    await registerAdminCustomForms();

    const leaveMountDef = regHostForms37['custom_leave_flow'];
    if (leaveMountDef) {
      const c = document.createElement('div');
      document.body.appendChild(c);
      const inst = leaveMountDef.mount(c, {
        context: { usage: 'apply' },
        value: { days: null, reason: 'test' },
        onChange: () => {},
      });
      const resBad = inst.handle.prepareSubmit();
      assert.equal(resBad.ok, false);
      inst.unmount();
    }

    const applyMountDef = regHostForms37['leave_apply_demo'];
    if (applyMountDef) {
      const c = document.createElement('div');
      document.body.appendChild(c);
      const inst = applyMountDef.mount(c, { onChange: () => {} });
      const resBadDays = inst.handle.prepareSubmit();
      assert.equal(resBadDays.ok, false);
      inst.unmount();

      const c2 = document.createElement('div');
      document.body.appendChild(c2);
      const inst2 = applyMountDef.mount(c2, {
        context: { usage: 'view' },
        value: { requestedDays: null, reason: '' },
        readonly: true,
        onChange: () => {},
      });
      await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
      assert.ok(c2.textContent?.includes('—'));
      inst2.unmount();
    }

    const hrMountDef = regHostForms37['leave_hr_demo'];
    if (hrMountDef) {
      const c = document.createElement('div');
      document.body.appendChild(c);
      const inst = hrMountDef.mount(c, {
        context: { data: { leaveDays: 3 } },
        value: {},
        onChange: () => {},
      });
      inst.handle.update({ value: { leaveDays: null } });
      inst.handle.update({ value: { leaveDays: 5 } });
      inst.unmount();
    }

    // 8. DelegationRuleModal toLocalDatetimeString edge cases & scopeValues null & sensitive defs
    taskGovernanceApi.listCategories = async () => null;
    apiClient.get = async (url) => null;
    const drmNulls = render(
      h(DelegationRuleModal, {
        open: true,
        onOpenChange: () => {},
        onSuccess: () => {},
        editingRule: {
          id: 'rule_edge',
          delegatorId: 'u1',
          delegateeId: 'u2',
          startTime: undefined,
          endTime: 'invalid_iso_date',
          scopeType: 'CATEGORY',
          scopeValues: null, // b11[1]@L95(binary-expr)
        },
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    drmNulls.unmount();

    const drmProcessNulls = render(
      h(DelegationRuleModal, {
        open: true,
        onOpenChange: () => {},
        onSuccess: () => {},
        editingRule: {
          id: 'rule_proc_null',
          delegatorId: 'u1',
          delegateeId: 'u2',
          scopeType: 'PROCESS',
          scopeValues: null, // b13[1]@L98(binary-expr)
        },
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    drmProcessNulls.unmount();

    taskGovernanceApi.listCategories = async () => [{ id: 'c1', code: 'hr_cat', name: '人事' }];
    apiClient.get = async (url) => {
      if (url.includes('/defs')) {
        return [
          { id: 'd_sens1', name: '薪资与人事任命', procDefKey: 'sal_code' }, // has procDefKey, no code (b23[1])
          { id: 'd_sens2', name: '保密流程', code: 'secret_code' }, // no procDefKey, has code (b22[1], b24[1])
          { id: 'd_sens3', name: '普通流程', procDefKey: '', code: '' },
        ];
      }
      return {};
    };
    let drmHandlers = null;
    const drmSens = render(
      h(DelegationRuleModal, {
        open: true,
        initialScopeType: 'PROCESS',
        onOpenChange: () => {},
        onSuccess: () => {},
        editingRule: null,
        onTestHandlers: (h) => { drmHandlers = h; },
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    if (drmHandlers) {
      act(() => drmHandlers.setAvailableDefs([
        { id: 'd_sens1', name: '薪资与人事任命', procDefKey: 'sal_code' },
        { id: 'd_sens2', name: '保密流程', code: 'secret_code' },
        { id: 'd_sens3', name: '普通流程', procDefKey: '', code: '' },
      ]));
      act(() => drmHandlers.setExcludedProcessKeys([]));
      act(() => drmHandlers.handleToggleConfidential(true));
      act(() => drmHandlers.handleToggleConfidential(false));
    }
    drmSens.unmount();

    // 9. BpmnEmbed edge cases: theme zinc vs non-zinc, loadError empty message & retry, properties cleanup, liveToken
    localStorage.setItem('admin2_theme', 'rose');
    const embedThemeRose = render(h(BpmnEmbed, { tag: 'stm-bpmn-rose' }));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    embedThemeRose.unmount();
    localStorage.removeItem('admin2_theme');

    // BpmnEmbed properties scope invalidation with liveToken set and cleared
    setAccessToken('tok_live_123');
    const embedProps = render(h(BpmnEmbed, { tag: 'stm-bpmn-props', properties: { testField: 'val123' } }));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    act(() => {
      bumpSessionScopeGeneration('scope-test-with-token');
    });
    clearAccessToken();
    act(() => {
      bumpSessionScopeGeneration('scope-test-no-token');
    });
    embedProps.unmount();

    // BpmnEmbed load error with empty message fallback & retry
    const origRegisterHostForm = window.registerHostForm;
    resetAdminCustomForms();
    window.registerHostForm = () => { throw new Error(''); };
    const embedLoadErr = render(h(BpmnEmbed, { tag: 'stm-bpmn-err-wc' }));
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    assert.ok(embedLoadErr.container.textContent?.includes('加载流程引擎组件失败'));
    // Click retry
    window.registerHostForm = origRegisterHostForm;
    resetAdminCustomForms();
    const retryBtn = embedLoadErr.container.querySelector('button');
    if (retryBtn) {
      act(() => retryBtn.click());
    }
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    embedLoadErr.unmount();

    // 10. bpmn-custom-forms: leave_apply_demo requestedDays null in editable mode & prepareSubmit
    const regHostForm = window.registerHostForm;
    if (typeof regHostForm === 'function') {
      let leaveConfig = null;
      window.registerHostForm = (key, config) => {
        if (key === 'leave_apply_demo') leaveConfig = config;
        if (typeof origRegisterHostForm === 'function') origRegisterHostForm(key, config);
      };
      resetAdminCustomForms();
      await registerAdminCustomForms();
      if (leaveConfig && typeof leaveConfig.mount === 'function') {
        const dummyDiv = document.createElement('div');
        document.body.appendChild(dummyDiv);
        const mounted = leaveConfig.mount(dummyDiv, {
          context: { usage: 'apply' },
          value: { requestedDays: null, reason: '请假事由说明' },
          readonly: false,
          onChange: () => {},
        });
        await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
        // b49[1]@L356 is hit
        const inputNum = dummyDiv.querySelector('input[type="number"]');
        assert.equal(inputNum?.value, '');
        // b54[1]@L403 prepareSubmit with requestedDays null
        const submitRes = mounted.handle.prepareSubmit();
        assert.equal(submitRes.ok, false);
        assert.ok(submitRes.errors?.includes('申请天数必须大于 0'));
        mounted.unmount();
        dummyDiv.remove();
      }
      window.registerHostForm = origRegisterHostForm;
    }

    // 11. HandoffWizardSheet complete branch & function coverage
    let hwHandlers = null;
    const hwPropsHooks = render(
      h(HandoffWizardSheet, {
        open: true,
        initialStep: 2,
        initialSourceUserId: 'u_src',
        initialTargetUserId: 'u_tgt',
        initialAssetSummary: {
          directTasks: [{ id: 't_split', name: '待办A', processDefinitionKey: 'proc_a' }],
          candidateTasks: [
            { id: 'c_sole', name: '唯一孤岛', isSoleCandidate: true, processInstanceId: 'pi_1' },
            { id: 'c_split', name: '', isSoleCandidate: false, processInstanceId: 'pi_2', groupIds: ['g1'] }, // empty name -> '候选任务' (b115)
          ],
          startedInstances: [{ id: 'i_split_id', businessKey: '', processDefinitionKey: 'proc_c' }],
          counts: { directTasksCount: 1, candidateTasksCount: 2, startedInstancesCount: 1, soleCandidateIslandCount: 1 },
        },
        initialItemTargetUserMap: { t_split: 'u_deleg_1' },
        onTestHandlers: (h) => { hwHandlers = h; },
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });

    if (hwHandlers) {
      act(() => hwHandlers.handleSourceUserSelect('src_1', [{ id: 'src_1' }]));
      act(() => hwHandlers.handleSourceUserSelect('', []));
      act(() => hwHandlers.handleTargetUserSelect('tgt_1', [{ id: 'tgt_1' }]));
      act(() => hwHandlers.handleTargetUserSelect('', []));
      act(() => hwHandlers.handleSplitTargetChange('t_split', 'u_assigned'));
      act(() => hwHandlers.handleSplitTargetChange('t_split', null));
      act(() => hwHandlers.handleSplitTargetChange('t_split', 'u_assigned'));
      act(() => hwHandlers.removeSplitTarget('t_split')); // L100-102
      act(() => hwHandlers.removeSplitTarget('not_found_key')); // b11[1]@L99
      act(() => hwHandlers.handleCandidateCheck({ id: 'c_sole', isSoleCandidate: true }, true)); // b95[0]@L735
      act(() => hwHandlers.handleCandidateCheck({ id: 'c_split', isSoleCandidate: false }, true));
      act(() => hwHandlers.handleCandidateCheck({ id: 'c_split', isSoleCandidate: false }, false));
      act(() => hwHandlers.handleAutoJoinChange(true));
      act(() => hwHandlers.handleAutoJoinChange(false));
      act(() => hwHandlers.createSplitChangeHandler('t_split')('u1'));
      act(() => hwHandlers.createSplitChangeHandler('t_split')(null));
      act(() => hwHandlers.createSplitChangeHandler('c_split')('u1'));
      act(() => hwHandlers.createSplitChangeHandler('c_split')(null));
      act(() => hwHandlers.createSplitChangeHandler('i_split_id')('u1'));
      act(() => hwHandlers.createSplitChangeHandler('i_split_id')(null));

      // handleScanAssets branches
      act(() => hwHandlers.setSourceUserId('u_src_1'));
      taskGovernanceApi.scanUserAssets = async () => ({
        directTasks: [{ id: 'dt1' }],
        startedInstances: [{ id: 'si1' }],
        candidateTasks: [{ id: 'ct1' }],
      });
      await act(async () => { await hwHandlers.handleScanAssets(); });
      taskGovernanceApi.scanUserAssets = async () => ({
        directTasks: [],
        startedInstances: null,
        candidateTasks: null,
      });
      await act(async () => { await hwHandlers.handleScanAssets(); });
      taskGovernanceApi.scanUserAssets = async () => { throw new Error(''); };
      await act(async () => { await hwHandlers.handleScanAssets(); });

      // missingSolo test:
      act(() => {
        hwHandlers.setAssetSummary({
          directTasks: [],
          candidateTasks: [{ id: 'c_solo_dyn', isSoleCandidate: true, processInstanceId: 'pi_dyn' }],
          startedInstances: [],
        });
      });
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      act(() => hwHandlers.setSelectedCandidateTaskIds([]));
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      act(() => hwHandlers.handleGoStep3()); // b26[0]@L204 & lines 205

      // candidateTasks null in handleGoStep3 (b26[1]@L230)
      act(() => {
        hwHandlers.setAssetSummary({
          directTasks: [],
          candidateTasks: null,
          startedInstances: [],
        });
      });
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      act(() => hwHandlers.handleGoStep3());

      // getEffectiveItemTargetUserMap permutations
      act(() => {
        hwHandlers.setHandoffScope('ALL');
        hwHandlers.setTransferStartedInstances(true);
        hwHandlers.setAutoJoinCandidateGroups(true);
      });
      act(() => hwHandlers.getEffectiveItemTargetUserMap()); // b37, b40
      act(() => {
        hwHandlers.setTransferStartedInstances(false);
        hwHandlers.setAutoJoinCandidateGroups(false);
      });
      act(() => hwHandlers.getEffectiveItemTargetUserMap()); // b38, b40 false branch
      act(() => {
        hwHandlers.setTransferStartedInstances(true);
        hwHandlers.setAutoJoinCandidateGroups(true);
        hwHandlers.setAssetSummary({
          directTasks: [],
          candidateTasks: null,
          startedInstances: null,
        });
      });
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      act(() => hwHandlers.getEffectiveItemTargetUserMap()); // b39[1], b42[1]

      // handleExecuteHandoff error fallback
      const origExecHandoff = taskGovernanceApi.executeHandoff;
      taskGovernanceApi.executeHandoff = async () => { throw new Error(''); };
      await act(async () => { await hwHandlers.handleExecuteHandoff(); }); // b47[1]@L303
      // handleExecuteHandoff non-empty map
      taskGovernanceApi.executeHandoff = async () => ({ batchNo: 'B999' });
      act(() => {
        hwHandlers.setAssetSummary({
          directTasks: [{ id: 't_split', name: 'Task1', processDefinitionKey: 'p1' }],
          candidateTasks: [],
          startedInstances: [],
        });
        hwHandlers.setSourceUserId('u_src_1');
        hwHandlers.setTargetUserId('u_tgt_1');
        hwHandlers.setReason('离职交接说明充足');
        hwHandlers.setHandoffScope('ALL');
        hwHandlers.setTransferStartedInstances(true);
        hwHandlers.setItemTargetUserMap({ t_split: 'u_diff_target' });
      });
      await act(async () => { await hwHandlers.handleExecuteHandoff(); }); // b49[0]@L328
      taskGovernanceApi.executeHandoff = origExecHandoff;
    }
    hwPropsHooks.unmount();

    // Step 3 with autoJoinCandidateGroups=false (b104[1]@L797)
    const hwStep3NoAutoJoin = render(
      h(HandoffWizardSheet, {
        open: true,
        initialStep: 3,
        initialSourceUserId: 'u_src',
        initialTargetUserId: 'u_tgt',
        initialAssetSummary: {
          directTasks: [{ id: 't1', name: 'Task1', processDefinitionKey: 'p1' }],
          candidateTasks: [],
          startedInstances: [],
          counts: { directTasksCount: 1, candidateTasksCount: 0, startedInstancesCount: 0, soleCandidateIslandCount: 0 },
        },
        onTestHandlers: (h) => {
          h.setAutoJoinCandidateGroups(false);
        },
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    hwStep3NoAutoJoin.unmount();

    // Step 2 empty assets table colSpan (b70[0]@L534, b81[1]@L640, b55[1], b56[1])
    const hwEmptyAssetsCustom = render(
      h(HandoffWizardSheet, {
        open: true,
        initialStep: 2,
        initialHandoffScope: 'CUSTOM',
        initialSourceUserId: 'u_src',
        initialTargetUserId: 'u_tgt',
        initialAssetSummary: {
          directTasks: [],
          candidateTasks: null,
          startedInstances: null,
          counts: { directTasksCount: 0, candidateTasksCount: 0, startedInstancesCount: 0, soleCandidateIslandCount: 0 },
        },
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    hwEmptyAssetsCustom.unmount();

    const hwEmptyAssetsAll = render(
      h(HandoffWizardSheet, {
        open: true,
        initialStep: 2,
        initialHandoffScope: 'ALL',
        initialSourceUserId: 'u_src',
        initialTargetUserId: 'u_tgt',
        initialAssetSummary: {
          directTasks: [],
          candidateTasks: [],
          startedInstances: [],
          counts: { directTasksCount: 0, candidateTasksCount: 0, startedInstancesCount: 0, soleCandidateIslandCount: 0 },
        },
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    hwEmptyAssetsAll.unmount();

    // Step 3 with no solo risk to trigger fn84@L945
    const hwStep3NoRisk = render(
      h(HandoffWizardSheet, {
        open: true,
        initialStep: 3,
        initialHandoffScope: 'ALL',
        initialSourceUserId: 'u_src',
        initialTargetUserId: 'u_tgt',
        initialAssetSummary: {
          directTasks: [{ id: 't1', name: 'Task 1' }],
          candidateTasks: [{ id: 'c1', name: 'Cand 1', isSoleCandidate: false, processInstanceId: 'pi_x' }],
          startedInstances: [{ id: 'i1', name: 'Inst 1', processDefinitionKey: 'pk_x' }],
          counts: { directTasksCount: 1, candidateTasksCount: 1, startedInstancesCount: 1, soleCandidateIslandCount: 0 },
        },
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    hwStep3NoRisk.unmount();

    // Step 4 with non-transferring options & custom scope (b140, b142, b143)
    const hwStep4Custom = render(
      h(HandoffWizardSheet, {
        open: true,
        initialStep: 4,
        initialHandoffScope: 'CUSTOM',
        initialSourceUserId: 'u_src',
        initialTargetUserId: 'u_tgt',
        initialAssetSummary: {
          directTasks: [{ id: 't1', name: 'Task 1' }],
          candidateTasks: null,
          startedInstances: null,
          counts: { directTasksCount: 1, candidateTasksCount: 0, startedInstancesCount: 0, soleCandidateIslandCount: 0 },
        },
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    hwStep4Custom.unmount();

    // Step 4 with ALL scope & effectiveAutoJoin false
    let hw4AllHandlers = null;
    const hwStep4All = render(
      h(HandoffWizardSheet, {
        open: true,
        initialStep: 4,
        initialHandoffScope: 'ALL',
        initialSourceUserId: '',
        initialTargetUserId: '',
        initialAssetSummary: {
          directTasks: [{ id: 't1', name: 'Task 1' }],
          candidateTasks: null,
          startedInstances: null,
          counts: { directTasksCount: 1, candidateTasksCount: 0, startedInstancesCount: 0, soleCandidateIslandCount: 0 },
        },
        onTestHandlers: (h) => { hw4AllHandlers = h; },
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    if (hw4AllHandlers) {
      act(() => hw4AllHandlers.setAutoJoinCandidateGroups(false));
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    }
    hwStep4All.unmount();

    // 12. WorkbenchBpmnBlocks: QuickTaskViewModal !taskId early return, KPIs, tabs, quick launch
    const qModalEmptyTask = render(
      h(QuickTaskViewModal, {
        task: { id: '', name: '无ID任务' },
        onClose: () => {},
        onActionComplete: () => {},
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    const agreeBtn = Array.from(qModalEmptyTask.container.querySelectorAll('button')).find((b) => b.textContent?.includes('同意'));
    if (agreeBtn) {
      act(() => agreeBtn.click()); // hits b20[0]@L226: if (!taskId) return;
    }
    qModalEmptyTask.unmount();

    // WorkbenchBpmnDashboard full coverage with onTestHandlers
    let wbHandlers = null;
    const wbFull = render(
      h(WorkbenchBpmnDashboard, {
        onTestHandlers: (h) => { wbHandlers = h; },
      })
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });

    if (wbHandlers) {
      // 1. KPI clicks & tab transitions
      act(() => wbHandlers.setActiveTab('todo'));
      act(() => wbHandlers.setActiveTab('my'));
      act(() => wbHandlers.setActiveTab('cc'));
      act(() => wbHandlers.handleKpiClick(wbHandlers.kpis[0])); // todo
      act(() => wbHandlers.handleKpiClick(wbHandlers.kpis[1])); // my
      act(() => wbHandlers.handleKpiClick(wbHandlers.kpis[2])); // defs -> action()
      act(() => wbHandlers.handleKpiClick(wbHandlers.kpis[3])); // msg -> cc

      // 2. Set items with all edge-case branch permutations
      act(() => {
        wbHandlers.setTodoList([
          { id: 't1', instName: '请假审批', name: '部门主管审批', starterName: '张三' },
          { id: 't2', instName: undefined, name: '报销审批', starterName: undefined }, // b52[1], b53[1], b71[1]
          { id: '', instName: undefined, name: undefined, starterName: undefined }, // b52[2], b69[1]
        ]);
        wbHandlers.setTodoTotal(3);

        wbHandlers.setMyList([
          { id: 'm1', name: '我提交的请假单', createTime: new Date().toISOString() },
          { id: 'm2', name: '', createTime: new Date().toISOString() }, // b74[1]
        ]);
        wbHandlers.setMyTotal(2);

        wbHandlers.setCcList([
          { id: 'c1', title: '全员周报通报', starterName: '李四', createTime: new Date().toISOString() },
          { id: 'c2', title: '', starterName: '', createTime: new Date().toISOString() }, // b79[1]
        ]);
        wbHandlers.setCcTotal(2);

        wbHandlers.setDefs([
          { id: 'd1', name: '请假流程', description: '员工日常请假', code: 'leave-apply' },
          { id: 'd2', name: '简易报备', description: '', code: '' }, // b57[1]
        ]);

        wbHandlers.setUnreadCount(5);
        wbHandlers.setHasDelegation(true);
        wbHandlers.setActiveTab('todo');
      });
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });

      const allDefsBtn = Array.from(wbFull.container.querySelectorAll('button')).find((b) => b.textContent?.includes('全部'));
      if (allDefsBtn) act(() => allDefsBtn.click());

      // 3. Search keyword permutations (matches title, matches starter, matches none)
      act(() => wbHandlers.setSearchKeyword('报销'));
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      act(() => wbHandlers.setSearchKeyword('张三'));
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      act(() => wbHandlers.setSearchKeyword('nomatchxyz'));
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      act(() => wbHandlers.setSearchKeyword(''));
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });

      const wbSearchInput = wbFull.container.querySelector('input[placeholder*="搜索"]');
      if (wbSearchInput) {
        act(() => {
          wbSearchInput.value = '报销';
          wbSearchInput.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      }

      // 4. Quick launch clicks (item with code and item without code -> b85)
      const qLaunchBtns = Array.from(wbFull.container.querySelectorAll('button')).filter((b) => b.textContent?.includes('请假流程') || b.textContent?.includes('简易报备'));
      for (const btn of qLaunchBtns) {
        act(() => btn.click());
      }

      act(() => wbHandlers.setActiveTab('my'));
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      const viewProgBtn = Array.from(wbFull.container.querySelectorAll('button')).find((b) => b.textContent?.includes('查看流转进度'));
      if (viewProgBtn) act(() => viewProgBtn.click());

      // 6. Switch to 'cc' tab
      act(() => wbHandlers.setActiveTab('cc'));
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });

      // 7. Preview modal open & close
      act(() => wbHandlers.setPreviewTask({ id: 't1', name: '预览任务' }));
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      act(() => wbHandlers.setPreviewTask(null));
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });

      // 8. Delegation modal open and close (fn57@L1009)
      act(() => wbHandlers.setDelegationOpen(true));
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      const delDlgClose = wbFull.container.querySelector('.fixed.inset-0 button');
      if (delDlgClose) act(() => delDlgClose.click());
      act(() => wbHandlers.setDelegationOpen(false));
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    }
    wbFull.unmount();

    // Empty tabs state for bottom link clicks
    const wbEmptyTabs = render(h(WorkbenchBpmnDashboard, {}));
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    const tabBtns = Array.from(wbEmptyTabs.container.querySelectorAll('button'));
    const myTab = tabBtns.find((b) => b.textContent?.includes('我发起的'));
    if (myTab) {
      act(() => myTab.click());
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      const bottomMyBtn = Array.from(wbEmptyTabs.container.querySelectorAll('button')).find((b) => b.textContent?.includes('前往我的申请'));
      if (bottomMyBtn) act(() => bottomMyBtn.click());
    }
    const ccTab = Array.from(wbEmptyTabs.container.querySelectorAll('button')).find((b) => b.textContent?.includes('抄送知会'));
    if (ccTab) {
      act(() => ccTab.click());
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      const bottomCcBtn = Array.from(wbEmptyTabs.container.querySelectorAll('button')).find((b) => b.textContent?.includes('前往抄送中心'));
      if (bottomCcBtn) act(() => bottomCcBtn.click());
    }
    const todoTab = Array.from(wbEmptyTabs.container.querySelectorAll('button')).find((b) => b.textContent?.includes('待我审批'));
    if (todoTab) {
      act(() => todoTab.click());
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      const bottomTodoBtn = Array.from(wbEmptyTabs.container.querySelectorAll('button')).find((b) => b.textContent?.includes('前往待办中心'));
      if (bottomTodoBtn) act(() => bottomTodoBtn.click());
    }
    wbEmptyTabs.unmount();
  }

  // Restore mocks
  apiClient.get = origGet;
  apiClient.post = origPost;
  apiClient.put = origPut;
  apiClient.delete = origDelete;

  console.log('>>> [SUCCESS] All admin-plugin-bpmn Client Tests Passed!');
}

runClientTests().then(() => {
  process.exit(0);
}).catch((err) => {
  console.error('Client Test execution failed:', err);
  process.exit(1);
});
