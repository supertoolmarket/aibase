import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import type { McpElicitationRequest, McpOAuthRequiredPayload } from '@supertoolmarket/ai-agent-core';
import { McpElicitationCard } from '../src/cards/McpElicitationCard';
import { AiMessageList } from '../src/components/AiMessageList';

afterEach(() => {
  cleanup();
});

describe('M22 McpElicitationCard 与消息流集成', () => {
  const MOCK_ELICITATION: McpElicitationRequest = {
    elicitationId: 'elic-1001',
    serverKey: 'crm',
    toolName: 'create_ticket',
    title: '补充工单紧急程度',
    message: '外部 CRM 系统需要您选择工单优先级并填写说明：',
    schema: {
      type: 'object',
      properties: {
        priority: { type: 'string', title: '优先级', enum: ['P1', 'P2', 'P3'] },
        note: { type: 'string', title: '补充说明' },
      },
      required: ['priority'],
    },
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 600_000).toISOString(),
    status: 'pending',
  };

  it('1. 应动态渲染 Schema 表单、校验必填项并回传用户输入', async () => {
    const onSubmit = vi.fn().mockResolvedValue({ ok: true });
    render(<McpElicitationCard request={MOCK_ELICITATION} onSubmitElicitation={onSubmit} />);

    // 未填必填项直接提交应触发 role="alert" 错误提示
    fireEvent.click(screen.getByTestId('mcp-elicitation-submit-btn'));
    expect(screen.getByTestId('mcp-card-error-alert').getAttribute('role')).toBe('alert');
    expect(onSubmit).not.toHaveBeenCalled();

    // 填写必填项并提交
    fireEvent.change(screen.getByLabelText(/优先级/i), { target: { value: 'P1' } });
    fireEvent.change(screen.getByLabelText(/补充说明/i), { target: { value: '核心客户阻塞' } });
    fireEvent.click(screen.getByTestId('mcp-elicitation-submit-btn'));

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith('elic-1001', {
        action: 'accept',
        content: { priority: 'P1', note: '核心客户阻塞' },
      });
      expect(screen.getByTestId('mcp-elicitation-accepted-badge')).toBeTruthy();
    });
  });

  it('2. OAuth 重授权卡片应拦截 javascript: XSS 链接，仅渲染安全 https 授权链接并支持提交新 Token', async () => {
    const xssPayload: McpOAuthRequiredPayload = {
      serverKey: 'crm',
      displayName: 'CRM MCP',
      authUrl: 'javascript:alert(1)',
      reason: 'Token 已过期',
      pendingRequestId: 'req-1',
    };

    const onRefresh = vi.fn().mockResolvedValue({ status: 'CONNECTED' });
    const { rerender } = render(
      <McpElicitationCard oauthRequired={xssPayload} onRefreshOAuth={onRefresh} />,
    );

    // 非法 javascript: 协议不得渲染 <a>
    expect(screen.queryByRole('link')).toBeNull();

    // 合法 https 链接正常渲染
    rerender(
      <McpElicitationCard
        oauthRequired={{ ...xssPayload, authUrl: 'https://oauth.crm.example.com/authorize' }}
        onRefreshOAuth={onRefresh}
      />,
    );
    expect(screen.getByRole('link').getAttribute('href')).toBe(
      'https://oauth.crm.example.com/authorize',
    );

    // 输入新 Token 提交重授权
    fireEvent.change(screen.getByTestId('mcp-oauth-token-input'), {
      target: { value: 'new-oauth-token' },
    });
    fireEvent.click(screen.getByTestId('mcp-oauth-retry-btn'));

    await waitFor(() => {
      expect(onRefresh).toHaveBeenCalledWith('crm', 'new-oauth-token', 'req-1');
      expect(screen.getByTestId('mcp-oauth-reauthorized-badge')).toBeTruthy();
    });
  });

  it('3. AiMessageList 应识别 mcp_elicitation 注解并渲染 McpElicitationCard', () => {
    render(
      <AiMessageList
        messages={[
          {
            id: 'm1',
            role: 'assistant',
            content: '请补充以下参数后继续：',
            annotations: [{ type: 'mcp_elicitation', payload: MOCK_ELICITATION }],
          },
        ]}
        onSubmitMcpElicitation={vi.fn()}
      />,
    );

    expect(screen.getByTestId('mcp-elicitation-card-elic-1001')).toBeTruthy();
  });
});
