import React, { createContext, useContext, useState, useMemo, type ReactNode } from 'react';

export interface ViewportDimensions {
  width: number;
  height: number;
}

export interface AgentContextValue {
  currentRoute?: string;
  viewport?: ViewportDimensions;
  activeTaskId?: string;
  selectedElementId?: string;
  metadata?: Record<string, unknown>;
  updateContext: (patch: Partial<Omit<AgentContextValue, 'updateContext'>>) => void;
}

const defaultContextValue: AgentContextValue = {
  currentRoute: '/',
  viewport: { width: 1920, height: 1080 },
  activeTaskId: undefined,
  selectedElementId: undefined,
  metadata: {},
  updateContext: () => {},
};

const AgentContext = createContext<AgentContextValue>(defaultContextValue);

export interface AgentContextProviderProps {
  initialValue?: Partial<AgentContextValue>;
  children: ReactNode;
}

export function AgentContextProvider({ initialValue, children }: AgentContextProviderProps) {
  const [state, setState] = useState<Omit<AgentContextValue, 'updateContext'>>({
    currentRoute: initialValue?.currentRoute ?? defaultContextValue.currentRoute,
    viewport: initialValue?.viewport ?? defaultContextValue.viewport,
    activeTaskId: initialValue?.activeTaskId ?? defaultContextValue.activeTaskId,
    selectedElementId: initialValue?.selectedElementId ?? defaultContextValue.selectedElementId,
    metadata: initialValue?.metadata ?? defaultContextValue.metadata,
  });

  const updateContext = (patch: Partial<Omit<AgentContextValue, 'updateContext'>>) => {
    setState((prev) => ({
      ...prev,
      ...patch,
      metadata: patch.metadata ? { ...prev.metadata, ...patch.metadata } : prev.metadata,
    }));
  };

  const value = useMemo(
    () => ({
      ...state,
      updateContext,
    }),
    [state],
  );

  return <AgentContext.Provider value={value}>{children}</AgentContext.Provider>;
}

export function useAgentContext(): AgentContextValue {
  return useContext(AgentContext);
}
