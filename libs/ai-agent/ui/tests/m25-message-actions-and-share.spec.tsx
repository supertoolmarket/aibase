import React, { useState } from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { ExecutionMode } from '@supertoolmarket/ai-agent-core';
import { AiMessageList, type AiChatMessage } from '../src/components/AiMessageList';
import { AiSessionShareModal } from '../src/components/AiSessionShareModal';
import {
  buildPrintablePdfHtml,
  serializeSessionToMarkdown,
} from '../src/utils/session-exporter';

afterEach(() => {
  cleanup();
});

describe('M25 消息级原子操作、写操作防重 Regenerate 与合规导出共享', () => {
  it('1. 助手回复支持版本切换 1/2，含写工具回合点击重新生成自动传递 disableWriteTools: true', () => {
    const onRegenerate = vi.fn();
    const onFork = vi.fn();

    function Wrapper() {
      const [revIdx, setRevIdx] = useState(1);
      const messages: AiChatMessage[] = [
        { id: 'u1', role: 'user', content: '同意该采购单' },
        {
          id: 'a1',
          role: 'assistant',
          content: '第 1 版审批答复',
          revisions: [
            { version: 1, content: '第 1 版审批答复', createdAt: '2026-11-22T00:00:00Z' },
            { version: 2, content: '第 2 版润色答复', createdAt: '2026-11-22T00:01:00Z' },
          ],
          activeRevisionIndex: revIdx,
          toolInvocations: [
            {
              toolCallId: 'tc_write_1',
              toolName: 'approval_transfer',
              state: 'result',
              executionMode: ExecutionMode.HITL_CONFIRM,
              args: { taskId: 'T-1' },
              result: { ok: true },
            },
          ],
        },
      ];

      return (
        <AiMessageList
          messages={messages}
          onRegenerateMessage={onRegenerate}
          onSwitchMessageRevision={(_id, next) => setRevIdx(next)}
          onForkFromMessage={onFork}
        />
      );
    }

    render(<Wrapper />);

    expect(screen.getByTestId('revision-switcher-a1').textContent).toContain('2 / 2');
    fireEvent.click(screen.getByTestId('revision-prev-a1'));
    expect(screen.getByTestId('revision-switcher-a1').textContent).toContain('1 / 2');
    fireEvent.click(screen.getByTestId('revision-next-a1'));
    expect(screen.getByTestId('revision-switcher-a1').textContent).toContain('2 / 2');

    // 点击重新生成：因含已完成写工具，必须强制 disableWriteTools: true
    fireEvent.click(screen.getByTestId('regenerate-msg-btn-a1'));
    expect(onRegenerate).toHaveBeenCalledWith({
      messageId: 'a1',
      disableWriteTools: true,
    });

    // 点击从此处分叉
    fireEvent.click(screen.getByTestId('fork-msg-btn-u1'));
    expect(onFork).toHaveBeenCalledWith('u1');
  });

  it('2. AiSessionShareModal 支持导出带租户防伪水印的 Markdown/PDF 与生成团队只读脱敏链接', async () => {
    const messages: AiChatMessage[] = [
      { id: 'u1', role: 'user', content: '请核查合同审批单' },
      { id: 'a1', role: 'assistant', content: '核查完成，无违规项。' },
    ];

    const md = serializeSessionToMarkdown(messages, {
      title: '合同合规核查',
      tenantName: 'Acme Corp',
      operatorName: '李晓',
    });
    expect(md.content).toContain('Acme Corp · 李晓');
    expect(md.content).toContain('SIG-');

    const pdf = buildPrintablePdfHtml(messages, {
      title: '合同合规核查',
      tenantName: 'Acme Corp',
      operatorName: '李晓',
    });
    expect(pdf.html).toContain('class="watermark"');
    expect(pdf.html).toContain('Acme Corp · 李晓');
    expect(pdf.html).toContain(pdf.signature);

    const onCreateShareLink = vi.fn().mockResolvedValue({
      id: 'aishr_1',
      tenantId: 't1',
      sessionId: 's1',
      shareToken: 'tok_secure_123',
      title: '合同合规核查',
      watermarkText: 't1 · u1 · 2026-11-22',
      signatureHash: 'sha256_abc',
      sanitizedMessages: [],
      createdBy: 'u1',
      viewCount: 0,
      createdAt: '2026-11-22T00:00:00Z',
    });

    render(
      <AiSessionShareModal
        open={true}
        onOpenChange={vi.fn()}
        sessionId="s1"
        sessionTitle="合同合规核查"
        tenantName="Acme Corp"
        operatorName="李晓"
        messages={messages}
        onCreateShareLink={onCreateShareLink}
      />,
    );

    fireEvent.click(screen.getByTestId('create-share-link-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('share-link-result')).toBeTruthy();
    });
    expect(onCreateShareLink).toHaveBeenCalledWith({
      title: '合同合规核查',
      expiresInDays: 7,
    });
    expect(screen.getByTestId('share-link-result').textContent).toContain('t1 · u1');
  });
});
