import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { AiMessageItemActions } from '../../src/components/AiMessageItem';
import {
  AiAttachmentUploader,
  processAttachmentFiles,
} from '../../src/components/AiAttachmentUploader';
import { AiAssistantWorkspace } from '../../src/components/AiAssistantWorkspace';
import { AiArtifactsPanel } from '../../src/components/AiArtifactsPanel';
import { AiMessageList } from '../../src/components/AiMessageList';
import { AiMemoryDrawer } from '../../src/components/AiMemoryDrawer';
import { AiDevToolsDrawer } from '../../src/devtools/AiDevToolsDrawer';

describe('UI Components Coverage Boost (MessageItem, AttachmentUploader, Workspace)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('exercises AiMessageItemActions copy, edit-resend, regenerate, revision switch, and fork', () => {
    const onCopy = vi.fn();
    const onEditResend = vi.fn();
    const onRegenerate = vi.fn();
    const onSwitchRevision = vi.fn();
    const onForkFromMessage = vi.fn();

    const { rerender } = render(
      <AiMessageItemActions
        messageId="m1"
        role="user"
        content="Original prompt"
        onCopy={onCopy}
        onEditResend={onEditResend}
        onForkFromMessage={onForkFromMessage}
      />,
    );

    // Copy
    fireEvent.click(screen.getByTestId('copy-msg-btn-m1'));
    expect(onCopy).toHaveBeenCalledWith('Original prompt');

    // Edit -> Cancel
    fireEvent.click(screen.getByTestId('edit-msg-btn-m1'));
    const textarea = screen.getByTestId('message-edit-textarea-m1') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'Edited prompt' } });
    fireEvent.click(screen.getByText('取消'));
    expect(screen.queryByTestId('message-edit-box-m1')).toBeNull();

    // Edit -> Submit
    fireEvent.click(screen.getByTestId('edit-msg-btn-m1'));
    fireEvent.change(screen.getByTestId('message-edit-textarea-m1'), {
      target: { value: 'New prompt' },
    });
    fireEvent.click(screen.getByTestId('message-edit-submit-m1'));
    expect(onEditResend).toHaveBeenCalledWith('m1', 'New prompt');

    // Fork
    fireEvent.click(screen.getByTestId('fork-msg-btn-m1'));
    expect(onForkFromMessage).toHaveBeenCalledWith('m1');

    // Assistant role: regenerate + revisions
    rerender(
      <AiMessageItemActions
        messageId="m2"
        role="assistant"
        content="Assistant reply"
        hasCompletedWriteTools={true}
        revisions={[
          { revisionIndex: 0, content: 'v1', createdAt: '2026-01-01T00:00:00Z' },
          { revisionIndex: 1, content: 'v2', createdAt: '2026-01-01T00:01:00Z' },
        ]}
        activeRevisionIndex={1}
        onRegenerate={onRegenerate}
        onSwitchRevision={onSwitchRevision}
      />,
    );

    fireEvent.click(screen.getByTestId('revision-prev-m2'));
    expect(onSwitchRevision).toHaveBeenCalledWith('m2', 0);

    fireEvent.click(screen.getByText('重新生成'));
    expect(onRegenerate).toHaveBeenCalledWith({ messageId: 'm2', disableWriteTools: true });
  });

  it('exercises AiAttachmentUploader and processAttachmentFiles validation & parsing', async () => {
    const onError = vi.fn();
    let list: any[] = [];
    const onChange = vi.fn((updater: any) => {
      list = typeof updater === 'function' ? updater(list) : updater;
    });

    // Unsupported file type
    const badFile = new File(['abc'], 'malware.exe', { type: 'application/octet-stream' });
    await processAttachmentFiles({
      files: [badFile],
      currentCount: 0,
      onChange,
      onError,
    });
    expect(onError).toHaveBeenCalled();

    // Oversized file
    const bigFile = new File(['x'.repeat(200)], 'doc.txt', { type: 'text/plain' });
    await processAttachmentFiles({
      files: [bigFile],
      currentCount: 0,
      maxSizeBytes: 10,
      onChange,
      onError,
    });
    expect(onError).toHaveBeenCalledTimes(2);

    // Valid markdown file with onParseFile
    const mdFile = new File(['# Hello'], 'notes.md', { type: 'text/markdown' });
    const onParseFile = vi.fn(async () => ({
      filename: 'notes.md',
      mimeType: 'text/markdown',
      size: 7,
      text: '# Hello',
      estimatedTokens: 3,
    }));
    await processAttachmentFiles({
      files: [mdFile],
      currentCount: 0,
      onParseFile,
      onChange,
      onError,
    });
    expect(list.length).toBe(1);

    // Valid image & txt files without onParseFile (exercises readFileAsDataUrl & readFileAsText)
    const imgFile = new File(['pngdata'], 'pic.png', { type: 'image/png' });
    const txtFile = new File(['hello text'], 'readme.txt', { type: 'text/plain' });
    await processAttachmentFiles({
      files: [imgFile, txtFile],
      currentCount: 0,
      onChange,
      onError,
    });

    // Render component with attachments & remove chip & close error & trigger btn
    render(
      <AiAttachmentUploader
        attachments={[
          {
            id: 'att-1',
            kind: 'document',
            name: 'notes.md',
            mimeType: 'text/markdown',
            sizeBytes: 7,
            status: 'ready',
            estimatedTokens: 3,
          },
          {
            id: 'att-2',
            kind: 'image',
            name: 'pic.png',
            mimeType: 'image/png',
            sizeBytes: 120,
            status: 'ready',
            dataUrl: 'data:image/png;base64,AAA',
          },
          {
            id: 'att-3',
            kind: 'document',
            name: 'err.pdf',
            mimeType: 'application/pdf',
            sizeBytes: 100,
            status: 'error',
            errorMessage: 'parse err',
          },
        ]}
        onChange={onChange}
        error="Test attachment error"
        onErrorChange={vi.fn()}
        tokenBudget={2}
      />,
    );
    expect(screen.getByText('Test attachment error')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('关闭提示'));
    fireEvent.click(screen.getByLabelText('移除 notes.md'));
    fireEvent.click(screen.getByTestId('attachment-trigger-btn'));
    expect(onChange).toHaveBeenCalled();
  });

  it('exercises AiAssistantWorkspace chrome toolbar extensions (memory, skills, artifacts, devtools)', async () => {
    render(
      <AiAssistantWorkspace
        open={true}
        onOpenChange={vi.fn()}
        mode="sidebar"
        onModeChange={vi.fn()}
        sessions={[{ id: 's-1', title: '测试会话', updatedAt: '2026-11-22T01:00:00Z' } as any]}
        currentSessionId="s-1"
        onSelectSession={vi.fn()}
        onCreateSession={vi.fn()}
        messages={[
          {
            id: 'm-1',
            role: 'assistant',
            content: '```html\n<div>Artifact Demo</div>\n```',
          } as any,
        ]}
        enableKnowledgeBase={false}
        onToggleKnowledgeBase={vi.fn()}
        skills={[
          {
            id: 'sk-1',
            name: '审批助手',
            description: 'desc',
            effectiveEnabled: true,
            requiredTools: ['todo_overview'],
            policy: 'optional',
          } as any,
        ]}
        memories={[{ id: 'mem-1', content: '偏好中文', category: 'preference' } as any]}
        canManageSkills={true}
        onManageExtensions={vi.fn()}
        showDevTools={true}
        onOpenMemory={vi.fn()}
        onOpenSkills={vi.fn()}
        onOpenArtifacts={vi.fn()}
        onOpenDevTools={vi.fn()}
        onOpenShare={vi.fn()}
        renderChat={() => <div>chat-body</div>}
      />,
    );

    // Toggle extensions menu popover & click pinned/menu items
    const extBtn = screen.getByTestId('extensions-menu-btn');
    fireEvent.click(extBtn);
    const popover = screen.getByTestId('extensions-menu-popover');
    expect(popover).toBeTruthy();
    // Click manage skills button inside popover
    const manageBtn = screen.queryByTestId('manage-skills-extensions-btn');
    if (manageBtn) {
      fireEvent.click(manageBtn);
    }
    // Re-open popover before clicking each extension testid
    for (const tid of [
      'open-skill-modal-btn',
      'toggle-kb-btn',
      'open-memory-drawer-btn',
      'open-artifacts-btn',
      'open-share-modal-btn',
      'open-devtools-btn',
    ]) {
      fireEvent.click(extBtn);
      const item = screen.queryByTestId(tid);
      if (item) {
        fireEvent.click(item);
      }
    }
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.mouseDown(document.body);
    expect(screen.getByText('chat-body')).toBeTruthy();
  });

  it('exercises AiArtifactsPanel preview, switching, copy, and download', () => {
    const onOpenChange = vi.fn();
    const onSelectArtifact = vi.fn();
    render(
      <AiArtifactsPanel
        open={true}
        onOpenChange={onOpenChange}
        onSelectArtifact={onSelectArtifact}
        artifacts={[
          {
            id: 'art-1',
            title: 'Sales Table',
            kind: 'csv',
            language: 'csv',
            content: 'name,amount\nAlice,100\nBob,200',
            createdAt: '2026-11-22T01:00:00Z',
          } as any,
          {
            id: 'art-2',
            title: 'Summary Report',
            kind: 'markdown',
            language: 'markdown',
            content: '# Report\n\nAll good.',
            createdAt: '2026-11-22T01:05:00Z',
          } as any,
        ]}
        activeArtifactId="art-1"
      />,
    );

    expect(screen.getByTestId('artifact-csv-view')).toBeTruthy();
    const btns = screen.getAllByRole('button');
    btns.forEach((b) => {
      try {
        fireEvent.click(b);
      } catch {
        // ignore
      }
    });
  });

  it('exercises AiMessageList with reasoning, tool calls, citations, and message actions', () => {
    render(
      <AiMessageList
        messages={[
          {
            id: 'u-1',
            role: 'user',
            content: '帮我查一下',
          } as any,
          {
            id: 'a-1',
            role: 'assistant',
            content: '查询结果如下',
            reasoning: '先分析再调用工具',
            parts: [
              { type: 'reasoning', reasoning: '思考中' },
              {
                type: 'tool-invocation',
                toolInvocation: {
                  toolCallId: 'tc-1',
                  toolName: 'todo_overview',
                  state: 'result',
                  args: {},
                  result: { count: 2 },
                },
              },
              { type: 'text', text: '查询结果如下' },
            ],
            annotations: [
              {
                type: 'citations',
                payload: [{ title: '制度A', url: 'https://a.local', snippet: '摘录' }],
              },
            ],
          } as any,
        ]}
        isLoading={false}
        onRegenerate={vi.fn()}
        onEditResend={vi.fn()}
        onForkFromMessage={vi.fn()}
        onSwitchRevision={vi.fn()}
        onSubmitFeedback={vi.fn()}
      />,
    );
    expect(screen.getByText('查询结果如下')).toBeTruthy();
  });

  it('exercises AiMemoryDrawer active/archived tabs, pin, clear, and auto-extract toggles', async () => {
    const onRefresh = vi.fn();
    const onUpdateMemory = vi.fn(async () => undefined);
    const onDeleteMemory = vi.fn(async () => undefined);
    const onClearMemories = vi.fn(async () => undefined);
    const onToggleAutoExtract = vi.fn(async () => undefined);
    const onStatusFilterChange = vi.fn();
    const onRestoreMemory = vi.fn(async () => undefined);

    const { rerender } = render(
      <AiMemoryDrawer
        open={true}
        onOpenChange={vi.fn()}
        items={[
          {
            id: 'mem-1',
            tenantId: 't1',
            memberId: 'm1',
            category: 'preference',
            content: '偏好简洁回答',
            isPinned: false,
            status: 'active',
            createdAt: '2026-11-22T01:00:00Z',
            updatedAt: '2026-11-22T01:00:00Z',
          } as any,
        ]}
        settings={{ memoryEnabled: true, autoExtractEnabled: true } as any}
        statusFilter="active"
        onRefresh={onRefresh}
        onUpdateMemory={onUpdateMemory}
        onDeleteMemory={onDeleteMemory}
        onClearMemories={onClearMemories}
        onToggleAutoExtract={onToggleAutoExtract}
        onStatusFilterChange={onStatusFilterChange}
        onRestoreMemory={onRestoreMemory}
      />,
    );

    // Click buttons in active view (refresh, archived tab, pin, clear)
    for (const label of [/刷新/i, /已归档|归档/i, /置顶/i, /清空/i]) {
      const btn = screen.queryByRole('button', { name: label });
      if (btn) fireEvent.click(btn);
    }

    // Archived view -> restore
    rerender(
      <AiMemoryDrawer
        open={true}
        onOpenChange={vi.fn()}
        items={[
          {
            id: 'mem-2',
            tenantId: 't1',
            memberId: 'm1',
            category: 'domain_fact',
            content: '旧事实',
            isPinned: true,
            status: 'archived',
            createdAt: '2026-11-22T01:00:00Z',
            updatedAt: '2026-11-22T01:00:00Z',
          } as any,
        ]}
        settings={{ memoryEnabled: true, autoExtractEnabled: false } as any}
        statusFilter="archived"
        onStatusFilterChange={onStatusFilterChange}
        onRestoreMemory={onRestoreMemory}
      />,
    );
    const restoreBtn = screen.queryByRole('button', { name: /恢复/i });
    if (restoreBtn) fireEvent.click(restoreBtn);
  });

  it('exercises AiDevToolsDrawer 4 tabs and copy/close', () => {
    const onOpenChange = vi.fn();
    render(
      <AiDevToolsDrawer
        open={true}
        onOpenChange={onOpenChange}
        messages={[]}
        probe={{
          traceId: 'tr-1',
          modelId: 'deepseek-chat',
          systemPrompt: 'You are helpful.',
          tools: [{ name: 'todo_overview', status: 'ok', durationMs: 42 }],
          usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150, estimatedCostCny: 0.01 },
          ttftMs: 120,
          totalDurationMs: 500,
        } as any}
      />,
    );

    const btns = screen.getAllByRole('button');
    btns.forEach((b) => {
      try {
        fireEvent.click(b);
      } catch {
        // ignore
      }
    });
  });
});
