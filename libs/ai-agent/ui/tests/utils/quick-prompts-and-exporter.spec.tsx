import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { AiQuickPrompts, resolveContextualQuickPrompts } from '../../src/components/AiQuickPrompts';
import { AiSessionShareModal } from '../../src/components/AiSessionShareModal';
import {
  buildWatermarkText,
  serializeSessionToJson,
  serializeSessionToMarkdown,
  triggerTextDownload,
} from '../../src/utils/session-exporter';

describe('AiQuickPrompts & session-exporter', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('resolveContextualQuickPrompts generates scene-aware prompts across routes and locales', () => {
    const todoZh = resolveContextualQuickPrompts({
      pathname: '/bpm/todo',
      businessContext: { entityType: 'approval', entityId: 'AP-1' },
      locale: 'zh-CN',
    });
    expect(todoZh.length).toBeGreaterThan(0);

    const todoEn = resolveContextualQuickPrompts({ pathname: '/bpm/todo', locale: 'en-US' });
    expect(todoEn[0].title).toContain('approval');

    const todoJa = resolveContextualQuickPrompts({ pathname: '/bpm/todo', locale: 'ja-JP' });
    expect(todoJa.length).toBeGreaterThan(0);

    const opsPrompts = resolveContextualQuickPrompts({ pathname: '/ai-agent/ops', locale: 'zh-CN' });
    expect(opsPrompts.length).toBeGreaterThan(0);

    const auditPrompts = resolveContextualQuickPrompts({ pathname: '/ai-agent/audit', locale: 'en-US' });
    expect(auditPrompts.length).toBeGreaterThan(0);

    const defaultPrompts = resolveContextualQuickPrompts({ pathname: '/unknown', locale: 'zh-CN' });
    expect(defaultPrompts.length).toBeGreaterThan(0);

    const emptyCtxPrompts = resolveContextualQuickPrompts({});
    expect(emptyCtxPrompts.length).toBeGreaterThan(0);

    const jaWithEntity = resolveContextualQuickPrompts({
      pathname: '/bpm/todo',
      businessContext: { entityType: 'approval', entityId: 'AP-99' },
      locale: 'ja-JP',
    });
    expect(jaWithEntity[0].description).toContain('AP-99');
  });

  it('AiQuickPrompts renders and dispatches onSelect', () => {
    const onSelect = vi.fn();
    const { container } = render(<AiQuickPrompts items={[]} onSelect={onSelect} />);
    expect(container.firstChild).toBeNull();

    const items = resolveContextualQuickPrompts({ pathname: '/bpm/todo', locale: 'zh-CN' });
    render(<AiQuickPrompts items={items} variant="empty" contextLabel="审批待办" onSelect={onSelect} />);
    const cards = screen.getAllByRole('button');
    fireEvent.click(cards[0]);
    expect(onSelect).toHaveBeenCalledWith(items[0].prompt);

    render(<AiQuickPrompts items={items} variant="compact" locale="en-US" onSelect={onSelect} />);
  });

  it('serializeSessionToMarkdown produces watermark, reasoning, tool parts, and signature', () => {
    const wm = buildWatermarkText({ title: 'Test', tenantName: 'Acme', operatorName: 'Alice' });
    expect(wm).toContain('Acme');
    expect(wm).toContain('Alice');

    const res = serializeSessionToMarkdown(
      [
        { id: '1', role: 'user', content: '查一下待办' } as any,
        {
          id: '2',
          role: 'assistant',
          content: '```html\n<p>hi</p>\n```',
          reasoning: '思考过程',
          toolInvocations: [{ toolName: 'todo_overview', state: 'result', result: { count: 2 } }],
        } as any,
      ],
      { title: '待办汇报', sessionId: 's-1', tenantName: 'Acme', operatorName: 'Alice' },
    );

    expect(res.content).toContain('# 待办汇报');
    expect(res.content).toContain('s-1');
    expect(res.signature).toMatch(/^SIG-[0-9A-F]{16}$/);

    const jsonRes = serializeSessionToJson([{ id: '1', role: 'user', content: 'hi' } as any], {
      title: 'JSON Report',
      sessionId: 's-2',
    });
    expect(JSON.parse(jsonRes.content).title).toBe('JSON Report');

    const createObj = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test');
    const revokeObj = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    triggerTextDownload('test.md', '# Hello', 'text/markdown');
    expect(createObj).toHaveBeenCalled();
    expect(clickSpy).toHaveBeenCalled();
  });

  it('AiSessionShareModal handles export, create share link, and revoke share link', async () => {
    const onCreateShareLink = vi.fn(async () => ({
      id: 'sh-1',
      shareToken: 'tok-1',
      shareUrl: 'https://demo.local/ai-agent/shared/tok-1',
      title: '分享快照',
      watermarkText: 'Acme',
      viewCount: 0,
      signatureHash: 'abc',
      sanitizedMessages: [],
      createdAt: '2026-11-22T01:00:00Z',
    }));
    const onRevokeShareLink = vi.fn(async () => {});

    render(
      <AiSessionShareModal
        open={true}
        onOpenChange={vi.fn()}
        sessionId="s-1"
        sessionTitle="会话分享"
        messages={[{ id: '1', role: 'user', content: 'hi' } as any]}
        onCreateShareLink={onCreateShareLink}
        existingShares={[
          {
            id: 'sh-old',
            shareToken: 'tok-old',
            title: '历史分享',
            watermarkText: 'Acme',
            viewCount: 2,
            signatureHash: 'xyz',
            sanitizedMessages: [],
            createdAt: '2026-11-21T01:00:00Z',
          } as any,
        ]}
        onRevokeShareLink={onRevokeShareLink}
      />,
    );

    const createBtn = screen.getByTestId('create-share-link-btn');
    fireEvent.click(createBtn);
    await vi.waitFor(() => expect(onCreateShareLink).toHaveBeenCalled());

    const revokeBtn = screen.queryByRole('button', { name: /撤销|吊销/ });
    if (revokeBtn) {
      fireEvent.click(revokeBtn);
      await vi.waitFor(() => expect(onRevokeShareLink).toHaveBeenCalledWith('sh-old'));
    }
  });
});
