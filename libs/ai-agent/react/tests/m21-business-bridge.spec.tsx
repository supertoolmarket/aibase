import React, { useState } from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import {
  AiBusinessBridgeProvider,
  useBusinessBridge,
  useActiveBusinessContext,
  useBusinessBridgeContext,
  detectVersionConflict,
} from '../src/hooks/useBusinessBridge';

function DocumentViewer({
  docId,
  initialVersion,
  initialFields,
}: {
  docId: string;
  initialVersion: number;
  initialFields: Record<string, unknown>;
}) {
  const [version, setVersion] = useState(initialVersion);
  const [fields, setFields] = useState(initialFields);

  const { applyPatch, updateActiveFields } = useBusinessBridge({
    entityType: 'approval_document',
    entityId: docId,
    title: `审批单据 ${docId}`,
    version,
    status: 'pending',
    fields,
  });

  return (
    <div>
      <button
        data-testid="local-edit-btn"
        onClick={() => {
          setVersion((v) => v + 1);
          setFields((f) => ({ ...f, amount: 9500, reason: '本地人工调高金额' }));
          updateActiveFields?.({ amount: 9500, reason: '本地人工调高金额' });
        }}
      >
        Local Edit
      </button>
      <button
        data-testid="ai-patch-v2-btn"
        onClick={async () => {
          const res = await applyPatch?.({ amount: 8000, comment: 'AI 建议核准' }, 2);
          (window as any).__lastPatchResult = res;
        }}
      >
        AI Patch v2
      </button>
    </div>
  );
}

function ActiveContextInspector() {
  const active = useActiveBusinessContext();
  return (
    <div data-testid="active-ctx">
      {active ? `${active.entityId}:v${active.version}:${JSON.stringify(active.fields)}` : 'EMPTY'}
    </div>
  );
}

describe('M21 useBusinessBridge 局部业务上下文挂载与乐观锁并发冲突控制', () => {
  it('1. 业务组件挂载单据 #1024 (version: 2) 后实时读取完整字段，卸载后干净清空', () => {
    function Harness() {
      const [mounted, setMounted] = useState(true);
      return (
        <AiBusinessBridgeProvider>
          <ActiveContextInspector />
          <button data-testid="unmount-btn" onClick={() => setMounted(false)}>
            Unmount
          </button>
          {mounted && (
            <DocumentViewer
              docId="#1024"
              initialVersion={2}
              initialFields={{ amount: 5000, applicant: '张三' }}
            />
          )}
        </AiBusinessBridgeProvider>
      );
    }

    render(<Harness />);
    expect(screen.getByTestId('active-ctx').textContent).toContain('#1024:v2');
    expect(screen.getByTestId('active-ctx').textContent).toContain('"amount":5000');

    fireEvent.click(screen.getByTestId('unmount-btn'));
    expect(screen.getByTestId('active-ctx').textContent).toBe('EMPTY');
  });

  it('2. 版本号一致 (baseVersion === 2) 时 applyPatch 成功更新并递增版本至 3', async () => {
    render(
      <AiBusinessBridgeProvider>
        <ActiveContextInspector />
        <DocumentViewer
          docId="#1024"
          initialVersion={2}
          initialFields={{ amount: 5000, applicant: '张三' }}
        />
      </AiBusinessBridgeProvider>,
    );

    await act(async () => {
      fireEvent.click(screen.getByTestId('ai-patch-v2-btn'));
    });

    const result = (window as any).__lastPatchResult;
    expect(result.applied).toBe(true);
    expect(result.conflict).toBe(false);
    expect(result.currentVersion).toBe(3);
    expect(result.conflicts).toEqual([]);
    expect(screen.getByTestId('active-ctx').textContent).toContain('#1024:v3');
    expect(screen.getByTestId('active-ctx').textContent).toContain('"amount":8000');
  });

  it('3. 版本号冲突 (本地已升至 3，AI 仍携带 baseVersion: 2) 时拒绝脏覆盖，精准返回冲突字段差异清单', async () => {
    const currentSnapshot = {
      entityType: 'approval_document',
      entityId: '#1024',
      version: 3,
      fields: { amount: 9500, reason: '本地人工调高金额', applicant: '张三' },
    };

    const res = detectVersionConflict(
      currentSnapshot,
      { amount: 8000, reason: 'AI 建议批复', applicant: '张三' },
      2,
    );

    expect(res.applied).toBe(false);
    expect(res.conflict).toBe(true);
    expect(res.currentVersion).toBe(3);
    expect(res.baseVersion).toBe(2);
    expect(res.conflicts).toHaveLength(2);
    expect(res.conflicts).toEqual(
      expect.arrayContaining([
        { field: 'amount', localValue: 9500, incomingValue: 8000 },
        { field: 'reason', localValue: '本地人工调高金额', incomingValue: 'AI 建议批复' },
      ]),
    );
  });

  it('4. 跨单据切换 (Doc A -> Doc B) 时，旧单据清理不得清除新单据注册的回调', async () => {
    let docBApplied = false;
    let docBRefreshed = false;

    function DocPanel({ docId }: { docId: string }) {
      useBusinessBridge({
        entityType: 'approval_document',
        entityId: docId,
        version: 1,
        fields: { docId },
        onApplyPatch: async () => {
          if (docId === 'DOC-B') docBApplied = true;
          return { applied: true, conflict: false, currentVersion: 2, baseVersion: 1, conflicts: [] };
        },
        onRefreshLatest: async () => {
          if (docId === 'DOC-B') docBRefreshed = true;
        },
      });
      return null;
    }

    function TriggerButtons() {
      const bridge = useBusinessBridgeContext();
      return (
        <div>
          <button
            data-testid="trigger-apply"
            onClick={() => bridge?.applyPatch({ ok: true }, 1)}
          />
          <button
            data-testid="trigger-refresh"
            onClick={() => bridge?.refreshLatest()}
          />
        </div>
      );
    }

    function SwitchHarness() {
      const [docId, setDocId] = useState('DOC-A');
      return (
        <AiBusinessBridgeProvider>
          <DocPanel key={docId} docId={docId} />
          <TriggerButtons />
          <button data-testid="switch-b" onClick={() => setDocId('DOC-B')} />
        </AiBusinessBridgeProvider>
      );
    }

    render(<SwitchHarness />);
    fireEvent.click(screen.getByTestId('switch-b'));

    await act(async () => {
      fireEvent.click(screen.getByTestId('trigger-apply'));
      fireEvent.click(screen.getByTestId('trigger-refresh'));
    });

    expect(docBApplied).toBe(true);
    expect(docBRefreshed).toBe(true);
  });
});
