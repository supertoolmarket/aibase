import type { AdminDashboardExtensionConfig, AdminFrontendPlugin } from '@supertoolmarket/admin-common';
import { AiAssistantHostPanel } from './components/AiAssistantHostPanel.js';
import { HeaderAiAssistantButton } from './components/HeaderAiAssistantButton.js';
import { AiAssistantProvider } from './context/AiAssistantProvider.js';
import { AiInterventionPage } from './pages/AiInterventionPage.js';
import { AiAuditLogPage } from './pages/AiAuditLogPage.js';
import { AiModelProviderPage } from './pages/AiModelProviderPage.js';
import { AiKnowledgePage } from './pages/AiKnowledgePage.js';
import { AiSharedSessionPage } from './pages/AiSharedSessionPage.js';
import { AiSkillStudioPage } from './pages/AiSkillStudioPage.js';
import { AiOpsDashboardPage } from './pages/AiOpsDashboardPage.js';
import { AiPluginMarketplacePage } from './pages/AiPluginMarketplacePage.js';

export const aiAgentDashboardExtension: AdminDashboardExtensionConfig = {
  navItems: [
    {
      code: 'ai-center',
      label: 'AI 智能体',
      labelI18n: { zh: 'AI 智能体', en: 'AI Agents', ja: 'AI エージェント' },
      path: '',
      icon: 'Sparkles',
      order: 25,
    },
    {
      code: 'ai-builder',
      label: 'AI 应用与知识',
      labelI18n: { zh: 'AI 应用与知识', en: 'AI Studio & Knowledge', ja: 'AI アプリ・ナレッジ' },
      path: '',
      icon: 'Sparkles',
      parentCode: 'ai-center',
      order: 10,
    },
    {
      code: 'ai-copilot',
      label: 'AI 协同接管',
      labelI18n: { zh: 'AI 协同接管', en: 'AI Human-in-the-Loop', ja: 'AI 協調・介入' },
      path: '',
      icon: 'AlertTriangle',
      parentCode: 'ai-center',
      order: 20,
    },
    {
      code: 'ai-ops-gov',
      label: 'AI 运维与治理',
      labelI18n: { zh: 'AI 运维与治理', en: 'AI Ops & Governance', ja: 'AI 運用・ガバナンス' },
      path: '',
      icon: 'Activity',
      parentCode: 'ai-center',
      order: 30,
    },
    {
      code: 'ai-agent:skills',
      label: 'AI 技能工作室',
      labelI18n: { zh: 'AI 技能工作室', en: 'Skill Studio', ja: 'スキルスタジオ' },
      path: '/ai-agent/skills',
      icon: 'Sparkles',
      parentCode: 'ai-builder',
      order: 10,
      requiresPermission: ['ai:skill:manage'],
    },
    {
      code: 'ai-agent:knowledge',
      label: 'AI 知识库',
      labelI18n: { zh: 'AI 知识库', en: 'Knowledge Base', ja: 'ナレッジベース' },
      path: '/ai-agent/knowledge',
      icon: 'BookOpen',
      parentCode: 'ai-builder',
      order: 20,
      requiresPermission: ['ai:knowledge:view', 'ai:knowledge:manage'],
    },
    {
      code: 'ai-agent:marketplace',
      label: 'AI 工具市场',
      labelI18n: { zh: 'AI 工具市场', en: 'Tool Marketplace', ja: 'ツールマーケット' },
      path: '/ai-agent/marketplace',
      icon: 'Store',
      parentCode: 'ai-builder',
      order: 30,
      requiresPermission: ['ai:mcp:view', 'ai:mcp:manage'],
    },
    {
      code: 'ai-agent:interventions',
      label: 'AI 人工接管',
      labelI18n: { zh: 'AI 人工接管', en: 'Human Interventions', ja: '人間の介入' },
      path: '/ai-agent/interventions',
      icon: 'AlertTriangle',
      parentCode: 'ai-copilot',
      order: 10,
      requiresPermission: ['ai:intervention:view', 'ai:intervention:manage'],
    },
    {
      code: 'ai-agent:providers',
      label: 'AI 模型供应商',
      labelI18n: { zh: 'AI 模型供应商', en: 'Model Providers', ja: 'モデルプロバイダー' },
      path: '/ai-agent/providers',
      icon: 'Cpu',
      parentCode: 'ai-ops-gov',
      order: 10,
      requiresPermission: ['ai:provider:view', 'ai:provider:manage'],
    },
    {
      code: 'ai-agent:ops',
      label: 'AI 运维大盘',
      labelI18n: { zh: 'AI 运维大盘', en: 'AI Ops Dashboard', ja: 'AI 運用ダッシュボード' },
      path: '/ai-agent/ops',
      icon: 'Activity',
      parentCode: 'ai-ops-gov',
      order: 20,
      requiresPermission: ['ai:ops:view', 'ai:quota:manage'],
    },
    {
      code: 'ai-agent:audit',
      label: 'AI 合规审计',
      labelI18n: { zh: 'AI 合规审计', en: 'AI Compliance Audit', ja: 'AI コンプライアンス監査' },
      path: '/ai-agent/audit',
      icon: 'FileCheck',
      parentCode: 'ai-ops-gov',
      order: 30,
      requiresPermission: ['ai:audit:view', 'ai:audit:manage'],
    },
  ],
  routes: [
    {
      path: '/ai-agent/skills',
      component: AiSkillStudioPage as any,
      requiresPermission: ['ai:skill:manage'],
    },
    {
      path: '/ai-agent/marketplace',
      component: AiPluginMarketplacePage as any,
      requiresPermission: ['ai:mcp:view', 'ai:mcp:manage'],
    },
    {
      path: '/ai-agent/knowledge',
      component: AiKnowledgePage as any,
      requiresPermission: ['ai:knowledge:view', 'ai:knowledge:manage'],
    },
    {
      path: '/ai-agent/providers',
      component: AiModelProviderPage as any,
      requiresPermission: ['ai:provider:view', 'ai:provider:manage'],
    },
    {
      path: '/ai-agent/interventions',
      component: AiInterventionPage as any,
      requiresPermission: ['ai:intervention:view', 'ai:intervention:manage'],
    },
    {
      path: '/ai-agent/audit',
      component: AiAuditLogPage as any,
      requiresPermission: ['ai:audit:view', 'ai:audit:manage'],
    },
    {
      path: '/ai-agent/ops',
      component: AiOpsDashboardPage as any,
      requiresPermission: ['ai:ops:view', 'ai:quota:manage'],
    },
    {
      path: '/ai-agent/shared/:token',
      component: AiSharedSessionPage as any,
      requiresPermission: [],
    },
  ],
  customProviders: [
    {
      id: 'ai-assistant-provider',
      location: 'app',
      component: AiAssistantProvider as any,
      order: 10,
    },
  ],
  headerItems: [
    {
      id: 'ai-assistant-trigger',
      component: HeaderAiAssistantButton as any,
      order: 30,
    },
  ],
  sidePanels: [
    {
      id: 'ai-assistant-panel',
      side: 'right',
      component: AiAssistantHostPanel as any,
      order: 10,
    },
  ],
};

export const aiAgentFrontendPlugin: AdminFrontendPlugin = {
  name: 'ai-agent',
  displayName: 'AI 智能助手',
  version: '0.1.0',
  kind: 'fullstack',
  extension: aiAgentDashboardExtension,
};

export const extension = aiAgentDashboardExtension;
export default aiAgentFrontendPlugin;
