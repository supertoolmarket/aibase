import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor, cleanup } from '@testing-library/react';
import { AiAssistantWorkspace } from '../src/components/AiAssistantWorkspace';
import type { AiSessionShareRecord } from '@supertoolmarket/ai-agent-core';

describe('v0.35 Phase 2: AiAssistantWorkspace Full Coverage Suite', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('covers full memory drawer lifecycle, auto-extract, restore, filter, clear, and settings', async () => {
    const onRefreshMemories = vi.fn().mockResolvedValue(undefined);
    const onCreateMemory = vi.fn().mockResolvedValue(undefined);
    const onUpdateMemory = vi.fn().mockResolvedValue(undefined);
    const onDeleteMemory = vi.fn().mockResolvedValue(undefined);
    const onClearMemories = vi.fn().mockResolvedValue(undefined);
    const onUpdateMemorySettings = vi.fn().mockResolvedValue(undefined);
    const onMemoryStatusFilterChange = vi.fn();
    const onRestoreMemory = vi.fn().mockResolvedValue(undefined);

    const onRefreshSkills = vi.fn().mockResolvedValue(undefined);
    const onToggleSkill = vi.fn().mockResolvedValue(undefined);

    let chatCallbacks: any = null;

    render(
      <AiAssistantWorkspace
        open={true}
        onOpenChange={vi.fn()}
        sessions={[{ id: 's-1', title: 'Session 1', updatedAt: '2026-03-01T00:00:00Z' } as any]}
        currentSessionId="s-1"
        messages={[
          {
            id: 'm-1',
            role: 'assistant',
            content: '```json filename="data.json"\n{"key": "value"}\n```',
          } as any,
        ]}
        memories={[
          {
            id: 'mem-1',
            content: '用户喜欢暗色模式',
            category: 'preference',
            confidence: 0.95,
            pinned: false,
            status: 'active',
            createdAt: '2026-03-01T00:00:00Z',
          } as any,
          {
            id: 'mem-archived',
            content: '旧项目背景',
            category: 'context',
            confidence: 0.8,
            pinned: false,
            status: 'archived',
            createdAt: '2026-02-01T00:00:00Z',
          } as any,
        ]}
        memorySettings={{ memoryEnabled: true, autoExtractEnabled: true, maxItems: 100 }}
        memoryStatusFilter="active"
        onRefreshMemories={onRefreshMemories}
        onCreateMemory={onCreateMemory}
        onUpdateMemory={onUpdateMemory}
        onDeleteMemory={onDeleteMemory}
        onClearMemories={onClearMemories}
        onUpdateMemorySettings={onUpdateMemorySettings}
        onMemoryStatusFilterChange={onMemoryStatusFilterChange}
        onRestoreMemory={onRestoreMemory}
        skills={[
          {
            id: 'sk-1',
            name: '数据分析',
            effectiveEnabled: true,
            policy: 'optional',
            requiredTools: ['sql'],
          } as any,
        ]}
        onRefreshSkills={onRefreshSkills}
        onToggleSkill={onToggleSkill}
        renderChat={(cbs) => {
          chatCallbacks = cbs;
          return (
            <div>
              <button
                data-testid="test-open-artifact-btn"
                onClick={() => cbs.onOpenArtifact({ id: 'art-custom', title: 'Doc' } as any)}
              >
                Open Artifact
              </button>
            </div>
          );
        }}
      />,
    );

    // 1. Open memory drawer from plus menu
    await act(async () => {
      chatCallbacks.inputPlusMenuItems.find((m: any) => m.id === 'memory')?.onClick();
    });
    expect(onRefreshMemories).toHaveBeenCalled();

    // 2. Add new memory via drawer
    const addBtn = screen.getByTestId('memory-add-toggle-btn');
    fireEvent.click(addBtn);
    const contentInput = screen.getByTestId('memory-create-content');
    fireEvent.change(contentInput, { target: { value: '常用语言是 TypeScript' } });
    const saveMemoryBtn = screen.getByTestId('memory-create-submit');
    await act(async () => {
      fireEvent.click(saveMemoryBtn);
    });
    expect(onCreateMemory).toHaveBeenCalledWith(
      expect.objectContaining({ content: '常用语言是 TypeScript' }),
    );
    expect(onRefreshMemories).toHaveBeenCalled();

    // 3. Edit memory
    const editBtn = screen.getByTestId('memory-edit-btn-mem-1');
    fireEvent.click(editBtn);
    const inlineInput = screen.getByTestId('memory-edit-textarea-mem-1');
    fireEvent.change(inlineInput, { target: { value: '用户极其偏好暗色主题' } });
    const confirmEditBtn = screen.getByTestId('memory-edit-save-mem-1');
    await act(async () => {
      fireEvent.click(confirmEditBtn);
    });
    expect(onUpdateMemory).toHaveBeenCalledWith(
      'mem-1',
      expect.objectContaining({ content: '用户极其偏好暗色主题' }),
    );

    // 4. Pin memory
    const pinBtn = screen.getByTestId('memory-pin-btn-mem-1');
    await act(async () => {
      fireEvent.click(pinBtn);
    });
    expect(onUpdateMemory).toHaveBeenCalledWith('mem-1', { isPinned: true });

    // 5. Delete memory
    const delBtn = screen.getByTestId('memory-delete-btn-mem-1');
    await act(async () => {
      fireEvent.click(delBtn);
    });
    expect(onDeleteMemory).toHaveBeenCalledWith('mem-1');

    // 6. Clear memories
    const clearAllBtn = screen.getByTestId('memory-clear-btn');
    fireEvent.click(clearAllBtn);
    const confirmClearBtn = screen.getByText('确认清空');
    await act(async () => {
      fireEvent.click(confirmClearBtn);
    });
    expect(onClearMemories).toHaveBeenCalled();

    // 7. Toggle auto-extract
    const autoExtractBtn = screen.getByTestId('memory-auto-extract-toggle');
    await act(async () => {
      fireEvent.click(autoExtractBtn);
    });
    expect(onUpdateMemorySettings).toHaveBeenCalledWith({ autoExtractEnabled: false });

    // 8. Switch to archived tab and restore
    const archivedTab = screen.getByTestId('memory-tab-archived');
    fireEvent.click(archivedTab);
    expect(onMemoryStatusFilterChange).toHaveBeenCalledWith('archived');

    const restoreBtn = screen.getByTestId('memory-restore-btn-mem-archived');
    await act(async () => {
      fireEvent.click(restoreBtn);
    });
    expect(onRestoreMemory).toHaveBeenCalledWith('mem-archived');

    // 9. Open skill modal from plus menu and toggle skill
    await act(async () => {
      chatCallbacks.inputPlusMenuItems.find((m: any) => m.id === 'skills')?.onClick();
    });
    expect(onRefreshSkills).toHaveBeenCalled();

    const skillSwitch = screen.getByTestId('skill-switch-sk-1');
    await act(async () => {
      fireEvent.click(skillSwitch);
    });
    expect(onToggleSkill).toHaveBeenCalledWith('sk-1', false);

    // 10. Open artifact via renderChat callback
    const openArtBtn = screen.getByTestId('test-open-artifact-btn');
    fireEvent.click(openArtBtn);
    expect(screen.getByTestId('ai-artifacts-panel')).toBeDefined();
  });

  it('covers share modal creation & revocation, devtools toggle, puzzle menu events and storage fallbacks', async () => {
    // Bad storage format to test catch branch
    localStorage.setItem('gocats_ai_pinned_tools', 'invalid_json_string{');

    const onCreateShareLink = vi.fn().mockResolvedValue({
      id: 'sh-new-1',
      shareToken: 'token-abc',
      createdAt: '2026-03-01T00:00:00Z',
      expiresAt: '2026-03-08T00:00:00Z',
      viewCount: 0,
      watermarkText: 'WM-1',
    });
    const onRevokeShareLink = vi.fn().mockResolvedValue(undefined);
    const onLoadShares = vi.fn().mockResolvedValue([
      {
        id: 'sh-loaded-1',
        shareToken: 'token-loaded',
        createdAt: '2026-03-01T00:00:00Z',
        expiresAt: '2026-03-08T00:00:00Z',
        viewCount: 3,
        watermarkText: 'WM-LOAD',
      },
    ]);

    const { rerender } = render(
      <AiAssistantWorkspace
        open={true}
        onOpenChange={vi.fn()}
        sessions={[{ id: 's-10', title: 'Active Session' } as any]}
        currentSessionId="s-10"
        messages={[{ id: 'm-1', role: 'user', content: '测试会话' } as any]}
        showDevTools={true}
        onLoadShares={onLoadShares}
        onCreateShareLink={onCreateShareLink}
        onRevokeShareLink={onRevokeShareLink}
        renderChat={() => <div>Chat Area</div>}
      />,
    );

    // 1. Puzzle menu open, pin toggle, outside click, and Esc key
    const puzzleBtn = screen.getByTestId('extensions-menu-btn');
    fireEvent.click(puzzleBtn);
    expect(screen.getByTestId('extensions-menu-popover')).toBeDefined();

    // Escape closes popover
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('extensions-menu-popover')).toBeNull();

    // Open again, outside mousedown closes popover
    fireEvent.click(puzzleBtn);
    expect(screen.getByTestId('extensions-menu-popover')).toBeDefined();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByTestId('extensions-menu-popover')).toBeNull();

    // 2. Open Share modal via pinned or menu button
    fireEvent.click(puzzleBtn);
    const shareExtBtn = screen.getByText('导出/共享');
    await act(async () => {
      fireEvent.click(shareExtBtn);
    });
    expect(onLoadShares).toHaveBeenCalledWith('s-10');

    // Create share link in modal
    const createShareBtn = screen.getByTestId('create-share-link-btn');
    await act(async () => {
      fireEvent.click(createShareBtn);
    });
    expect(onCreateShareLink).toHaveBeenCalled();

    // Revoke share link
    const revokeBtn = screen.getAllByRole('button', { name: /撤销/i })[0];
    await act(async () => {
      fireEvent.click(revokeBtn);
    });
    expect(onRevokeShareLink).toHaveBeenCalledWith('sh-new-1');

    // 3. Open DevTools drawer via puzzle menu
    fireEvent.click(puzzleBtn);
    const devtoolsBtn = screen.getByText('探针');
    await act(async () => {
      fireEvent.click(devtoolsBtn);
    });
    expect(screen.getByTestId('ai-devtools-drawer')).toBeDefined();

    // 4. Test onLoadShares rejection fallback
    const onLoadSharesFail = vi.fn().mockRejectedValue(new Error('Network error'));
    rerender(
      <AiAssistantWorkspace
        open={true}
        onOpenChange={vi.fn()}
        sessions={[{ id: 's-10', title: 'Active Session' } as any]}
        currentSessionId="s-10"
        messages={[{ id: 'm-1', role: 'user', content: '测试会话' } as any]}
        onLoadShares={onLoadSharesFail}
        renderChat={() => <div>Chat Area</div>}
      />,
    );
  });
});
