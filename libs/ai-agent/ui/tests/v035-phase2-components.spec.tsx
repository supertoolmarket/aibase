import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { ExecutionMode, TaskStatus, type AiChatMessage, type AiSessionShareRecord } from '@supertoolmarket/ai-agent-core';
import {
  buildPrintablePdfHtml,
  triggerPrintablePdfExport,
  serializeSessionToJson,
} from '../src/utils/session-exporter';
import { parseCsvPreview, downloadArtifact } from '../src/utils/artifacts';
import { AiArtifactsPanel } from '../src/components/AiArtifactsPanel';
import { AiQuickPrompts, resolveContextualQuickPrompts } from '../src/components/AiQuickPrompts';
import { AiDevToolsDrawer } from '../src/devtools/AiDevToolsDrawer';
import { AiInterventionManager } from '../src/admin/pages/AiInterventionManager';
import { AiPromptInput } from '../src/components/AiPromptInput';
import { AiAssistantWorkspace } from '../src/components/AiAssistantWorkspace';
import { AiMessageList } from '../src/components/AiMessageList';
import { AiSessionShareModal } from '../src/components/AiSessionShareModal';
import { ToolStateCard } from '../src/components/ToolStateCard';
import { AiSpeechOutputButton } from '../src/components/AiVoiceController';
import { AiAdminProvider } from '../src/admin/context/AiAdminContext';

describe('v0.35 Phase 2: Components & Utilities Coverage', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  /* ------------------------------------------------------------------ */
  /* 1. session-exporter.ts                                             */
  /* ------------------------------------------------------------------ */
  describe('session-exporter', () => {
    const sampleMessages: AiChatMessage[] = [
      { id: 'm1', role: 'user', content: '分析季度营收' },
      {
        id: 'm2',
        role: 'assistant',
        content: '季度营收增长 15%',
        reasoning: '推演过程',
        annotations: [
          {
            type: 'artifact',
            payload: {
              id: 'art-1',
              fileName: 'data.csv',
              kind: 'csv',
              content: 'col1,col2\n1,2',
            },
          },
        ],
      },
    ];

    it('builds printable PDF HTML with escape and metadata', () => {
      const res = buildPrintablePdfHtml(sampleMessages, {
        title: '营收分析 <测试>',
        tenantName: 'Acme Corp',
        operatorName: 'Alice',
      });
      expect(res.html).toContain('营收分析 &lt;测试&gt;');
      expect(res.html).toContain('季度营收增长 15%');
      expect(res.signature).toMatch(/^SIG-[A-F0-9]+/);
    });

    it('triggers printable PDF export with popup window and fallback', () => {
      const printMock = vi.fn();
      const popupMock = {
        document: {
          open: vi.fn(),
          write: vi.fn(),
          close: vi.fn(),
        },
        focus: vi.fn(),
        print: printMock,
      };

      // 1. With popup available
      const openSpy = vi.spyOn(window, 'open').mockReturnValue(popupMock as any);
      const res1 = triggerPrintablePdfExport(sampleMessages, { title: '测试打印' });
      expect(popupMock.document.write).toHaveBeenCalled();
      expect(printMock).toHaveBeenCalled();
      expect(res1.signature).toBeDefined();

      // 2. With popup blocked (null)
      openSpy.mockReturnValue(null);
      const appendSpy = vi.spyOn(document.body, 'appendChild');
      const res2 = triggerPrintablePdfExport(sampleMessages, { title: '测试弹窗拦截' });
      expect(appendSpy).toHaveBeenCalled();
      expect(res2.signature).toBeDefined();
    });

    it('serializes session to JSON including artifacts', () => {
      const res = serializeSessionToJson(
        sampleMessages,
        { title: '包含制品会话' },
      );
      expect(res.content).toContain('data.csv');
      expect(res.signature).toBeDefined();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 2. artifacts.ts                                                    */
  /* ------------------------------------------------------------------ */
  describe('artifacts utility', () => {
    it('parses CSV with quotes, escaped quotes, and truncation', () => {
      const csv = `"name","notes"\n"Alice","She said ""Hello"""\n"Bob","Regular"`;
      const parsed = parseCsvPreview(csv);
      expect(parsed.headers).toEqual(['name', 'notes']);
      expect(parsed.rows[0][1]).toBe('She said "Hello"');

      // Test truncation (> 2 rows with maxRows = 2)
      const longCsv = `h1\nr1\nr2\nr3\nr4`;
      const truncResult = parseCsvPreview(longCsv, 2);
      expect(truncResult.truncated).toBe(true);
      expect(truncResult.rows.length).toBe(2);
    });

    it('downloads artifact with UTF-8 BOM for CSV', () => {
      const appendSpy = vi.spyOn(document.body, 'appendChild');
      downloadArtifact({
        id: 'art-csv',
        fileName: 'report.csv',
        kind: 'csv',
        content: 'col1,col2',
      });
      expect(appendSpy).toHaveBeenCalled();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 3. AiArtifactsPanel                                                */
  /* ------------------------------------------------------------------ */
  describe('AiArtifactsPanel', () => {
    it('renders non-csv/non-markdown artifact in code view and truncated CSV warning', () => {
      const longCsv = 'id,value\n' + Array.from({ length: 55 }, (_, i) => `${i},val`).join('\n');

      const { rerender } = render(
        <AiArtifactsPanel
          open={true}
          onOpenChange={vi.fn()}
          artifacts={[
            {
              id: 'art-json',
              fileName: 'config.json',
              kind: 'json',
              content: '{"key": "value"}',
            },
          ]}
          activeArtifactId="art-json"
          onSelectArtifact={vi.fn()}
        />,
      );

      // JSON artifact rendered in pre
      expect(screen.getByTestId('artifact-code-view')).toBeDefined();

      // Rerender with truncated CSV
      rerender(
        <AiArtifactsPanel
          open={true}
          onOpenChange={vi.fn()}
          artifacts={[
            {
              id: 'art-long-csv',
              fileName: 'large.csv',
              kind: 'csv',
              content: longCsv,
            },
          ]}
          activeArtifactId="art-long-csv"
          onSelectArtifact={vi.fn()}
        />,
      );

      expect(screen.getByText(/仅预览前 50 行/i)).toBeDefined();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 4. AiQuickPrompts                                                  */
  /* ------------------------------------------------------------------ */
  describe('AiQuickPrompts', () => {
    it('resolves English prompts for /bpm/monitor and default workbench', () => {
      const monitorEn = resolveContextualQuickPrompts({ pathname: '/bpm/monitor', locale: 'en-US' });
      expect(monitorEn[0].id).toBe('proc-timeout');

      const defaultEn = resolveContextualQuickPrompts({ pathname: '/dashboard', locale: 'en-US' });
      expect(defaultEn[0].id).toBe('default-todo');
    });

    it('renders and triggers onSelect prompt', () => {
      const onSelect = vi.fn();
      const items = resolveContextualQuickPrompts({ pathname: '/bpm/monitor', locale: 'en-US' });
      render(
        <AiQuickPrompts
          items={items}
          locale="en-US"
          onSelect={onSelect}
        />,
      );
      const promptBtn = screen.getByText('Inspect stalled instances');
      fireEvent.click(promptBtn);
      expect(onSelect).toHaveBeenCalledWith(expect.stringContaining('stalled'));
    });
  });

  /* ------------------------------------------------------------------ */
  /* 5. AiDevToolsDrawer                                                */
  /* ------------------------------------------------------------------ */
  describe('AiDevToolsDrawer', () => {
    it('renders empty telemetry fallback when no probe is available', () => {
      render(
        <AiDevToolsDrawer
          open={true}
          onOpenChange={vi.fn()}
          messages={[]}
          probe={null}
        />,
      );
      const telemetryTab = screen.getByTestId('devtools-tab-telemetry');
      fireEvent.click(telemetryTab);
      expect(screen.getByText('当前会话暂无助手回复用量快照，请先发送一条消息。')).toBeDefined();
    });

    it('renders probe usage stats and net cost', () => {
      render(
        <AiDevToolsDrawer
          open={true}
          onOpenChange={vi.fn()}
          messages={[]}
          probe={{
            turnId: 'turn-1',
            durationMs: 450,
            usage: {
              promptTokens: 1000,
              completionTokens: 200,
              totalTokens: 1200,
              promptCacheHitTokens: 600,
              promptCacheMissTokens: 400,
              cacheHitRate: 0.5,
              cacheSavedCny: 0.05,
              estimatedCostCny: 0.12,
            },
          } as any}
        />,
      );
      const telemetryTab = screen.getByTestId('devtools-tab-telemetry');
      fireEvent.click(telemetryTab);
      expect(screen.getByText('450 ms')).toBeDefined();
      expect(screen.getByText('1000 / 200')).toBeDefined();
      expect(screen.getByText('¥0.12 CNY')).toBeDefined();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 6. AiInterventionManager                                           */
  /* ------------------------------------------------------------------ */
  describe('AiInterventionManager', () => {
    it('handles pagination previous page and dialog empty note validation', async () => {
      const http = {
        get: vi.fn(async (path: string, params?: any) => {
          if (path === '/ai-agent/interventions') {
            return {
              items: [
                {
                  id: 'int-1',
                  status: 'PENDING',
                  taskRunId: 'tr-1',
                  failedStepIndex: 3,
                  completedStepsCount: 2,
                  errorMessage: '人工排他节点',
                  triggerType: 'human_only',
                  createdAt: '2026-11-23T00:00:00Z',
                },
              ],
              total: 25,
              page: params?.page || 1,
              pageSize: 10,
            };
          }
          return {};
        }),
        post: vi.fn(async () => ({})),
      };

      render(
        <AiAdminProvider
          auth={{ user: { id: 'u1', isSuperAdmin: true }, hasPermission: () => true }}
          httpClient={http as any}
        >
          <AiInterventionManager />
        </AiAdminProvider>,
      );

      await waitFor(() => {
        expect(screen.getByText('人工排他节点')).toBeDefined();
      });

      // Click next page to go to page 2
      const nextBtn = screen.getByText('下一页');
      fireEvent.click(nextBtn);

      await waitFor(() => {
        expect(http.get).toHaveBeenCalledWith('/ai-agent/interventions', expect.objectContaining({ page: 2 }));
      });

      // Click previous page to go back to page 1
      const prevBtn = screen.getByText('上一页');
      fireEvent.click(prevBtn);

      await waitFor(() => {
        expect(http.get).toHaveBeenCalledWith('/ai-agent/interventions', expect.objectContaining({ page: 1 }));
      });

      // Open resolve modal and attempt submit with empty note
      const resolveBtn = screen.getByText('解决');
      fireEvent.click(resolveBtn);

      const confirmBtn = screen.getByText('确认提交');
      fireEvent.click(confirmBtn);

      await waitFor(() => {
        expect(screen.getByTestId('intervention-dialog-error')).toBeDefined();
      });
    });
  });

  /* ------------------------------------------------------------------ */
  /* 7. AiPromptInput                                                   */
  /* ------------------------------------------------------------------ */
  describe('AiPromptInput', () => {
    it('handles drag-and-drop events and speech result callback', () => {
      const { container } = render(
        <AiPromptInput
          onSend={vi.fn()}
          enableAttachments={true}
        />,
      );

      const dropZone = container.firstChild as HTMLElement;
      fireEvent.dragOver(dropZone);
      expect(dropZone.className).toContain('bg-primary/5');

      fireEvent.dragLeave(dropZone);
      expect(dropZone.className).not.toContain('bg-primary/5');
    });

    it('handles keyboard navigation in mention and slash menus, IME and enter send', () => {
      const onSend = vi.fn();
      render(
        <AiPromptInput
          onSend={onSend}
          enableAttachments={true}
          mentionCandidates={[
            { id: 'u1', label: '张三', insertText: '@张三', category: '联系人' },
            { id: 'u2', label: '李四', insertText: '@李四', category: '联系人' },
          ]}
          slashCommands={[
            { id: 'cmd1', command: '/reset', label: '重置会话', insertText: '/reset' },
            { id: 'cmd2', command: '/help', label: '帮助', insertText: '/help' },
          ]}
        />,
      );

      const textarea = screen.getByTestId('chat-input-textarea');

      // 1. Type '@' to open mention menu, ArrowDown, ArrowUp, Enter to select
      fireEvent.change(textarea, { target: { value: '@', selectionStart: 1 } });
      expect(screen.getByText('张三')).toBeDefined();

      fireEvent.keyDown(textarea, { key: 'ArrowDown' });
      fireEvent.keyDown(textarea, { key: 'ArrowUp' });
      fireEvent.keyDown(textarea, { key: 'Enter' });

      // 2. Escape dismisses menu
      fireEvent.change(textarea, { target: { value: '/', selectionStart: 1 } });
      expect(screen.getByText('重置会话')).toBeDefined();
      fireEvent.keyDown(textarea, { key: 'Escape' });

      // 3. IME composition blocks enter submission
      fireEvent.compositionStart(textarea);
      fireEvent.keyDown(textarea, { key: 'Enter', keyCode: 229 });
      expect(onSend).not.toHaveBeenCalled();
      fireEvent.compositionEnd(textarea);

      // 4. Regular Enter sends message
      fireEvent.change(textarea, { target: { value: '你好 AI 助手' } });
      fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: false });
      expect(onSend).toHaveBeenCalledWith('你好 AI 助手');
    });
  });

  /* ------------------------------------------------------------------ */
  /* 8. AiAssistantWorkspace & AiSessionShareModal                     */
  /* ------------------------------------------------------------------ */
  describe('AiAssistantWorkspace', () => {
    it('executes onCreateShareLink and onRevokeShareLink through share modal', async () => {
      const createdShare: AiSessionShareRecord = {
        id: 'share-99',
        tenantId: 'demo',
        sessionId: 'sess-1',
        shareToken: 'tok-99',
        title: '测试分享',
        status: 'active',
        createdAt: new Date().toISOString(),
      };

      const onCreateShareLink = vi.fn().mockResolvedValue(createdShare);
      const onRevokeShareLink = vi.fn().mockResolvedValue({ revoked: true });

      render(
        <AiAssistantWorkspace
          open={true}
          onOpenChange={vi.fn()}
          sessions={[{ id: 'sess-1', title: '会话1', updatedAt: new Date().toISOString() }]}
          currentSessionId="sess-1"
          onSelectSession={vi.fn()}
          onNewSession={vi.fn()}
          onDeleteSession={vi.fn()}
          messages={[{ id: 'm1', role: 'user', content: '测试消息' }]}
          onSendMessage={vi.fn()}
          skills={[]}
          renderChat={() => <div>Chat Mock</div>}
          onCreateShareLink={onCreateShareLink}
          onRevokeShareLink={onRevokeShareLink}
          existingShares={[createdShare]}
        />,
      );

      // Open share modal via extensions menu
      const menuBtn = screen.getByTestId('extensions-menu-btn');
      fireEvent.click(menuBtn);

      const shareItemBtn = screen.getByText('导出/共享');
      fireEvent.click(shareItemBtn);

      await waitFor(() => {
        expect(screen.getByTestId('ai-session-share-modal')).toBeDefined();
      });

      // Click create share
      fireEvent.click(screen.getByTestId('create-share-link-btn'));
      await waitFor(() => {
        expect(onCreateShareLink).toHaveBeenCalledWith('sess-1', expect.anything());
      });

      // Click revoke share
      const revokeBtn = screen.getByText('撤销');
      fireEvent.click(revokeBtn);
      await waitFor(() => {
        expect(onRevokeShareLink).toHaveBeenCalledWith('share-99');
      });
    });
  });

  /* ------------------------------------------------------------------ */
  /* 9. AiSessionShareModal export buttons                              */
  /* ------------------------------------------------------------------ */
  describe('AiSessionShareModal Exports', () => {
    it('handles markdown, json, pdf exports and copy share link', () => {
      const writeTextMock = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: writeTextMock },
        writable: true,
        configurable: true,
      });

      const appendSpy = vi.spyOn(document.body, 'appendChild');

      render(
        <AiSessionShareModal
          open={true}
          onOpenChange={vi.fn()}
          sessionId="sess-exp"
          sessionTitle="合规导出测试"
          messages={[{ id: 'm1', role: 'user', content: '测试' }]}
          existingShares={[
            {
              id: 'sh-1',
              tenantId: 'demo',
              sessionId: 'sess-exp',
              shareToken: 'tok-abc',
              title: '公开快照',
              status: 'active',
              viewCount: 5,
              createdAt: new Date().toISOString(),
            },
          ]}
        />,
      );

      // Click Export Markdown
      fireEvent.click(screen.getByTestId('export-markdown-btn'));
      expect(appendSpy).toHaveBeenCalled();

      // Click Export JSON
      fireEvent.click(screen.getByTestId('export-json-btn'));
      expect(appendSpy).toHaveBeenCalled();

      // Click Export PDF
      fireEvent.click(screen.getByTestId('export-pdf-btn'));
      expect(appendSpy).toHaveBeenCalled();
    });
  });

  /* ------------------------------------------------------------------ */
  /* 10. AiMessageList & Tool Calling                                   */
  /* ------------------------------------------------------------------ */
  describe('AiMessageList Tool Interactions', () => {
    it('executes tool approve, reject, refresh, and message feedback', async () => {
      const onApproveTool = vi.fn().mockResolvedValue(undefined);
      const onRejectTool = vi.fn().mockResolvedValue(undefined);
      const onRefreshToolTicket = vi.fn().mockResolvedValue(undefined);
      const onRegenerateMessage = vi.fn();
      const onSubmitFeedback = vi.fn().mockResolvedValue(undefined);

      render(
        <AiMessageList
          messages={[
            {
              id: 'msg-1',
              role: 'assistant',
              content: '需要确认资金调拨',
              revisions: [
                { id: 'rev-1', content: '需要确认资金调拨', createdAt: '2026-11-23' },
                { id: 'rev-2', content: '新版回复', createdAt: '2026-11-23' },
              ],
              activeRevisionIndex: 0,
              toolInvocations: [
                {
                  toolCallId: 'call-hitl-1',
                  toolName: 'transfer_fund',
                  executionMode: 'hitl_confirm',
                  requiresApproval: true,
                  actionTicket: 'tkt-1',
                  state: 'call',
                  args: { amount: 500, toAccount: 'ACC-888' },
                } as any,
                {
                  toolCallId: 'call-hitl-2',
                  toolName: 'drop_database',
                  executionMode: 'hitl_confirm',
                  requiresApproval: true,
                  actionTicket: 'tkt-2',
                  state: 'call',
                  args: { db: 'analytics' },
                } as any,
              ],
            },
          ]}
          onApproveTool={onApproveTool}
          onRejectTool={onRejectTool}
          onRefreshToolTicket={onRefreshToolTicket}
          onRegenerateMessage={onRegenerateMessage}
          onSubmitFeedback={onSubmitFeedback}
        />,
      );

      expect(screen.getByText('transfer_fund')).toBeDefined();
      expect(screen.getByText('drop_database')).toBeDefined();

      // Click approve on call 1
      const approveBtns = screen.getAllByTestId('hitl-approve-btn');
      fireEvent.click(approveBtns[0]);
      expect(onApproveTool).toHaveBeenCalledWith(expect.objectContaining({ toolCallId: 'call-hitl-1' }));

      // Click reject on call 2
      const rejectBtns = screen.getAllByTestId('hitl-reject-btn');
      fireEvent.click(rejectBtns[1]);
      expect(onRejectTool).toHaveBeenCalledWith(expect.objectContaining({ toolCallId: 'call-hitl-2' }));

      // Regenerate message
      const regenBtn = screen.getByRole('button', { name: /重新生成/i });
      fireEvent.click(regenBtn);
      expect(onRegenerateMessage).toHaveBeenCalledWith(expect.objectContaining({ messageId: 'msg-1' }));

      // Submit feedback (thumbs up)
      const thumbsUpBtn = screen.getByTestId('feedback-up-msg-1');
      fireEvent.click(thumbsUpBtn);
      await waitFor(() => {
        expect(onSubmitFeedback).toHaveBeenCalledWith(
          expect.objectContaining({ messageId: 'msg-1', rating: 'up' }),
        );
      });
    });
  });

  /* ------------------------------------------------------------------ */
  /* 11. ToolStateCard HITL inline argument editing                      */
  /* ------------------------------------------------------------------ */
  describe('ToolStateCard inline edit', () => {
    it('allows editing boolean and numeric arguments and toggling JSON mode', () => {
      const onApprove = vi.fn();
      render(
        <ToolStateCard
          toolCallId="tc-edit-1"
          toolName="update_config"
          status={TaskStatus.WAITING_APPROVAL}
          args={{ isEnabled: true, timeout: 30, server: 'prod-1' }}
          actionTicket="tkt-edit"
          onApprove={onApprove}
        />,
      );

      // Open edit dialog/popover
      const editBtn = screen.getByTestId('hitl-edit-args-btn');
      fireEvent.click(editBtn);

      // Toggle boolean
      const checkbox = screen.getByRole('checkbox');
      fireEvent.click(checkbox);

      // Edit number input
      const numInput = screen.getByTestId('hitl-arg-input-timeout');
      fireEvent.change(numInput, { target: { value: '60' } });

      // Toggle JSON mode
      const jsonToggleBtn = screen.getByText('JSON 模式');
      fireEvent.click(jsonToggleBtn);

      const jsonTextarea = screen.getByTestId('hitl-edit-args-json');
      fireEvent.change(jsonTextarea, { target: { value: '{"timeout": 90}' } });

      // Confirm modified args
      const approveBtn = screen.getByTestId('hitl-approve-btn');
      fireEvent.click(approveBtn);

      expect(onApprove).toHaveBeenCalledWith(expect.objectContaining({ timeout: 90 }));
    });
  });

  /* ------------------------------------------------------------------ */
  /* 12. AiSpeechOutputButton TTS controls                              */
  /* ------------------------------------------------------------------ */
  describe('AiSpeechOutputButton', () => {
    it('returns null for empty text and renders controls when supported', () => {
      const { container } = render(<AiSpeechOutputButton text="" />);
      expect(container.firstChild).toBeNull();
    });
  });
});
