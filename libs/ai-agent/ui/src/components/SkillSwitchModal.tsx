import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  Lock,
  RefreshCw,
  Wrench,
  X,
  Zap,
} from 'lucide-react';
import type { ResolvedSkillView, SkillResolutionSource } from '@supertoolmarket/ai-agent-core';

export interface SkillSwitchModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  skills: ResolvedSkillView[];
  loading?: boolean;
  error?: string | null;
  onClearError?: () => void;
  onRefresh?: () => void | Promise<void>;
  onToggleSkill: (skillId: string, enabled: boolean) => Promise<void>;
  locale?: string;
}

const SOURCE_BADGE_MAP: Record<
  SkillResolutionSource,
  { zh: string; en: string; className: string }
> = {
  tenant_mandatory: {
    zh: '管理员必选',
    en: 'Mandatory',
    className: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
  },
  tenant_disabled: {
    zh: '管理员已禁用',
    en: 'Disabled by Admin',
    className: 'bg-destructive/15 text-destructive border-destructive/30',
  },
  session_override: {
    zh: '本会话已覆写',
    en: 'Session Override',
    className: 'bg-primary/15 text-primary border-primary/30',
  },
  user_default: {
    zh: '个人偏好',
    en: 'User Default',
    className: 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30',
  },
  manifest_default: {
    zh: '默认配置',
    en: 'Default',
    className: 'bg-muted text-muted-foreground border-border/60',
  },
};

/**
 * M20 Agent Skills 会话即时开关与三级治理透明度面板 ([REQ-04-05])
 */
export function SkillSwitchModal({
  open,
  onOpenChange,
  skills = [],
  loading = false,
  error = null,
  onClearError,
  onRefresh,
  onToggleSkill,
  locale = 'zh-CN',
}: SkillSwitchModalProps) {
  const isZh = !locale || locale.startsWith('zh');
  const [busySkillId, setBusySkillId] = useState<string | null>(null);

  // Close modal on Escape key press
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onOpenChange(false);
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [open, onOpenChange]);

  if (!open) return null;

  const enabledCount = skills.filter((s) => s.effectiveEnabled).length;

  const handleToggle = async (skill: ResolvedSkillView) => {
    setBusySkillId(skill.id);
    try {
      await onToggleSkill(skill.id, !skill.effectiveEnabled);
    } finally {
      setBusySkillId(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 backdrop-blur-xs p-4"
      role="dialog"
      aria-modal="true"
      aria-label={isZh ? '会话技能装载开关' : 'Session Agent Skills'}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onOpenChange(false);
        }
      }}
    >
      <div className="w-full max-w-2xl max-h-[84vh] flex flex-col rounded-xl border border-border bg-background shadow-2xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-border/70 flex items-center justify-between gap-3 bg-muted/20">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
              <Zap className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-semibold text-foreground truncate">
                  {isZh ? 'Agent 专业技能包' : 'Agent Skills'}
                </h3>
                <span className="text-[11px] px-2 py-0.5 rounded-full bg-primary/10 text-primary font-medium">
                  {isZh ? `已启用 ${enabledCount}/${skills.length}` : `${enabledCount}/${skills.length} active`}
                </span>
              </div>
              <p className="text-xs text-muted-foreground truncate">
                {isZh
                  ? '按需动态装载专业指令、工具白名单与知识库分类；切换后下一轮对话立即生效'
                  : 'Dynamically load instructions, tools & KB categories per session'}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {onRefresh && (
              <button
                type="button"
                onClick={() => void onRefresh()}
                disabled={loading}
                className="p-1.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted transition-colors cursor-pointer disabled:opacity-50"
                title={isZh ? '刷新技能列表' : 'Refresh'}
              >
                <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
              </button>
            )}
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              className="p-1.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted transition-colors cursor-pointer"
              aria-label={isZh ? '关闭' : 'Close'}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3.5 py-2.5 text-xs text-destructive"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <div className="flex-1 leading-relaxed">{error}</div>
              {onClearError && (
                <button
                  type="button"
                  onClick={onClearError}
                  className="text-destructive/70 hover:text-destructive cursor-pointer"
                  aria-label="dismiss"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          )}

          {loading && skills.length === 0 ? (
            <div className="py-12 text-center text-xs text-muted-foreground">
              {isZh ? '正在加载技能治理配置...' : 'Loading skills...'}
            </div>
          ) : skills.length === 0 ? (
            <div className="py-12 text-center text-xs text-muted-foreground">
              {isZh ? '当前工作区暂无已注册的技能包' : 'No skills registered'}
            </div>
          ) : (
            skills.map((skill) => {
              const badge = SOURCE_BADGE_MAP[skill.source] || SOURCE_BADGE_MAP.manifest_default;
              const isBusy = busySkillId === skill.id;
              return (
                <div
                  key={skill.id}
                  data-testid={`skill-card-${skill.id}`}
                  className={`rounded-xl border p-3.5 transition-colors ${
                    skill.effectiveEnabled
                      ? 'border-primary/30 bg-primary/[0.02]'
                      : 'border-border/70 bg-muted/20 opacity-85'
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-foreground">{skill.name}</span>
                        <span className="text-[11px] font-mono text-muted-foreground">
                          v{skill.version}
                        </span>
                        <span
                          className={`inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full border ${badge.className}`}
                        >
                          {skill.locked && <Lock className="w-2.5 h-2.5" />}
                          <span>{isZh ? badge.zh : badge.en}</span>
                        </span>
                      </div>
                      <p className="text-xs text-muted-foreground leading-relaxed">
                        {skill.description}
                      </p>
                      <div className="flex flex-wrap items-center gap-1.5 pt-1">
                        {skill.requiredTools?.map((tool) => (
                          <span
                            key={tool}
                            className="inline-flex items-center gap-1 text-[11px] font-mono px-1.5 py-0.5 rounded bg-muted text-foreground/80 border border-border/50"
                          >
                            <Wrench className="w-2.5 h-2.5 text-muted-foreground" />
                            {tool}
                          </span>
                        ))}
                        {(skill.boundKbCategoryIds || []).map((cat) => (
                          <span
                            key={cat}
                            className="inline-flex items-center gap-1 text-[11px] px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25"
                          >
                            <BookOpen className="w-2.5 h-2.5" />
                            KB:{cat}
                          </span>
                        ))}
                      </div>
                    </div>

                    <div className="shrink-0 pt-0.5">
                      <button
                        type="button"
                        role="switch"
                        aria-checked={skill.effectiveEnabled}
                        aria-label={skill.name}
                        data-testid={`skill-switch-${skill.id}`}
                        disabled={skill.locked || isBusy}
                        onClick={() => void handleToggle(skill)}
                        title={
                          skill.locked
                            ? skill.policy === 'mandatory'
                              ? '管理员已设为必选，不可关闭'
                              : '管理员已全局禁用，不可开启'
                            : skill.effectiveEnabled
                            ? '点击在本会话关闭该技能'
                            : '点击在本会话开启该技能'
                        }
                        className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${
                          skill.locked
                            ? 'cursor-not-allowed opacity-60'
                            : 'cursor-pointer'
                        } ${skill.effectiveEnabled ? 'bg-primary' : 'bg-muted-foreground/30'}`}
                      >
                        <span
                          className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                            skill.effectiveEnabled ? 'translate-x-4.5' : 'translate-x-1'
                          }`}
                        />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
