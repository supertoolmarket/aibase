import { describe, it, expect } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import React from 'react';
import { AgentContextProvider, useAgentContext } from '../../src/hooks/use-agent-context';

describe('useAgentContext Hook (TC-REACT-CTX-01)', () => {
  it('默认无 Provider 状态下返回基础兜底数据，调用默认 updateContext 不报错', () => {
    const { result } = renderHook(() => useAgentContext());
    expect(result.current.currentRoute).toBe('/');
    expect(result.current.viewport).toEqual({ width: 1920, height: 1080 });
    expect(result.current.metadata).toEqual({});

    act(() => {
      result.current.updateContext({ activeTaskId: 'fallback' });
    });
  });

  it('Provider 未传 initialValue 时正常回退默认值', () => {
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <AgentContextProvider>{children}</AgentContextProvider>
    );
    const { result } = renderHook(() => useAgentContext(), { wrapper });
    expect(result.current.currentRoute).toBe('/');
    expect(result.current.viewport).toEqual({ width: 1920, height: 1080 });

    // 更新不含 metadata 的补丁
    act(() => {
      result.current.updateContext({ selectedElementId: 'elem-1' });
    });
    expect(result.current.selectedElementId).toBe('elem-1');
  });

  it('在 AgentContextProvider 包裹下提供初始值并支持 updateContext 动态更新', () => {
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <AgentContextProvider
        initialValue={{
          currentRoute: '/bpm/process-design',
          viewport: { width: 1920, height: 1080 },
          activeTaskId: 'task-001',
          metadata: { pageTitle: '流程设计' },
        }}
      >
        {children}
      </AgentContextProvider>
    );

    const { result } = renderHook(() => useAgentContext(), { wrapper });

    expect(result.current.currentRoute).toBe('/bpm/process-design');
    expect(result.current.viewport).toEqual({ width: 1920, height: 1080 });
    expect(result.current.activeTaskId).toBe('task-001');
    expect(result.current.metadata).toEqual({ pageTitle: '流程设计' });

    // 动态更新上下文
    act(() => {
      result.current.updateContext({
        activeTaskId: 'task-002',
        selectedElementId: 'node-approve-1',
        metadata: { currentStep: '财务初审' },
      });
    });

    expect(result.current.activeTaskId).toBe('task-002');
    expect(result.current.selectedElementId).toBe('node-approve-1');
    expect(result.current.metadata).toEqual({
      pageTitle: '流程设计',
      currentStep: '财务初审',
    });
  });
});
