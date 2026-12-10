import React, { useEffect, useMemo, useState } from 'react';
import { AI_PERMISSIONS, type AiPermissionCode } from '@supertoolmarket/ai-agent-core';
import {
  Activity,
  AlertTriangle,
  BookOpen,
  Cpu,
  FileCheck,
  Sparkles,
  Store,
} from 'lucide-react';
import { AiForbiddenState, useAiAdmin } from './context/AiAdminContext';
import { AiOpsDashboard } from './pages/AiOpsDashboard';
import { AiSkillStudio } from './pages/AiSkillStudio';
import { AiToolMarketplace } from './pages/AiToolMarketplace';
import { AiKnowledgeManager } from './pages/AiKnowledgeManager';
import { AiProviderManager } from './pages/AiProviderManager';
import { AiInterventionManager } from './pages/AiInterventionManager';
import { AiAuditLogViewer } from './pages/AiAuditLogViewer';

export type AiAdminConsoleTabKey =
  | 'ops'
  | 'skills'
  | 'marketplace'
  | 'knowledge'
  | 'providers'
  | 'interventions'
  | 'audit';

interface ConsoleTabMeta {
  key: AiAdminConsoleTabKey;
  label: string;
  permissions: AiPermissionCode[];
  icon: React.ReactNode;
  render: () => React.ReactNode;
}

const CONSOLE_TABS: ConsoleTabMeta[] = [
  {
    key: 'ops',
    label: '运维大盘',
    permissions: [AI_PERMISSIONS.OPS_VIEW, AI_PERMISSIONS.QUOTA_MANAGE],
    icon: <Activity className="h-4 w-4" />,
    render: () => <AiOpsDashboard />,
  },
  {
    key: 'skills',
    label: '技能工作室',
    permissions: [AI_PERMISSIONS.SKILL_MANAGE],
    icon: <Sparkles className="h-4 w-4" />,
    render: () => <AiSkillStudio />,
  },
  {
    key: 'marketplace',
    label: '工具市场',
    permissions: [AI_PERMISSIONS.MCP_VIEW, AI_PERMISSIONS.MCP_MANAGE],
    icon: <Store className="h-4 w-4" />,
    render: () => <AiToolMarketplace />,
  },
  {
    key: 'knowledge',
    label: '企业知识库',
    permissions: [AI_PERMISSIONS.KNOWLEDGE_VIEW, AI_PERMISSIONS.KNOWLEDGE_MANAGE],
    icon: <BookOpen className="h-4 w-4" />,
    render: () => <AiKnowledgeManager />,
  },
  {
    key: 'providers',
    label: '模型供应商',
    permissions: [AI_PERMISSIONS.PROVIDER_VIEW, AI_PERMISSIONS.PROVIDER_MANAGE],
    icon: <Cpu className="h-4 w-4" />,
    render: () => <AiProviderManager />,
  },
  {
    key: 'interventions',
    label: '人工接管',
    permissions: [AI_PERMISSIONS.INTERVENTION_VIEW, AI_PERMISSIONS.INTERVENTION_MANAGE],
    icon: <AlertTriangle className="h-4 w-4" />,
    render: () => <AiInterventionManager />,
  },
  {
    key: 'audit',
    label: '合规审计',
    permissions: [AI_PERMISSIONS.AUDIT_VIEW, AI_PERMISSIONS.AUDIT_MANAGE],
    icon: <FileCheck className="h-4 w-4" />,
    render: () => <AiAuditLogViewer />,
  },
];

export interface AiAdminConsoleProps {
  activeTab?: AiAdminConsoleTabKey;
  defaultTab?: AiAdminConsoleTabKey;
  onTabChange?: (tab: AiAdminConsoleTabKey) => void;
  className?: string;
}

/**
 * 一站式 AI 管理管控中心：自动按当前用户权限裁剪可见 Tab，全无权时渲染 403 空态。
 */
export function AiAdminConsole({
  activeTab: controlledTab,
  defaultTab,
  onTabChange,
  className,
}: AiAdminConsoleProps) {
  const { hasPermission } = useAiAdmin();

  const visibleTabs = useMemo(
    () => CONSOLE_TABS.filter((tab) => hasPermission(tab.permissions)),
    [hasPermission],
  );

  const [internalTab, setInternalTab] = useState<AiAdminConsoleTabKey | undefined>(defaultTab);

  const resolvedTab = useMemo(() => {
    const candidate = controlledTab ?? internalTab;
    if (candidate && visibleTabs.some((t) => t.key === candidate)) {
      return candidate;
    }
    return visibleTabs[0]?.key;
  }, [controlledTab, internalTab, visibleTabs]);

  useEffect(() => {
    if (
      controlledTab === undefined &&
      resolvedTab &&
      resolvedTab !== internalTab
    ) {
      setInternalTab(resolvedTab);
    }
  }, [controlledTab, resolvedTab, internalTab]);

  if (visibleTabs.length === 0) {
    return (
      <AiForbiddenState
        title="暂无 AI 管理控制台权限"
        description="您当前账号未获得任何 AI 管理模块的浏览或操作权限，如需开通请联系租户管理员。"
        requiredPermission={[
          AI_PERMISSIONS.OPS_VIEW,
          AI_PERMISSIONS.SKILL_MANAGE,
          AI_PERMISSIONS.MCP_VIEW,
          AI_PERMISSIONS.KNOWLEDGE_VIEW,
          AI_PERMISSIONS.PROVIDER_VIEW,
          AI_PERMISSIONS.INTERVENTION_VIEW,
          AI_PERMISSIONS.AUDIT_VIEW,
        ]}
      />
    );
  }

  const currentTabMeta = visibleTabs.find((t) => t.key === resolvedTab)!;

  const handleSelectTab = (key: AiAdminConsoleTabKey) => {
    if (controlledTab === undefined) {
      setInternalTab(key);
    }
    onTabChange?.(key);
  };

  return (
    <div
      className={`stm-agent-root flex flex-col min-h-full bg-background text-foreground ${className || ''}`}
      data-testid="ai-admin-console"
    >
      <div className="border-b border-border bg-card px-6 pt-3">
        <nav className="flex flex-wrap items-center gap-1" aria-label="AI 管理模块导航">
          {visibleTabs.map((tab) => {
            const active = tab.key === currentTabMeta.key;
            return (
              <button
                key={tab.key}
                type="button"
                data-testid={`ai-admin-tab-${tab.key}`}
                onClick={() => handleSelectTab(tab.key)}
                className={`inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-medium transition-colors cursor-pointer ${
                  active
                    ? 'border-primary text-primary'
                    : 'border-transparent text-muted-foreground hover:text-foreground'
                }`}
              >
                {tab.icon}
                <span>{tab.label}</span>
              </button>
            );
          })}
        </nav>
      </div>
      <div className="flex-1 min-w-0">{currentTabMeta.render()}</div>
    </div>
  );
}
