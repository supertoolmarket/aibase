import type { ReactNode, CSSProperties } from 'react';
import type { ModuleGraph, ModuleGraphNode, ModuleScope, ModuleScopeStyle } from './contracts';
export * from './contracts';

export type SupportedLocale = 'zh' | 'en' | 'ja';

export interface ModuleGraphPanelProps {
  /** Optional controlled graph data */
  data?: ModuleGraph;
  /** Async graph loader function */
  loadGraph?: () => Promise<ModuleGraph>;
  /** UI language. Default: 'zh' */
  locale?: SupportedLocale;
  /** Custom scope visual styles and label configurations */
  customScopes?: Record<string, Partial<ModuleScopeStyle>>;
  /** Custom page/panel title */
  title?: ReactNode;
  /** Custom page/panel description */
  description?: ReactNode;
  /** Custom error callback */
  onError?: (error: unknown) => void;
  /** Custom error rendering */
  renderError?: (error: unknown, retry: () => void) => ReactNode;
  /** Custom extra actions next to refresh button */
  headerExtra?: ReactNode;
  /** Container CSS class name */
  className?: string;
  /** Container inline styles */
  style?: CSSProperties;
}
