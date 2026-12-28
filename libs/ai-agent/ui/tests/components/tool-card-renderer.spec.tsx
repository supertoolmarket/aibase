import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { TaskStatus } from '@supertoolmarket/ai-agent-core';
import {
  ToolStateCard,
  ToolCardRendererProvider,
  type ToolCardBodyRenderer,
} from '../../src';

describe('ToolCardRendererProvider & ToolStateCard custom body slot', () => {
  const MockCustomBody: ToolCardBodyRenderer = ({
    locale,
    args,
    isWaitingApproval,
    isTicketExpired,
    showRawArgs,
    onToggleRawArgs,
    onApplyModifiedArgs,
  }) => (
    <div data-testid="mock-custom-body">
      <div data-testid="mock-custom-summary">
        title={String(args?.title ?? '')};expired={String(isTicketExpired)};waiting={String(isWaitingApproval)};locale={String(locale ?? '')}
      </div>
      <button type="button" data-testid="mock-toggle-raw" onClick={onToggleRawArgs}>
        {showRawArgs ? 'hide-raw' : 'show-raw'}
      </button>
      <button
        type="button"
        data-testid="mock-save-btn"
        onClick={() => void onApplyModifiedArgs({ ...args, title: 'Edited via Modal' })}
      >
        save-modal
      </button>
      <button
        type="button"
        data-testid="mock-approve-btn"
        onClick={() =>
          void onApplyModifiedArgs({ ...args, title: 'Approved via Modal' }, { approve: true })
        }
      >
        approve-modal
      </button>
    </div>
  );

  it('dispatches custom renderer from provider and hides raw JSON until toggled', () => {
    render(
      <ToolCardRendererProvider renderers={{ bpmn_start_process: MockCustomBody }}>
        <ToolStateCard
          toolName="bpmn_start_process"
          status={TaskStatus.WAITING_APPROVAL}
          proposalVersion={1}
          args={{ processKeyOrId: 'leave_demo', title: 'Initial Leave' }}
          onApprove={vi.fn()}
          onReject={vi.fn()}
          onRefreshTicket={vi.fn()}
        />
      </ToolCardRendererProvider>,
    );

    expect(screen.getByTestId('mock-custom-body')).toBeTruthy();
    expect(screen.getByTestId('mock-custom-summary').textContent).toContain('title=Initial Leave');
    // Raw JSON args and raw edit button stay hidden until toggled.
    expect(screen.queryByText('调用入参')).toBeNull();
    expect(screen.queryByTestId('hitl-edit-args-btn')).toBeNull();

    // Streamlined HITL footer keeps confirm/cancel verbs and hides ticket clutter in normal state.
    expect(screen.getByTestId('hitl-approve-btn').textContent).toContain('确认发起');
    expect(screen.getByTestId('hitl-reject-btn').textContent).toContain('取消');
    expect(screen.queryByTestId('hitl-refresh-ticket-btn')).toBeNull();
    expect(screen.queryByTestId('hitl-reject-reason-input')).toBeNull();

    // Toggle raw JSON on.
    fireEvent.click(screen.getByTestId('mock-toggle-raw'));
    expect(screen.getByText('调用入参')).toBeTruthy();
    expect(screen.getByTestId('hitl-edit-args-btn')).toBeTruthy();

    // Toggle raw JSON off.
    fireEvent.click(screen.getByTestId('mock-toggle-raw'));
    expect(screen.queryByText('调用入参')).toBeNull();
    expect(screen.queryByTestId('hitl-edit-args-btn')).toBeNull();
  });

  it('wires onApplyModifiedArgs to onRefreshTicket/onApprove and preserves edited draftArgs', async () => {
    const onRefreshTicket = vi.fn().mockResolvedValue(undefined);
    const onApprove = vi.fn().mockResolvedValue(undefined);

    render(
      <ToolCardRendererProvider renderers={{ bpmn_start_process: MockCustomBody }}>
        <ToolStateCard
          toolName="bpmn_start_process"
          status={TaskStatus.WAITING_APPROVAL}
          proposalVersion={2}
          args={{ processKeyOrId: 'leave_demo', title: 'Initial' }}
          onApprove={onApprove}
          onRefreshTicket={onRefreshTicket}
        />
      </ToolCardRendererProvider>,
    );

    fireEvent.click(screen.getByTestId('mock-save-btn'));
    await waitFor(() => {
      expect(onRefreshTicket).toHaveBeenCalledWith({
        processKeyOrId: 'leave_demo',
        title: 'Edited via Modal',
      });
    });

    // Main footer approve button uses the updated draftArgs from the custom body.
    fireEvent.click(screen.getByTestId('hitl-approve-btn'));
    await waitFor(() => {
      expect(onApprove).toHaveBeenCalledWith({
        processKeyOrId: 'leave_demo',
        title: 'Edited via Modal',
      });
    });

    fireEvent.click(screen.getByTestId('mock-approve-btn'));
    await waitFor(() => {
      expect(onApprove).toHaveBeenCalledWith({
        processKeyOrId: 'leave_demo',
        title: 'Approved via Modal',
      });
    });
  });

  it('preserves expired notice alongside custom body renderer', () => {
    const onRegenerate = vi.fn();
    render(
      <ToolCardRendererProvider renderers={{ bpmn_start_process: MockCustomBody }}>
        <ToolStateCard
          toolName="bpmn_start_process"
          status={TaskStatus.WAITING_APPROVAL}
          ticketExpiresAt={Date.now() - 10_000}
          args={{ processKeyOrId: 'leave_demo', title: 'Expired Leave' }}
          onApprove={vi.fn()}
          onRegenerate={onRegenerate}
        />
      </ToolCardRendererProvider>,
    );

    expect(screen.getByTestId('mock-custom-summary').textContent).toContain('expired=true');
    expect(screen.getByTestId('hitl-expired-notice')).toBeTruthy();
    expect(screen.getByTestId('hitl-regenerate-btn')).toBeTruthy();
    expect(screen.queryByTestId('hitl-approve-btn')).toBeNull();
  });

  it('forwards locale to custom body renderer and translates footer verbs', () => {
    render(
      <ToolCardRendererProvider renderers={{ bpmn_start_process: MockCustomBody }}>
        <ToolStateCard
          toolName="bpmn_start_process"
          locale="en-US"
          status={TaskStatus.WAITING_APPROVAL}
          args={{ processKeyOrId: 'leave_demo', title: 'Leave Request' }}
          onApprove={vi.fn()}
          onReject={vi.fn()}
        />
      </ToolCardRendererProvider>,
    );

    expect(screen.getByTestId('mock-custom-summary').textContent).toContain('locale=en-US');
    expect(screen.getByTestId('hitl-approve-btn').textContent).toContain('Confirm & Start');
    expect(screen.getByTestId('hitl-reject-btn').textContent).toContain('Cancel');
  });

  it('falls back to L0 raw JSON view for unregistered tools', () => {
    render(
      <ToolCardRendererProvider renderers={{ bpmn_start_process: MockCustomBody }}>
        <ToolStateCard
          toolName="other_tool"
          status={TaskStatus.WAITING_APPROVAL}
          args={{ foo: 'bar' }}
          onApprove={vi.fn()}
        />
      </ToolCardRendererProvider>,
    );

    expect(screen.queryByTestId('mock-custom-body')).toBeNull();
    expect(screen.getByText('调用入参')).toBeTruthy();
    expect(screen.getByTestId('hitl-edit-args-btn')).toBeTruthy();
  });
});
