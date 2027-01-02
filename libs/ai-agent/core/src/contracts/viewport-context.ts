import type { PageActionManifest } from '../manifest/page-action.interface';
import type { BusinessContextSnapshot } from './business-bridge';

/**
 * Viewport and active page context payload contract
 */
export interface ViewportContextPayload {
  /** Page pathname, e.g. /approval/todo */
  pathname: string;
  /** Full URL or relative path including query/hash (allowlist-sanitized) */
  fullUrl?: string;
  /** Filtered safe query string, e.g. ?taskId=1001&category=urgent */
  search?: string;
  /** Allowlist-filtered hash fragment, e.g. #step-2 */
  hash?: string;
  /** Page title from document.title or navigation menu */
  title?: string;
  /** Matched route pattern, e.g. /approval/:category */
  matchedRoute?: string;
  /** Route parameter map, e.g. { category: 'todo' } */
  params?: Record<string, string>;
  /** Active tenant ID selected by the user */
  tenantId?: string;
  /** Active page actions currently mounted in the viewport */
  pageActions?: PageActionManifest[];
  /** Custom business metadata map (sanitized and truncated under hard limits) */
  metadata?: Record<string, any>;
  /** Scoped business context snapshot (M21 REQ-02-02) with active document, version, and field state */
  businessContext?: BusinessContextSnapshot;
  /** Capture timestamp (ISO string or epoch milliseconds) */
  timestamp: string | number;
}

/**
 * Viewport context sanitization configuration options
 */
export interface ViewportContextOptions {
  /** Max length per metadata field to prevent oversized injection (default: 256) */
  maxMetadataFieldLength?: number;
  /** Max number of metadata fields allowed (default: 20) */
  maxMetadataKeysCount?: number;
  /** Hard upper bound on serialized metadata length (default: 2048) */
  maxTotalMetadataLength?: number;
  /** Allowlist of safe query parameters to preserve (defaults include taskId, page, category, tab, etc.) */
  allowedQueryKeys?: string[];
}

/**
 * Default allowlist of safe business query parameters
 */
export const DEFAULT_ALLOWED_QUERY_KEYS: string[] = [
  'taskId',
  'processInstanceId',
  'page',
  'pageSize',
  'tab',
  'category',
  'status',
  'type',
  'view',
  'keyword',
  'sort',
  'filter',
];
