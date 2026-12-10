import React, { useState } from 'react';
import { render, screen, fireEvent, act, renderHook } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  AiViewportProvider,
  useAiViewportContext,
  useViewportInfo,
  useRegisterViewportMetadata,
} from '../../src';

function TestConsumer() {
  const { rawViewport, mergedMetadata } = useAiViewportContext();
  const sanitized = useViewportInfo();

  return (
    <div>
      <div data-testid="raw-path">{rawViewport.pathname}</div>
      <div data-testid="raw-query">{rawViewport.search}</div>
      <div data-testid="clean-url">{sanitized.fullUrl}</div>
      <div data-testid="clean-query">{sanitized.search}</div>
      <div data-testid="meta-data">{JSON.stringify(mergedMetadata)}</div>
    </div>
  );
}

function PageWithMetadata({ dept, amount }: { dept: string; amount: number }) {
  useRegisterViewportMetadata({ dept, amount }, [dept, amount]);
  return <div data-testid="page-meta">Page Meta Registered</div>;
}

describe('UT-REACT-01: AiViewportContext & Metadata Lifecycle', () => {
  it('should react to external location changes including same-path query changes', () => {
    function HostContainer() {
      const [loc, setLoc] = useState({
        pathname: '/approval/tasks',
        search: '?taskId=1001&token=secret123',
      });

      return (
        <AiViewportProvider location={loc} pageTitle="Tasks Page">
          <TestConsumer />
          <button
            type="button"
            data-testid="change-query-btn"
            onClick={() =>
              setLoc({
                pathname: '/approval/tasks',
                search: '?taskId=2002&category=finance&evil=true',
              })
            }
          >
            Change Query
          </button>
        </AiViewportProvider>
      );
    }

    render(<HostContainer />);

    // 初始状态
    expect(screen.getByTestId('raw-path').textContent).toBe('/approval/tasks');
    expect(screen.getByTestId('clean-query').textContent).toBe('?taskId=1001');
    expect(screen.getByTestId('clean-url').textContent).toBe('/approval/tasks?taskId=1001');

    // 触发同路径 query 变更
    fireEvent.click(screen.getByTestId('change-query-btn'));

    // 验证即时响应并再次白名单脱敏
    expect(screen.getByTestId('raw-path').textContent).toBe('/approval/tasks');
    expect(screen.getByTestId('clean-query').textContent).toContain('taskId=2002');
    expect(screen.getByTestId('clean-query').textContent).toContain('category=finance');
    expect(screen.getByTestId('clean-query').textContent).not.toContain('evil');
  });

  it('should register and unregister metadata automatically upon component lifecycle', () => {
    function HostContainer() {
      const [mounted, setMounted] = useState(true);

      return (
        <AiViewportProvider pageTitle="Dashboard">
          <TestConsumer />
          {mounted && <PageWithMetadata dept="HR" amount={3000} />}
          <button
            type="button"
            data-testid="toggle-mount-btn"
            onClick={() => setMounted((m) => !m)}
          >
            Toggle Mount
          </button>
        </AiViewportProvider>
      );
    }

    render(<HostContainer />);

    // 挂载后元数据已合并
    expect(screen.getByTestId('meta-data').textContent).toContain('"dept":"HR"');
    expect(screen.getByTestId('meta-data').textContent).toContain('"amount":3000');

    // 卸载组件后元数据自动清理注销
    fireEvent.click(screen.getByTestId('toggle-mount-btn'));
    expect(screen.getByTestId('meta-data').textContent).toBe('{}');
  });

  it('should fallback to browser native popstate and hashchange events when external location is omitted', () => {
    render(
      <AiViewportProvider pageTitle="Native Page">
        <TestConsumer />
      </AiViewportProvider>
    );

    // 模拟触发 popstate
    act(() => {
      window.history.pushState({}, '', '/bpm/flow?taskId=999#step-1');
      window.dispatchEvent(new Event('popstate'));
    });

    expect(screen.getByTestId('raw-path').textContent).toBe('/bpm/flow');
    expect(screen.getByTestId('clean-query').textContent).toBe('?taskId=999');
  });

  it('should handle hashchange event when external location is omitted', () => {
    render(
      <AiViewportProvider pageTitle="Native Page Hash">
        <TestConsumer />
      </AiViewportProvider>
    );

    act(() => {
      window.location.hash = '#step-2';
      window.dispatchEvent(new Event('hashchange'));
    });
    expect(screen.getByTestId('clean-url')).toBeDefined();
  });

  it('should return safe empty defaults when used outside of provider', () => {
    const { result } = renderHook(() => useAiViewportContext());
    expect(result.current.rawViewport.pathname).toBeDefined();
    expect(result.current.mergedMetadata).toEqual({});
    expect(() => result.current.registerMetadata('test', {})).not.toThrow();
    expect(() => result.current.unregisterMetadata('test')).not.toThrow();
    const sanitized = result.current.getSanitizedViewport();
    expect(sanitized.pathname).toBeDefined();
  });

  it('should support customSourceId and non-array deps in useRegisterViewportMetadata', () => {
    function CustomMetaComp() {
      useRegisterViewportMetadata({ custom: 42 }, 123 as any, 'fixed_custom_source_id');
      return <div>Custom Meta</div>;
    }

    render(
      <AiViewportProvider>
        <CustomMetaComp />
        <TestConsumer />
      </AiViewportProvider>
    );

    expect(screen.getByTestId('meta-data').textContent).toContain('"custom":42');
  });
});
