import { describe, expect, it, vi } from 'vitest';
import { BusinessException, ErrorCode } from '@supertoolmarket/ai-agent-core';
import { WorkflowEngineService } from '../../src/workflows/workflow-engine.service';

describe('WorkflowEngineService', () => {
  it('validates registration, executes multi-step branching workflow, and pauses/resumes on HITL approval', async () => {
    const auditService = { recordBestEffort: vi.fn(async () => {}) };
    const engine = new WorkflowEngineService(auditService as any);

    expect(() => engine.registerWorkflow({ id: '', initialState: 'a', nodes: {} } as any)).toThrow(
      BusinessException,
    );

    engine.registerWorkflow({
      id: 'wf-approve',
      name: 'Approval Flow',
      initialState: 'prepare',
      nodes: {
        prepare: {
          id: 'prepare',
          label: 'Prepare',
          execute: async (ctx) => ({ amount: (ctx.amount || 0) + 10 }),
          next: (ctx) => (ctx.amount > 100 ? 'approve' : 'done'),
        },
        approve: {
          id: 'approve',
          label: 'Manager Approval',
          requiresApproval: true,
          execute: async () => ({ approved: true }),
          next: 'done',
        },
        done: {
          id: 'done',
          label: 'Done',
          execute: async () => ({ finished: true }),
        },
      },
    });

    expect(engine.getWorkflow('wf-approve')).toBeDefined();
    expect(engine.listWorkflows()).toHaveLength(1);

    // Branch 1: <= 100 completes directly
    const fastTrace = await engine.executeWorkflow('wf-approve', { amount: 50 });
    expect(fastTrace.status).toBe('completed');
    expect(fastTrace.context.finished).toBe(true);

    // Branch 2: > 100 pauses at waiting_approval, then resumes
    const paused = await engine.executeWorkflow(
      'wf-approve',
      { amount: 200 },
      { auditContext: { tenantId: 't1', memberId: 'm1' } },
    );
    expect(paused.status).toBe('waiting_approval');
    expect(paused.currentState).toBe('approve');

    const resumed = await engine.resumeWorkflow(paused, { approveNodeId: 'approve' });
    expect(resumed.status).toBe('completed');
    expect(resumed.context.approved).toBe(true);
    expect(resumed.context.finished).toBe(true);

    // Resuming non-paused trace returns as-is
    expect(await engine.resumeWorkflow(resumed, { approveNodeId: 'approve' })).toEqual(resumed);
  });

  it('handles missing workflow, guard rejection, missing next state, maxTransitions, and execution failure', async () => {
    const engine = new WorkflowEngineService();

    await expect(engine.executeWorkflow('missing', {})).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });

    engine.registerWorkflow({
      id: 'wf-guard-fail',
      name: 'Guard Fail',
      initialState: 's1',
      nodes: {
        s1: {
          id: 's1',
          label: 'Guarded',
          guard: () => false,
          execute: async () => ({}),
        },
      },
    });
    const guardTrace = await engine.executeWorkflow('wf-guard-fail', {});
    expect(guardTrace.status).toBe('failed');
    expect(guardTrace.steps[0].state).toBe('skipped');

    engine.registerWorkflow({
      id: 'wf-loop',
      name: 'Loop',
      initialState: 's1',
      maxTransitions: 2,
      nodes: {
        s1: { id: 's1', label: 'S1', execute: async () => ({}), next: 's1' },
      },
    });
    const loopTrace = await engine.executeWorkflow('wf-loop', {});
    expect(loopTrace.status).toBe('failed');
    expect(loopTrace.errorMessage).toContain('exceeded maxTransitions');

    engine.registerWorkflow({
      id: 'wf-missing-state',
      name: 'Missing Next',
      initialState: 's1',
      nodes: {
        s1: { id: 's1', label: 'S1', execute: async () => ({}), next: 'ghost' },
      },
    });
    const missingTrace = await engine.executeWorkflow('wf-missing-state', {});
    expect(missingTrace.status).toBe('failed');
    expect(missingTrace.errorMessage).toContain('not found');

    engine.registerWorkflow({
      id: 'wf-err',
      name: 'Error Node',
      initialState: 's1',
      nodes: {
        s1: {
          id: 's1',
          label: 'Fail',
          execute: async () => {
            throw new Error('step boom');
          },
        },
      },
    });
    const errTrace = await engine.executeWorkflow('wf-err', {});
    expect(errTrace.status).toBe('failed');
    expect(errTrace.steps[0].errorMessage).toBe('step boom');
  });
});
