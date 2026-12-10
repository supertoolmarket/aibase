import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { TaskStatusAlert } from '../../src/components/TaskStatusAlert';

describe('TC-M12-UI-001 TaskStatusAlert 两态取消与在途对账提示组件测试', () => {
  it('未传入 cancelStage 且 reconcileRequired 为 false 时不渲染任何内容', () => {
    const { container } = render(<TaskStatusAlert />);
    expect(container.firstChild).toBeNull();
  });

  it('pre_execution 态渲染 Info/Muted 安全中止提示（无副作用）', () => {
    render(<TaskStatusAlert cancelStage="pre_execution" confirmedOperations={[]} reconcileRequired={false} />);
    const alert = screen.getByTestId('task-status-alert');
    expect(alert.getAttribute('data-severity')).toBe('info');
    expect(alert.getAttribute('role')).toBe('status');
    expect(alert.textContent).toContain('未产生任何系统副作用');
  });

  it('in_execution 态渲染 Warning 警告，展示并支持折叠/展开已确认生效的操作清单', () => {
    render(
      <TaskStatusAlert
        cancelStage="in_execution"
        reconcileRequired={false}
        confirmedOperations={[
          {
            toolName: 'approve_leave',
            stepIndex: 0,
            result: { approved: true, ticketId: 'LV-2026-01' },
          },
          {
            toolName: 'notify_applicant',
            stepIndex: 1,
            result: 'sent',
          },
        ]}
      />,
    );

    const alert = screen.getByTestId('task-status-alert');
    expect(alert.getAttribute('data-severity')).toBe('warning');
    expect(alert.getAttribute('role')).toBe('alert');
    expect(alert.textContent).toContain('保持生效');

    const list = screen.getByTestId('confirmed-operations-list');
    expect(list.textContent).toContain('approve_leave');
    expect(list.textContent).toContain('LV-2026-01');
    expect(list.textContent).toContain('notify_applicant');

    // 点击折叠清单，再点击展开
    const toggleBtn = screen.getByRole('button', { name: /查看已生效操作清单 \(2\)/ });
    fireEvent.click(toggleBtn);
    expect(screen.queryByTestId('confirmed-operations-list')).toBeNull();
    fireEvent.click(toggleBtn);
    expect(screen.getByTestId('confirmed-operations-list')).not.toBeNull();
  });

  it('reconcileRequired=true 时渲染 Destructive 阻断告警并指引人工对账', () => {
    render(
      <TaskStatusAlert
        cancelStage="in_execution"
        reconcileRequired={true}
        confirmedOperations={[{ toolName: 'create_po', stepIndex: 0, result: { poNo: 'PO-99' } }]}
      />,
    );

    const alert = screen.getByTestId('task-status-alert');
    expect(alert.getAttribute('data-severity')).toBe('destructive');
    expect(alert.getAttribute('role')).toBe('alert');
    expect(alert.textContent).toContain('人工对账');
    expect(screen.getByTestId('confirmed-operations-list').textContent).toContain('create_po');
  });
});
