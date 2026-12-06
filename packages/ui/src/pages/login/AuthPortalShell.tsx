import React from 'react';
import { useTranslation } from 'react-i18next';
import { Sun, Moon } from 'lucide-react';
import { BoyunjiLogo, BoyunjiLogoBoxed } from '../../components/BoyunjiLogo.js';
import { useAuthStore } from '../../stores/auth.store.js';
import { useLanguageSwitch } from '../../hooks/use-language-switch.js';
import { useTheme } from '../../hooks/use-theme.js';
import { SUPPORTED_LANGUAGES } from '../../i18n/index.js';

export const AUTH_LABEL_CLASS = 'text-xs font-medium text-zinc-700 dark:text-zinc-300';
export const AUTH_INPUT_CLASS =
  'h-10 rounded-lg border-zinc-300 dark:border-white/20 bg-zinc-50/70 focus-visible:bg-white dark:bg-zinc-900/80 dark:focus-visible:bg-zinc-900 text-zinc-950 dark:text-white placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus-visible:ring-1 focus-visible:ring-zinc-950 dark:focus-visible:ring-white/80 dark:focus-visible:border-white/60 transition-all';
export const AUTH_PASSWORD_INPUT_CLASS =
  'h-10 pr-10 rounded-lg border-zinc-300 dark:border-white/20 bg-zinc-50/70 focus-visible:bg-white dark:bg-zinc-900/80 dark:focus-visible:bg-zinc-900 text-zinc-950 dark:text-white placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus-visible:ring-1 focus-visible:ring-zinc-950 dark:focus-visible:ring-white/80 dark:focus-visible:border-white/60 transition-all';
export const AUTH_SUBMIT_BTN_CLASS =
  'h-10 w-full rounded-lg bg-zinc-950 text-white hover:bg-zinc-800 dark:bg-white dark:text-zinc-950 dark:hover:bg-zinc-200 dark:shadow-[0_0_28px_-2px_rgba(255,255,255,0.65)] font-medium transition-all cursor-pointer group mt-1';

export interface AuthPortalShellProps {
  title: string;
  subtitle: string;
  children: React.ReactNode;
  footerSwitchPrompt?: React.ReactNode;
  dialogs?: React.ReactNode;
  dataTestId?: string;
}

/**
 * 认证门户统一舞台骨架（TRON 创·光场 + 瑞士极简黑白卡片），供登录页与注册页复用。
 */
export function AuthPortalShell({
  title,
  subtitle,
  children,
  footerSwitchPrompt,
  dialogs,
  dataTestId,
}: AuthPortalShellProps) {
  const { t } = useTranslation();
  const { current: currentLang, switchLanguage } = useLanguageSwitch();
  const { isDark, toggleTheme } = useTheme();
  const platformBranding = useAuthStore((s) => s.platformBranding);

  const brandDisplayName = platformBranding?.brandTitle || t('ui:brand', '智搭 AIBase');
  const heroCopy =
    currentLang === 'en'
      ? {
          headline: 'Orchestrate Workflows & Enterprise Intelligence.',
          subline: 'Unified BPMN 2.0 process automation, multi-tenant isolation, and human-in-the-loop AI execution.',
          pillars: [
            { title: 'BPMN 2.0', desc: 'Visual Studio & Engine' },
            { title: 'RLS Isolation', desc: 'Zero Cross-Tenant Leak' },
            { title: 'AI Copilot', desc: 'Verified HITL Execution' },
          ],
          copyright: 'SuperToolMarket · Enterprise Control Center',
        }
      : currentLang === 'ja'
        ? {
            headline: '業務フローとエンタープライズ AI を一つに。',
            subline: 'BPMN 2.0 プロセス自動化、マルチテナント分離、そして承認連携型 AI エージェントを統合。',
            pillars: [
              { title: 'BPMN 2.0', desc: '視覚設計・実行エンジン' },
              { title: 'RLS 分離', desc: 'テナント境界を物理保証' },
              { title: 'AI 連携', desc: '承認チケット付き安全実行' },
            ],
            copyright: 'SuperToolMarket · Enterprise Control Center',
          }
        : {
            headline: '流程编排与企业级智能协同中枢',
            subline: '集 BPMN 2.0 审批流引擎、多租户物理隔离与人机协同 AI 智能体于一体的现代化管理底座。',
            pillars: [
              { title: 'BPMN 2.0', desc: '可视化设计器与引擎' },
              { title: 'RLS 隔离', desc: '多租户边界零串数据' },
              { title: 'AI 协同', desc: '防伪票据安全执行' },
            ],
            copyright: 'SuperToolMarket · Enterprise Control Center',
          };

  return (
    <div
      data-testid={dataTestId}
      className="min-h-screen w-full flex flex-col bg-[#eceef2] text-zinc-950 dark:bg-[#030406] dark:text-zinc-50 relative overflow-hidden selection:bg-zinc-900 selection:text-white dark:selection:bg-white dark:selection:text-zinc-950 transition-colors duration-300"
    >
      {/* ── TRON 创：战纪风格全屏黑白光影背景（Light Studio 钛银高定光场 / Dark Mainframe 曜石主机） ── */}
      <div aria-hidden="true" className="pointer-events-none fixed inset-0 overflow-hidden">
        <style>{`
          @keyframes tronTraceDash {
            0% { stroke-dashoffset: 1200; }
            100% { stroke-dashoffset: -1200; }
          }
          @keyframes tronHorizonPulse {
            0%, 100% { opacity: 0.55; transform: scaleX(0.92); }
            50% { opacity: 1; transform: scaleX(1.04); }
          }
          .tron-pulse-fast {
            stroke-dasharray: 140 1060;
            animation: tronTraceDash 7.5s linear infinite;
          }
          .tron-pulse-slow {
            stroke-dasharray: 220 980;
            animation: tronTraceDash 12s linear infinite;
            animation-delay: -4s;
          }
          .tron-horizon-glow {
            animation: tronHorizonPulse 6s ease-in-out infinite;
          }
          @media (prefers-reduced-motion: reduce) {
            .tron-pulse-fast, .tron-pulse-slow, .tron-horizon-glow {
              animation: none;
            }
          }
        `}</style>

        {/* 1. 环境体积光晕：明亮为铂银雕塑感摄影棚光斑（衬托纯白卡片），暗黑为地平线曜石辉光 */}
        <div
          className="absolute inset-0 dark:hidden"
          style={{
            background:
              'radial-gradient(circle at 26% 38%, rgba(255,255,255,0.95) 0%, rgba(255,255,255,0.35) 34%, rgba(236,238,242,0) 64%), radial-gradient(ellipse 80% 50% at 75% 20%, rgba(255,255,255,0.85) 0%, rgba(226,230,236,0.9) 70%, #dfe3ea 100%)',
          }}
        />
        <div
          className="hidden dark:block absolute inset-0"
          style={{
            background:
              'radial-gradient(ellipse 75% 46% at 50% 45%, rgba(255,255,255,0.12) 0%, rgba(228,228,231,0.03) 42%, rgba(3,4,6,0) 72%)',
          }}
        />

        {/* 2. 极简 TRON 透视网格地板（下移至 38vh，地平线避开左侧文字阅读区） */}
        <div
          className="absolute inset-x-0 bottom-0 h-[38vh]"
          style={{
            perspective: '680px',
            maskImage: 'linear-gradient(to bottom, transparent 0%, rgba(0,0,0,0.92) 28%, rgba(0,0,0,0.08) 100%)',
            WebkitMaskImage:
              'linear-gradient(to bottom, transparent 0%, rgba(0,0,0,0.92) 28%, rgba(0,0,0,0.08) 100%)',
          }}
        >
          <div
            className="w-[180%] -ml-[40%] h-[220%] origin-top border-t border-zinc-900/15 dark:hidden"
            style={{
              transform: 'rotateX(70deg)',
              backgroundImage:
                'linear-gradient(to right, rgba(9,9,11,0.085) 1px, transparent 1px), linear-gradient(to bottom, rgba(9,9,11,0.085) 1px, transparent 1px)',
              backgroundSize: '60px 60px',
            }}
          />
          <div
            className="hidden dark:block w-[180%] -ml-[40%] h-[220%] origin-top border-t border-white/45"
            style={{
              transform: 'rotateX(70deg)',
              backgroundImage:
                'linear-gradient(to right, rgba(255,255,255,0.16) 1px, transparent 1px), linear-gradient(to bottom, rgba(255,255,255,0.16) 1px, transparent 1px)',
              backgroundSize: '60px 60px',
              boxShadow: 'inset 0 24px 60px -12px rgba(255,255,255,0.2)',
            }}
          />
        </div>

        {/* 3. 极简光轨：顶部天际线导轨 + 地平线导轨 */}
        <svg
          className="absolute inset-0 h-full w-full"
          viewBox="0 0 1440 900"
          preserveAspectRatio="xMidYMid slice"
          fill="none"
        >
          <defs>
            <filter id="tronGlowDark" x="-30%" y="-30%" width="160%" height="160%">
              <feGaussianBlur stdDeviation="3.5" result="blur1" />
              <feGaussianBlur stdDeviation="9" result="blur2" />
              <feMerge>
                <feMergeNode in="blur2" />
                <feMergeNode in="blur1" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>

          <g className="stroke-zinc-900/[0.08] dark:stroke-white/[0.12]" strokeWidth="1">
            <path d="M -40 135 L 360 135 L 405 180 L 920 180 L 965 135 L 1480 135" />
            <path d="M -40 558 L 1480 558" />
          </g>

          <g className="dark:hidden">
            <path
              d="M -40 135 L 360 135 L 405 180 L 920 180 L 965 135 L 1480 135"
              stroke="#09090b"
              strokeOpacity="0.45"
              strokeWidth="1.6"
              strokeLinecap="round"
              className="tron-pulse-slow"
            />
            <path
              d="M -40 558 L 1480 558"
              stroke="#09090b"
              strokeOpacity="0.28"
              strokeWidth="1.4"
              strokeLinecap="round"
              className="tron-pulse-fast"
            />
          </g>

          <g className="hidden dark:block" filter="url(#tronGlowDark)">
            <path
              d="M -40 135 L 360 135 L 405 180 L 920 180 L 965 135 L 1480 135"
              stroke="#ffffff"
              strokeWidth="2"
              strokeLinecap="round"
              className="tron-pulse-slow"
            />
            <path
              d="M -40 558 L 1480 558"
              stroke="#ffffff"
              strokeOpacity="0.75"
              strokeWidth="2"
              strokeLinecap="round"
              className="tron-pulse-fast"
            />
          </g>
        </svg>

        {/* 4. 地平线细锐分界线 */}
        <div className="tron-horizon-glow absolute inset-x-0 top-[62%] h-px bg-gradient-to-r from-transparent via-white dark:via-white/80 to-transparent shadow-[0_0_12px_rgba(255,255,255,0.9)] dark:shadow-[0_0_18px_1px_rgba(255,255,255,0.6)]" />
      </div>

      {/* ── 统一通栏顶栏（左品牌 Lockup + 右主题/语言切换） ── */}
      <header className="relative z-10 w-full max-w-6xl mx-auto px-6 sm:px-10 pt-6 pb-2 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 select-none">
          {platformBranding?.logo ? (
            <img
              src={platformBranding.logo}
              alt={brandDisplayName}
              className="h-8 w-8 rounded-lg object-cover border border-zinc-300 dark:border-white/25"
            />
          ) : (
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-zinc-950 text-white dark:bg-white dark:text-zinc-950 shadow-sm dark:shadow-[0_0_20px_rgba(255,255,255,0.45)] ring-1 ring-zinc-950/10 dark:ring-white/40">
              <BoyunjiLogo className="h-6 w-6" />
            </div>
          )}
          <div className="flex items-center gap-2.5">
            <span className="text-sm font-semibold tracking-tight text-zinc-950 dark:text-white">
              {brandDisplayName}
            </span>
            <span className="hidden sm:inline-block h-3.5 w-px bg-zinc-300 dark:bg-white/25" />
            <span className="hidden sm:inline-block text-[11px] font-mono uppercase tracking-[0.18em] text-zinc-500 dark:text-zinc-400">
              STM Platform
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {/* 主题切换按钮（保持首个含 SVG 的按钮，确保单测选择器稳定） */}
          <button
            type="button"
            onClick={toggleTheme}
            title={isDark ? '切换至明亮模式' : '切换至暗黑模式'}
            className="flex size-8 items-center justify-center rounded-lg border border-zinc-300/80 dark:border-white/25 bg-white/80 dark:bg-zinc-900/80 backdrop-blur-md text-zinc-700 dark:text-white hover:bg-white dark:hover:bg-zinc-800 dark:shadow-[0_0_12px_rgba(255,255,255,0.12)] transition-all cursor-pointer"
          >
            {isDark ? <Sun className="size-4" /> : <Moon className="size-4" />}
          </button>

          <div className="inline-flex rounded-lg border border-zinc-300/80 dark:border-white/20 bg-white/75 dark:bg-zinc-900/75 backdrop-blur-md p-0.5 gap-0.5">
            {SUPPORTED_LANGUAGES.map((lang) => (
              <button
                key={lang}
                type="button"
                onClick={() => switchLanguage(lang)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-all cursor-pointer ${
                  currentLang === lang
                    ? 'bg-zinc-950 text-white dark:bg-white dark:text-zinc-950 shadow-2xs'
                    : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-white'
                }`}
              >
                {t(`ui:lang.${lang}`)}
              </button>
            ))}
          </div>
        </div>
      </header>

      {/* ── 主舞台：同一光场下的通透非对称双区 ── */}
      <main className="relative z-10 flex-1 w-full max-w-6xl mx-auto px-6 sm:px-10 py-8 flex items-center">
        <div className="w-full grid grid-cols-1 lg:grid-cols-12 items-center gap-10 lg:gap-14">
          {/* 左侧：极简无框悬浮 STM 核心标识与宣言 */}
          <section className="hidden lg:flex lg:col-span-6 xl:col-span-7 flex-col space-y-7 pr-6 select-none">
            <div className="relative inline-flex w-fit items-center gap-4">
              <div
                aria-hidden="true"
                className="dark:hidden absolute -inset-4 rounded-full bg-white/90 blur-xl"
              />
              <div
                aria-hidden="true"
                className="hidden dark:block absolute -inset-3 rounded-full bg-white/12 blur-2xl"
              />
              <BoyunjiLogo className="relative h-14 w-[104px] text-zinc-950 drop-shadow-[0_6px_16px_rgba(0,0,0,0.1)] dark:text-white dark:drop-shadow-[0_0_18px_rgba(255,255,255,0.65)]" />
            </div>

            <div className="space-y-3.5">
              <h2 className="text-3xl xl:text-[38px] font-bold tracking-tight leading-[1.16] text-zinc-950 dark:text-white">
                {heroCopy.headline}
              </h2>
              <p className="text-sm xl:text-base text-zinc-600 dark:text-zinc-400 leading-relaxed max-w-md">
                {heroCopy.subline}
              </p>
            </div>

            <div className="pt-1 space-y-4 max-w-md">
              <div className="h-px w-full bg-gradient-to-r from-zinc-900/25 via-zinc-300/60 to-transparent dark:from-white/40 dark:via-white/10 dark:to-transparent" />
              <div className="grid grid-cols-3 gap-6">
                {heroCopy.pillars.map((p) => (
                  <div key={p.title} className="space-y-1">
                    <div className="text-xs font-semibold tracking-wide font-mono text-zinc-950 dark:text-white">
                      {p.title}
                    </div>
                    <div className="text-xs text-zinc-500 dark:text-zinc-400 leading-snug">
                      {p.desc}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </section>

          {/* 右侧：极简悬浮高定认证卡片 */}
          <section className="lg:col-span-6 xl:col-span-5 flex justify-center lg:justify-end">
            <div className="relative w-full max-w-[390px] rounded-2xl border border-zinc-900/[0.08] dark:border-white/18 bg-white dark:bg-zinc-950/75 backdrop-blur-xl p-7 sm:p-8 shadow-[0_32px_80px_-20px_rgba(9,9,11,0.16),0_4px_14px_-2px_rgba(9,9,11,0.06),inset_0_1px_0_rgba(255,255,255,1)] dark:shadow-[0_0_70px_-18px_rgba(255,255,255,0.16),inset_0_1px_0_rgba(255,255,255,0.2)]">
              <div
                aria-hidden="true"
                className="dark:hidden pointer-events-none absolute top-0 left-8 h-[2px] w-12 bg-zinc-950 rounded-b-full"
              />
              <div
                aria-hidden="true"
                className="hidden dark:block pointer-events-none absolute inset-x-10 -top-px h-[1.5px] bg-gradient-to-r from-transparent via-white/90 to-transparent shadow-[0_0_12px_rgba(255,255,255,0.85)]"
              />

              <div className="space-y-2 mb-6">
                <div className="flex items-center justify-between">
                  <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-zinc-950 dark:text-white">
                    {title}
                  </h1>
                  <BoyunjiLogoBoxed className="size-8 text-zinc-900 dark:text-white lg:hidden" />
                </div>
                <p className="text-xs sm:text-sm text-zinc-500 dark:text-zinc-400">
                  {subtitle}
                </p>
              </div>

              {children}

              {footerSwitchPrompt && (
                <div className="mt-5 pt-4 border-t border-zinc-200/80 dark:border-white/15 text-center">
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    {footerSwitchPrompt}
                  </p>
                </div>
              )}
            </div>
          </section>
        </div>
      </main>

      {/* ── 底部极简署名 ── */}
      <footer className="relative z-10 w-full max-w-6xl mx-auto px-6 sm:px-10 pb-5 pt-2 flex items-center justify-between text-[11px] text-zinc-400 dark:text-zinc-500 select-none">
        <span>{heroCopy.copyright}</span>
      </footer>

      {dialogs}
    </div>
  );
}
