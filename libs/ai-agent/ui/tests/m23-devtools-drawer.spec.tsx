import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { AiDevToolsDrawer } from '../src/devtools/AiDevToolsDrawer';

afterEach(() => {
  cleanup();
});

describe('M23 AiDevToolsDrawer 开发者就地调试探针', () => {
  const MOCK_MESSAGES: any[] = [
    {
      id: 'm1',
      role: 'assistant',
      content: '已完成审查',
      toolInvocations: [
        {
          toolCallId: 'tc_001',
          toolName: 'approval_get_detail',
          state: 'result',
          args: { taskId: 'TASK-99' },
          result: { amount: 4800, applicant: '张三' },
        },
      ],
      annotations: [
        {
          type: 'debug_probe',
          payload: {
            taskId: 'task_m23',
            modelId: 'deepseek-chat',
            ttftMs: 185,
            durationMs: 920,
            systemPrompt: '你是企业审批合规助手...',
            businessContext: { entityId: 'DOC-1024', version: 2 },
            activatedSkills: [{ id: 'approval-audit', name: '审批合规审查专家' }],
            kbCitations: [{ title: '差旅报销制度.md', snippet: '住宿标准不超过 600 元/晚' }],
            usage: {
              promptTokens: 1200,
              completionTokens: 300,
              totalTokens: 1500,
              promptCacheHitTokens: 900,
              promptCacheMissTokens: 300,
              cacheHitRate: 0.75,
              estimatedCostCny: 0.00318,
              cacheSavedCny: 0.00162,
              ttftMs: 185,
              durationMs: 920,
            },
            createdAt: new Date().toISOString(),
          },
        },
      ],
    },
  ];

  it('1. 应正确切换 4 大面板并展示 System Prompt、工具时间线、TTFT/三维 Token 与一键复制', () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    render(<AiDevToolsDrawer open={true} onOpenChange={vi.fn()} messages={MOCK_MESSAGES} />);

    // Tab 1: Prompt & BusinessContext & Skills & KB
    expect(screen.getByTestId('devtools-panel-prompt').textContent).toContain('你是企业审批合规助手');
    expect(screen.getByTestId('devtools-panel-prompt').textContent).toContain('DOC-1024');
    expect(screen.getByTestId('devtools-panel-prompt').textContent).toContain('审批合规审查专家');

    // Tab 2: Tools Timeline
    fireEvent.click(screen.getByTestId('devtools-tab-tools'));
    expect(screen.getByTestId('devtools-panel-tools').textContent).toContain('approval_get_detail');
    expect(screen.getByTestId('devtools-panel-tools').textContent).toContain('TASK-99');

    // Tab 3: Token & TTFT Telemetry
    fireEvent.click(screen.getByTestId('devtools-tab-telemetry'));
    const telemetryText = screen.getByTestId('devtools-panel-telemetry').textContent || '';
    expect(telemetryText).toContain('185 ms');
    expect(telemetryText).toContain('920 ms');
    expect(telemetryText).toContain('1200 / 300');
    expect(telemetryText).toContain('0.00162');

    // Tab 4: Raw Snapshot & Copy
    fireEvent.click(screen.getByTestId('devtools-tab-raw'));
    fireEvent.click(screen.getByTestId('copy-devtools-snapshot-btn'));
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText.mock.calls[0][0]).toContain('task_m23');
  });
});
