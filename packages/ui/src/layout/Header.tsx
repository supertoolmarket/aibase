import React from 'react';
import { useTranslation } from 'react-i18next';
import {
  Check,
  ChevronDown,
  Clock,
  KeyRound,
  LogOut,
  ShieldAlert,
  Sun,
  Moon,
} from 'lucide-react';
import { apiGet, apiPost } from '../http/client.js';
import { useAuthStore } from '../stores/auth.store.js';
import { SidebarTrigger } from '../components/ui/sidebar.js';
import {
  Breadcrumb,
  BreadcrumbList,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '../components/ui/breadcrumb.js';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from '../components/ui/dropdown-menu.js';
import { Button } from '../components/ui/button.js';
import { useLanguageSwitch } from '../hooks/use-language-switch.js';
import { ThemeSwitcher } from './ThemeSwitcher.js';
import { GlobalSearchCommand } from '../components/search/GlobalSearchCommand.js';
import { LANGUAGE_LABELS, LANGUAGE_GLYPHS, type SupportedLanguage } from '../i18n/index.js';
import type { TenantBrief, AccountBrief, MemberBrief, RoleBrief } from '../stores/auth.store.js';
import {
  applyTenantMenuLayout,
  filterMenuByPermissions,
  type NavMenuItem,
} from '../components/sidebar/filterMenuByPermissions.js';
import { resolveBreadcrumbs, type BreadcrumbSubItem } from './resolveBreadcrumbs.js';
import { DEFAULT_CORE_NAV_ITEMS, buildMergedNavTree } from '../components/sidebar/defaultNav.js';
import { useExtensionHeaderItems } from '../framework/extensions/ExtensionContext.js';

export interface HeaderProps {
  currentPath?: string;
  onNavigate?: (path: string) => void;
  customNavItems?: NavMenuItem[];
  tenants?: TenantBrief[];
  currentTenant?: { id: string; name: string; slug?: string; logo?: string | null } | null;
  isSwitchingTenant?: boolean;
  switchingTenantId?: string | null;
  tenantSwitchError?: string | null;
  onSwitchTenant?: (tenantId: string) => void | Promise<void>;
  account?: AccountBrief | null;
  member?: MemberBrief | null;
  roles?: RoleBrief[];
  permissions?: string[];
  onLogout?: () => void;
}

export function Header({
  currentPath = '/',
  onNavigate,
  customNavItems = [],
  tenants = [],
  currentTenant,
  isSwitchingTenant = false,
  switchingTenantId,
  tenantSwitchError,
  onSwitchTenant,
  account,
  member,
  roles = [],
  permissions = [],
  onLogout,
}: HeaderProps) {
  const { t } = useTranslation();
  const { current: currentLang, switchLanguage, supported: supportedLangs } = useLanguageSwitch();
  const isPlatformOperator = useAuthStore((s) => s.isPlatformOperator);
  const menuLayout = useAuthStore((s) => s.menuLayout);
  const deploymentMode = useAuthStore((s) => s.deploymentMode);
  const tenantIsSuperAdmin = useAuthStore((s) => s.tenantIsSuperAdmin);
  const passwordResetRequired = useAuthStore((s) => s.passwordResetRequired);

  const [sudoBanner, setSudoBanner] = React.useState<{
    active: boolean;
    remainingSeconds: number;
  } | null>(null);
  const [exitingSudo, setExitingSudo] = React.useState(false);

  const isBusinessTenant = Boolean(currentTenant?.id && currentTenant?.slug !== 'platform');

  const fetchSudoStatus = React.useCallback(async () => {
    if (!isPlatformOperator || !isBusinessTenant) {
      setSudoBanner(null);
      return;
    }
    try {
      const res = await apiGet<{ active: boolean; remainingSeconds?: number }>('/auth/sudo/status');
      if (res?.active) {
        setSudoBanner({ active: true, remainingSeconds: res.remainingSeconds ?? 0 });
      } else {
        setSudoBanner(null);
      }
    } catch {
      setSudoBanner(null);
    }
  }, [isPlatformOperator, isBusinessTenant]);

  React.useEffect(() => {
    void fetchSudoStatus();
    const onSudoChanged = () => void fetchSudoStatus();
    window.addEventListener('admin:sudo-changed', onSudoChanged);
    return () => window.removeEventListener('admin:sudo-changed', onSudoChanged);
  }, [fetchSudoStatus, currentTenant?.id]);

  React.useEffect(() => {
    if (!sudoBanner?.active) return;
    const timer = setInterval(() => {
      setSudoBanner((prev) =>
        prev!.remainingSeconds > 1
          ? { ...prev!, remainingSeconds: prev!.remainingSeconds - 1 }
          : null,
      );
    }, 1000);
    return () => clearInterval(timer);
  }, [sudoBanner?.active]);

  const handleExitSudo = async () => {
    setExitingSudo(true);
    try {
      await apiPost('/auth/sudo/deactivate');
      setSudoBanner(null);
      window.dispatchEvent(new CustomEvent('admin:sudo-changed'));
    } finally {
      setExitingSudo(false);
    }
  };

  const formatCountdown = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  const allNavItems = React.useMemo(() => {
    return buildMergedNavTree(DEFAULT_CORE_NAV_ITEMS, customNavItems);
  }, [customNavItems]);

  const isSystemTenant = Boolean(
    currentTenant && (currentTenant.slug === 'platform' || (currentTenant as any).isSystem === true),
  );

  const authorizedNavItems = React.useMemo(() => {
    const layoutApplied = applyTenantMenuLayout(allNavItems, menuLayout);
    return filterMenuByPermissions(layoutApplied, permissions, {
      isPlatformOperator,
      deploymentMode,
      isSystemTenant,
      hasTenantContext: Boolean(currentTenant),
      isTenantSuperAdmin: tenantIsSuperAdmin,
      passwordResetRequired,
    });
  }, [allNavItems, menuLayout, permissions, isPlatformOperator, deploymentMode, isSystemTenant, currentTenant, tenantIsSuperAdmin, passwordResetRequired]);

  const breadcrumbs = React.useMemo(() => {
    return resolveBreadcrumbs(currentPath, allNavItems, authorizedNavItems);
  }, [currentPath, allNavItems, authorizedNavItems]);

  const cleanCurrentPath = React.useMemo(() => {
    return (currentPath || '/').split('?')[0] || '/';
  }, [currentPath]);

  const resolveCrumbText = React.useCallback(
    (
      label: string,
      i18nKey?: string,
      labelI18n?: Partial<Record<'zh' | 'en' | 'ja', string>>,
    ) => labelI18n?.[currentLang] ?? (i18nKey ? t(i18nKey, label) : label),
    [currentLang, t],
  );

  const renderBreadcrumbDropdownMenu = (items: BreadcrumbSubItem[]) => {
    const elements: React.ReactNode[] = [];
    let lastGroupCode: string | undefined;

    items.forEach((sub, subIdx) => {
      if (sub.groupCode && sub.groupCode !== lastGroupCode) {
        if (subIdx > 0) {
          elements.push(<DropdownMenuSeparator key={`sep-${sub.groupCode}-${subIdx}`} />);
        }
        elements.push(
          <DropdownMenuLabel
            key={`grp-${sub.groupCode}-${subIdx}`}
            className="px-2 py-1 text-[11px] font-medium text-muted-foreground"
          >
            {resolveCrumbText(sub.groupLabel || sub.groupCode, sub.groupI18nKey, sub.groupLabelI18n)}
          </DropdownMenuLabel>,
        );
        lastGroupCode = sub.groupCode;
      }

      const subText = resolveCrumbText(sub.label, sub.i18nKey, sub.labelI18n);
      const isActiveItem = sub.path === cleanCurrentPath;

      elements.push(
        <DropdownMenuItem
          key={`${sub.code}-${sub.path}`}
          onSelect={() => {
            if (!isActiveItem) {
              onNavigate?.(sub.path);
            }
          }}
          className={isActiveItem ? 'bg-accent/60 font-medium text-foreground text-xs' : 'text-xs'}
        >
          <span className="truncate">{subText}</span>
          {isActiveItem && <Check className="ml-auto size-3.5 text-primary shrink-0" />}
        </DropdownMenuItem>,
      );
    });

    return (
      <DropdownMenuContent align="start" className="min-w-[11rem] max-h-80 overflow-y-auto">
        {elements}
      </DropdownMenuContent>
    );
  };

  const abortControllerRef = React.useRef<AbortController>(new AbortController());
  const [generationToken, setGenerationToken] = React.useState<number>(0);

  React.useEffect(() => {
    abortControllerRef.current.abort();
    abortControllerRef.current = new AbortController();
    setGenerationToken((prev) => prev + 1);

    return () => {
      abortControllerRef.current.abort();
    };
  }, [currentTenant?.id, switchingTenantId]);

  const headerItems = useExtensionHeaderItems();
  const visibleHeaderItems = React.useMemo(() => {
    return headerItems.filter((item) => {
      if (!item.requiresPermission || item.requiresPermission.length === 0) return true;
      if (!permissions) return false;
      if (permissions.includes('*')) return true;
      return item.requiresPermission.every((p: string) => permissions.includes(p));
    });
  }, [headerItems, permissions]);

  return (
    <>
    <header
      data-slot="app-header"
      className="sticky top-0 z-30 flex h-13 w-full shrink-0 items-center justify-between gap-3 border-b border-border/70 bg-background/95 px-4 backdrop-blur-md shadow-2xs transition-all select-none"
    >
      {/* 左侧：侧边栏开关 + 精致面包屑导航 */}
      <div className="flex items-center gap-2.5 min-w-0 flex-1 overflow-hidden">
        <SidebarTrigger className="size-8 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted/50 cursor-pointer shrink-0" />
        <div className="hidden h-3.5 w-px bg-border/60 sm:block shrink-0" />
        <Breadcrumb className="hidden sm:flex min-w-0 flex-1 overflow-hidden">
          <BreadcrumbList className="text-xs flex-nowrap whitespace-nowrap">
            {breadcrumbs.map((crumb, idx) => {
              const isLast = idx === breadcrumbs.length - 1;
              const crumbLabel = resolveCrumbText(crumb.label, crumb.i18nKey, crumb.labelI18n);
              const hasDropdown = Boolean(crumb.dropdownItems && crumb.dropdownItems.length > 0);

              return (
                <React.Fragment key={`${crumb.path || ''}-${idx}`}>
                  <BreadcrumbItem className={isLast ? 'min-w-0 truncate' : 'shrink-0'}>
                    {crumb.isCurrent ? (
                      hasDropdown ? (
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <button
                              type="button"
                              data-testid="breadcrumb-active-node"
                              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-semibold text-foreground hover:bg-muted/70 transition-colors cursor-pointer truncate max-w-full"
                            >
                              <span className="truncate">{crumbLabel}</span>
                              <ChevronDown className="size-3 text-muted-foreground/80 shrink-0" />
                            </button>
                          </DropdownMenuTrigger>
                          {renderBreadcrumbDropdownMenu(crumb.dropdownItems!)}
                        </DropdownMenu>
                      ) : (
                        <BreadcrumbPage data-testid="breadcrumb-active-node" className="text-xs font-semibold text-foreground truncate">
                          {crumbLabel}
                        </BreadcrumbPage>
                      )
                    ) : crumb.isGroup ? (
                      hasDropdown ? (
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <button
                              type="button"
                              data-testid="breadcrumb-group-node"
                              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-normal text-muted-foreground hover:text-foreground hover:bg-muted/70 transition-colors cursor-pointer select-none"
                            >
                              <span>{crumbLabel}</span>
                              <ChevronDown className="size-3 text-muted-foreground/70 shrink-0" />
                            </button>
                          </DropdownMenuTrigger>
                          {renderBreadcrumbDropdownMenu(crumb.dropdownItems!)}
                        </DropdownMenu>
                      ) : (
                        <span
                          data-testid="breadcrumb-group-node"
                          className="text-xs text-muted-foreground font-normal cursor-default select-none"
                        >
                          {crumbLabel}
                        </span>
                      )
                    ) : (
                      <BreadcrumbLink
                        data-testid="breadcrumb-link-node"
                        href={crumb.path}
                        className="text-xs text-muted-foreground hover:text-foreground transition-colors"
                        onClick={(e) => {
                          e.preventDefault();
                          onNavigate?.(crumb.path!);
                        }}
                      >
                        {crumbLabel}
                      </BreadcrumbLink>
                    )}
                  </BreadcrumbItem>
                  {!isLast && <BreadcrumbSeparator />}
                </React.Fragment>
              );
            })}
          </BreadcrumbList>
        </Breadcrumb>
      </div>

      {/* 右侧：全局命令检索 + 插件消息/待办角标 + 语言切换 + 明暗主题 */}
      <div className="flex items-center gap-1.5 shrink-0">
        <GlobalSearchCommand customNavItems={customNavItems} onNavigate={onNavigate} />

        {/* 插件注入的 Header 自定义状态与按钮项 */}
        {!(isSwitchingTenant || switchingTenantId) && visibleHeaderItems.map((item) => {
          const Comp = item.component;
          const compKey = `${currentTenant?.id ?? 'none'}-${generationToken}-${item.id}`;
          return (
            <div key={compKey} data-testid={`header-item-${item.id}`} className="flex items-center">
              <Comp
                key={compKey}
                tenantId={currentTenant?.id ?? null}
                account={account}
                member={member}
                signal={abortControllerRef.current.signal}
                generationToken={generationToken}
              />
            </div>
          );
        })}

        {/* 语言快捷切换菜单（展示当前语言精简图标：中 / E / 日） */}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="size-8 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted/60 cursor-pointer"
              title={`${t('ui:shell.displayLanguage', '界面语言')}: ${LANGUAGE_LABELS[currentLang]}`}
              aria-label={t('ui:shell.displayLanguage', '切换语言')}
              data-testid="language-switcher-trigger"
            >
              <span className="text-xs font-semibold select-none leading-none">
                {LANGUAGE_GLYPHS[currentLang]}
              </span>
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-36 rounded-xl p-1 shadow-lg">
            <DropdownMenuLabel className="text-[11px] text-muted-foreground">
              {t('ui:shell.displayLanguage', '界面语言')}
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            {supportedLangs.map((lang) => (
              <DropdownMenuItem
                key={lang}
                onClick={() => switchLanguage(lang as SupportedLanguage)}
                data-testid={`lang-item-${lang}`}
                className="flex items-center justify-between rounded-md text-xs cursor-pointer"
              >
                <span className="flex items-center gap-2">
                  <span className="inline-flex size-4 items-center justify-center rounded-[4px] border border-border bg-muted/40 text-[10px] font-semibold leading-none text-muted-foreground">
                    {LANGUAGE_GLYPHS[lang as SupportedLanguage]}
                  </span>
                  <span>{LANGUAGE_LABELS[lang as SupportedLanguage]}</span>
                </span>
                {currentLang === lang && <Check className="size-3.5 text-primary" />}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>

        {/* 主题风格定制与明暗切换 */}
        <ThemeSwitcher />
      </div>
    </header>
    {sudoBanner?.active && (
      <div
        data-testid="sudo-active-banner"
        className="flex items-center justify-between gap-3 border-b border-amber-500/40 bg-amber-500/15 px-4 py-1.5 text-xs text-amber-900 dark:text-amber-200 shrink-0"
      >
        <div className="flex items-center gap-2 min-w-0">
          <KeyRound className="size-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
          <span className="font-semibold truncate">
            {t('ui:security.sudoBannerTitle', 'Sudo 跨租户提权生效中')}
          </span>
          <span className="inline-flex items-center gap-1 rounded border border-amber-600/40 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[11px] shrink-0">
            <Clock className="size-3" />
            {formatCountdown(sudoBanner.remainingSeconds)}
          </span>
          <span className="hidden md:inline text-amber-800/80 dark:text-amber-200/80 truncate">
            · {t('ui:security.sudoBannerAuditNote', '所有查看与操作均记入不可篡改审计日志')}
          </span>
        </div>
        <Button
          size="sm"
          variant="outline"
          disabled={exitingSudo}
          onClick={() => void handleExitSudo()}
          data-testid="sudo-banner-exit-btn"
          className="h-6 px-2 text-[11px] border-amber-600/40 bg-background/70 hover:bg-destructive hover:text-destructive-foreground shrink-0 cursor-pointer"
        >
          <LogOut className="size-3 mr-1" />
          {t('ui:security.exitSudoNow', '立即退出')}
        </Button>
      </div>
    )}
    </>
  );
}
