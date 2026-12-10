import { describe, it, expect, vi } from 'vitest';
import { BudgetEnforcerService } from '../../src/quota/budget-enforcer.service';
import { OtelTracingService, InMemoryAiOpsTraceProvider } from '../../src/telemetry/otel-tracing';
import { SkillRegistryService } from '../../src/skills/skill-registry.service';

describe('v0.34 Deep Branches (Budget, Multi-step Trace, Role-filtered Custom Skills)', () => {
  it('emits single budget_warning in 80-99.9% band and blocks at >=100% hard cap', async () => {
    const auditLogs: any[] = [];
    const auditService = {
      recordBestEffort: vi.fn(async (_ctx, log) => {
        auditLogs.push(log);
      }),
    };
    let spent = 85;
    const quotaService = {
      getUsageSnapshot: vi.fn(async () => ({
        quota: {
          monthlyBudgetCny: 100,
          budgetWarnRatio: 0.8,
          budgetHardCapEnabled: true,
        },
        estimatedMonthlyCostCny: spent,
      })),
    };
    const enforcer = new BudgetEnforcerService(quotaService as any, auditService as any);
    const ctx = { tenantId: 't1', memberId: 'm1' };

    const warn1 = await enforcer.evaluateBudget(ctx);
    expect(warn1.status).toBe('warning');
    const warn2 = await enforcer.evaluateBudget(ctx);
    expect(warn2.status).toBe('warning');
    // budget_warning_triggered audit deduplicated in same month
    expect(auditLogs.filter((l) => l.eventType === 'budget_warning_triggered').length).toBeLessThanOrEqual(1);

    spent = 120;
    const hard = await enforcer.evaluateBudget(ctx);
    expect(hard.status).toBe('exceeded');
    expect(hard.allowed).toBe(false);
  });

  it('upserts multi-step trace under same traceId without duplicating records', async () => {
    const prov = new InMemoryAiOpsTraceProvider();
    const otel = new OtelTracingService(prov);
    otel.setSampleRate(1);
    const ctx = { tenantId: 't1', memberId: 'm1' };

    const b1 = otel.startTrace(ctx, { traceId: 'trace-multi-1', sessionId: 's1', modelId: 'deepseek-chat' });
    b1.startSpan('llm', 'step-1').end('ok');
    await otel.finishAndPersist(ctx, b1, { status: 'ok', promptTokens: 10, completionTokens: 5, forceSample: true });

    const b2 = otel.startTrace(ctx, { traceId: 'trace-multi-1', sessionId: 's1', modelId: 'deepseek-chat' });
    b2.startSpan('tool', 'step-2').end('ok');
    await otel.finishAndPersist(ctx, b2, { status: 'ok', promptTokens: 20, completionTokens: 15, forceSample: true });

    const list = await prov.listTraces(ctx, {});
    expect(list.filter((r) => r.traceId === 'trace-multi-1')).toHaveLength(1);
  });

  it('filters custom skills by allowedRoleCodes against user roles', async () => {
    const customSkillProvider = {
      listCustomSkills: vi.fn(async () => [
        {
          id: 'cs-hr',
          name: 'HR Only',
          description: 'hr',
          instructionPrompt: 'hr prompt',
          triggerKeywords: ['hr'],
          allowedRoleCodes: ['HR_ADMIN'],
          status: 'published',
          defaultEnabled: true,
          defaultPolicy: 'optional',
        },
        {
          id: 'cs-all',
          name: 'All Roles',
          description: 'all',
          instructionPrompt: 'all prompt',
          triggerKeywords: ['all'],
          allowedRoleCodes: [],
          status: 'published',
          defaultEnabled: true,
          defaultPolicy: 'optional',
        },
      ]),
    };
    const policyProvider = {
      listTenantPolicies: vi.fn(async () => []),
      listUserPreferences: vi.fn(async () => []),
    };
    const registry = new SkillRegistryService(undefined, policyProvider as any, customSkillProvider as any);
    const empSkills = await registry.resolveEffectiveSkills(
      { tenantId: 't1', memberId: 'm1' },
      undefined,
      { roleCodes: ['EMPLOYEE'] },
    );
    expect(empSkills.map((s) => s.id)).toContain('cs-all');
    expect(empSkills.map((s) => s.id)).not.toContain('cs-hr');

    const hrSkills = await registry.resolveEffectiveSkills(
      { tenantId: 't1', memberId: 'm1' },
      undefined,
      { roleCodes: ['HR_ADMIN'] },
    );
    expect(hrSkills.map((s) => s.id)).toContain('cs-hr');
  });
});
