/**
 * Scoped business context mounting, bidirectional state sync, and L1 generative UI card contracts
 *
 * Follows REQ-02-02 (dynamic scoped business context mounting),
 *         REQ-02-03 (bidirectional shared state sync and optimistic concurrency control),
 *         REQ-01-09-L1 (L1 preset interactive business cards)
 */

/**
 * Scoped business context snapshot
 * Mounted on the active page/document and injected into viewport.businessContext for AI requests
 */
export interface BusinessContextSnapshot {
  /** Entity type, e.g. 'approval_document' | 'todo_list' | 'form_draft' */
  entityType: string;
  /** Unique entity identifier, e.g. 'DOC-1024' or 'TASK-88' */
  entityId: string;
  /** Display title */
  title?: string;
  /** Optimistic lock version (incremented on every local or server mutation) */
  version: number;
  /** Business status, e.g. 'pending' | 'in_progress' | 'approved' */
  status?: string;
  /** Current form fields or key document detail dictionary */
  fields: Record<string, unknown>;
  /** Active view filter parameters (e.g. on list or dashboard views) */
  filters?: Record<string, unknown>;
  /** Last updated timestamp (ISO string) */
  updatedAt?: string;
}

/**
 * Business patch field conflict descriptor
 */
export interface BusinessPatchConflict {
  /** Name of the conflicting field */
  field: string;
  /** Latest field value currently held locally by the user/system */
  localValue: unknown;
  /** Stale field value proposed by AI or remote patch */
  incomingValue: unknown;
}

/**
 * Optimistic-lock state patch application result
 */
export interface ApplyBusinessPatchResult {
  /** Whether the patch was successfully applied */
  applied: boolean;
  /** Whether a concurrent version conflict was detected */
  conflict: boolean;
  /** Current latest entity version */
  currentVersion: number;
  /** Base version supplied when submitting the patch */
  baseVersion: number;
  /** Conflicting field details (empty when no conflicts exist) */
  conflicts: BusinessPatchConflict[];
  /** Latest complete field snapshot after applying the patch */
  nextFields?: Record<string, unknown>;
}

/**
 * L1 preset interactive card variant type
 */
export type ApprovalCardVariant = 'approval_decision' | 'risk_warning' | 'todo_filter';

/**
 * L1 approval / decision / filter preset interactive card payload contract
 */
export interface ApprovalActionCardPayload {
  /** Unique card instance identifier */
  cardId: string;
  /** Card variant: approval decision confirmation / compliance risk warning / suggested todo filter */
  variant: ApprovalCardVariant;
  /** Target document/entity identifier */
  entityId: string;
  /** Document or card title */
  title: string;
  /** Applicant name */
  applicant?: string;
  /** Amount involved (if applicable) */
  amount?: number | string;
  /** Current optimistic lock version of the document */
  version?: number;
  /** Core summary or reasoning explanation */
  summary: string;
  /** Risk warning items (primarily for risk_warning) */
  riskItems?: string[];
  /** Suggested approval comment (prefilled into the input) */
  suggestedComment?: string;
  /** Suggested decision action (approve / reject) */
  suggestedAction?: 'approve' | 'reject';
  /** Card terminal/transition state */
  status?: 'pending' | 'approved' | 'rejected' | 'conflict';
  /** Suggested filter parameters (primarily for todo_filter) */
  filterParams?: Record<string, unknown>;
  /** Field-level diff details when a conflict occurs */
  diffs?: BusinessPatchConflict[];
}

/**
 * Streaming UI card annotation protocol payload
 */
export interface AiUiCardAnnotation {
  type: 'ui_card';
  cardType: 'approval_action';
  payload: ApprovalActionCardPayload;
}
