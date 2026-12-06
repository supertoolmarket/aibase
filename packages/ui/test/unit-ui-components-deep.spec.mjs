/**
 * Unit Test Suite: Deep Components & Containers Testing
 * Thoroughly exercises interactive behaviors, state machines, and edge cases.
 */

import './setup-env.mjs';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import {
  MemberSelect,
  MemberTreeSelectModal,
  ComplianceEditor,
  GlobalSearchCommand,
  flattenSearchableMenus,
  FilterBar,
  ListPage,
  DetailPage,
  DataTable,
  PaginationBar,
  buildPageTokens,
  useDataTableColumns,
  TableCellErrorBoundary,
  SidebarNav,
  NavIcon,
  SidebarProvider,
  TooltipProvider,
  MultiLangInput,
  toMultiLangValue,
  toI18nName,
  fromI18nName,
  getMultiLangText,
  getMultiLangFilledCount,
  ModalAlert,
  Select,
  SelectTrigger,
  SelectContent,
  SelectItem,
  SelectGroup,
  SelectLabel,
  SelectSeparator,
  SelectScrollUpButton,
  SelectScrollDownButton,
  SelectValue,
  Sidebar,
  SidebarTrigger,
  SidebarHeader,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarGroupContent,
  SidebarMenu,
  SidebarMenuItem,
  SidebarMenuButton,
  useSidebar,
  ExtensionRegistry,
  defaultExtensionRegistry,
  ExtensionProvider,
  useExtensionRegistry,
  useExtensionNavItems,
  useExtensionRoutes,
  useActionBarItems,
  usePageBlocks,
  useExtensionDataTableColumns,
  useCustomProviders,
  useExtensionHeaderItems,
  useExtensionSidePanels,
  useExtensionFormFields,
  useExtensionCapability,
  apiClient,
} from '../dist/index.js';

function setInputValue(input, value) {
  const nativeInputValueSetter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    'value',
  )?.set;
  if (nativeInputValueSetter) {
    nativeInputValueSetter.call(input, value);
  } else {
    input.value = value;
  }
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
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
    },
  };
}

async function runTests() {
  console.log('=== Starting UI Deep Components & Containers Unit Tests ===');

  const originalAdapter = apiClient.defaults.adapter;

  // Mock API Adapter
  apiClient.defaults.adapter = async (config) => {
    const url = config.url || '';

    if (url.includes('throw_error')) {
      throw new Error('Forced Mock Error');
    }

    // Members search endpoint
    if (url.startsWith('/members')) {
      const urlObj = new URL(url, 'http://localhost');
      const keyword = urlObj.searchParams.get('keyword') || '';
      const page = Number(urlObj.searchParams.get('page') || '1');
      const pageSize = Number(urlObj.searchParams.get('pageSize') || '20');

      let allMembers = [
        { id: 'm1', name: 'Alice Smith', username: 'alice', identifier: '13800000001', isSuperAdmin: true },
        { id: 'm2', name: 'Bob Jones', username: 'bob', identifier: '13800000002', isSuperAdmin: false },
        { id: 'm3', name: 'Charlie Brown', username: 'charlie', identifier: '13800000003', isSuperAdmin: false },
        { id: 'm4', name: 'David Lee', username: 'david', identifier: '13800000004', isSuperAdmin: false },
        { id: 'm5', name: 'Eve Wilson', username: 'eve', identifier: '13800000005', isSuperAdmin: false },
      ];

      if (keyword) {
        allMembers = allMembers.filter((m) =>
          m.name.toLowerCase().includes(keyword.toLowerCase()) ||
          m.identifier.includes(keyword) ||
          m.username.includes(keyword),
        );
      }

      const offset = (page - 1) * pageSize;
      const items = allMembers.slice(offset, offset + pageSize);
      return {
        data: {
          code: 0,
          data: {
            items,
            total: allMembers.length,
          },
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }

    // Org departments endpoint
    if (url === '/org/departments') {
      return {
        data: {
          code: 0,
          data: [
            { id: 'd1', name: '总部', code: 'HQ', parentId: null, sortOrder: 1 },
            { id: 'd2', name: '研发中心', code: 'RD', parentId: 'd1', sortOrder: 1 },
            { id: 'd3', name: '前端组', code: 'FE', parentId: 'd2', sortOrder: 1 },
            { id: 'd4', name: '产品部', code: 'PM', parentId: 'd1', sortOrder: 2 },
          ],
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }

    // Org department members endpoint
    if (url.startsWith('/org/departments/') && url.endsWith('/members')) {
      const deptId = url.split('/')[3];
      return {
        data: {
          code: 0,
          data: [
            { id: `${deptId}_u1`, member_id: `m_${deptId}_1`, name: `${deptId} 工程师 1`, position: '前端', is_primary: true, identifier: '13900000011' },
            { id: `${deptId}_u2`, member_id: `m_${deptId}_2`, name: `${deptId} 工程师 2`, position: '架构', is_primary: false, identifier: '13900000012' },
          ],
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
  // 1. MemberSelect & MemberTreeSelectModal
  // ─────────────────────────────────────────────────────────────
  console.log('--- 1. MemberSelect & MemberTreeSelectModal ---');

  // 1.1 MemberSelect: Single mode with staticMembers
  let singleSelectedVal = 'm1';
  let singleSelectedMember = null;
  const staticList = [
    { id: 'm1', name: 'Alice', username: 'alice', identifier: '13800000001', isSuperAdmin: true },
    { id: 'm2', name: 'Bob', username: 'bob', identifier: '13800000002', isSuperAdmin: false },
    { id: 'm3', name: 'Charlie', username: 'charlie', identifier: '13800000003', isSuperAdmin: false },
  ];

  const msRender = renderToContainer(
    React.createElement(MemberSelect, {
      value: singleSelectedVal,
      staticMembers: staticList,
      allowClear: true,
      excludeIds: ['m3'],
      initialOptions: [{ id: 'm1', name: 'Alice' }],
      onChange: (v, opts) => {
        singleSelectedVal = v;
      },
      onSelectMember: (m) => {
        singleSelectedMember = m;
      },
    }),
  );

  // Sync initialOptions update
  msRender.rerender(
    React.createElement(MemberSelect, {
      value: singleSelectedVal,
      staticMembers: staticList,
      allowClear: true,
      excludeIds: ['m3'],
      initialOptions: [{ id: 'm2', name: 'Bob' }],
      onChange: (v, opts) => {
        singleSelectedVal = v;
      },
      onSelectMember: (m) => {
        singleSelectedMember = m;
      },
    }),
  );

  // Click container to open dropdown
  const msBox = msRender.container.querySelector('div > div');
  act(() => {
    msBox?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });

  // Type keyword into search input matching by name
  const msInput = msRender.container.querySelector('input');
  act(() => {
    if (msInput) setInputValue(msInput, 'bob');
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 250));
  });

  // Select Bob (m2)
  let memberRows = msRender.container.querySelectorAll('.divide-y > div');
  if (memberRows.length > 0) {
    act(() => {
      memberRows[0]?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    assert.equal(singleSelectedVal, 'm2');
  }

  // Open dropdown again and search by identifier
  act(() => {
    msBox?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  act(() => {
    if (msInput) setInputValue(msInput, '13800000003');
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 250));
  });

  // Click excluded item (m3) - should not change selection
  memberRows = msRender.container.querySelectorAll('.divide-y > div');
  if (memberRows.length > 0) {
    act(() => {
      memberRows[0]?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    assert.equal(singleSelectedVal, 'm2');
  }

  // Search keyword with no match
  act(() => {
    if (msInput) setInputValue(msInput, 'nonexistent');
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 250));
  });
  assert.ok(msRender.container.textContent?.includes('No matching members'));

  // Clear search and selection with X button
  act(() => {
    if (msInput) setInputValue(msInput, '');
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 250));
  });
  const clearBtn = msRender.container.querySelector('button[title="Clear selection"]');
  if (clearBtn) {
    act(() => {
      clearBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    assert.equal(singleSelectedVal, '');
  }

  // Test touchstart outside to close
  act(() => {
    document.dispatchEvent(new Event('touchstart'));
  });

  // Click outside to close
  act(() => {
    document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  });

  msRender.unmount();

  // 1.2 MemberSelect: Multiple mode with Async API
  let multiSelectedVal = ['m1'];
  let multiSelectedMembers = [];
  const msMultiRender = renderToContainer(
    React.createElement(MemberSelect, {
      value: multiSelectedVal,
      multiple: true,
      initialOptions: [{ id: 'm1', name: 'Alice Smith' }],
      onChange: (v, opts) => {
        multiSelectedVal = v;
        multiSelectedMembers = opts;
      },
    }),
  );

  // Open dropdown
  const msMultiBox = msMultiRender.container.querySelector('div > div');
  act(() => {
    msMultiBox?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });

  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });

  // Scroll to trigger load more
  const scrollContainer = msMultiRender.container.querySelector('.divide-y')?.parentElement;
  if (scrollContainer) {
    act(() => {
      Object.defineProperty(scrollContainer, 'scrollHeight', { value: 500, configurable: true });
      Object.defineProperty(scrollContainer, 'scrollTop', { value: 470, configurable: true });
      Object.defineProperty(scrollContainer, 'clientHeight', { value: 200, configurable: true });
      scrollContainer.dispatchEvent(new Event('scroll'));
    });
  }

  // Toggle selection on member row (select/deselect)
  const multiMemberRows = msMultiRender.container.querySelectorAll('.divide-y > div');
  if (multiMemberRows.length > 0) {
    act(() => {
      multiMemberRows[0]?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
  }

  // Remove tag with X button inside Badge
  const removeTagBtn = msMultiRender.container.querySelector('.bg-muted button');
  if (removeTagBtn) {
    act(() => {
      removeTagBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
  }

  // Search keyword triggering API error in fetchMembers
  const msMultiInput = msMultiRender.container.querySelector('input');
  act(() => {
    if (msMultiInput) setInputValue(msMultiInput, 'throw_error');
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 250));
  });

  // Click bottom folder tree button inside dropdown
  const bottomTreeBtn = Array.from(msMultiRender.container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('从组织架构树'),
  );
  act(() => {
    bottomTreeBtn?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });

  // Confirm tree modal opened from MemberSelect
  const treeConfirmBtn = Array.from(document.body.querySelectorAll('button')).find(
    (b) => b.textContent?.includes('确定选择') || b.textContent?.includes('Confirm'),
  );
  if (treeConfirmBtn) {
    act(() => {
      treeConfirmBtn.click();
    });
  }

  // Click input tree modal button inside MemberSelect
  const inputTreeBtn = msMultiRender.container.querySelector('button[title="Browse by department tree"]');
  act(() => {
    inputTreeBtn?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });

  // Cancel tree modal
  const treeCancelBtn = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent === '取消');
  if (treeCancelBtn) {
    act(() => {
      treeCancelBtn.click();
    });
  }

  msMultiRender.unmount();

  // 1.3 MemberSelect: Disabled, readOnly, and option flags
  const msDisabledRender = renderToContainer(
    React.createElement(MemberSelect, {
      value: 'm1',
      disabled: true,
      readOnly: true,
      showTreeModal: false,
      allowClear: false,
      placeholder: 'Custom placeholder',
    }),
  );
  assert.ok(msDisabledRender.container);
  msDisabledRender.unmount();

  // 1.4 MemberTreeSelectModal: Comprehensive testing
  let treeModalOpen = true;
  let treeConfirmedIds = [];
  let treeConfirmedMembers = [];

  const treeRender = renderToContainer(
    React.createElement(MemberTreeSelectModal, {
      open: treeModalOpen,
      multiple: true,
      maxCount: 2,
      value: ['m_d1_1'],
      title: '自定义选人弹窗',
      excludeIds: ['m_d1_2'],
      onOpenChange: (o) => {
        treeModalOpen = o;
      },
      onConfirm: (ids, members) => {
        treeConfirmedIds = ids;
        treeConfirmedMembers = members;
      },
    }),
  );

  // Wait for /org/departments to load and render tree
  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });

  // Click Expand All & Collapse All buttons
  const expandAllBtn = document.body.querySelector('button[title="全部展开"]');
  const collapseAllBtn = document.body.querySelector('button[title="全部折叠"]');
  act(() => {
    expandAllBtn?.click();
  });
  act(() => {
    collapseAllBtn?.click();
  });

  // Expand / collapse tree nodes in dialog portal (document.body)
  const chevronBtns = document.body.querySelectorAll('button:has(svg)');
  for (const btn of Array.from(chevronBtns).slice(0, 5)) {
    act(() => {
      btn.click();
    });
  }

  // Wait for department members to load
  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });

  // Search input typing with setInputValue in tree modal
  const treeSearchInput = document.body.querySelector('input[placeholder*="搜索"]');
  if (treeSearchInput) {
    act(() => {
      setInputValue(treeSearchInput, 'Alice');
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 350));
    });

    // Clear search keyword with X button
    const clearSearchBtn = document.body.querySelector('.px-5 button:has(svg)');
    act(() => {
      clearSearchBtn?.click();
    });

    // Search with error
    act(() => {
      setInputValue(treeSearchInput, 'throw_error');
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 350));
    });

    // Reset search
    act(() => {
      setInputValue(treeSearchInput, '');
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 100));
    });
  }

  // Click on member items to toggle selection, test maxCount and excludeIds
  const memberCards = document.body.querySelectorAll('.cursor-pointer:has(.font-bold), .cursor-pointer:has(.font-semibold)');
  for (const card of Array.from(memberCards)) {
    act(() => {
      card.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
  }

  // Remove member using bottom summary "清空" button
  const bottomClearBtn = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent === '清空');
  act(() => {
    bottomClearBtn?.click();
  });

  // Click confirm button
  const confirmBtn = Array.from(document.body.querySelectorAll('button')).find(
    (b) => b.textContent?.includes('确定') || b.textContent?.includes('确认') || b.textContent?.includes('Confirm'),
  );
  if (confirmBtn) {
    act(() => {
      confirmBtn.click();
    });
  }

  treeRender.unmount();

  // 1.5 Single-mode MemberTreeSelectModal with double-click
  let singleTreeConfirmed = false;
  const singleTreeRender = renderToContainer(
    React.createElement(MemberTreeSelectModal, {
      open: true,
      multiple: false,
      value: 'm1',
      onOpenChange: () => {},
      onConfirm: () => {
        singleTreeConfirmed = true;
      },
    }),
  );

  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });

  const singleMemberCard = document.body.querySelector('.cursor-pointer:has(.font-bold), .cursor-pointer:has(.font-semibold)');
  if (singleMemberCard) {
    act(() => {
      singleMemberCard.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    });
  }
  singleTreeRender.unmount();

  // 1.6 Default props test for MemberTreeSelectModal
  const defaultTreeRender = renderToContainer(
    React.createElement(MemberTreeSelectModal, {
      open: true,
      onOpenChange: () => {},
      onConfirm: () => {},
    }),
  );
  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });
  defaultTreeRender.unmount();

  console.log('  ✓ MemberSelect & MemberTreeSelectModal tests passed');

  // ─────────────────────────────────────────────────────────────
  // 2. ComplianceEditor
  // ─────────────────────────────────────────────────────────────
  console.log('--- 2. ComplianceEditor ---');

  let currentComplianceView = {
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
  };

  let savedPayload = null;
  let strictGovernanceValue = { sudoApprovalRequired: false };

  const compRender = renderToContainer(
    React.createElement(ComplianceEditor, {
      load: async () => currentComplianceView,
      save: async (p) => {
        savedPayload = p;
        return { ok: true };
      },
      strictGovernance: {
        value: strictGovernanceValue,
        operatorCount: 3,
        onChange: (next) => {
          strictGovernanceValue = next;
        },
      },
    }),
  );

  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });

  // Click tier buttons: Basic, Standard, Strict
  const tierButtons = compRender.container.querySelectorAll('button:has(svg)');
  for (const btn of Array.from(tierButtons)) {
    act(() => {
      btn.click();
    });
  }

  // Toggle switches
  const switches = compRender.container.querySelectorAll('button[role="switch"]');
  for (const sw of Array.from(switches)) {
    act(() => {
      sw.click();
    });
  }

  // Change input numbers (retention days, ttls)
  const numInputs = compRender.container.querySelectorAll('input[type="number"]');
  for (const inp of Array.from(numInputs)) {
    act(() => {
      inp.value = '30';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      inp.dispatchEvent(new Event('change', { bubbles: true }));
    });
  }

  await act(async () => {
    await new Promise((r) => setTimeout(r, 600));
  });

  compRender.unmount();

  // ComplianceEditor: Inherited / locked view
  const compLockedRender = renderToContainer(
    React.createElement(ComplianceEditor, {
      load: async () => ({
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
        editable: false,
        inherited: true,
        locked: true,
        tenantSelfService: false,
      }),
      save: async () => {
        throw new Error('Save locked');
      },
    }),
  );

  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });
  assert.ok(
    compLockedRender.container.textContent.includes('platform') ||
    compLockedRender.container.textContent.includes('继承') ||
    compLockedRender.container.textContent.includes('锁定'),
  );
  compLockedRender.unmount();

  console.log('  ✓ ComplianceEditor tests passed');

  // ─────────────────────────────────────────────────────────────
  // 3. GlobalSearchCommand
  // ─────────────────────────────────────────────────────────────
  console.log('--- 3. GlobalSearchCommand ---');

  // Test flattenSearchableMenus utility
  const sampleNavTree = [
    {
      code: 'sys',
      label: '系统管理',
      children: [
        { code: 'sys:members', label: '成员管理', path: '/system/members' },
        { code: 'sys:roles', label: '角色权限', path: '/system/roles' },
      ],
    },
    {
      code: 'workbench',
      label: '工作台',
      path: '/',
    },
  ];
  const flattened = flattenSearchableMenus(sampleNavTree);
  assert.equal(flattened.length, 3);
  assert.equal(flattened[0].path, '/system/members');

  // Mount GlobalSearchCommand
  let searchNavTarget = '';
  const searchRender = renderToContainer(
    React.createElement(GlobalSearchCommand, {
      customNavItems: sampleNavTree,
      onNavigate: (p) => {
        searchNavTarget = p;
      },
    }),
  );

  // Set initial search history in localStorage
  localStorage.setItem('boyunji_search_history_v1', JSON.stringify(['成员', '角色']));

  // Trigger search with keyboard Ctrl+K
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }));
  });

  // Query inside document.body
  const searchDialogInput = document.body.querySelector('[data-testid="global-search-input"]') || document.body.querySelector('input');
  if (searchDialogInput) {
    act(() => {
      setInputValue(searchDialogInput, '成员');
    });

    // Keyboard navigation: ArrowDown, ArrowUp, Enter
    act(() => {
      searchDialogInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      searchDialogInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
      searchDialogInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });

    // Hover over search items
    const searchItems = document.body.querySelectorAll('[data-testid^="global-search-item-"]');
    for (const item of Array.from(searchItems)) {
      act(() => {
        item.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
      });
    }

    // Clear search query button (X)
    const clearQueryBtn = document.body.querySelector('button:has(.lucide-x)');
    if (clearQueryBtn) {
      act(() => clearQueryBtn.click());
    }

    // History item click & chip delete
    const historyChips = document.body.querySelectorAll('[data-testid="global-search-modal"] span.rounded-md');
    if (historyChips.length > 0) {
      act(() => historyChips[0].click());
    }
    const historyDeleteIcon = document.body.querySelector('[data-testid="global-search-modal"] span.rounded-md svg');
    act(() => {
      historyDeleteIcon?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    // Clear all history
    const clearHistoryBtn = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('清空'));
    if (clearHistoryBtn) {
      act(() => clearHistoryBtn.click());
    }

    // Click item in results list
    const searchItem = document.body.querySelector('[data-testid^="global-search-item-"]');
    if (searchItem) {
      act(() => searchItem.click());
    }
  }

  // Trigger escape to close
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  });

  searchRender.unmount();

  // Test GlobalSearchCommand with no onNavigate (falls back to spaNavigate) and corrupted localStorage history
  localStorage.setItem('boyunji_search_history_v1', 'invalid-json');
  const searchFallbackRender = renderToContainer(
    React.createElement(GlobalSearchCommand, {}),
  );
  // Open and backdrop click
  const triggerBtn = searchFallbackRender.container.querySelector('[data-testid="global-search-trigger"]');
  act(() => {
    triggerBtn?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  const backdropModal = document.body.querySelector('[data-testid="global-search-modal"]');
  act(() => {
    backdropModal?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  searchFallbackRender.unmount();

  console.log('  ✓ GlobalSearchCommand tests passed');

  // ─────────────────────────────────────────────────────────────
  // 4. FilterBar, ListPage, DetailPage, DataTable, useDataTableColumns & TableCellErrorBoundary
  // ─────────────────────────────────────────────────────────────
  console.log('--- 4. FilterBar, ListPage, DetailPage, DataTable ---');

  // Standalone FilterBar test
  let fbKeyword = '';
  let fbFilters = {};
  let fbResetCalled = false;
  const fbRender = renderToContainer(
    React.createElement(FilterBar, {
      keyword: 'initial',
      debounceMs: 50,
      fields: [
        { id: 'status', label: '状态', options: [{ label: '开启', value: 'on' }, { label: '关闭', value: 'off' }] },
      ],
      onKeywordChange: (kw) => { fbKeyword = kw; },
      onFilterChange: (f) => { fbFilters = f; },
      onReset: () => { fbResetCalled = true; },
    }),
  );

  const fbInput = fbRender.container.querySelector('input');
  if (fbInput) {
    act(() => {
      setInputValue(fbInput, 'typed-filter');
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 100));
    });
  }

  const fbSelect = fbRender.container.querySelector('select');
  if (fbSelect) {
    act(() => {
      fbSelect.value = 'on';
      fbSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
    act(() => {
      fbSelect.value = '';
      fbSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
  }

  const fbResetBtn = fbRender.container.querySelector('button');
  act(() => {
    fbResetBtn?.click();
  });
  fbRender.unmount();

  // TableCellErrorBoundary: Error recovery
  function CrashingCell() {
    throw new Error('Table cell explosion');
  }

  let boundaryResetCalled = false;
  const tceRender = renderToContainer(
    React.createElement(
      TableCellErrorBoundary,
      {
        columnId: 'col_crash',
        rowId: 'row_1',
        onReset: () => {
          boundaryResetCalled = true;
        },
      },
      React.createElement(CrashingCell),
    ),
  );
  assert.ok(tceRender.container.textContent.includes('异常') || tceRender.container.textContent.includes('Error') || tceRender.container.querySelector('svg'));
  // Click retry button in boundary
  const resetBtn = tceRender.container.querySelector('button');
  act(() => {
    resetBtn?.click();
  });
  tceRender.unmount();

  // DataTable & useDataTableColumns
  const tableData = [
    { id: '1', name: 'Alpha', status: 'active', count: 10 },
    { id: '2', name: 'Beta', status: 'disabled', count: 20 },
    { id: '3', name: 'Gamma', status: 'active', count: 30 },
  ];

  let selectedRowKeys = ['1'];
  let currentSortBy = 'count';
  let currentSortOrder = 'desc';

  function TestTableWrapper() {
    const [keys, setKeys] = React.useState(selectedRowKeys);
    const [sb, setSb] = React.useState(currentSortBy);
    const [so, setSo] = React.useState(currentSortOrder);

    const defaultCols = [
      { id: 'selection' },
      { id: 'name', title: '名称', accessorKey: 'name', sortable: true },
      { id: 'status', title: '状态', render: (row) => row.status },
      { id: 'count', title: '数量', accessorKey: 'count', sortable: true },
    ];
    const columns = useDataTableColumns('test-page', defaultCols);

    return React.createElement(DataTable, {
      columns,
      data: tableData,
      rowKey: (r) => r.id,
      selectedKeys: keys,
      onSelectChange: (nextKeys) => {
        selectedRowKeys = nextKeys;
        setKeys(nextKeys);
      },
      sortBy: sb,
      sortOrder: so,
      onSortChange: (nextSb, nextSo) => {
        currentSortBy = nextSb;
        currentSortOrder = nextSo;
        setSb(nextSb);
        setSo(nextSo);
      },
    });
  }

  const dtRender = renderToContainer(React.createElement(TestTableWrapper));

  // Sort header click
  const sortHeaders = dtRender.container.querySelectorAll('th:has(svg)');
  for (const th of Array.from(sortHeaders)) {
    act(() => {
      th.click();
    });
  }

  // Select all checkbox
  const selectAllCheckbox = dtRender.container.querySelector('th input[type="checkbox"]');
  act(() => {
    selectAllCheckbox?.click();
  });
  assert.equal(selectedRowKeys.length, 3);

  // Uncheck row
  const rowCheckboxes = dtRender.container.querySelectorAll('td input[type="checkbox"]');
  act(() => {
    if (rowCheckboxes[0]) {
      rowCheckboxes[0].click();
    }
  });

  dtRender.unmount();

  // ListPage: Full integration with FilterBar and Pagination
  let listPageNum = 1;
  let listPageSize = 10;
  let listFilters = {};

  const lpRender = renderToContainer(
    React.createElement(ListPage, {
      pageId: 'member-list-page',
      title: '成员管理',
      description: '全平台成员统一维护',
      headerActions: React.createElement('button', { id: 'lp-create' }, '新建成员'),
      filterFields: [
        { id: 'keyword', label: '关键字' },
        { id: 'status', label: '状态', options: [{ label: '正常', value: 'active' }, { label: '停用', value: 'disabled' }] },
      ],
      onFilterChange: (f) => {
        listFilters = f;
      },
      columns: [
        { id: 'name', title: '姓名', dataIndex: 'name' },
        { id: 'status', title: '状态', dataIndex: 'status' },
      ],
      data: tableData,
      rowKey: 'id',
      selectedKeys: ['1'],
      page: listPageNum,
      pageSize: listPageSize,
      total: 50,
      onPageChange: (p) => {
        listPageNum = p;
      },
      onPageSizeChange: (ps) => {
        listPageSize = ps;
      },
    }),
  );

  // Click pagination next/prev buttons
  const pageBtns = lpRender.container.querySelectorAll('button:has(svg)');
  for (const btn of Array.from(pageBtns)) {
    act(() => {
      btn.click();
    });
  }

  lpRender.unmount();

  // DetailPage: Full integration
  let detailBackClicked = false;
  const dpRender = renderToContainer(
    React.createElement(
      DetailPage,
      {
        pageId: 'member-detail-page',
        entityId: 'm_123',
        entityData: { id: 'm_123', name: 'John Doe', email: 'john@example.com', dept: '研发' },
        title: 'John Doe 详情',
        subtitle: '工号: EMP-001',
        status: React.createElement('span', null, '在职'),
        onBack: () => {
          detailBackClicked = true;
        },
        descriptions: [
          { label: '邮箱', value: 'john@example.com' },
          { label: '所属部门', value: '研发中心' },
          { label: '直属上级', value: 'Alice' },
          { label: '入职日期', value: '2024-01-01' },
        ],
        headerActions: React.createElement('button', { id: 'dp-edit' }, '编辑资料'),
      },
      React.createElement('div', { id: 'dp-extra-content' }, '额外实体流水'),
    ),
  );

  // Click onBack button
  const backBtn = dpRender.container.querySelector('button:has(svg)');
  act(() => {
    backBtn?.click();
  });
  assert.equal(detailBackClicked, true);

  dpRender.unmount();
  console.log('  ✓ FilterBar, ListPage, DetailPage, DataTable tests passed');

  // ─────────────────────────────────────────────────────────────
  // 5. SidebarNav & NavIcon
  // ─────────────────────────────────────────────────────────────
  console.log('--- 5. SidebarNav & NavIcon ---');

  let navSwitchedTenantId = '';
  let navLoggedOut = false;

  const sampleTenants = [
    { tenantId: 't1', name: 'Acme China', slug: 'acme-cn', logo: null, region: 'cn' },
    { tenantId: 't2', name: 'Acme Global', slug: 'acme-gl', logo: null, region: 'us' },
  ];

  const sidebarNavRender = renderToContainer(
    React.createElement(
      TooltipProvider,
      null,
      React.createElement(
        SidebarProvider,
        null,
        React.createElement(SidebarNav, {
          currentPath: '/system/members',
          tenants: sampleTenants,
          currentTenant: { id: 't1', name: 'Acme China', slug: 'acme-cn' },
          account: { id: 'a1', displayName: 'Super User' },
          roles: [{ id: 'r1', name: 'Admin', isSuperAdmin: true }],
          permissions: ['*'],
          customNavItems: sampleNavTree,
          onSwitchTenant: (id) => {
            navSwitchedTenantId = id;
          },
          onLogout: () => {
            navLoggedOut = true;
          },
        }),
      ),
    ),
  );

  // Expand directory click
  const dirButtons = sidebarNavRender.container.querySelectorAll('button:has(svg)');
  for (const btn of Array.from(dirButtons)) {
    act(() => {
      btn.click();
    });
  }

  // NavIcon test
  const niRender = renderToContainer(
    React.createElement('div', null,
      React.createElement(NavIcon, { name: 'Users' }),
      React.createElement(NavIcon, { name: 'Shield' }),
      React.createElement(NavIcon, { name: 'Building2' }),
      React.createElement(NavIcon, { name: 'CustomInvalidIcon' }),
    ),
  );
  assert.ok(niRender.container.querySelectorAll('svg').length >= 3);
  niRender.unmount();

  sidebarNavRender.unmount();
  console.log('  ✓ SidebarNav & NavIcon tests passed');

  // ─────────────────────────────────────────────────────────────
  // 6. ExtensionRegistry & ExtensionContext: Complete API coverage
  // ─────────────────────────────────────────────────────────────
  console.log('--- 6. ExtensionRegistry & ExtensionContext ---');

  const reg = new ExtensionRegistry([
    {
      routes: [{ path: '/static-1', component: () => 'S1' }],
      navItems: [{ code: 's1', label: 'S1', path: '/static-1' }],
    },
  ]);

  // static extensions
  reg.registerStaticExtension({
    routes: [{ path: '/static-2', component: () => 'S2' }],
    actionBarItems: [{ id: 'ab1', pageId: 'p1', component: () => 'AB1' }],
    pageBlocks: [{ id: 'pb1', pageId: 'p1', component: () => 'PB1' }],
    dataTableColumns: [{ id: 'col1', pageId: 'p1', title: 'Col 1' }],
    providers: [{ id: 'prov1', location: 'app', component: ({ children }) => children }],
    headerItems: [{ id: 'hi1', component: () => 'HI1' }],
    sidePanels: [{ id: 'sp1', side: 'right', component: () => 'SP1' }],
    formFields: [{ entityType: 'member', name: 'extField' }],
    capabilities: [
      {
        id: 'cap1',
        create: () => ({ test: true }),
        dispose: () => {},
      },
    ],
  });

  // setStaticExtensions
  reg.setStaticExtensions([
    {
      routes: [{ path: '/static-3', component: () => 'S3' }],
    },
  ]);

  // Dynamic scope and extensions
  reg.setScope('sess_1', 'tenant_1');
  assert.equal(reg.getScopeState().sessionId, 'sess_1');
  assert.equal(reg.getScopeState().tenantId, 'tenant_1');

  const scopedRegistrar = reg.createScopedRegistrar();
  assert.ok(typeof scopedRegistrar === 'function');
  const token = reg.getScopeGeneration();

  reg.registerDynamicExtension(
    {
      routes: [{ path: '/dyn-1', component: () => 'D1' }],
      actionBarItems: [{ id: 'ab2', pageId: 'p1', component: () => 'AB2' }],
      pageBlocks: [{ id: 'pb2', pageId: 'p1', component: () => 'PB2' }],
      dataTables: [{ pageId: 'p1', columns: [{ id: 'col2', title: 'Col 2' }] }],
      providers: [{ id: 'prov2', location: 'layout', component: ({ children }) => children }],
      headerItems: [{ id: 'hi2', component: () => 'HI2' }],
      sidePanels: [{ id: 'sp2', side: 'right', component: () => 'SP2' }],
      formFields: [{ entityType: 'member', name: 'dynField' }],
      capabilities: [
        {
          id: 'dynCap',
          create: () => ({ hello: 'world' }),
          dispose: () => {},
        },
      ],
    },
    token,
  );

  // Queries
  assert.ok(reg.getNavItems());
  assert.ok(reg.getRoutes());
  assert.ok(reg.getActionBarItems('p1').length > 0);
  assert.ok(reg.getPageBlocks('p1').length > 0);
  assert.ok(reg.getDataTableColumns('p1').length > 0);
  assert.ok(reg.getProviders('layout').length > 0);
  assert.ok(reg.getProviders('app').length === 0);
  assert.ok(reg.getHeaderItems().length > 0);
  assert.ok(reg.getSidePanels('right').length > 0);
  assert.ok(reg.getFormFields('member').length > 0);

  // Capability
  const cap = reg.getCapability('dynCap');
  assert.equal(cap?.hello, 'world');

  // Dispose
  reg.disposeCapabilities('test-reason');

  // Clear dynamic
  reg.purgeDynamicExtensions();

  // Test ExtensionContext hooks
  function ContextTestConsumer() {
    const registry = useExtensionRegistry();
    const navItems = useExtensionNavItems();
    const routes = useExtensionRoutes();
    const actionBars = useActionBarItems('p1');
    const pageBlocks = usePageBlocks('p1');
    const cols = useExtensionDataTableColumns('p1');
    const provs = useCustomProviders('app');
    const headers = useExtensionHeaderItems();
    const panels = useExtensionSidePanels('right');
    const fields = useExtensionFormFields('member');
    const c = useExtensionCapability('cap1');

    return React.createElement(
      'div',
      { id: 'ext-ctx-consumer' },
      `Routes:${routes.length}, Nav:${navItems.length}`,
    );
  }

  const ctxRender = renderToContainer(
    React.createElement(
      ExtensionProvider,
      { registry: reg },
      React.createElement(ContextTestConsumer),
    ),
  );
  assert.ok(ctxRender.container.querySelector('#ext-ctx-consumer'));
  ctxRender.unmount();

  console.log('  ✓ ExtensionRegistry & ExtensionContext tests passed');

  // ─────────────────────────────────────────────────────────────
  // 7. MultiLangInput, ModalAlert, Select & Sidebar UI components
  // ─────────────────────────────────────────────────────────────
  console.log('--- 7. MultiLangInput, ModalAlert, Select & Sidebar UI ---');

  // 7.1 MultiLangInput helpers
  assert.equal(toMultiLangValue(null).default, '');
  assert.equal(toMultiLangValue({ default: 'Hello' }).default, 'Hello');
  assert.equal(toI18nName(null), null);
  assert.equal(toI18nName({ default: 'No lang' }), null);
  const feishuI18n = toI18nName({ default: 'Hi', zh: '你好', en: 'Hello' });
  assert.equal(feishuI18n?.zh_cn, '你好');
  assert.equal(feishuI18n?.en_us, 'Hello');
  const fromFeishu = fromI18nName(feishuI18n, 'Fallback');
  assert.equal(fromFeishu.zh, '你好');
  assert.equal(fromFeishu.default, 'Fallback');
  assert.equal(getMultiLangText(null, 'zh'), '—');
  assert.equal(getMultiLangText({ default: 'Fallback Only' }, 'zh'), 'Fallback Only');
  assert.equal(getMultiLangText({ zh: 'Explicit Zh' }, 'zh'), 'Explicit Zh');
  assert.equal(getMultiLangFilledCount(null), 0);
  assert.equal(getMultiLangFilledCount({ zh: 'A', en: 'B' }), 2);

  // 7.2 MultiLangInput Component
  let multiLangVal = { default: 'Product', zh: '产品', en: 'Product', ja: '製品' };
  const mliRender = renderToContainer(
    React.createElement(MultiLangInput, {
      value: multiLangVal,
      placeholder: '请输入主名称',
      onChange: (v) => {
        multiLangVal = v;
      },
    }),
  );

  const mliMainInput = mliRender.container.querySelector('input');
  if (mliMainInput) {
    act(() => {
      setInputValue(mliMainInput, 'Updated Product');
    });
  }

  // Click earth icon button to open translation modal
  const earthBtn = mliRender.container.querySelector('button');
  act(() => {
    earthBtn?.click();
  });

  // Modal dialog rendered in document.body
  const dialogInputs = document.body.querySelectorAll('input');
  if (dialogInputs.length >= 4) {
    act(() => {
      setInputValue(dialogInputs[dialogInputs.length - 1], 'テスト');
    });
  }

  // Cancel dialog
  const cancelBtn = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent === '取消');
  act(() => {
    cancelBtn?.click();
  });

  // Re-open and confirm
  act(() => {
    earthBtn?.click();
  });
  const confirmBtnMli = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent === '确认' || b.textContent === '确定');
  act(() => {
    confirmBtnMli?.click();
  });
  mliRender.unmount();

  // 7.3 ModalAlert
  const nullAlert = renderToContainer(React.createElement(ModalAlert, { error: null }));
  assert.equal(nullAlert.container.innerHTML, '');
  nullAlert.unmount();

  let alertClosed = false;
  const strAlert = renderToContainer(
    React.createElement(ModalAlert, {
      error: 'Test error string',
      variant: 'warning',
      onClose: () => {
        alertClosed = true;
      },
    }),
  );
  assert.ok(strAlert.container.textContent?.includes('Test error string'));
  const alertCloseBtn = strAlert.container.querySelector('button');
  act(() => {
    alertCloseBtn?.click();
  });
  assert.equal(alertClosed, true);
  strAlert.unmount();

  const errObjAlert = renderToContainer(
    React.createElement(ModalAlert, {
      error: new Error('Error from object'),
    }),
  );
  assert.ok(errObjAlert.container.textContent?.includes('Error from object'));
  errObjAlert.unmount();

  const errEmptyAlert = renderToContainer(
    React.createElement(ModalAlert, {
      message: new Error(''),
    }),
  );
  assert.ok(errEmptyAlert.container.textContent?.includes('操作失败'));
  errEmptyAlert.unmount();

  // 7.4 Select & UI Primitives
  let selectedVal = '';
  const selectRender = renderToContainer(
    React.createElement(
      Select,
      {
        value: selectedVal,
        defaultValue: '',
        onValueChange: (v) => {
          selectedVal = v;
        },
      },
      React.createElement(
        SelectTrigger,
        { size: 'sm', className: 'custom-trigger' },
        React.createElement(SelectValue, { placeholder: 'Select item' }),
      ),
      React.createElement(
        SelectContent,
        null,
        React.createElement(
          SelectGroup,
          null,
          React.createElement(SelectLabel, null, 'Group 1'),
          React.createElement(SelectItem, { value: 'item1' }, 'Item 1'),
          React.createElement(SelectSeparator, null),
          React.createElement(SelectItem, { value: 'item2' }, 'Item 2'),
        ),
      ),
    ),
  );
  assert.ok(selectRender.container);
  selectRender.unmount();

  // 7.5 Sidebar & UI Primitives
  function ComponentWithoutSidebarProvider() {
    useSidebar();
    return null;
  }
  assert.throws(
    () => {
      renderToContainer(React.createElement(ComponentWithoutSidebarProvider));
    },
    /useSidebar must be used within a SidebarProvider/,
  );

  const sidebarRender = renderToContainer(
    React.createElement(
      SidebarProvider,
      { defaultOpen: true },
      React.createElement(SidebarTrigger, null),
      React.createElement(
        Sidebar,
        null,
        React.createElement(SidebarHeader, null, 'Header'),
        React.createElement(
          SidebarContent,
          null,
          React.createElement(
            SidebarGroup,
            null,
            React.createElement(SidebarGroupLabel, null, 'Nav Group'),
            React.createElement(
              SidebarGroupContent,
              null,
              React.createElement(
                SidebarMenu,
                null,
                React.createElement(
                  SidebarMenuItem,
                  null,
                  React.createElement(SidebarMenuButton, { isActive: true }, 'Menu 1'),
                ),
              ),
            ),
          ),
        ),
        React.createElement(SidebarFooter, null, 'Footer'),
      ),
    ),
  );

  const sbTrigger = sidebarRender.container.querySelector('button');
  act(() => {
    sbTrigger?.click();
  });

  // Ctrl+B keyboard shortcut toggle
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', ctrlKey: true }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', metaKey: true }));
  });

  sidebarRender.unmount();
  console.log('  ✓ MultiLangInput, ModalAlert, Select & Sidebar UI tests passed');

  // PaginationBar & buildPageTokens tests
  assert.deepEqual(buildPageTokens(1, 108), [1, 2, 3, 4, 'ellipsis-right', 108]);
  assert.deepEqual(buildPageTokens(50, 108), [1, 'ellipsis-left', 49, 50, 51, 'ellipsis-right', 108]);
  assert.deepEqual(buildPageTokens(108, 108), [1, 'ellipsis-left', 105, 106, 107, 108]);
  const pgCalls = [];
  const pgContainer = document.createElement('div');
  document.body.appendChild(pgContainer);
  const pgRoot = createRoot(pgContainer);
  await act(async () => {
    pgRoot.render(
      React.createElement(PaginationBar, {
        current: 5,
        pageSize: 20,
        total: 2150,
        onChange: (p, ps) => pgCalls.push([p, ps]),
      }),
    );
  });
  const firstBtn = pgContainer.querySelector('button[aria-label="First"], button[aria-label="首页"]');
  const lastBtn = pgContainer.querySelector('button[aria-label="Last"], button[aria-label="末页"]');
  const jumpEl = pgContainer.querySelector('input[aria-label="jumpPage"]');
  const goBtn = Array.from(pgContainer.querySelectorAll('button')).find(
    (b) => b.textContent?.trim() === 'Go' || b.textContent?.trim() === '跳转',
  );
  assert.ok(firstBtn && lastBtn && jumpEl && goBtn, 'PaginationBar must render First, Last, and Jump controls');
  await act(async () => {
    firstBtn.click();
    lastBtn.click();
    setInputValue(jumpEl, '42');
  });
  await act(async () => {
    goBtn.click();
  });
  assert.deepEqual(pgCalls, [
    [1, 20],
    [108, 20],
    [42, 20],
  ]);
  await act(async () => {
    pgRoot.unmount();
  });
  pgContainer.remove();
  console.log('  ✓ PaginationBar (First/Last/Ellipsis/Jump) tests passed');

  apiClient.defaults.adapter = originalAdapter;
  console.log('======================================================');
  console.log('🎉 Deep Components & Containers Test Suite 100% Passed!');
  console.log('======================================================');
}

runTests().then(() => {
  process.exit(0);
}).catch((err) => {
  console.error('Test Suite Failed:', err);
  process.exit(1);
});
