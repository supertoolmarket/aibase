import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { AiAssistantWorkspace } from '../../src/components/AiAssistantWorkspace';

describe('AiAssistantWorkspace', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  function renderWorkspace(overrides?: Partial<React.ComponentProps<typeof AiAssistantWorkspace>>) {
    const props: React.ComponentProps<typeof AiAssistantWorkspace> = {
      open: true,
      onOpenChange: vi.fn(),
      mode: 'sidebar',
      onModeChange: vi.fn(),
      sessions: [{ id: 's-1', title: '测试会话', updatedAt: '2026-11-22T01:00:00Z' } as any],
      currentSessionId: 's-1',
      onSelectSession: vi.fn(),
      onCreateSession: vi.fn(),
      messages: [
        {
          id: 'm-1',
          role: 'assistant',
          content: '```html\n<div>Artifact Demo</div>\n```',
        } as any,
      ],
      enableKnowledgeBase: false,
      onToggleKnowledgeBase: vi.fn(),
      skills: [{ id: 'sk-1', name: '审批助手', enabled: true } as any],
      memories: [{ id: 'mem-1', content: '偏好中文', category: 'preference' } as any],
      canManageSkills: true,
      onManageExtensions: vi.fn(),
      showDevTools: true,
      budgetWarning: {
        currentSpentCny: 82,
        monthlyBudgetCny: 100,
        ratio: 0.82,
      },
      onDismissBudgetWarning: vi.fn(),
      renderChat: ({ inputPlusMenuItems }) => (
        <div>
          <span data-testid="plus-count">{inputPlusMenuItems.length}</span>
        </div>
      ),
      ...overrides,
    };
    return { ...render(<AiAssistantWorkspace {...props} />), props };
  }

  it('renders Chrome-style puzzle menu, persists pinned extensions, and respects canManageSkills', () => {
    const { props, rerender } = renderWorkspace();

    const puzzleBtn = screen.getByTestId('extensions-menu-btn');
    fireEvent.click(puzzleBtn);

    // Pin/unpin persists to localStorage
    const pinButtons = screen.getAllByRole('button', { name: /^(取消固定|固定)$/ });
    expect(pinButtons.length).toBeGreaterThan(0);
    fireEvent.click(pinButtons[0]);
    expect(localStorage.getItem('gocats_ai_pinned_tools')).not.toBeNull();

    // Open memory drawer via pinned button or menu
    const memoryText = screen.queryByText('长期记忆');
    if (memoryText) {
      fireEvent.click(memoryText);
      expect(screen.getByText(/偏好中文/)).toBeDefined();
      fireEvent.keyDown(document, { key: 'Escape' });
    }

    // Manage skills entry visible when canManageSkills=true
    if (!screen.queryByTestId('manage-skills-extensions-btn')) {
      fireEvent.click(puzzleBtn);
    }
    const manageBtn = screen.getByTestId('manage-skills-extensions-btn');
    fireEvent.click(manageBtn);
    expect(props.onManageExtensions).toHaveBeenCalledTimes(1);

    // Click top toolbar buttons (share, devtools, kb)
    const kbBtn = screen.getByTestId('toggle-kb-btn');
    fireEvent.click(kbBtn);
    expect(props.onToggleKnowledgeBase).toHaveBeenCalled();

    const devBtn = screen.queryByRole('button', { name: /探针|DevTools/ });
    if (devBtn) {
      fireEvent.click(devBtn);
    }

    // When canManageSkills=false, manage entry is hidden
    rerender(
      <AiAssistantWorkspace
        {...props}
        canManageSkills={false}
      />,
    );
    expect(screen.queryByRole('button', { name: /管理技能与扩展/ })).toBeNull();
  });
});
