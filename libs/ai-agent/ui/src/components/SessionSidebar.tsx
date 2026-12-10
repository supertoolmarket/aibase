import React from 'react';
import {
  AiSessionSidebar,
  type AiSessionSidebarProps,
  groupSessionsByDate,
} from './AiSessionSidebar';
import type { AiSessionSummary } from '@supertoolmarket/ai-agent-core';

export { groupSessionsByDate };
export type { AiSessionSummary };

export interface SessionSidebarProps extends AiSessionSidebarProps {}

/**
 * 历史会话管理侧边栏（委托至全新 AiSessionSidebar 实现，保持单一维护与向前兼容）
 */
export function SessionSidebar(props: SessionSidebarProps) {
  return <AiSessionSidebar {...props} />;
}

export default SessionSidebar;
