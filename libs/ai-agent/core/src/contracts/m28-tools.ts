/**
 * M28 dynamic tool search, saved workflow orchestration, safe web fetch, and live web search contracts
 * ([REQ-03-13], [REQ-03-15], [REQ-03-16], [REQ-03-17])
 */

export const AI_WEB_SEARCH_PROVIDER_TOKEN = Symbol('AI_WEB_SEARCH_PROVIDER_TOKEN');
export const AI_HTTP_TOOL_OPTIONS_TOKEN = Symbol('AI_HTTP_TOOL_OPTIONS_TOKEN');
export const AI_TOOL_SEARCH_OPTIONS_TOKEN = Symbol('AI_TOOL_SEARCH_OPTIONS_TOKEN');

// ==================== REQ-03-13: Dynamic Tool Semantic Search ====================

export interface ToolSearchCandidate {
  name: string;
  label?: string;
  description?: string;
  tags?: string[];
  parameterNames?: string[];
  alwaysInclude?: boolean;
}

export interface ToolSearchOptions {
  topK?: number;
  autoActivateThreshold?: number;
  minScore?: number;
  alwaysIncludeNames?: string[];
  preserveToolNames?: string[];
  forceActivate?: boolean;
}

export interface ToolSearchScoreItem {
  name: string;
  score: number;
  matchedTerms: string[];
}

export interface ToolSearchResult {
  selectedNames: string[];
  scores: ToolSearchScoreItem[];
  totalCandidates: number;
  prunedCount: number;
  activated: boolean;
}

// ==================== REQ-03-15: Saved Business Workflow Orchestration ====================

export type WorkflowStepState =
  | 'pending'
  | 'running'
  | 'completed'
  | 'failed'
  | 'waiting_approval'
  | 'skipped';

export interface WorkflowNodeRuntime {
  workflowId: string;
  runId: string;
  currentState: string;
  approvedNodes: Set<string>;
}

export interface WorkflowNodeDefinition<TContext extends Record<string, any> = Record<string, any>> {
  id: string;
  label: string;
  guard?: (ctx: TContext) => boolean | Promise<boolean>;
  execute: (
    ctx: TContext,
    runtime: WorkflowNodeRuntime,
  ) => Promise<Partial<TContext> | void>;
  next?: string | ((ctx: TContext) => string | null);
  onError?: 'fail' | 'skip' | string;
  requiresApproval?: boolean;
}

export interface WorkflowDefinition<TContext extends Record<string, any> = Record<string, any>> {
  id: string;
  name: string;
  version: string;
  description?: string;
  initialState: string;
  maxTransitions?: number;
  nodes: Record<string, WorkflowNodeDefinition<TContext>>;
}

export interface WorkflowStepRecord {
  nodeId: string;
  label: string;
  state: WorkflowStepState;
  startedAt: string;
  completedAt: string;
  durationMs: number;
  outputPatch?: Record<string, any>;
  errorMessage?: string;
}

export interface WorkflowExecutionTrace {
  workflowId: string;
  runId: string;
  status: 'completed' | 'failed' | 'waiting_approval';
  currentState: string;
  visitedStates: string[];
  steps: WorkflowStepRecord[];
  context: Record<string, any>;
  errorMessage?: string;
  durationMs: number;
}

// ==================== REQ-03-16 & REQ-03-17: Safe Web Fetch & Live Search ====================

export interface UniversalHttpToolOptions {
  defaultTimeoutMs?: number;
  maxResponseBytes?: number;
  maxOutputChars?: number;
  allowedDomains?: string[];
  allowWriteMethods?: boolean;
}

export interface WebSearchResultItem {
  index: number;
  title: string;
  url: string;
  snippet: string;
  source?: string;
  publishedDate?: string;
  score?: number;
}

export interface WebSearchCitationItem {
  index: number;
  title: string;
  url: string;
}

export interface WebSearchResponse {
  query: string;
  provider: string;
  results: WebSearchResultItem[];
  citations: WebSearchCitationItem[];
  citationPromptHint?: string;
  degraded?: boolean;
  degradedReason?: string;
  fallbackHint?: string;
  durationMs: number;
}

export interface AiWebSearchProvider {
  readonly providerName: string;
  search(
    query: string,
    opts: {
      maxResults: number;
      timeoutMs: number;
      signal?: AbortSignal;
      locale?: string;
    },
  ): Promise<WebSearchResultItem[]>;
}
