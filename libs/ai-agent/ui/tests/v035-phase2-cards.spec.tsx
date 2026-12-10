import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { AiReasoningCard } from '../src/cards/AiReasoningCard';
import { ApprovalActionCard } from '../src/cards/ApprovalActionCard';
import { DynamicSchemaCard } from '../src/cards/DynamicSchemaCard';
import { McpElicitationCard } from '../src/cards/McpElicitationCard';

describe('v0.35 Phase 2: Interactive Cards Coverage', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  /* ------------------------------------------------------------------ */
  /* 1. AiReasoningCard                                                 */
  /* ------------------------------------------------------------------ */
  describe('AiReasoningCard', () => {
    it('returns null when reasoning is empty', () => {
      const { container } = render(<AiReasoningCard reasoning="" />);
      expect(container.firstChild).toBeNull();
    });

    it('handles streaming active reasoning, interval timer, and auto collapse on finish', () => {
      vi.useFakeTimers();
      const { rerender, getByTestId, queryByTestId } = render(
        <AiReasoningCard
          reasoning="Step 1: Analyzing user query..."
          isStreaming={true}
          hasFinalContent={false}
          locale="en-US"
        />,
      );

      expect(getByTestId('reasoning-content')).toBeDefined();

      act(() => {
        vi.advanceTimersByTime(350);
      });

      rerender(
        <AiReasoningCard
          reasoning="Step 1: Analyzing user query..."
          isStreaming={false}
          hasFinalContent={true}
          locale="en-US"
        />,
      );

      expect(queryByTestId('reasoning-content')).toBeNull();
      vi.useRealTimers();
    });

    it('supports manual toggle and copy to clipboard', async () => {
      const writeTextMock = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: writeTextMock },
        writable: true,
        configurable: true,
      });

      render(
        <AiReasoningCard
          reasoning="Thinking through options A and B..."
          defaultExpanded={true}
          durationSeconds={2.5}
        />,
      );

      expect(screen.getByText(/用时 2.5 秒/i)).toBeDefined();

      const copyBtn = screen.getByTestId('reasoning-copy-btn');
      fireEvent.click(copyBtn);
      expect(writeTextMock).toHaveBeenCalledWith('Thinking through options A and B...');

      const toggleBtn = screen.getByTestId('reasoning-toggle');
      fireEvent.click(toggleBtn);
      expect(screen.queryByTestId('reasoning-content')).toBeNull();

      fireEvent.click(toggleBtn);
      expect(screen.getByTestId('reasoning-content')).toBeDefined();
    });

    it('covers transition from inactive to active reasoning (startTime initialization)', () => {
      const { rerender } = render(
        <AiReasoningCard
          reasoning="Initial thought"
          isStreaming={false}
          hasFinalContent={false}
        />,
      );

      rerender(
        <AiReasoningCard
          reasoning="Initial thought with streaming now active"
          isStreaming={true}
          hasFinalContent={false}
        />,
      );
      expect(screen.getByTestId('reasoning-content')).toBeDefined();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 2. ApprovalActionCard                                              */
  /* ------------------------------------------------------------------ */
  describe('ApprovalActionCard', () => {
    it('handles todo_filter variant with apply_filter action', async () => {
      const onAction = vi.fn().mockResolvedValue({ applied: true });
      render(
        <ApprovalActionCard
          payload={{
            cardId: 'card-filter-1',
            entityId: 'REQ-101',
            variant: 'todo_filter',
            title: '代办筛选建议',
            summary: '根据您最近的待办，建议筛选优先级为高且待办状态的任务。',
            filterParams: { priority: 'high', status: 'pending' },
          }}
          onAction={onAction}
        />,
      );

      const applyBtn = screen.getByTestId('apply-filter-btn');
      fireEvent.click(applyBtn);
      await waitFor(() => {
        expect(onAction).toHaveBeenCalledWith(
          expect.objectContaining({
            cardId: 'card-filter-1',
            action: 'apply_filter',
          }),
        );
      });
    });

    it('handles risk_warning variant with adopt suggestion', async () => {
      const onAction = vi.fn().mockResolvedValue({ applied: true });
      render(
        <ApprovalActionCard
          payload={{
            cardId: 'card-risk-1',
            entityId: 'REQ-202',
            variant: 'risk_warning',
            title: '风险合规预警',
            summary: '检测到发票抬头与合同签约方不一致。',
            suggestedComment: '发票主体与合同签约方不符，请核实后重提。',
            riskItems: ['签约主体与报销单位不同', '金额超预算阈值'],
          }}
          onAction={onAction}
        />,
      );

      const adoptBtn = screen.getByTestId('adopt-suggestion-btn');
      fireEvent.click(adoptBtn);
      await waitFor(() => {
        expect(onAction).toHaveBeenCalledWith(
          expect.objectContaining({
            cardId: 'card-risk-1',
            action: 'adopt_comment',
            comment: '发票主体与合同签约方不符，请核实后重提。',
          }),
        );
      });
    });

    it('handles standard approval with comment reset and reject action', async () => {
      const onAction = vi.fn().mockResolvedValue({ applied: true });
      render(
        <ApprovalActionCard
          payload={{
            cardId: 'card-std-1',
            entityId: 'REQ-303',
            title: '常规业务审批',
            summary: '请审批办公用品采购申请。',
            suggestedComment: '同意采购，注意控制预算。',
          }}
          onAction={onAction}
        />,
      );

      const commentInput = screen.getByRole('textbox');
      fireEvent.change(commentInput, { target: { value: '手动输入批注' } });

      const resetBtn = screen.getByText('恢复建议');
      fireEvent.click(resetBtn);
      expect((commentInput as HTMLTextAreaElement).value).toBe('同意采购，注意控制预算。');

      const rejectBtn = screen.getByTestId('reject-action-btn');
      fireEvent.click(rejectBtn);
      await waitFor(() => {
        expect(onAction).toHaveBeenCalledWith(
          expect.objectContaining({
            cardId: 'card-std-1',
            action: 'reject',
            comment: '同意采购，注意控制预算。',
          }),
        );
      });
    });
  });

  /* ------------------------------------------------------------------ */
  /* 3. DynamicSchemaCard                                               */
  /* ------------------------------------------------------------------ */
  describe('DynamicSchemaCard', () => {
    it('renders fields, handles cancellation, and submits validated values', async () => {
      const onSubmit = vi.fn().mockResolvedValue(undefined);
      const onCancel = vi.fn();

      render(
        <DynamicSchemaCard
          payload={{
            cardId: 'dyn-1',
            title: '出差申请表单',
            description: '请填写出差相关明细',
            submitLabel: '提交申请',
            cancelLabel: '放弃申请',
            fields: [
              {
                name: 'destination',
                label: '目的地',
                type: 'text',
                required: true,
                helperText: '请精确到城市',
              },
              {
                name: 'days',
                label: '出差天数',
                type: 'number',
                required: true,
                min: 1,
              },
              {
                name: 'isInternational',
                label: '是否跨国',
                type: 'checkbox',
              },
            ],
          }}
          onSubmit={onSubmit}
          onCancel={onCancel}
        />,
      );

      expect(screen.getByText('请精确到城市')).toBeDefined();

      const cancelBtn = screen.getByText('放弃申请');
      fireEvent.click(cancelBtn);
      expect(onCancel).toHaveBeenCalledWith('dyn-1');

      const submitBtn = screen.getByTestId('dynamic-schema-submit-dyn-1');
      fireEvent.click(submitBtn);

      await waitFor(() => {
        expect(screen.getByText(/请填写「目的地」/i)).toBeDefined();
      });

      fireEvent.change(screen.getByLabelText(/目的地/i), { target: { value: '上海' } });
      fireEvent.change(screen.getByLabelText(/出差天数/i), { target: { value: '3' } });
      fireEvent.click(screen.getByLabelText(/是否跨国/i));

      fireEvent.click(submitBtn);
      await waitFor(() => {
        expect(onSubmit).toHaveBeenCalledWith(
          expect.objectContaining({
            cardId: 'dyn-1',
            values: expect.objectContaining({
              destination: '上海',
              days: 3,
              isInternational: true,
            }),
          }),
        );
      });
    });

    it('renders in English locale during submission', async () => {
      const onSubmit = vi.fn(() => new Promise(() => {}));
      render(
        <DynamicSchemaCard
          payload={{
            cardId: 'dyn-en',
            title: 'Expense Claim',
            fields: [{ name: 'amount', label: 'Amount', type: 'number', required: true }],
          }}
          locale="en-US"
          onSubmit={onSubmit}
        />,
      );

      fireEvent.change(screen.getByLabelText(/Amount/i), { target: { value: '50' } });
      fireEvent.click(screen.getByTestId('dynamic-schema-submit-dyn-en'));

      await waitFor(() => {
        expect(screen.getByText('Submitting...')).toBeDefined();
      });
    });

    it('covers DynamicSchemaCard validations: min/max, minLength/maxLength, regex, required checkbox, and textarea', async () => {
      const onSubmit = vi.fn().mockResolvedValue(undefined);
      render(
        <DynamicSchemaCard
          payload={{
            cardId: 'dyn-val-1',
            title: '详细表单校验',
            fields: [
              { name: 'agree', label: '同意条款', type: 'checkbox', required: true },
              { name: 'age', label: '年龄', type: 'number', min: 18, max: 60, required: true },
              { name: 'notes', label: '备注', type: 'textarea', minLength: 5, maxLength: 50, pattern: '^[A-Z]', patternMessage: '必须大写开头' },
              { name: 'code', label: '编码', type: 'text', pattern: '[a-' },
            ],
          }}
          locale="zh-CN"
          onSubmit={onSubmit}
        />,
      );

      const submitBtn = screen.getByTestId('dynamic-schema-submit-dyn-val-1');

      // 1. Submit empty -> checkbox required error
      fireEvent.click(submitBtn);
      await waitFor(() => {
        expect(screen.getByText(/请勾选「同意条款」/i)).toBeDefined();
      });

      // 2. Check agree, input invalid age (< 18)
      fireEvent.click(screen.getByLabelText(/同意条款/i));
      fireEvent.change(screen.getByLabelText(/年龄/i), { target: { value: '10' } });
      fireEvent.click(submitBtn);
      await waitFor(() => {
        expect(screen.getByText(/「年龄」不能小于 18/i)).toBeDefined();
      });

      // 3. Age > 60
      fireEvent.change(screen.getByLabelText(/年龄/i), { target: { value: '70' } });
      fireEvent.click(submitBtn);
      await waitFor(() => {
        expect(screen.getByText(/「年龄」不能大于 60/i)).toBeDefined();
      });

      // 4. Age valid, notes minLength error
      fireEvent.change(screen.getByLabelText(/年龄/i), { target: { value: '25' } });
      const textarea = document.getElementById('a2ui-dyn-val-1-notes') as HTMLTextAreaElement;
      fireEvent.change(textarea, { target: { value: 'abc' } });
      fireEvent.click(submitBtn);
      await waitFor(() => {
        expect(screen.getByText(/「备注」长度不能少于 5 个字符/i)).toBeDefined();
      });

      // 5. Notes pattern error
      fireEvent.change(textarea, { target: { value: 'abcdef' } });
      fireEvent.click(submitBtn);
      await waitFor(() => {
        expect(screen.getByText(/必须大写开头/i)).toBeDefined();
      });

      // 6. Notes valid
      fireEvent.change(textarea, { target: { value: 'Abcdef' } });
      fireEvent.click(submitBtn);
      await waitFor(() => {
        expect(onSubmit).toHaveBeenCalledWith(
          expect.objectContaining({
            cardId: 'dyn-val-1',
            values: expect.objectContaining({
              agree: true,
              age: 25,
              notes: 'Abcdef',
            }),
          }),
        );
      });
    });
  });

  /* ------------------------------------------------------------------ */
  /* 4. McpElicitationCard                                              */
  /* ------------------------------------------------------------------ */
  describe('McpElicitationCard', () => {
    it('renders inputs, validates required fields, and submits', async () => {
      const onSubmitElicitation = vi.fn().mockResolvedValue(undefined);

      render(
        <McpElicitationCard
          request={{
            elicitationId: 'el-1',
            serverKey: 'database_mcp',
            toolName: 'execute_query',
            title: '数据库写操作安全确认',
            message: '该操作涉及对生产库写入，请确认安全选项与影响行数。',
            schema: {
              type: 'object',
              required: ['environment', 'confirmDangerous'],
              properties: {
                environment: {
                  type: 'string',
                  title: '目标环境',
                  enum: ['dev', 'staging', 'production'],
                },
                maxRows: {
                  type: 'number',
                  title: '最大行数限制',
                },
                confirmDangerous: {
                  type: 'boolean',
                  title: '我已知晓并承担该高危写入后果',
                },
              },
            },
          }}
          onSubmitElicitation={onSubmitElicitation}
        />,
      );

      expect(screen.getByText('database_mcp / execute_query')).toBeDefined();

      // Submit without required fields -> error alert
      const submitBtn = screen.getByTestId('mcp-elicitation-submit-btn');
      fireEvent.click(submitBtn);

      await waitFor(() => {
        expect(screen.getByTestId('mcp-card-error-alert')).toBeDefined();
      });

      // Fill in inputs
      fireEvent.change(screen.getByRole('combobox'), { target: { value: 'staging' } });
      fireEvent.change(screen.getByLabelText(/最大行数限制/i), { target: { value: '50' } });
      fireEvent.click(screen.getByLabelText(/我已知晓并承担该高危写入后果/i));

      fireEvent.click(submitBtn);
      await waitFor(() => {
        expect(onSubmitElicitation).toHaveBeenCalledWith(
          'el-1',
          expect.objectContaining({
            action: 'accept',
            content: expect.objectContaining({
              environment: 'staging',
              confirmDangerous: true,
            }),
          }),
        );
      });

      // After submit resolve, accepted badge is shown
      expect(screen.getByTestId('mcp-elicitation-accepted-badge')).toBeDefined();
    });

    it('handles decline elicitation callback', async () => {
      const onSubmitElicitation = vi.fn().mockResolvedValue(undefined);

      render(
        <McpElicitationCard
          request={{
            elicitationId: 'el-2',
            serverKey: 'git_mcp',
            toolName: 'force_push',
            title: '强制推送确认',
            message: '是否确认向主干强制推送？',
            schema: { type: 'object', properties: {} },
          }}
          onSubmitElicitation={onSubmitElicitation}
        />,
      );

      const cancelBtn = screen.getByTestId('mcp-elicitation-decline-btn');
      fireEvent.click(cancelBtn);

      await waitFor(() => {
        expect(onSubmitElicitation).toHaveBeenCalledWith('el-2', { action: 'decline' });
      });

      expect(screen.getByTestId('mcp-elicitation-declined-badge')).toBeDefined();
    });

    it('handles OAuth re-authorization flow', async () => {
      const onRefreshOAuth = vi.fn().mockResolvedValue(undefined);

      render(
        <McpElicitationCard
          oauthRequired={{
            serverKey: 'github_mcp',
            displayName: 'GitHub MCP 连接器',
            reason: 'Token 已失效或未授予 issue 写入权限',
            authUrl: 'https://github.com/login/oauth/authorize',
            pendingRequestId: 'req-999',
          }}
          onRefreshOAuth={onRefreshOAuth}
        />,
      );

      expect(screen.getByText('GitHub MCP 连接器')).toBeDefined();

      const input = screen.getByTestId('mcp-oauth-token-input');
      fireEvent.change(input, { target: { value: 'ghp_newtoken1234' } });

      const retryBtn = screen.getByTestId('mcp-oauth-retry-btn');
      fireEvent.click(retryBtn);

      await waitFor(() => {
        expect(onRefreshOAuth).toHaveBeenCalledWith(
          'github_mcp',
          'ghp_newtoken1234',
          'req-999',
        );
      });

      expect(screen.getByTestId('mcp-oauth-reauthorized-badge')).toBeDefined();
    });

    it('covers English locale and error fallbacks across ApprovalActionCard, DynamicSchemaCard, and McpElicitationCard', async () => {
      // 1. ApprovalActionCard void action & English concurrency alert
      const onActionVoid = vi.fn().mockResolvedValue(undefined);
      const { rerender } = render(
        <ApprovalActionCard
          payload={{
            cardId: 'card-void',
            entityId: 'REQ-VOID',
            variant: 'todo_filter',
            title: 'Filter',
            summary: 'Summary',
          }}
          onAction={onActionVoid}
        />,
      );
      const filterBtn = screen.getByTestId('apply-filter-btn');
      fireEvent.click(filterBtn);
      await waitFor(() => {
        expect(onActionVoid).toHaveBeenCalled();
      });

      // Concurrency conflict in en-US
      const onActionConflict = vi.fn().mockResolvedValue({
        conflict: true,
        conflicts: [{ field: 'amount', incomingValue: 100, currentRemoteValue: 200 }],
      });
      rerender(
        <ApprovalActionCard
          key="card-conflict-en"
          payload={{
            cardId: 'card-conflict-en',
            entityId: 'REQ-EN',
            variant: 'approval_decision',
            title: 'Conflict Decision',
            summary: 'Summary',
          }}
          onAction={onActionConflict}
          locale="en-US"
        />,
      );
      const approveBtn = screen.getByTestId('approve-action-btn');
      fireEvent.click(approveBtn);
      await waitFor(() => {
        expect(screen.getByText(/Concurrency Conflict: Document modified elsewhere/i)).toBeDefined();
      });

      // 2. DynamicSchemaCard defaultValue, en-US validation error, submit error, and ignored count
      const onSubmitFail = vi.fn().mockRejectedValue({});
      render(
        <DynamicSchemaCard
          payload={{
            cardId: 'dyn-en',
            title: 'English Form',
            fields: [
              { name: 'code', label: 'Code', type: 'text', defaultValue: 'PRESET-01', required: true },
              { name: 'unsupportedField', label: 'Custom', type: 'unknown_type' as any },
            ],
          }}
          locale="en-US"
          onSubmit={onSubmitFail}
        />,
      );
      expect(screen.getByText(/Safely ignored 1 unsupported field type\(s\)/i)).toBeDefined();

      const enSubmitBtn = screen.getByTestId('dynamic-schema-submit-dyn-en');
      // Clear preset value to trigger en-US validation error
      fireEvent.change(screen.getByLabelText(/Code/i), { target: { value: '' } });
      fireEvent.click(enSubmitBtn);
      await waitFor(() => {
        expect(screen.getByText(/Please fix 1 validation error\(s\)/i)).toBeDefined();
      });

      // Put value back and trigger submission failure fallback
      fireEvent.change(screen.getByLabelText(/Code/i), { target: { value: 'OK' } });
      fireEvent.click(enSubmitBtn);
      await waitFor(() => {
        expect(screen.getByText('Submission failed')).toBeDefined();
      });

      // 3. McpElicitationCard OAuth error & elicitation error in en-US
      const onRefreshOAuthFail = vi.fn().mockRejectedValue({});
      render(
        <McpElicitationCard
          oauthRequired={{
            serverKey: 'err_mcp',
            reason: 'Token expired',
            authUrl: 'https://example.com/oauth',
          }}
          locale="en-US"
          onRefreshOAuth={onRefreshOAuthFail}
        />,
      );
      fireEvent.change(screen.getByTestId('mcp-oauth-token-input'), { target: { value: 'bad_token' } });
      fireEvent.click(screen.getByTestId('mcp-oauth-retry-btn'));
      await waitFor(() => {
        expect(screen.getByText('Re-authorization failed')).toBeDefined();
      });

      // Elicitation failure in en-US
      const onSubmitElicitationFail = vi.fn().mockRejectedValue({});
      render(
        <McpElicitationCard
          request={{
            elicitationId: 'el-err',
            serverKey: 'test_mcp',
            toolName: 'exec',
            title: 'Exec',
            message: 'Confirm',
            schema: { type: 'object', properties: {} },
          }}
          locale="en-US"
          onSubmitElicitation={onSubmitElicitationFail}
        />,
      );
      fireEvent.click(screen.getByTestId('mcp-elicitation-submit-btn'));
      await waitFor(() => {
        expect(screen.getByText('Submission failed')).toBeDefined();
      });
    });
  });
});
