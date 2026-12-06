import './setup-env.mjs';
import 'reflect-metadata';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { apiClient, useAuthStore, i18n } from '@stm/admin-ui';
import { TaskCenterController } from '../dist/server/task-center.controller.js';
import {
  TaskCenterPage,
  errMsg,
  fmt,
  ResultBadge,
  normalizeUiLang,
  parseStructuredRemark,
  serializeRemarkValue,
} from '../dist/client/TaskCenterPage.js';
import { ModuleGraphPage, copyText, fmtTime, computeLevels } from '../dist/client/ModuleGraphPage.js';

console.log('=== [SYSTEM-TOOLS UNIT SUITE] Deep Coverage for Controller & UI Pages ===');

try {
  Object.defineProperty(globalThis.navigator, 'clipboard', {
    value: { writeText: async () => {} },
    configurable: true,
    writable: true,
  });
} catch {}

function setInputValue(input, val) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
  if (setter) {
    setter.call(input, val);
  } else {
    input.value = val;
  }
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

// ==========================================
// 1. TaskCenterController Deep Branches
// ==========================================
{
  let auditLogged = false;
  const mockAuditSink = {
    logOperation: async () => {
      auditLogged = true;
      throw new Error('Audit sink write error'); // should be caught gracefully
    },
  };

  const mockScheduler = {
    defStore: new Map(),
    handlerTypesList: ['test-handler', 'known-handler'],
    deadlettersList: [],
    async getDefinition(code) {
      return this.defStore.get(code) || null;
    },
    async handlerTypes() {
      return this.handlerTypesList;
    },
    async updateDefinition(code, dto) {
      if (code === 'fail-update') return null;
      const def = this.defStore.get(code);
      if (!def) return null;
      Object.assign(def, dto);
      return def;
    },
    async resetDefinition(code) {
      if (code === 'fail-reset') return null;
      if (code === 'throw-reset') throw new Error('Reset failed in scheduler');
      return this.defStore.get(code) || null;
    },
    async runNow(code) {
      if (code === 'throw-run') throw new Error('RunNow failed in scheduler');
      return { jobId: 'job_123' };
    },
    monitor() {
      return {
        runningJobs: async () => [],
        deadletter: async () => mockScheduler.deadlettersList,
        readyCount: async () => 0,
        nodes: async () => [],
      };
    },
    async reprocessDeadletter(id) {
      if (id === 'throw-reprocess') throw new Error('Reprocess failed in scheduler');
      return { outcome: 'REQUEUED' };
    },
  };

  const ctrl = new TaskCenterController(mockScheduler, mockAuditSink);

  // 1. getTaskDefAndValidate when def is not found
  await assert.rejects(
    () => ctrl.updateDefinition('not-found-task', { cronOrRepeat: '0 0 * * *' }, { user: { tenantId: 't1' } }),
    /任务定义不存在/
  );

  // 2. updateDefinition when update returns null
  mockScheduler.defStore.set('fail-update', {
    code: 'fail-update',
    handlerType: 'test-handler',
    enabled: true,
  });
  await assert.rejects(
    () => ctrl.updateDefinition('fail-update', { cronOrRepeat: '0 0 * * *' }, { user: { tenantId: 't1' } }),
    /任务定义不存在/
  );

  // 3a. resetDefinition when reset returns null
  mockScheduler.defStore.set('fail-reset', {
    code: 'fail-reset',
    handlerType: 'test-handler',
    enabled: true,
  });
  await assert.rejects(
    () => ctrl.resetDefinition('fail-reset', { user: { tenantId: 't1' } }),
    /任务定义不存在/
  );

  // 3b. resetDefinition when scheduler throws error
  mockScheduler.defStore.set('throw-reset', {
    code: 'throw-reset',
    handlerType: 'test-handler',
    enabled: true,
  });
  await assert.rejects(
    () => ctrl.resetDefinition('throw-reset', { user: { tenantId: 't1' } }),
    /Reset failed in scheduler/
  );

  // 3c. runNow when scheduler throws error
  mockScheduler.defStore.set('throw-run', {
    code: 'throw-run',
    handlerType: 'test-handler',
    enabled: true,
  });
  await assert.rejects(
    () => ctrl.runNow('throw-run', { user: { tenantId: 't1' } }),
    /RunNow failed in scheduler/
  );

  // 3d. reprocessDeadletter when scheduler throws error
  mockScheduler.deadlettersList.push({
    id: 'throw-reprocess',
    handlerType: 'test-handler',
    handlerCfg: {},
  });
  await assert.rejects(
    () => ctrl.reprocessDeadletter('throw-reprocess', { user: { tenantId: 't1' } }),
    /Reprocess failed in scheduler/
  );

  // 4. monitor with all deadletter mapping branches:
  // d.errorMsg vs d.errorMessage vs null
  // d.createdAt vs d.failedAt vs null
  mockScheduler.deadlettersList = [
    { id: 'd1', handlerType: 'test-handler', errorMsg: 'Msg1', createdAt: '2026-11-20T00:00:00Z' },
    { id: 'd2', handlerType: 'test-handler', errorMessage: 'Msg2', failedAt: '2026-11-20T01:00:00Z' },
    { id: 'd3', handlerType: 'test-handler' },
  ];
  const monitorRes = await ctrl.monitor();
  assert.equal(monitorRes.deadletter[0].errorMessage, 'Msg1');
  assert.equal(monitorRes.deadletter[0].failedAt, '2026-11-20T00:00:00Z');
  assert.equal(monitorRes.deadletter[1].errorMessage, 'Msg2');
  assert.equal(monitorRes.deadletter[1].failedAt, '2026-11-20T01:00:00Z');
  assert.equal(monitorRes.deadletter[2].errorMessage, null);
  assert.equal(monitorRes.deadletter[2].failedAt, null);

  // 5. reprocessDeadletter branches:
  // 5a. Deadletter without __taskCode
  mockScheduler.deadlettersList.push({
    id: 'd_no_task',
    handlerType: 'test-handler',
    handlerCfg: {},
  });
  const repNoTask = await ctrl.reprocessDeadletter('d_no_task', { user: { tenantId: 't1' } });
  assert.equal(repNoTask.ok, true);

  // 5b. Deadletter with __taskCode where def does not exist in scheduler
  mockScheduler.deadlettersList.push({
    id: 'd_unknown_def',
    handlerType: 'test-handler',
    handlerCfg: { __taskCode: 'nonexistent_code' },
  });
  const repUnknownDef = await ctrl.reprocessDeadletter('d_unknown_def', { user: { tenantId: 't1' } });
  assert.equal(repUnknownDef.ok, true);

  // 5c. Deadletter with __taskCode where handler is missing
  mockScheduler.defStore.set('task_missing_plugin', {
    code: 'task_missing_plugin',
    handlerType: 'missing-handler-type',
    enabled: true,
  });
  mockScheduler.deadlettersList.push({
    id: 'd_missing_plugin',
    handlerType: 'test-handler',
    handlerCfg: { __taskCode: 'task_missing_plugin' },
  });
  await assert.rejects(
    () => ctrl.reprocessDeadletter('d_missing_plugin', { user: { tenantId: 't1' } }),
    /该死信作业关联的任务所属插件当前未启用/
  );

  // 5d. Deadletter with __taskCode where def is disabled
  mockScheduler.defStore.set('task_disabled_def', {
    code: 'task_disabled_def',
    handlerType: 'test-handler',
    enabled: false,
  });
  mockScheduler.deadlettersList.push({
    id: 'd_disabled_def',
    handlerType: 'test-handler',
    handlerCfg: { __taskCode: 'task_disabled_def' },
  });
  await assert.rejects(
    () => ctrl.reprocessDeadletter('d_disabled_def', { user: { tenantId: 't1' } }),
    /该死信作业关联的任务当前处于停用状态/
  );

  // 5e. Deadletter with __taskCode where def is enabled and active
  mockScheduler.defStore.set('task_enabled_def', {
    code: 'task_enabled_def',
    handlerType: 'test-handler',
    enabled: true,
  });
  mockScheduler.deadlettersList.push({
    id: 'd_enabled_def',
    handlerType: 'test-handler',
    handlerCfg: { __taskCode: 'task_enabled_def' },
  });
  const repEnabled = await ctrl.reprocessDeadletter('d_enabled_def', { user: { tenantId: 't1' } });
  assert.equal(repEnabled.ok, true);

  // 6. Test successful auditSink reject logging for all endpoints to cover .catch(() => {})
  await ctrl.updateDefinition('task_enabled_def', { remark: 'new remark' }, { user: { tenantId: 't1' } });
  await ctrl.resetDefinition('task_enabled_def', { user: { tenantId: 't1' } });
  await ctrl.runNow('task_enabled_def', { user: { tenantId: 't1' } });
  await ctrl.reprocessDeadletter('d_enabled_def', { user: { tenantId: 't1' } });

  console.log('✓ TaskCenterController deep branches passed');
}

// ==========================================
// 2. TaskCenterPage UI Component Testing
// ==========================================
{
  const origGet = apiClient.get;
  const origPost = apiClient.post;
  const origPatch = apiClient.patch;

  const mockTasks = [
    {
      code: 'clean-logs',
      name: '日志清理',
      remark: '每天凌晨清理审计日志',
      cronOrRepeat: '0 2 * * *',
      defaultCron: '0 2 * * *',
      category: 'audit',
      appModule: 'audit',
      enabled: true,
      handlerType: 'clean-handler',
      registered: true,
      priority: 2,
      lastRunAt: '2026-11-20T02:00:00.000Z',
      lastResult: 'success',
      nextRunAt: '2026-11-21T02:00:00.000Z',
    },
    {
      code: 'sync-data',
      name: '数据同步',
      cronOrRepeat: '*/10 * * * *',
      enabled: false,
      handlerType: 'sync-handler',
      registered: true,
      pluginMissing: false,
      lastRunAt: 'invalid-date',
      lastResult: 'failed',
      lastError: 'Network error',
      nextRunAt: null,
    },
    {
      code: 'missing-plugin-task',
      cronOrRepeat: '0 0 * * *',
      enabled: true,
      handlerType: 'missing-handler',
      registered: true,
      pluginMissing: true,
      lastResult: null,
    },
    {
      code: 'running-task',
      cronOrRepeat: '0 0 * * *',
      enabled: true,
      handlerType: 'running-handler',
      registered: false,
      priority: 3,
      lastResult: 'running',
    },
  ];

  const mockMonitor = {
    running: [{ id: 'job_run_1', handlerType: 'running-handler', startedAt: '2026-11-20T02:00:00Z', durationMs: 1200 }],
    deadletter: [
      { id: 'job_dl_1', handlerType: 'clean-handler', errorMessage: 'OOM error', failedAt: '2026-11-20T01:00:00Z', retries: 3 },
      { id: 'job_dl_2', handlerType: 'clean-handler', errorMsg: 'Timeout error', createdAt: '2026-11-20T01:00:00Z' },
      { id: 'job_dl_3', handlerType: 'clean-handler' },
    ],
    ready: 2,
    nodes: [{ nodeId: 'node_1', ip: '127.0.0.1', heartbeatAt: '2026-11-20T02:05:00Z' }],
  };

  apiClient.get = async (url) => {
    if (url.includes('definitions')) return [...mockTasks];
    if (url.includes('monitor')) return { ...mockMonitor, running: [...mockMonitor.running], deadletter: [...mockMonitor.deadletter], nodes: [...mockMonitor.nodes] };
    if (url.includes('handler-types')) return ['clean-handler', 'sync-handler'];
    return {};
  };

  apiClient.post = async () => ({ outcome: 'SUCCESS' });
  apiClient.patch = async (url, body) => ({ ...mockTasks[0], ...body });

  // Test errMsg helper branches
  assert.equal(errMsg({ message: 'Obj msg' }), 'Obj msg');
  assert.equal(errMsg(new Error('Err msg')), 'Err msg');
  assert.equal(errMsg('string err'), '操作失败');
  assert.equal(errMsg(null), '操作失败');
  assert.equal(errMsg({}), '操作失败');

  // Test fmt helper branches
  assert.equal(fmt(null), '—');
  assert.equal(fmt(undefined), '—');
  assert.equal(fmt('invalid-date'), '—');
  assert.ok(fmt('2026-11-20T00:00:00Z') !== '—');

  // Test ResultBadge rendering
  const rbContainer = document.createElement('div');
  const rbRoot = createRoot(rbContainer);
  await act(async () => {
    rbRoot.render(
      React.createElement(
        React.Fragment,
        null,
        React.createElement(ResultBadge, { result: null }),
        React.createElement(ResultBadge, { result: 'success' }),
        React.createElement(ResultBadge, { result: 'failed' }),
      )
    );
  });
  await act(async () => {
    rbRoot.unmount();
  });

  useAuthStore.setState({
    isPlatformOperator: true,
    permissions: ['op:task-center:manage'],
  });

  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);

  try {
    // 1. Initial Render
    await act(async () => {
      root.render(React.createElement(TaskCenterPage));
    });

    assert.ok(container.textContent.includes('平台任务中心') || container.textContent.includes('任务定义'));
    assert.ok(container.textContent.includes('clean-logs'));

    // 2. Search filtering
    const searchInput = container.querySelector('input');
    if (searchInput) {
      await act(async () => {
        setInputValue(searchInput, 'clean-logs');
      });
      await act(async () => {
        setInputValue(searchInput, '');
      });
    }

    // 3. Test runNow FIRST (while task 0 is still enabled):
    // Task 0 has pluginMissing: false -> calls runNow -> calls apiPost!
    // Task 2 has pluginMissing: true -> calls runNow -> shows pluginMissing toast!
    const runBtns = Array.from(container.querySelectorAll('button')).filter(b =>
      b.title.includes('Run Now') || b.title.includes('补跑') || b.querySelector('svg.lucide-play')
    );
    for (const b of runBtns) {
      await act(async () => {
        b.click();
      });
    }

    // Test runNow error branch (line 201)
    apiClient.post = async () => { throw new Error('Simulated runNow network failure'); };
    if (runBtns[0]) {
      await act(async () => {
        runBtns[0].click();
      });
    }
    apiClient.post = async () => ({ outcome: 'SUCCESS' });

    // 4. Test switch toggling:
    // Switch 0: enabled = true -> calls toggleEnabled(def, false) -> toast: 已停用任务
    // Switch 1: enabled = false -> calls toggleEnabled(def, true) -> toast: 已启用任务
    const switches = container.querySelectorAll('button[role="switch"]');
    if (switches.length >= 2) {
      await act(async () => {
        switches[0].click();
      });
      await act(async () => {
        switches[1].click();
      });
      // Test toggle error branch (line 184)
      apiClient.patch = async () => { throw new Error('Simulated toggle error'); };
      await act(async () => {
        switches[0].click();
      });
      apiClient.patch = async (url, body) => ({ ...mockTasks[0], ...body });
    }

    // 5. Test edit dialog with defaultCron vs without defaultCron:
    const editBtns = Array.from(container.querySelectorAll('button')).filter(b =>
      b.title.includes('Edit') || b.title.includes('调整频率') || b.querySelector('svg.lucide-pencil')
    );
    if (editBtns.length >= 2) {
      // 5a. Edit task 0 (has defaultCron)
      await act(async () => {
        editBtns[0].click();
      });
      // Change cron input so reset default button becomes active
      const cronInput = Array.from(document.querySelectorAll('input')).find(i =>
        i.placeholder?.includes('0 3 * * *') || i.className?.includes('font-mono')
      );
      if (cronInput) {
        await act(async () => {
          setInputValue(cronInput, '0 4 * * *');
        });
      }
      // Change remark input (line 651)
      const remarkInput = Array.from(document.querySelectorAll('input')).find(i =>
        i.placeholder?.includes('例如')
      );
      if (remarkInput) {
        await act(async () => {
          setInputValue(remarkInput, '每日清理审计日志说明更新');
        });
      }
      // Change priority input (line 666)
      const priorityInput = Array.from(document.querySelectorAll('input')).find(i =>
        i.type === 'number'
      );
      if (priorityInput) {
        await act(async () => {
          setInputValue(priorityInput, '5');
        });
      }
      // Click reset default button inside dialog
      const resetDefBtn = Array.from(document.querySelectorAll('button')).find(b =>
        b.textContent.includes('恢复默认') || b.textContent.includes('Default') || b.textContent.includes('默认')
      );
      if (resetDefBtn) {
        await act(async () => {
          resetDefBtn.click();
        });
      }
      // Save successfully
      const saveBtn = Array.from(document.querySelectorAll('button')).find(b =>
        b.textContent.includes('保存') || b.textContent.includes('Save')
      );
      if (saveBtn) {
        await act(async () => {
          saveBtn.click();
        });
      }

      // 5b. Edit task 1 (no defaultCron, tests resetDefault if branch false)
      await act(async () => {
        editBtns[1].click();
      });
      const resetDefBtn2 = Array.from(document.querySelectorAll('button')).find(b =>
        b.textContent.includes('恢复默认') || b.textContent.includes('Default') || b.textContent.includes('默认')
      );
      if (resetDefBtn2) {
        await act(async () => {
          resetDefBtn2.click();
        });
      }
      // Save with error (tests editError alert)
      apiClient.patch = async () => { throw new Error('Cron invalid syntax'); };
      const saveBtn2 = Array.from(document.querySelectorAll('button')).find(b =>
        b.textContent.includes('保存') || b.textContent.includes('Save')
      );
      if (saveBtn2) {
        await act(async () => {
          saveBtn2.click();
        });
      }
      // Close ModalAlert via close button (line 613)
      const alertCloseBtn = document.querySelector('button[aria-label="关闭提示"]');
      if (alertCloseBtn) {
        await act(async () => {
          alertCloseBtn.click();
        });
      }
      // Close dialog via Radix Dialog Close button (top-right X) to trigger onOpenChange (line 599)
      const dialogCloseBtn = document.querySelector('[data-slot="dialog-close"]') || Array.from(document.querySelectorAll('button')).find(b => b.querySelector('span.sr-only')?.textContent === 'Close');
      if (dialogCloseBtn) {
        await act(async () => {
          dialogCloseBtn.click();
        });
      }

      // 5c. Re-open edit dialog and click Cancel button in DialogFooter (line 673)
      await act(async () => {
        editBtns[0].click();
      });
      const cancelBtn = Array.from(document.querySelectorAll('button')).find(b =>
        b.textContent.includes('取消') || b.textContent.includes('Cancel')
      );
      if (cancelBtn) {
        await act(async () => {
          cancelBtn.click();
        });
      }
      apiClient.patch = async (url, body) => ({ ...mockTasks[0], ...body });
    }

    // 6. Test Deadletter Tab & Reprocess
    const tabs = container.querySelectorAll('[role="tab"]');
    const dlTab = Array.from(tabs).find(t => t.textContent.includes('死信') || t.textContent.includes('Deadletter'));
    if (dlTab) {
      await act(async () => {
        dlTab.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, ctrlKey: false }));
        dlTab.dispatchEvent(new Event('click', { bubbles: true }));
      });
      const retryBtn = Array.from(container.querySelectorAll('button')).find(b =>
        b.textContent.includes('重新提交') || b.textContent.includes('重投') || b.textContent.includes('Retry')
      );
      // Test reprocessingId === job.id branch (spinner) with delayed post
      let resolveReprocess;
      apiClient.post = () => new Promise(r => { resolveReprocess = r; });
      if (retryBtn) {
        act(() => {
          retryBtn.click();
        });
      }
      assert.ok(container.querySelector('svg.animate-spin'));
      await act(async () => {
        resolveReprocess({ outcome: 'SUCCESS' });
      });

      // Reprocess error branch
      apiClient.post = async () => { throw new Error('Reprocess deadletter failed'); };
      if (retryBtn) {
        await act(async () => {
          retryBtn.click();
        });
      }
      apiClient.post = async () => ({ outcome: 'SUCCESS' });

      // Test deadletter under canManage = false (renders 只读, line 586)
      await act(async () => {
        useAuthStore.setState({ isPlatformOperator: false, permissions: [] });
      });
      assert.ok(container.textContent.includes('只读'));
      await act(async () => {
        useAuthStore.setState({ isPlatformOperator: true, permissions: ['op:task-center:manage'] });
      });

      // Test empty deadletter state
      mockMonitor.deadletter = [];
      const refreshBtn = Array.from(container.querySelectorAll('button')).find(b =>
        b.textContent.includes('Refresh') || b.textContent.includes('刷新')
      );
      if (refreshBtn) {
        await act(async () => {
          refreshBtn.click();
        });
      }
      assert.ok(container.textContent.includes('健康') || container.textContent.includes('healthy') || container.textContent.includes('暂无死信'));

      // Switch back to Tasks tab
      const tasksTab = Array.from(tabs).find(t => t.textContent.includes('任务') || t.textContent.includes('Tasks'));
      if (tasksTab) {
        await act(async () => {
          tasksTab.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, ctrlKey: false }));
          tasksTab.dispatchEvent(new Event('click', { bubbles: true }));
        });
      }
    }

    // 7. Test non-array definitions and error branches in load()
    // 7a. Non-array definitions (null)
    apiClient.get = async (url) => {
      if (url.includes('definitions')) return null;
      return mockMonitor;
    };
    const refreshBtn = container.querySelector('button');
    if (refreshBtn) {
      await act(async () => {
        refreshBtn.click();
      });
    }

    // 7b. Definitions load error with !silent (toast.error)
    apiClient.get = async (url) => {
      if (url.includes('definitions')) throw new Error('Definitions load failed');
      return mockMonitor;
    };
    if (refreshBtn) {
      await act(async () => {
        refreshBtn.click();
      });
    }

    // 7c. Silent error path (load(true) catches error when silent = true)
    apiClient.get = async () => { throw new Error('Silent network error'); };
    await act(async () => {
      await new Promise(r => setTimeout(r, 3100));
    });

    // 8. Test permissions variations in useAuthStore
    apiClient.get = async (url) => {
      if (url.includes('definitions')) return mockTasks;
      if (url.includes('monitor')) return mockMonitor;
      return {};
    };
    if (refreshBtn) {
      await act(async () => {
        refreshBtn.click();
      });
    }
    await act(async () => {
      useAuthStore.setState({ isPlatformOperator: false, permissions: [] });
    });
    assert.ok(container.textContent.includes('只读') || container.textContent.includes('Read-only') || container.textContent.includes('read'));

    await act(async () => {
      useAuthStore.setState({ isPlatformOperator: false, permissions: ['op:task-center:manage'] });
    });
    await act(async () => {
      useAuthStore.setState({ isPlatformOperator: true, permissions: ['op:task-center:manage'] });
    });

    // 9. Test monitor error
    apiClient.get = async (url) => {
      if (url.includes('definitions')) return mockTasks;
      if (url.includes('monitor')) throw new Error('Monitor endpoint failure');
      return {};
    };
    if (refreshBtn) {
      await act(async () => {
        refreshBtn.click();
      });
    }

    // Wait for periodic silent refresh timer (3s) while alive = true
    await act(async () => {
      await new Promise(r => setTimeout(r, 3100));
    });

    // 9b. Test English & Japanese rendering for TaskCenterPage + backend Chinese task names
    apiClient.get = async (url) => {
      if (url.includes('definitions')) {
        return [
          {
            code: 'ai-agent-audit-retention',
            remark: 'AI 全链路审计日志合规保留清理（每日凌晨 3:30）',
            cronOrRepeat: '30 3 * * *',
            category: 'ai-agent',
            enabled: true,
            handlerType: 'ai-agent-audit-retention',
            registered: true,
            priority: 2,
          },
        ];
      }
      if (url.includes('monitor')) return { running: [], deadletter: [], ready: 0, nodes: [] };
      return {};
    };
    if (refreshBtn) {
      await act(async () => { refreshBtn.click(); });
    }
    await act(async () => { await i18n.changeLanguage('en'); });
    assert.ok(container.textContent.includes('Running Tasks'));
    assert.ok(container.textContent.includes('Dead-Letter Queue'));
    assert.ok(container.textContent.includes('Platform Tasks'));
    assert.ok(container.textContent.includes('AI Trace & Audit Log Compliance Retention Cleanup'));
    await act(async () => { await i18n.changeLanguage('ja'); });
    assert.ok(container.textContent.includes('実行中タスク'));
    assert.ok(container.textContent.includes('デッドレターキュー'));
    await act(async () => { await i18n.changeLanguage('zh'); });
  } finally {
    apiClient.get = origGet;
    apiClient.post = origPost;
    apiClient.patch = origPatch;
    await act(async () => {
      root.unmount();
    });
    document.body.removeChild(container);
  }

  // 10. Test timer callback after unmount (hits if (!alive) return)
  await new Promise(r => setTimeout(r, 3100));

  console.log('✓ TaskCenterPage UI testing passed');
}

// ==========================================
// 3. ModuleGraphPage UI Component Testing
// ==========================================
{
  const origGet = apiClient.get;

  const mockGraph = {
    generatedAt: '2026-11-20T00:00:00Z',
    summary: {
      modules: 6,
      edges: 4,
      app: 1,
      plugin: 1,
      core: 1,
      engine: 1,
      framework: 1,
      controllers: 5,
      providers: 10,
    },
    nodes: [
      {
        id: 'n_app',
        name: 'AppModule',
        scope: 'app',
        instances: 1,
        sources: ['packages/app/server/main.ts'],
        controllers: ['AppController'],
        providers: ['AppService'],
        exports: [],
        imports: ['CoreModule'],
        importedBy: [],
      },
      {
        id: 'n_plugin',
        name: 'DictModule',
        scope: 'plugin',
        instances: 2,
        sources: ['plugins/dict/src/server/dict.module.ts'],
        controllers: ['DictController'],
        providers: ['DictService'],
        exports: ['DictService'],
        imports: ['CoreModule'],
        importedBy: ['AppModule', 'UnknownCaller'],
      },
      {
        id: 'n_core',
        name: 'CoreModule',
        scope: 'core',
        instances: 1,
        isGlobal: true,
        sources: ['packages/core/src/index.ts'],
        controllers: ['AuthController'],
        providers: ['AuthService'],
        exports: ['AuthService'],
        imports: ['EngineModule'],
        importedBy: ['AppModule', 'DictModule'],
      },
      {
        id: 'n_engine',
        name: 'BpmnEngineModule',
        scope: 'engine',
        instances: 1,
        sources: ['packages/bpmn-engine-nest/src/index.ts'],
        controllers: [],
        providers: ['EngineService'],
        exports: ['EngineService'],
        imports: [],
        importedBy: ['CoreModule'],
      },
      {
        id: 'n_framework',
        name: 'FrameworkModule',
        scope: 'framework',
        instances: 1,
        sources: [],
        controllers: [],
        providers: [],
        exports: [],
        imports: [],
        importedBy: [],
      },
      {
        id: 'n_custom',
        name: 'VeryLongCustomModuleNameForTruncationTest',
        scope: 'custom-scope',
        instances: 1,
        sources: ['custom/path.ts'],
        controllers: ['CustomController'],
        providers: ['CustomProvider'],
        exports: [],
        imports: ['A', 'B', 'C', 'D', 'E', 'F'],
        importedBy: ['W', 'X', 'Y', 'Z'],
      },
    ],
    edges: [
      { from: 'n_app', to: 'n_core' },
      { from: 'n_plugin', to: 'n_core' },
      { from: 'n_core', to: 'n_engine' },
      { from: 'n_custom', to: 'n_framework' },
    ],
  };

  // Add extra nodes so table pagination (pageSize=10) has totalPages >= 2
  for (let i = 1; i <= 10; i++) {
    mockGraph.nodes.push({
      id: `n_extra_${i}`,
      name: `ExtraModule${i}`,
      scope: 'plugin',
      instances: 1,
      sources: [`extra/${i}.ts`],
      controllers: [],
      providers: [],
      exports: [],
      imports: [],
      importedBy: [],
    });
  }

  // Test helpers: fmtTime, copyText, computeLevels
  assert.equal(fmtTime(), '—');
  assert.equal(fmtTime(null), '—');
  assert.equal(fmtTime('invalid-date'), 'invalid-date');
  assert.ok(fmtTime('2026-11-20T00:00:00Z') !== '—');

  copyText('some text');
  copyText('some text', 'custom label');

  // computeLevels edge cases
  const cyclicDeps = new Map([
    ['A', ['B']],
    ['B', ['C']],
    ['C', ['A']],
  ]);
  const cyclicLevels = computeLevels(['A', 'B', 'C'], cyclicDeps);
  assert.equal(cyclicLevels.size, 3);

  const unknownTargetDeps = new Map([['A', ['UnknownNode']]]);
  const unknownLevels = computeLevels(['A'], unknownTargetDeps);
  assert.equal(unknownLevels.size, 2);

  const emptyLevels = computeLevels([], new Map());
  assert.equal(emptyLevels.size, 0);

  // Deep chain
  const deepDeps = new Map();
  const deepNames = [];
  for (let i = 0; i < 15; i++) {
    deepNames.push(`N${i}`);
    if (i < 14) deepDeps.set(`N${i}`, [`N${i + 1}`]);
  }
  const deepLevels = computeLevels(deepNames, deepDeps);
  assert.equal(deepLevels.size, 15);

  apiClient.get = async () => mockGraph;

  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);

  try {
    // 1. Initial Render in Graph View
    await act(async () => {
      root.render(React.createElement(ModuleGraphPage));
    });

    assert.ok(container.textContent.includes('系统模块依赖拓扑') || container.textContent.includes('AppModule'));
    assert.ok(container.innerHTML.includes('var(--color-card)'), 'SVG node cards must use --color-card theme token');
    assert.ok(!container.innerHTML.includes('fill="var(--card)"'), 'Must not reference undefined --card token');

    // 2. Zoom Buttons
    const zoomOut = Array.from(container.querySelectorAll('button')).find(b => b.title.includes('Out') || b.title.includes('缩小') || b.querySelector('svg.lucide-zoom-out'));
    const zoomIn = Array.from(container.querySelectorAll('button')).find(b => b.title.includes('In') || b.title.includes('放大') || b.querySelector('svg.lucide-zoom-in'));
    const zoomReset = Array.from(container.querySelectorAll('button')).find(b => b.title.includes('Actual') || b.title.includes('复位') || b.textContent.includes('100%'));
    const zoomFit = Array.from(container.querySelectorAll('button')).find(b => b.title.includes('Fit') || b.title.includes('适应') || b.querySelector('svg.lucide-maximize2'));
    for (const btn of [zoomOut, zoomIn, zoomReset]) {
      if (btn) {
        await act(async () => {
          btn.click();
        });
      }
    }
    // Test zoomFit with clientWidth > 0 and <= 0
    if (zoomFit) {
      Object.defineProperty(HTMLElement.prototype, 'clientWidth', { get() { return 1200; }, configurable: true });
      await act(async () => {
        zoomFit.click();
      });
      Object.defineProperty(HTMLElement.prototype, 'clientWidth', { get() { return 0; }, configurable: true });
      await act(async () => {
        zoomFit.click();
      });
    }

    // 3. Search input
    const searchInput = container.querySelector('input');
    if (searchInput) {
      for (const kw of ['DictModule', 'main.ts', 'AuthController', 'EngineService', 'Custom', 'nonexistent']) {
        await act(async () => {
          setInputValue(searchInput, kw);
        });
      }
      await act(async () => {
        setInputValue(searchInput, '');
      });
    }

    // 4. Scope filter buttons
    const scopeButtons = Array.from(container.querySelectorAll('button')).filter(b =>
      ['全部', '业务应用', '插件扩展', '微内核', '引擎核心', '底层框架', 'custom-scope', 'All', 'Business', 'Plugin', 'Core', 'Engine', 'Framework'].some(t => b.textContent.includes(t))
    );
    for (const b of scopeButtons) {
      await act(async () => {
        b.click();
      });
    }

    // Reset button
    const resetFilterBtn = Array.from(container.querySelectorAll('button')).find(b =>
      b.textContent.includes('重置') || b.textContent.includes('Reset') || b.querySelector('svg.lucide-rotate-ccw')
    );
    if (resetFilterBtn) {
      await act(async () => {
        resetFilterBtn.click();
      });
    }

    // Refresh button
    const mgRefreshBtn = Array.from(container.querySelectorAll('button')).find(b =>
      b.textContent.includes('Refresh') || b.textContent.includes('刷新')
    );
    if (mgRefreshBtn) {
      await act(async () => {
        mgRefreshBtn.click();
      });
    }

    // 5. SVG Node Hover & Click Interactions
    const svgGList = container.querySelectorAll('svg g');
    if (svgGList.length > 0) {
      // Hover in & out
      await act(async () => {
        svgGList[0].dispatchEvent(new (globalThis.MouseEvent || Event)('mouseenter', { bubbles: true }));
        svgGList[0].dispatchEvent(new (globalThis.MouseEvent || Event)('mouseover', { bubbles: true }));
      });
      await act(async () => {
        svgGList[0].dispatchEvent(new (globalThis.MouseEvent || Event)('mouseleave', { bubbles: true }));
        svgGList[0].dispatchEvent(new (globalThis.MouseEvent || Event)('mouseout', { bubbles: true }));
      });
      // Click node to select (opens detail card)
      await act(async () => {
        svgGList[0].dispatchEvent(new (globalThis.MouseEvent || Event)('click', { bubbles: true }));
      });
      // Click again to deselect
      await act(async () => {
        svgGList[0].dispatchEvent(new (globalThis.MouseEvent || Event)('click', { bubbles: true }));
      });
      // Click again to re-select
      await act(async () => {
        svgGList[0].dispatchEvent(new (globalThis.MouseEvent || Event)('click', { bubbles: true }));
      });
    }

    // Detail card interaction
    const detailCopyBtn = Array.from(container.querySelectorAll('button')).find(b =>
      b.textContent.includes('复制') || b.textContent.includes('Copy') || b.querySelector('svg.lucide-copy')
    );
    if (detailCopyBtn) {
      await act(async () => {
        detailCopyBtn.click();
      });
    }
    const jumpBtns = Array.from(container.querySelectorAll('button')).filter(b =>
      b.className.includes('font-mono') && !b.textContent.includes('100%')
    );
    for (const j of jumpBtns) {
      await act(async () => {
        j.click();
      });
    }

    // Select custom node (node 5) and click its jump buttons
    if (svgGList.length > 5) {
      await act(async () => {
        svgGList[5].dispatchEvent(new (globalThis.MouseEvent || Event)('click', { bubbles: true }));
      });
      const customJumpBtns = Array.from(container.querySelectorAll('button')).filter(b =>
        b.className.includes('font-mono') && !b.textContent.includes('100%')
      );
      for (const j of customJumpBtns) {
        await act(async () => {
          j.click();
        });
      }
    }
    const closeDetailBtn = Array.from(container.querySelectorAll('button')).find(b =>
      b.title.includes('关闭') || b.title.includes('Close') || b.querySelector('svg.lucide-x')
    );
    if (closeDetailBtn) {
      await act(async () => {
        closeDetailBtn.click();
      });
    }

    // 6. Switch to Table View
    const tableToggleBtn = Array.from(container.querySelectorAll('button')).find(b =>
      b.textContent.includes('清单明细') || b.textContent.includes('Module list') || b.querySelector('svg.lucide-table-properties')
    );
    if (tableToggleBtn) {
      await act(async () => {
        tableToggleBtn.click();
      });
    }

    // Table rows click
    const rows = container.querySelectorAll('tbody tr');
    if (rows.length > 0) {
      await act(async () => {
        rows[0].click();
      });
      await act(async () => {
        rows[0].click();
      });
      for (const r of rows) {
        await act(async () => {
          r.click();
        });
      }
    }

    // Empty search in table view
    if (searchInput) {
      await act(async () => {
        setInputValue(searchInput, 'nonexistent');
      });
      await act(async () => {
        setInputValue(searchInput, '');
      });
    }

    // Page size change & pagination
    const pageSizeSelect = container.querySelector('select[aria-label="pageSize"]');
    if (pageSizeSelect) {
      await act(async () => {
        pageSizeSelect.value = '10';
        pageSizeSelect.dispatchEvent(new Event('change', { bubbles: true }));
      });
    }

    // Pagination buttons (Happy-DOM selector-safe)
    const allTableBtns = Array.from(container.querySelectorAll('button'));
    const nextPageBtn = allTableBtns.find(b => b.querySelector('svg.lucide-chevron-right'));
    const prevPageBtn = allTableBtns.find(b => b.querySelector('svg.lucide-chevron-left'));
    if (nextPageBtn) {
      await act(async () => {
        nextPageBtn.click();
      });
    }
    if (prevPageBtn) {
      await act(async () => {
        prevPageBtn.click();
      });
    }

    // Select DictModule row to open detail card & test importedBy buttons (L1112)
    const dictRow = Array.from(container.querySelectorAll('tbody tr')).find(r => r.textContent.includes('DictModule'));
    if (dictRow) {
      await act(async () => {
        dictRow.click();
      });
      // In the detail card, find importedBy buttons
      const importedByButtons = Array.from(container.querySelectorAll('button')).filter(b =>
        b.className?.includes('font-mono') && (b.textContent === 'AppModule' || b.textContent === 'UnknownCaller')
      );
      for (const btn of importedByButtons) {
        await act(async () => {
          btn.click();
        });
      }
    }

    // Test loading state in table view (L859 loading ? <TableRow>...)
    let resolveTableLoading;
    apiClient.get = () => new Promise(r => { resolveTableLoading = r; });
    const refreshTableBtn = Array.from(container.querySelectorAll('button')).find(b =>
      b.querySelector('svg.lucide-refresh-cw')
    );
    if (refreshTableBtn) {
      act(() => {
        refreshTableBtn.click();
      });
    }
    assert.ok(container.textContent.includes('加载中') || container.querySelector('svg.animate-spin'));
    await act(async () => {
      resolveTableLoading(mockGraph);
    });

    // Switch back to Graph view
    const graphToggleBtn = Array.from(container.querySelectorAll('button')).find(b =>
      b.textContent.includes('拓扑图') || b.textContent.includes('Graph') || b.querySelector('svg.lucide-network')
    );
    if (graphToggleBtn) {
      await act(async () => {
        graphToggleBtn.click();
      });
    }
  } finally {
    await act(async () => {
      root.unmount();
    });
    document.body.removeChild(container);
  }

  // 7. Error Branches in load()
  // 7a. Error with status: 403 and message
  apiClient.get = async () => {
    const err = new Error('Forbidden message');
    err.status = 403;
    throw err;
  };
  const c1 = document.createElement('div');
  document.body.appendChild(c1);
  const r1 = createRoot(c1);
  await act(async () => {
    r1.render(React.createElement(ModuleGraphPage));
  });
  await act(async () => {
    r1.unmount();
  });
  document.body.removeChild(c1);

  // 7b. Error with statusCode: 403 and no message
  apiClient.get = async () => {
    const err = new Error('');
    err.statusCode = 403;
    delete err.message;
    throw err;
  };
  const c2 = document.createElement('div');
  document.body.appendChild(c2);
  const r2 = createRoot(c2);
  await act(async () => {
    r2.render(React.createElement(ModuleGraphPage));
  });
  await act(async () => {
    r2.unmount();
  });
  document.body.removeChild(c2);

  // 7c. Error with 500 and message
  apiClient.get = async () => {
    const err = new Error('Server custom error');
    err.status = 500;
    throw err;
  };
  const c3 = document.createElement('div');
  document.body.appendChild(c3);
  const r3 = createRoot(c3);
  await act(async () => {
    r3.render(React.createElement(ModuleGraphPage));
  });
  await act(async () => {
    r3.unmount();
  });
  document.body.removeChild(c3);

  // 7d. Error with 500 and no message
  apiClient.get = async () => {
    const err = new Error('');
    err.status = 500;
    delete err.message;
    throw err;
  };
  const c4 = document.createElement('div');
  document.body.appendChild(c4);
  const r4 = createRoot(c4);
  await act(async () => {
    r4.render(React.createElement(ModuleGraphPage));
  });
  await act(async () => {
    r4.unmount();
  });
  document.body.removeChild(c4);

  // 7e. Sparse graph (summary without plugin/core)
  apiClient.get = async () => ({
    generatedAt: null,
    summary: { modules: 1, edges: 0 },
    nodes: [{ id: 'n_sparse', name: 'SparseModule', scope: 'app', instances: 1, sources: [], controllers: [], providers: [], exports: [], imports: [], importedBy: [] }],
    edges: [],
  });
  const c5 = document.createElement('div');
  document.body.appendChild(c5);
  const r5 = createRoot(c5);
  await act(async () => {
    r5.render(React.createElement(ModuleGraphPage));
  });
  await act(async () => {
    r5.unmount();
  });
  document.body.removeChild(c5);

  apiClient.get = origGet;
  console.log('✓ ModuleGraphPage UI testing passed');
}

// ==========================================
// 8. TaskCenter Multi-language Remark Support
// ==========================================
{
  console.log('=== [SYSTEM-TOOLS UNIT SUITE] Testing Multi-language Remark Editing ===');
  assert.equal(normalizeUiLang('en-US'), 'en');
  assert.equal(normalizeUiLang('ja'), 'ja');
  assert.equal(normalizeUiLang('zh-CN'), 'zh');

  assert.equal(parseStructuredRemark('plain text'), null);
  assert.equal(parseStructuredRemark('{invalid'), null);
  assert.deepEqual(
    parseStructuredRemark(JSON.stringify({ default: 'Def', zh_cn: '中文', en_us: 'English', ja_jp: '日本語' })),
    { default: 'Def', zh: '中文', en: 'English', ja: '日本語' },
  );
  assert.equal(
    serializeRemarkValue({ default: 'Only default', zh: '', en: '', ja: '' }),
    'Only default',
  );
  assert.equal(
    serializeRemarkValue({ default: 'EN Remark', zh: '中文备注', en: 'EN Remark', ja: '日本語備考' }),
    JSON.stringify({ default: 'EN Remark', zh_cn: '中文备注', en_us: 'EN Remark', ja_jp: '日本語備考' }),
  );

  const prevLang = i18n.language;
  const origGet = apiClient.get;
  const origPatch = apiClient.patch;
  let patchedBody = null;

  await i18n.changeLanguage('en');

  const multiTasks = [
    {
      code: 'ai-agent-audit-retention',
      cronOrRepeat: '30 3 * * *',
      defaultCron: '30 3 * * *',
      enabled: true,
      handlerType: 'AiAuditHandler',
      registered: true,
      pluginMissing: false,
      priority: 3,
      remark: 'AI 全链路审计日志合规保留清理（每日凌晨 3:30）',
      category: 'ai-agent',
    },
  ];
  apiClient.get = async (url) => {
    if (url.includes('definitions')) return multiTasks;
    return { running: [], deadletter: [], ready: 0, nodes: [] };
  };
  apiClient.patch = async (_url, body) => {
    patchedBody = body;
    multiTasks[0] = { ...multiTasks[0], ...body };
    return multiTasks[0];
  };

  useAuthStore.setState({ isPlatformOperator: true, permissions: ['op:task-center:manage'] });
  const c = document.createElement('div');
  document.body.appendChild(c);
  const r = createRoot(c);

  try {
    await act(async () => {
      r.render(React.createElement(TaskCenterPage));
    });

    // Open Edit modal in English UI
    const editBtn = Array.from(c.querySelectorAll('button')).find((b) =>
      b.getAttribute('aria-label')?.includes('Frequency') ||
      b.getAttribute('title')?.includes('Frequency') ||
      b.getAttribute('aria-label')?.includes('Edit') ||
      b.querySelector('svg.lucide-pencil')
    );
    assert.ok(editBtn, 'Expected edit button for task row');
    await act(async () => {
      editBtn.click();
    });

    const remarkInput = Array.from(document.querySelectorAll('input')).find((i) =>
      i.getAttribute('aria-label') === i18n.t('ui:multiLang.defaultName')
    );
    assert.ok(remarkInput, 'Expected MultiLangInput default input in Edit modal');
    assert.equal(
      remarkInput.value,
      'AI Trace & Audit Log Compliance Retention Cleanup (Daily at 03:30)',
      'Remark input must pre-fill English localized text instead of raw Chinese under en locale',
    );

    // Open globe sub-dialog to confirm all 3 language fields are pre-populated
    const globeBtn = Array.from(document.querySelectorAll('button')).find((b) =>
      b.getAttribute('aria-label') === i18n.t('ui:multiLang.addOtherLang')
    );
    assert.ok(globeBtn, 'Expected MultiLangInput language globe button');
    await act(async () => {
      globeBtn.click();
    });
    const langInputs = Array.from(document.querySelectorAll('input'));
    assert.ok(
      langInputs.some((i) => i.value === 'AI トレース・監査ログ保持整理（毎日 03:30）'),
      'Expected pre-populated Japanese remark inside MultiLangInput dialog',
    );
    const confirmLangBtn = Array.from(document.querySelectorAll('button')).find((b) =>
      b.textContent === i18n.t('common:confirm')
    );
    assert.ok(confirmLangBtn, 'Expected Confirm button inside MultiLangInput dialog');
    await act(async () => {
      confirmLangBtn.click();
    });

    // Edit English remark directly and save
    await act(async () => {
      setInputValue(remarkInput, 'Custom EN Audit Retention');
    });
    const saveBtn = Array.from(document.querySelectorAll('button')).find((b) =>
      b.textContent === i18n.t('common:save')
    );
    assert.ok(saveBtn, 'Expected Save button');
    await act(async () => {
      saveBtn.click();
    });

    assert.ok(patchedBody, 'Expected PATCH payload');
    const savedParsed = JSON.parse(patchedBody.remark);
    assert.equal(savedParsed.en_us, 'Custom EN Audit Retention');
    assert.equal(savedParsed.zh_cn, 'AI 全链路审计日志合规保留清理（每日凌晨 3:30）');
    assert.equal(savedParsed.ja_jp, 'AI トレース・監査ログ保持整理（毎日 03:30）');
    assert.ok(c.textContent.includes('Custom EN Audit Retention'), 'Table must display saved English remark');

    // Switch UI to Japanese and verify saved Japanese remark renders in table
    await act(async () => {
      await i18n.changeLanguage('ja');
    });
    assert.ok(c.textContent.includes('AI トレース・監査ログ保持整理（毎日 03:30）'), 'Table must display Japanese remark in ja locale');
  } finally {
    apiClient.get = origGet;
    apiClient.patch = origPatch;
    await act(async () => {
      r.unmount();
    });
    document.body.removeChild(c);
    await i18n.changeLanguage(prevLang || 'zh');
  }
  console.log('✓ Multi-language Remark Editing tests passed');
}

console.log('=== [SYSTEM-TOOLS UNIT SUITE] ALL TESTS PASSED! 100% GREEN ===');
