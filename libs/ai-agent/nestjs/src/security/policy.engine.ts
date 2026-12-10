import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  AI_SECURITY_OPTIONS_TOKEN,
  AI_SECURITY_POLICY_PROVIDER_TOKEN,
  BusinessException,
  ErrorCode,
  type AiSecurityModuleConfig,
  type AiSecurityPolicyProvider,
  type PolicyCondition,
  type PolicyDecision,
  type PolicyEvaluationContext,
  type SecurityPolicyRule,
} from '@supertoolmarket/ai-agent-core';

export const DEFAULT_MAX_SINGLE_AMOUNT = 50_000;

export function createDefaultBuiltinPolicyRules(
  maxSingleAmount: number = DEFAULT_MAX_SINGLE_AMOUNT,
): SecurityPolicyRule[] {
  return [
    {
      id: 'builtin_max_single_amount',
      name: '单笔金额硬上限防护',
      toolNames: ['*'],
      condition: {
        or: [
          { field: 'amount', op: 'gt', value: maxSingleAmount },
          { field: 'totalAmount', op: 'gt', value: maxSingleAmount },
          { field: 'paymentAmount', op: 'gt', value: maxSingleAmount },
        ],
      },
      action: 'deny',
      reasonTemplate: `单笔操作金额超出安全硬限制（最大允许 ${maxSingleAmount}），已由确定性策略引擎硬拒绝`,
      enabled: true,
      builtin: true,
    },
  ];
}

function getFieldByPath(obj: Record<string, any> | undefined, fieldPath: string): unknown {
  if (!obj || typeof obj !== 'object') return undefined;
  const parts = fieldPath.split('.');
  let current: any = obj;
  for (const part of parts) {
    if (current === null || current === undefined || typeof current !== 'object') {
      return undefined;
    }
    current = current[part];
  }
  return current;
}

function toFiniteNumber(val: unknown): number | null {
  if (typeof val === 'number') {
    return Number.isFinite(val) ? val : null;
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function evaluateCondition(condition: PolicyCondition, args: Record<string, any>): boolean {
  if ('and' in condition) {
    return Array.isArray(condition.and) && condition.and.every((c) => evaluateCondition(c, args));
  }
  if ('or' in condition) {
    return Array.isArray(condition.or) && condition.or.some((c) => evaluateCondition(c, args));
  }

  const actual = getFieldByPath(args, condition.field);
  const expected = condition.value;

  switch (condition.op) {
    case 'gt': {
      const a = toFiniteNumber(actual);
      const b = toFiniteNumber(expected);
      return a !== null && b !== null && a > b;
    }
    case 'gte': {
      const a = toFiniteNumber(actual);
      const b = toFiniteNumber(expected);
      return a !== null && b !== null && a >= b;
    }
    case 'lt': {
      const a = toFiniteNumber(actual);
      const b = toFiniteNumber(expected);
      return a !== null && b !== null && a < b;
    }
    case 'lte': {
      const a = toFiniteNumber(actual);
      const b = toFiniteNumber(expected);
      return a !== null && b !== null && a <= b;
    }
    case 'eq':
      return actual === expected;
    case 'neq':
      return actual !== expected;
    case 'in':
      return Array.isArray(expected) && expected.includes(actual);
    case 'not_in':
      return Array.isArray(expected) && !expected.includes(actual);
    case 'regex':
      if (typeof actual !== 'string') return false;
      try {
        const re = expected instanceof RegExp ? expected : new RegExp(String(expected));
        return re.test(actual);
      } catch {
        return false;
      }
    default:
      return false;
  }
}

function matchesToolName(ruleToolNames: string[], toolName: string): boolean {
  if (!Array.isArray(ruleToolNames) || ruleToolNames.length === 0) return false;
  return ruleToolNames.some((pattern) => {
    if (pattern === '*') return true;
    if (pattern.endsWith('*')) {
      return toolName.startsWith(pattern.slice(0, -1));
    }
    return pattern === toolName;
  });
}

@Injectable()
export class PolicyEngineService {
  private readonly builtinRules: SecurityPolicyRule[];

  constructor(
    @Optional()
    @Inject(AI_SECURITY_OPTIONS_TOKEN)
    private readonly securityConfig?: AiSecurityModuleConfig,
    @Optional()
    @Inject(AI_SECURITY_POLICY_PROVIDER_TOKEN)
    private readonly policyProvider?: AiSecurityPolicyProvider,
  ) {
    const maxAmount =
      typeof securityConfig?.policy?.maxSingleAmount === 'number'
        ? securityConfig.policy.maxSingleAmount
        : DEFAULT_MAX_SINGLE_AMOUNT;
    this.builtinRules = createDefaultBuiltinPolicyRules(maxAmount);
  }

  async getEffectiveRules(tenantId?: string): Promise<SecurityPolicyRule[]> {
    const configuredRules = Array.isArray(this.securityConfig?.policy?.rules)
      ? this.securityConfig.policy.rules
      : [];
    const providerRules = this.policyProvider
      ? await this.policyProvider.getRules(tenantId)
      : [];
    // 内置硬规则优先级最高，禁止被外部规则覆盖放行
    return [...this.builtinRules, ...configuredRules, ...(providerRules || [])];
  }

  async evaluate(ctx: PolicyEvaluationContext): Promise<PolicyDecision> {
    const rules = await this.getEffectiveRules(ctx.tenantId);
    const args = ctx.args && typeof ctx.args === 'object' ? ctx.args : {};

    for (const rule of rules) {
      if (!rule || rule.enabled === false) continue;
      if (!matchesToolName(rule.toolNames, ctx.toolName)) continue;

      if (evaluateCondition(rule.condition, args)) {
        return {
          allowed: false,
          action: rule.action,
          matchedRule: rule,
          reason: rule.reasonTemplate,
        };
      }
    }

    return {
      allowed: true,
      action: 'allow',
    };
  }

  async assertAllowed(ctx: PolicyEvaluationContext): Promise<void> {
    const decision = await this.evaluate(ctx);
    if (!decision.allowed) {
      throw new BusinessException(
        ErrorCode.AI_POLICY_VIOLATION,
        decision.reason || `Tool [${ctx.toolName}] rejected by security policy`,
        {
          hardGate: true,
          toolName: ctx.toolName,
          ruleId: decision.matchedRule?.id,
          ruleName: decision.matchedRule?.name,
          policyAction: decision.action,
        },
      );
    }
  }
}
