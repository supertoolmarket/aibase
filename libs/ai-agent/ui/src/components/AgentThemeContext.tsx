import React from 'react';

export type AgentThemeColorMode = 'full' | 'hsl' | 'auto';

export interface AgentThemeContextValue {
  themeColor?: AgentThemeColorMode;
}

export const AgentThemeContext = React.createContext<AgentThemeContextValue>({
  themeColor: 'auto',
});

export interface AgentThemeProviderProps {
  themeColor?: AgentThemeColorMode;
  children?: React.ReactNode;
}

/**
 * AI 智能助手全局主题上下文 Provider
 * 支持将完整颜色模式 (full) 或 HSL 三元组模式贯穿至包括 Portal 挂载的抽屉、悬浮球和工具卡片
 */
export function AgentThemeProvider({
  themeColor = 'auto',
  children,
}: AgentThemeProviderProps) {
  return (
    <AgentThemeContext.Provider value={{ themeColor }}>
      {children}
    </AgentThemeContext.Provider>
  );
}

export function useAgentTheme(): AgentThemeContextValue {
  return React.useContext(AgentThemeContext);
}
