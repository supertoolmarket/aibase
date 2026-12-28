import React, { createContext, useContext } from 'react';
import type { TaskStatus } from '@supertoolmarket/ai-agent-core';

/**
 * Props passed to a plugin-supplied custom tool card body renderer.
 * Allows domain plugins to render L1 semantic summaries and L3 business form modals
 * while keeping ToolStateCard's shared header, ticket lifecycle, and approval footer intact.
 */
export interface ToolCardCustomBodyProps {
  toolName: string;
  toolCallId?: string;
  locale?: string;
  status: TaskStatus | 'calling' | 'executing' | 'success' | 'error';
  args?: Record<string, unknown>;
  result?: unknown;
  isWaitingApproval: boolean;
  isTicketExpired: boolean;
  isSubmitting: boolean;
  proposalVersion?: number;
  showRawArgs: boolean;
  onToggleRawArgs: () => void;
  /**
   * Apply edited arguments to the card draft state and optionally refresh the HITL ticket
   * or immediately approve execution with the updated arguments.
   */
  onApplyModifiedArgs: (
    nextArgs: Record<string, unknown>,
    options?: { approve?: boolean },
  ) => Promise<void>;
  onApprove?: (finalArgs?: Record<string, unknown>) => void | Promise<void>;
  onReject?: (reason?: string) => void | Promise<void>;
}

export type ToolCardBodyRenderer = React.ComponentType<ToolCardCustomBodyProps>;
export type ToolCardRendererMap = Record<string, ToolCardBodyRenderer>;

const EMPTY_RENDERERS: ToolCardRendererMap = {};

const ToolCardRendererContext = createContext<ToolCardRendererMap>(EMPTY_RENDERERS);

export interface ToolCardRendererProviderProps {
  renderers?: ToolCardRendererMap;
  children: React.ReactNode;
}

export function ToolCardRendererProvider({
  renderers,
  children,
}: ToolCardRendererProviderProps) {
  return (
    <ToolCardRendererContext.Provider value={renderers ?? EMPTY_RENDERERS}>
      {children}
    </ToolCardRendererContext.Provider>
  );
}

export function useToolCardRenderers(): ToolCardRendererMap {
  return useContext(ToolCardRendererContext);
}

export function useToolCardRenderer(toolName: string): ToolCardBodyRenderer | undefined {
  const map = useContext(ToolCardRendererContext);
  return map[toolName];
}
