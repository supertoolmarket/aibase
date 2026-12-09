import React from 'react';
import { useTranslation } from 'react-i18next';
import {
  Sparkles,
  CheckCircle2,
  Cpu,
  GitBranch,
  BookOpen,
  KeyRound,
  ArrowUpRight,
} from 'lucide-react';
import { Badge } from '../../components/ui/badge.js';
import { Alert, AlertDescription } from '../../components/ui/alert.js';
import { PageActionBarSlot } from '../../framework/slots/PageActionBarSlot.js';
import { PageBlockSlot } from '../../framework/slots/PageBlockSlot.js';
import { spaNavigate } from '../../router/spaNavigate.js';
import { localName } from '../../lib/local-name.js';
import type { AccountBrief, MemberBrief, RoleBrief } from '../../stores/auth.store.js';

export interface WorkbenchViewProps {
  account?: AccountBrief | null;
  currentTenant?: { id: string; name: string; i18n_name?: Record<string, string> | null; slug?: string; logo?: string | null; region?: string } | null;
  member?: MemberBrief | null;
  roles?: RoleBrief[];
  permissions?: string[];
  notification?: string | null;
}

interface QuickCardConfig {
  id: 'ai-providers' | 'ai-skills' | 'bpm-models' | 'api-keys';
  titleKey: string;
  titleFallback: string;
  descKey: string;
  descFallback: string;
  path: string;
  perms: string[];
}

const QUICK_CARDS: readonly QuickCardConfig[] = [
  {
    id: 'ai-providers',
    titleKey: 'ui:workbenchView.cards.aiProviders.title',
    titleFallback: 'AI 模型与助手',
    descKey: 'ui:workbenchView.cards.aiProviders.desc',
    descFallback: '接入 OpenAI / DeepSeek 等模型并启用侧栏智能体',
    path: '/ai-agent/providers',
    perms: ['ai:provider:view', 'ai:provider:manage'],
  },
  {
    id: 'ai-skills',
    titleKey: 'ui:workbenchView.cards.aiSkills.title',
    titleFallback: '技能与知识库',
    descKey: 'ui:workbenchView.cards.aiSkills.desc',
    descFallback: '编排 AI 技能工作流与企业 RAG 检索知识库',
    path: '/ai-agent/skills',
    perms: ['ai:skill:manage'],
  },
  {
    id: 'bpm-models',
    titleKey: 'ui:workbenchView.cards.bpmModels.title',
    titleFallback: '流程设计器',
    descKey: 'ui:workbenchView.cards.bpmModels.desc',
    descFallback: '可视化绘制 BPMN 2.0 审批流与 DMN 决策表',
    path: '/bpm/models',
    perms: ['bpm:model:list', 'bpm:def:list'],
  },
  {
    id: 'api-keys',
    titleKey: 'ui:workbenchView.cards.apiKeys.title',
    titleFallback: 'API 密钥与集成',
    descKey: 'ui:workbenchView.cards.apiKeys.desc',
    descFallback: '签发租户级 OpenAPI 访问凭据与自动化接入',
    path: '/system/api-keys',
    perms: ['sys:apikey:manage', 'sys:tenant:manage'],
  },
];

const CARD_ICONS = {
  'ai-providers': Cpu,
  'ai-skills': BookOpen,
  'bpm-models': GitBranch,
  'api-keys': KeyRound,
} as const;

export function WorkbenchView({
  account,
  currentTenant,
  member,
  roles = [],
  permissions = [],
  notification,
}: WorkbenchViewProps = {}) {
  const { t, i18n } = useTranslation();
  const langKey = (i18n?.language || 'zh').slice(0, 2);

  const perms = permissions || [];
  const isSuperAdmin =
    roles.some((r) => r.isSuperAdmin || r.code === 'superadmin') || perms.includes('*');

  const hour = new Date().getHours();
  const greeting =
    hour < 12
      ? t('ui:workbenchView.morning', '早安')
      : hour < 18
        ? t('ui:workbenchView.afternoon', '下午好')
        : t('ui:workbenchView.evening', '晚上好');
  const displayName =
    localName(member, i18n.language) || member?.nickname || member?.name || account?.displayName || t('ui:workbenchView.colleague', '同事');
  const roleName = isSuperAdmin
    ? t('ui:workbenchView.superAdmin', '超级管理员')
    : roles[0]?.name || t('ui:workbenchView.member', '企业成员');
  const tenantName = localName(currentTenant, i18n.language) || currentTenant?.name || t('ui:workbenchView.defaultTenant', '默认租户');

  const visibleQuickCards = QUICK_CARDS.filter(
    (card) => isSuperAdmin || card.perms.some((p) => perms.includes(p)),
  );

  const greetingSep = langKey === 'zh' || langKey === 'ja' ? '，' : ', ';

  return (
    <div data-testid="workbench-view" className="w-full max-w-[1440px] mx-auto px-4 py-5 sm:px-6 lg:px-8 space-y-5">
      {notification && (
        <Alert className="py-2.5">
          <CheckCircle2 className="size-4 text-primary" />
          <AlertDescription className="text-xs ml-2 font-medium">{notification}</AlertDescription>
        </Alert>
      )}

      {/* 欢迎与效能 Header Banner */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 px-6 py-5 rounded-xl bg-card border border-border shadow-xs">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-foreground">
              {greeting}{greetingSep}{displayName}
            </h1>
            <Badge variant={isSuperAdmin ? 'default' : 'secondary'} className="text-xs font-normal">
              {roleName}
            </Badge>
          </div>
          <p className="text-xs text-muted-foreground flex items-center gap-1.5">
            <Sparkles className="size-3.5 text-amber-500 shrink-0" />
            <span>
              {t('ui:workbenchView.welcome', '欢迎回到 智搭 AIBase 协同工作台 · 工作空间：')}{' '}
              <strong className="text-foreground font-medium">{tenantName}</strong>
            </span>
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <PageActionBarSlot pageId="workbench" context={{ tenant: currentTenant, member, account }} />
        </div>
      </div>

      {/* 开发者与管理员直达入口：真实路由，无假数据 */}
      {visibleQuickCards.length > 0 && (
        <div
          aria-label={t('ui:workbenchView.quickStartTitle', '快速开始')}
          className="grid gap-4 grid-cols-[repeat(auto-fit,minmax(240px,1fr))]"
        >
          {visibleQuickCards.map((card) => {
            const Icon = CARD_ICONS[card.id];
            return (
              <button
                key={card.id}
                type="button"
                onClick={() => spaNavigate(card.path)}
                className="group flex items-start justify-between gap-3 rounded-xl border border-border bg-card p-4.5 text-left shadow-xs hover:border-primary/40 hover:shadow-sm hover:bg-accent/20 transition-all cursor-pointer"
              >
                <div className="flex items-start gap-3 min-w-0">
                  <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border/70 bg-muted/40 text-foreground group-hover:border-primary/30 group-hover:text-primary transition-colors">
                    <Icon className="size-4" />
                  </div>
                  <div className="min-w-0 space-y-0.5">
                    <div className="text-sm font-semibold text-foreground truncate group-hover:text-primary transition-colors">
                      {t(card.titleKey, card.titleFallback)}
                    </div>
                    <p className="text-xs text-muted-foreground line-clamp-2 leading-relaxed">
                      {t(card.descKey, card.descFallback)}
                    </p>
                  </div>
                </div>
                <ArrowUpRight className="size-4 shrink-0 text-muted-foreground/50 group-hover:text-primary group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-all" />
              </button>
            );
          })}
        </div>
      )}

      {/* 业务工作台核心插槽 */}
      <PageBlockSlot pageId="workbench" context={{ tenant: currentTenant, member, account }} />
    </div>
  );
}
