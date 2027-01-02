import type { AiStorageRequestContext } from './storage';

/**
 * M15 security boundary protection, PII redaction, policy engine, and outbound sandbox contracts
 */

export type PiiCategory =
  | 'id_card'
  | 'phone'
  | 'bank_card'
  | 'email'
  | 'credential';

export interface PiiMaskerOptions {
  enabled?: boolean;
  categories?: PiiCategory[];
  luhnCheckBankCard?: boolean;
}

export interface PiiMaskResult<T = unknown> {
  masked: T;
  maskedCount: number;
  categories: PiiCategory[];
}

export type PromptGuardAction = 'allow' | 'sanitize' | 'block';

export interface PromptGuardMatch {
  ruleId: string;
  category: string;
  severity: 'high' | 'medium';
  snippet?: string;
}

export interface PromptGuardResult {
  allowed: boolean;
  action: PromptGuardAction;
  sanitizedText: string;
  matches: PromptGuardMatch[];
  reason?: string;
}

export interface PromptGuardOptions {
  enabled?: boolean;
  mode?: 'block' | 'sanitize';
  delimiterBoundary?: boolean;
}

export type PolicyConditionOperator =
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'eq'
  | 'neq'
  | 'in'
  | 'not_in'
  | 'regex';

export type PolicyCondition =
  | {
      field: string;
      op: PolicyConditionOperator;
      value: unknown;
    }
  | {
      and: PolicyCondition[];
    }
  | {
      or: PolicyCondition[];
    };

export interface SecurityPolicyRule {
  id: string;
  name: string;
  toolNames: string[];
  condition: PolicyCondition;
  action: 'deny' | 'require_hitl';
  reasonTemplate: string;
  enabled: boolean;
  builtin?: boolean;
}

export interface PolicyEvaluationContext {
  tenantId?: string;
  memberId?: string;
  toolName: string;
  args: Record<string, any>;
  executionMode?: string;
  isWriteOperation?: boolean;
}

export interface PolicyDecision {
  allowed: boolean;
  action: 'allow' | 'deny' | 'require_hitl';
  matchedRule?: SecurityPolicyRule;
  reason?: string;
}

export interface AiSecurityPolicyProvider {
  getRules(tenantId?: string): SecurityPolicyRule[] | Promise<SecurityPolicyRule[]>;
}

export const AI_SECURITY_POLICY_PROVIDER_TOKEN = Symbol('AI_SECURITY_POLICY_PROVIDER_TOKEN');

export interface SafeFetchOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string | Buffer | Uint8Array;
  timeoutMs?: number;
  maxResponseBytes?: number;
  truncateOnMaxBytes?: boolean;
  maxRedirects?: number;
  allowedPorts?: number[];
  allowedHosts?: string[];
  blockedHosts?: string[];
  allowHttp?: boolean;
  signal?: AbortSignal;
  auditContext?: AiStorageRequestContext;
  traceId?: string;
}

export interface SafeFetchResponse {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  url: string;
  body: Buffer;
  text: () => string;
  json: <T = any>() => T;
}

export interface AiSecurityModuleConfig {
  pii?: PiiMaskerOptions;
  promptGuard?: PromptGuardOptions;
  policy?: {
    rules?: SecurityPolicyRule[];
    maxSingleAmount?: number;
  };
  safeFetch?: {
    allowedPorts?: number[];
    allowedHosts?: string[];
    blockedHosts?: string[];
    timeoutMs?: number;
    maxResponseBytes?: number;
    maxRedirects?: number;
  };
}

export const AI_SECURITY_OPTIONS_TOKEN = Symbol('AI_SECURITY_OPTIONS_TOKEN');
