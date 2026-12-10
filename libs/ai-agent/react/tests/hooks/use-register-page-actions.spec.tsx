import React, { useState } from 'react';
import { render, screen, fireEvent, renderHook, act } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { z } from 'zod';
import { definePageAction } from '@supertoolmarket/ai-agent-core';
import {
  AiViewportProvider,
  useAiViewportContext,
  useRegisterPageActions,
} from '../../src';

function TestActionComponent({
  category,
  onActionCalled,
}: {
  category: string;
  onActionCalled?: (arg: string) => void;
}) {
  useRegisterPageActions([
    definePageAction({
      name: 'ui_filter_todo',
      label: '筛选待办',
      description: '筛选待办列表',
      parameters: z.object({ keyword: z.string().optional() }),
      execute: async ({ keyword }) => {
        onActionCalled?.(category);
        return {
          success: true,
          message: `分类: ${category}, 关键词: ${keyword || ''}`,
          viewportDataSummary: { category, keyword },
        };
      },
    }),
  ]);

  return <div data-testid="action-comp">Action Component Rendered</div>;
}

function ViewportStatusViewer() {
  const { epochId, activePageActions, bumpEpoch } = useAiViewportContext();
  return (
    <div>
      <div data-testid="epoch-id">{epochId}</div>
      <div data-testid="action-names">
        {activePageActions.map((a) => a.name).join(',')}
      </div>
      <button type="button" data-testid="bump-btn" onClick={bumpEpoch}>
        Bump Epoch
      </button>
    </div>
  );
}

describe('useRegisterPageActions & Viewport Epoch', () => {
  it('正确注册并在卸载时自动注销 Page Actions', () => {
    function Host() {
      const [mounted, setMounted] = useState(true);
      return (
        <AiViewportProvider pageTitle="Todo Page">
          <ViewportStatusViewer />
          {mounted && <TestActionComponent category="purchase" />}
          <button
            type="button"
            data-testid="toggle-btn"
            onClick={() => setMounted((m) => !m)}
          >
            Toggle Mount
          </button>
        </AiViewportProvider>
      );
    }

    render(<Host />);

    // 挂载时已成功注册
    expect(screen.getByTestId('action-names').textContent).toBe('ui_filter_todo');

    // 卸载组件后自动清理注销
    fireEvent.click(screen.getByTestId('toggle-btn'));
    expect(screen.getByTestId('action-names').textContent).toBe('');
  });

  it('execute 代理始终绑定最新闭包状态，无需反复注销注册', async () => {
    let latestReportedCategory = '';
    let currentExecute: any;

    function ActionTester() {
      const { activePageActions } = useAiViewportContext();
      currentExecute = activePageActions[0]?.execute;
      return null;
    }

    function Host() {
      const [category, setCategory] = useState('finance');
      return (
        <AiViewportProvider>
          <TestActionComponent
            category={category}
            onActionCalled={(cat) => {
              latestReportedCategory = cat;
            }}
          />
          <ActionTester />
          <button
            type="button"
            data-testid="update-cat-btn"
            onClick={() => setCategory('purchase')}
          >
            Update Category
          </button>
        </AiViewportProvider>
      );
    }

    render(<Host />);

    expect(currentExecute).toBeDefined();
    // 首次调用
    const res1 = await currentExecute({ keyword: 'test1' });
    expect(res1.success).toBe(true);
    expect(latestReportedCategory).toBe('finance');

    // 更新父组件状态触发重渲染
    fireEvent.click(screen.getByTestId('update-cat-btn'));

    // 再次调用，自动捕获最新闭包状态 'purchase'
    const res2 = await currentExecute({ keyword: 'test2' });
    expect(res2.success).toBe(true);
    expect(latestReportedCategory).toBe('purchase');
  });

  it('路由或路径变更时自动自增 epochId', () => {
    function Host() {
      const [loc, setLoc] = useState({ pathname: '/approval/todo', search: '' });
      return (
        <AiViewportProvider location={loc}>
          <ViewportStatusViewer />
          <button
            type="button"
            data-testid="navigate-btn"
            onClick={() => setLoc({ pathname: '/approval/history', search: '?tab=done' })}
          >
            Navigate
          </button>
        </AiViewportProvider>
      );
    }

    render(<Host />);
    expect(screen.getByTestId('epoch-id').textContent).toBe('1');

    fireEvent.click(screen.getByTestId('navigate-btn'));
    expect(screen.getByTestId('epoch-id').textContent).toBe('2');
  });

  it('bumpEpoch 手动自增并安全兜底', () => {
    render(
      <AiViewportProvider>
        <ViewportStatusViewer />
      </AiViewportProvider>
    );

    expect(screen.getByTestId('epoch-id').textContent).toBe('1');
    fireEvent.click(screen.getByTestId('bump-btn'));
    expect(screen.getByTestId('epoch-id').textContent).toBe('2');
  });

  it('在 Provider 外部使用时的优雅兜底', () => {
    const { result } = renderHook(() => useAiViewportContext());
    expect(result.current.epochId).toBe(1);
    expect(result.current.activePageActions).toEqual([]);
    expect(result.current.bumpEpoch()).toBe(1);
    expect(() => result.current.registerPageActions([])).not.toThrow();
    expect(() => result.current.unregisterPageActions(['ui_test'])).not.toThrow();
  });

  it('AiViewportContext registerPageActions 与 unregisterPageActions 边缘分支覆盖', () => {
    let unregisterFn: any;
    let registerFn: any;
    let getSanitized: any;

    function ActionAdmin() {
      const ctx = useAiViewportContext();
      unregisterFn = ctx.unregisterPageActions;
      registerFn = ctx.registerPageActions;
      getSanitized = ctx.getSanitizedViewport;
      return null;
    }

    const { rerender } = render(
      <AiViewportProvider>
        <ActionAdmin />
      </AiViewportProvider>
    );

    // 1. 空参数或非数组注册
    act(() => {
      const clean1 = registerFn([]);
      clean1();
      const clean2 = registerFn(null as any);
      clean2();
    });

    // 2. 空参数或不存在的名称注销
    act(() => {
      unregisterFn([]);
      unregisterFn(null as any);
      unregisterFn(['non_existent_action']);
    });

    // 3. 正常注册后手动注销
    const testAction = definePageAction({
      name: 'ui_manual',
      label: '手动动作',
      description: '手动动作描述',
      parameters: z.object({}),
      execute: async () => ({ success: true }),
    });

    act(() => {
      registerFn([testAction]);
    });

    // 此时 getSanitized 应该包含 pageActions
    const payload = getSanitized();
    expect(payload.pageActions).toHaveLength(1);
    expect(payload.pageActions[0].name).toBe('ui_manual');

    // 手动调用 unregisterPageActions
    act(() => {
      unregisterFn(['ui_manual']);
    });
    expect(getSanitized().pageActions).toBeUndefined();
  });

  it('useRegisterPageActions 在 actionsRef 中找不到匹配动作时回退至原始 action.execute', async () => {
    let savedExecute: any;

    function DynamicActionComp({ actions }: { actions: any[] }) {
      useRegisterPageActions(actions, []);
      return null;
    }

    function Reader() {
      const { activePageActions } = useAiViewportContext();
      savedExecute = activePageActions[0]?.execute;
      return null;
    }

    const origAction = definePageAction({
      name: 'ui_fallback',
      label: '回退动作',
      description: '测试回退分支',
      parameters: z.object({}),
      execute: async () => ({ success: true, message: 'fallback_executed' }),
    });

    const { rerender } = render(
      <AiViewportProvider>
        <DynamicActionComp actions={[origAction]} />
        <Reader />
      </AiViewportProvider>
    );

    expect(savedExecute).toBeDefined();

    // 重新渲染，但将 actions 设为空数组（且由于 deps 是 []，proxiedActions 不变，但 actionsRef 更新为 []）
    rerender(
      <AiViewportProvider>
        <DynamicActionComp actions={[]} />
        <Reader />
      </AiViewportProvider>
    );

    // 执行之前保存的代理 execute，此时 actionsRef.current 里没有匹配项，应触发 fallback
    const res = await savedExecute({});
    expect(res.success).toBe(true);
    expect(res.message).toBe('fallback_executed');
  });

  it('代理执行时必须完整透传 PageActionExecutionContext，并在 isStale 时阻断内部状态写入', async () => {
    let capturedCtx: any = null;
    let stateWritten = false;

    function ActionComp() {
      useRegisterPageActions([
        definePageAction({
          name: 'ui_async_action',
          label: '异步动作',
          description: '测试上下文透传',
          parameters: z.object({}),
          execute: async (_args, ctx) => {
            capturedCtx = ctx;
            if (ctx?.isStale()) {
              return { success: false, error: 'STALE' };
            }
            stateWritten = true;
            return { success: true };
          },
        }),
      ]);
      return null;
    }

    let executeFn: any = null;
    function Reader() {
      const { activePageActions } = useAiViewportContext();
      executeFn = activePageActions[0]?.execute;
      return null;
    }

    render(
      <AiViewportProvider>
        <ActionComp />
        <Reader />
      </AiViewportProvider>
    );

    expect(executeFn).toBeDefined();

    // 1. 正常执行并透传上下文
    const mockContext = {
      signal: new AbortController().signal,
      epochId: 1,
      isStale: () => false,
    };
    const res1 = await executeFn({}, mockContext);
    expect(res1.success).toBe(true);
    expect(stateWritten).toBe(true);
    expect(capturedCtx).toBe(mockContext);

    // 2. isStale 为 true 时阻止写入
    stateWritten = false;
    const staleContext = {
      signal: new AbortController().signal,
      epochId: 1,
      isStale: () => true,
    };
    const res2 = await executeFn({}, staleContext);
    expect(res2.success).toBe(false);
    expect(res2.error).toBe('STALE');
    expect(stateWritten).toBe(false);
  });

  it('available 动态计算支持函数、布尔值与异常兜底', () => {
    let fnResult = true;
    let shouldThrow = false;

    function TestAvailableComponent() {
      useRegisterPageActions([
        definePageAction({
          name: 'ui_dynamic_available',
          label: '动态动作',
          description: '动态可用性测试',
          parameters: z.object({}),
          available: () => {
            if (shouldThrow) throw new Error('Boom');
            return fnResult;
          },
          execute: async () => ({ success: true }),
        }),
        definePageAction({
          name: 'ui_bool_available',
          label: '布尔动作',
          description: '布尔可用性测试',
          parameters: z.object({}),
          available: false,
          execute: async () => ({ success: true }),
        }),
        definePageAction({
          name: 'ui_default_available',
          label: '默认动作',
          description: '默认可用性测试',
          parameters: z.object({}),
          execute: async () => ({ success: true }),
        }),
      ]);
      return null;
    }

    let activeActions: any[] = [];
    function Reader() {
      const { activePageActions } = useAiViewportContext();
      activeActions = activePageActions;
      return null;
    }

    const { rerender } = render(
      <AiViewportProvider>
        <TestAvailableComponent />
        <Reader />
      </AiViewportProvider>
    );

    const dynAction = activeActions.find((a) => a.name === 'ui_dynamic_available');
    const boolAction = activeActions.find((a) => a.name === 'ui_bool_available');
    const defAction = activeActions.find((a) => a.name === 'ui_default_available');

    expect(typeof dynAction.available).toBe('function');
    expect(dynAction.available()).toBe(true);

    fnResult = false;
    expect(dynAction.available()).toBe(false);

    shouldThrow = true;
    expect(dynAction.available()).toBe(false);

    expect(boolAction.available()).toBe(false);
    expect(defAction.available()).toBe(true);
  });

  it('支持传入显式 deps 数组精确控制动作刷新', () => {
    let callCount = 0;
    function Comp({ depVal }: { depVal: number }) {
      useRegisterPageActions(
        [
          definePageAction({
            name: 'ui_dep_action',
            label: '依赖动作',
            description: '依赖测试',
            parameters: z.object({}),
            execute: async () => {
              callCount++;
              return { success: true };
            },
          }),
        ],
        [depVal]
      );
      return null;
    }

    const { rerender } = render(
      <AiViewportProvider>
        <Comp depVal={1} />
      </AiViewportProvider>
    );

    rerender(
      <AiViewportProvider>
        <Comp depVal={2} />
      </AiViewportProvider>
    );
    expect(callCount).toBe(0);
  });

  it('同页查询参数变更时自动派发携带最新位置的 page-actions-ready 与 viewport-location-committed', () => {
    const readyEvents: any[] = [];
    const committedEvents: any[] = [];
    const onReady = (e: any) => readyEvents.push(e.detail);
    const onCommitted = (e: any) => committedEvents.push(e.detail);
    window.addEventListener('page-actions-ready', onReady);
    window.addEventListener('viewport-location-committed', onCommitted);

    function ActionComp() {
      useRegisterPageActions([
        definePageAction({
          name: 'ui_query_action',
          label: '查询动作',
          description: '测试查询参数联动',
          parameters: z.object({}),
          execute: async () => ({ success: true }),
        }),
      ]);
      return null;
    }

    const { rerender } = render(
      <AiViewportProvider location={{ pathname: '/approval/todo', search: '?page=1' }}>
        <ActionComp />
      </AiViewportProvider>
    );

    expect(readyEvents.length).toBeGreaterThanOrEqual(1);
    expect(readyEvents[readyEvents.length - 1].search).toBe('?page=1');

    // 变异同页查询参数（例如改变筛选关键字）
    rerender(
      <AiViewportProvider location={{ pathname: '/approval/todo', search: '?category=purchase&keyword=test' }}>
        <ActionComp />
      </AiViewportProvider>
    );

    expect(readyEvents[readyEvents.length - 1].search).toBe('?category=purchase&keyword=test');
    expect(committedEvents[committedEvents.length - 1].search).toBe('?category=purchase&keyword=test');

    window.removeEventListener('page-actions-ready', onReady);
    window.removeEventListener('viewport-location-committed', onCommitted);
  });
});
