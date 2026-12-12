import React from 'react';
import { useTranslation } from 'react-i18next';
import {
  Building2,
  Check,
  ChevronRight,
  ChevronsUpDown,
  Info,
  LogOut,
  RefreshCw,
  Search,
  ShieldCheck,
} from 'lucide-react';
import { AboutAibaseDialog } from './AboutAibaseDialog.js';
import { spaNavigate } from '../../router/spaNavigate.js';
import { localName } from '../../lib/local-name.js';
import {
  Sidebar,
  SidebarHeader,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarGroupContent,
  SidebarMenu,
  SidebarMenuItem,
  SidebarMenuButton,
  useSidebar,
} from '../ui/sidebar.js';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuItem,
} from '../ui/dropdown-menu.js';
import { Avatar, AvatarImage, AvatarFallback } from '../ui/avatar.js';
import { Badge } from '../ui/badge.js';
import { BoyunjiLogo } from '../BoyunjiLogo.js';
import { NavIcon } from './NavIcon.js';
import type { NavMenuItem } from './filterMenuByPermissions.js';
import { applyTenantMenuLayout, filterMenuByPermissions } from './filterMenuByPermissions.js';
import { DEFAULT_CORE_NAV_ITEMS, buildMergedNavTree } from './defaultNav.js';
import { useLanguageSwitch } from '../../hooks/use-language-switch.js';
import { useAuthStore, type TenantBrief, type AccountBrief, type MemberBrief, type RoleBrief } from '../../stores/auth.store.js';
import { cn } from '../../lib/utils.js';

export interface SidebarNavProps {
  currentPath?: string;
  onNavigate?: (path: string) => void;
  permissions?: string[];
  customNavItems?: NavMenuItem[];
  tenants?: TenantBrief[];
  currentTenant?: { id: string; name: string; i18n_name?: Record<string, string> | null; slug?: string; logo?: string | null; brandTitle?: string | null } | null;
  isSwitchingTenant?: boolean;
  switchingTenantId?: string | null;
  tenantSwitchError?: string | null;
  onSwitchTenant?: (tenantId: string) => void | Promise<void>;
  account?: AccountBrief | null;
  member?: MemberBrief | null;
  roles?: RoleBrief[];
  onLogout?: () => void;
}

function hasActiveDescendant(node: NavMenuItem, currentPath: string): boolean {
  if (node.path && node.path === currentPath) return true;
  if (!node.children || node.children.length === 0) return false;
  return node.children.some((child) => hasActiveDescendant(child, currentPath));
}

export function SidebarNav({
  currentPath = '/',
  onNavigate,
  permissions = [],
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
  onLogout,
}: SidebarNavProps) {
  const { t, i18n } = useTranslation();
  const { current: currentLang } = useLanguageSwitch();
  const [userMenuOpen, setUserMenuOpen] = React.useState(false);
  const [aboutOpen, setAboutOpen] = React.useState(false);
  const { state, isMobile, setOpenMobile } = useSidebar();
  const [collapsedDirs, setCollapsedDirs] = React.useState<Record<string, boolean>>({});
  const [tenantKeyword, setTenantKeyword] = React.useState('');

  const filteredTenants = React.useMemo(() => {
    const kw = tenantKeyword.trim().toLowerCase();
    if (!kw) return tenants;
    return tenants.filter(
      (tItem) =>
        tItem.name.toLowerCase().includes(kw) ||
        tItem.slug.toLowerCase().includes(kw) ||
        tItem.tenantId.toLowerCase().includes(kw),
    );
  }, [tenants, tenantKeyword]);

  const rawItems = React.useMemo(() => {
    return buildMergedNavTree(DEFAULT_CORE_NAV_ITEMS, customNavItems);
  }, [customNavItems]);

  const isPlatformOperator = useAuthStore((s) => s.isPlatformOperator);
  const deploymentMode = useAuthStore((s) => s.deploymentMode);
  const tenantIsSuperAdmin = useAuthStore((s) => s.tenantIsSuperAdmin);
  const passwordResetRequired = useAuthStore((s) => s.passwordResetRequired);
  const menuLayout = useAuthStore((s) => s.menuLayout);

  const isSystemTenant = Boolean(
    currentTenant && (currentTenant.slug === 'platform' || (currentTenant as any).isSystem === true),
  );

  const menuTree = React.useMemo(() => {
    const layoutApplied = applyTenantMenuLayout(rawItems, menuLayout);
    return filterMenuByPermissions(layoutApplied, permissions, {
      isPlatformOperator,
      deploymentMode,
      isSystemTenant,
      hasTenantContext: Boolean(currentTenant),
      isTenantSuperAdmin: tenantIsSuperAdmin,
      passwordResetRequired,
    });
  }, [rawItems, menuLayout, permissions, isPlatformOperator, deploymentMode, isSystemTenant, currentTenant, tenantIsSuperAdmin, passwordResetRequired]);

  const resolveLabel = React.useCallback(
    (item: NavMenuItem): string => {
      if (item.labelI18n?.[currentLang]) return item.labelI18n[currentLang]!;
      return item.i18nKey ? t(item.i18nKey, item.label) : item.label;
    },
    [currentLang, t],
  );

  const isDirExpanded = (dir: NavMenuItem): boolean => {
    if (dir.code in collapsedDirs) {
      return !collapsedDirs[dir.code];
    }
    if (hasActiveDescendant(dir, currentPath)) {
      return true;
    }
    return !dir.defaultCollapsed;
  };

  const toggleDir = (code: string, currentlyExpanded: boolean) => {
    setCollapsedDirs((prev) => ({ ...prev, [code]: currentlyExpanded }));
  };

  const handleItemClick = (path: string, e: React.MouseEvent) => {
    e.preventDefault();
    onNavigate?.(path);
    if (isMobile) {
      setOpenMobile(false);
    }
  };

  const handleTenantSelect = (tenantId: string) => {
    onSwitchTenant?.(tenantId);
  };

  const showText = state === 'expanded' || isMobile;

  const perms = permissions || [];
  const isSuperAdmin = perms.includes('*') || roles.some((r) => r.isSuperAdmin);
  const roleTitle = isSuperAdmin
    ? t('ui:shell.superAdmin', '超级管理员')
    : roles.length > 0
      ? roles[0].name
      : t('ui:shell.ordinaryMember', '普通成员');
  const userName = localName(member, i18n.language) || member?.nickname || member?.name || account?.displayName || t('ui:shell.unassigned', '未认证');
  const userSubtitle = isPlatformOperator && !member && currentTenant ? t('ui:shell.platformMaintenance', '平台运维（非企业成员）') : member?.username || roleTitle;
  const userInitial = userName.charAt(0).toUpperCase();
  const currentTenantName = localName(currentTenant, i18n.language) || currentTenant?.name || t('ui:shell.selectWorkspace', '选择工作空间');

  const renderLeafItem = (item: NavMenuItem) => {
    const isActive = currentPath === item.path;
    const label = resolveLabel(item);

    return (
      <SidebarMenuItem key={item.code}>
        <SidebarMenuButton
          isActive={isActive}
          data-admin-route={item.path}
          tooltip={label}
          onClick={(e) => handleItemClick(item.path, e)}
          className={cn(
            'h-8 rounded-[5px] px-2.5 text-[13px] transition-colors',
            isActive
              ? 'bg-sidebar-accent/80 text-foreground font-medium hover:bg-sidebar-accent'
              : 'text-muted-foreground hover:bg-sidebar-accent/45 hover:text-foreground font-normal',
          )}
        >
          <NavIcon
            name={item.icon}
            className={cn(
              'size-4 shrink-0 transition-colors',
              isActive ? 'text-foreground' : 'text-muted-foreground/80',
            )}
          />
          {showText && <span className="truncate flex-1 text-left">{label}</span>}
          {showText && item.badge && (
            <span className="ml-auto flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold leading-none text-primary-foreground">
              {item.badge}
            </span>
          )}
        </SidebarMenuButton>
      </SidebarMenuItem>
    );
  };

  const renderCollapsibleItem = (item: NavMenuItem) => {
    const label = resolveLabel(item);
    const expanded = isDirExpanded(item);
    const isGroupActive = hasActiveDescendant(item, currentPath);

    return (
      <SidebarMenuItem key={item.code}>
        <SidebarMenuButton
          tooltip={label}
          onClick={() => toggleDir(item.code, expanded)}
          className={cn(
            'h-8 rounded-[5px] px-2.5 text-[13px] transition-colors',
            isGroupActive
              ? 'bg-transparent text-foreground font-medium hover:bg-sidebar-accent/45'
              : 'text-muted-foreground hover:bg-sidebar-accent/45 hover:text-foreground font-normal',
          )}
        >
          <NavIcon
            name={item.icon}
            className={cn(
              'size-4 shrink-0 transition-colors',
              isGroupActive ? 'text-foreground' : 'text-muted-foreground/80',
            )}
          />
          {showText && <span className="truncate flex-1 text-left">{label}</span>}
          {showText && (
            <ChevronRight
              className={cn(
                'ml-auto size-3.5 shrink-0 text-muted-foreground/60 transition-transform duration-200',
                expanded && 'rotate-90',
              )}
            />
          )}
        </SidebarMenuButton>
        {showText && expanded && item.children && item.children.length > 0 && (
          <ul className="my-0.5 ml-3.5 flex flex-col gap-0.5 border-l border-sidebar-border/70 pl-2.5">
            {item.children.map((child) => {
              const childActive = currentPath === child.path;
              const childLabel = resolveLabel(child);
              return (
                <li key={child.code}>
                  <button
                    type="button"
                    data-admin-route={child.path}
                    onClick={(e) => handleItemClick(child.path, e)}
                    className={cn(
                      'flex h-7 w-full items-center gap-2 rounded-[4px] px-2 text-xs transition-colors cursor-pointer',
                      childActive
                        ? 'bg-sidebar-accent/80 text-foreground font-medium hover:bg-sidebar-accent'
                        : 'text-muted-foreground/85 hover:bg-sidebar-accent/45 hover:text-foreground font-normal',
                    )}
                  >
                    <span className="truncate flex-1 text-left">{childLabel}</span>
                    {child.badge && (
                      <span className="ml-auto flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold leading-none text-primary-foreground">
                        {child.badge}
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </SidebarMenuItem>
    );
  };

  const renderTopSection = (section: NavMenuItem) => {
    const sectionLabel = resolveLabel(section);
    if (section.collapsible || section.defaultCollapsed) {
      const expanded = isDirExpanded(section);
      return (
        <SidebarGroup key={section.code} className="px-0 py-1.5">
          {showText && (
            <SidebarGroupLabel asChild>
              <button
                type="button"
                onClick={() => toggleDir(section.code, expanded)}
                className="flex w-full items-center justify-between px-2 py-1 text-[11px] font-medium tracking-wider text-muted-foreground/65 hover:text-muted-foreground transition-colors cursor-pointer select-none"
              >
                <span className="truncate">{sectionLabel}</span>
                <ChevronRight
                  className={cn(
                    'size-3 shrink-0 opacity-60 transition-transform duration-200',
                    expanded && 'rotate-90',
                  )}
                />
              </button>
            </SidebarGroupLabel>
          )}
          {(expanded || !showText) && (
            <SidebarGroupContent>
              <SidebarMenu className="gap-0.5">
                {section.children?.map((item) =>
                  item.children && item.children.length > 0
                    ? renderCollapsibleItem(item)
                    : renderLeafItem(item),
                )}
              </SidebarMenu>
            </SidebarGroupContent>
          )}
        </SidebarGroup>
      );
    }

    return (
      <SidebarGroup key={section.code} className="px-0 py-1.5">
        {showText && (
          <SidebarGroupLabel className="px-2.5 pb-1 pt-0.5 text-[11px] font-medium tracking-wider text-muted-foreground/70 select-none">
            {sectionLabel}
          </SidebarGroupLabel>
        )}
        <SidebarGroupContent>
          <SidebarMenu className="gap-0.5">
            {section.children?.map((item) =>
              item.children && item.children.length > 0
                ? renderCollapsibleItem(item)
                : renderLeafItem(item),
            )}
          </SidebarMenu>
        </SidebarGroupContent>
      </SidebarGroup>
    );
  };

  return (
    <>
    <Sidebar collapsible="icon" className="border-r border-sidebar-border/80 bg-sidebar/95">
      {/* Header: 品牌标识与租户切换器（优先读取租户自定义品牌标题与 Logo） */}
      <SidebarHeader className="px-2.5 pt-2.5 pb-2 border-b-0">
        {tenants.length <= 1 ? (
          <div className="flex h-11 items-center gap-2.5 rounded-xl px-2 select-none">
            <div className="flex aspect-square size-8 shrink-0 items-center justify-center rounded-lg border border-primary/20 bg-primary/10 text-primary overflow-hidden">
              {currentTenant?.logo ? (
                <img src={currentTenant.logo} alt="" className="size-full object-cover" />
              ) : (
                <BoyunjiLogo className="size-6" />
              )}
            </div>
            {showText && (
              <div className="grid flex-1 text-left text-sm leading-tight min-w-0">
                <span className="truncate font-semibold tracking-tight text-foreground">
                  {currentTenant?.brandTitle || t('ui:brand', '智搭 AIBase')}
                </span>
                <span className="truncate text-xs text-muted-foreground">
                  {currentTenantName}
                </span>
              </div>
            )}
          </div>
        ) : (
          <DropdownMenu onOpenChange={(open) => { if (!open) setTenantKeyword(''); }}>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                disabled={isSwitchingTenant}
                data-testid="tenant-switcher-trigger"
                className="flex h-11 w-full items-center gap-2.5 rounded-xl px-2 text-left transition-colors hover:bg-sidebar-accent/70 data-[state=open]:bg-sidebar-accent cursor-pointer"
              >
                <div className="flex aspect-square size-8 shrink-0 items-center justify-center rounded-lg border border-primary/20 bg-primary/10 text-primary overflow-hidden">
                  {isSwitchingTenant ? (
                    <RefreshCw className="size-4 animate-spin" />
                  ) : currentTenant?.logo ? (
                    <img src={currentTenant.logo} alt="" className="size-full object-cover" />
                  ) : (
                    <BoyunjiLogo className="size-6" />
                  )}
                </div>
                {showText && (
                  <>
                    <div className="grid flex-1 text-left text-sm leading-tight min-w-0">
                      <span className="truncate font-semibold tracking-tight text-foreground">
                        {currentTenant?.brandTitle || t('ui:brand', '智搭 AIBase')}
                      </span>
                      <span className="truncate text-xs text-muted-foreground">
                        {currentTenantName}
                      </span>
                    </div>
                    <ChevronsUpDown className="ml-auto size-4 shrink-0 text-muted-foreground/60" />
                  </>
                )}
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" sideOffset={4} className="w-64 rounded-xl p-1.5 shadow-lg">
              <DropdownMenuLabel className="px-2 py-1 text-[11px] font-semibold text-muted-foreground">
                {t('ui:shell.availableTenants', '切换企业租户')} ({tenants.length})
              </DropdownMenuLabel>
              {tenants.length > 8 && (
                <div className="px-1.5 pb-1.5">
                  <div className="relative flex items-center">
                    <Search className="pointer-events-none absolute left-2 size-3.5 text-muted-foreground/70" />
                    <input
                      type="text"
                      value={tenantKeyword}
                      onChange={(e) => setTenantKeyword(e.target.value)}
                      onKeyDown={(e) => e.stopPropagation()}
                      placeholder={t('ui:shell.searchTenant', '搜索租户名称...')}
                      className="h-7 w-full rounded-md border border-border/80 bg-background pl-7 pr-2 text-xs outline-none focus:ring-1 focus:ring-primary/40"
                    />
                  </div>
                </div>
              )}
              <DropdownMenuSeparator />
              <div className="max-h-72 overflow-y-auto overscroll-contain pr-0.5 admin-sidebar-scroll">
                {filteredTenants.length === 0 ? (
                  <div className="py-4 text-center text-xs text-muted-foreground">
                    {t('common:noData', '暂无匹配租户')}
                  </div>
                ) : (
                  filteredTenants.map((tItem) => {
                    const isCurrent = currentTenant?.id === tItem.tenantId;
                    const isCurrentDisabled = isCurrent && !tenantSwitchError;
                    const isItemSwitching = switchingTenantId === tItem.tenantId;
                    return (
                      <DropdownMenuItem
                        key={tItem.tenantId}
                        disabled={isCurrentDisabled || isSwitchingTenant}
                        onClick={() => handleTenantSelect(tItem.tenantId)}
                        data-testid={`tenant-item-${tItem.tenantId}`}
                        className={cn(
                          'flex items-center gap-2 rounded-lg p-2 text-xs cursor-pointer',
                          isCurrent && 'bg-accent/60 font-medium',
                        )}
                      >
                        <div className="flex size-6 shrink-0 items-center justify-center rounded-md border bg-muted/40">
                          <Building2 className="size-3.5 text-muted-foreground" />
                        </div>
                        <span className="flex-1 truncate">{tItem.name}</span>
                        {isItemSwitching ? (
                          <RefreshCw className="size-3.5 animate-spin text-primary" />
                        ) : isCurrent ? (
                          <Check className="size-3.5 text-primary shrink-0" />
                        ) : null}
                      </DropdownMenuItem>
                    );
                  })
                )}
              </div>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </SidebarHeader>

      {/* Content: 精致三层导航树（极细柔和滚动条） */}
      <SidebarContent className="admin-sidebar-scroll px-2 py-1 gap-0.5">
        {menuTree.map((item) => {
          if (item.children && item.children.length > 0) {
            return renderTopSection(item);
          }
          return (
            <SidebarMenu key={item.code} className="gap-0.5 py-0.5">
              {renderLeafItem(item)}
            </SidebarMenu>
          );
        })}
      </SidebarContent>

      {/* Footer: 个人档案与多语言/退出菜单（对齐 Admin 1.0） */}
      <SidebarFooter className="p-2 border-t border-sidebar-border/60">
        <DropdownMenu open={userMenuOpen} onOpenChange={setUserMenuOpen}>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              data-testid="user-profile-trigger"
              className="flex h-11 w-full items-center gap-2.5 rounded-xl px-2 text-left transition-colors hover:bg-sidebar-accent/70 data-[state=open]:bg-sidebar-accent cursor-pointer"
            >
              <Avatar className="size-8 shrink-0 rounded-lg border border-border/70">
                {account?.avatar ? (
                  <AvatarImage src={account.avatar} alt={account.displayName || ''} />
                ) : null}
                <AvatarFallback className="rounded-lg bg-primary/10 text-xs font-semibold text-primary">
                  {userInitial}
                </AvatarFallback>
              </Avatar>
              {showText && (
                <>
                  <div className="grid flex-1 text-left leading-tight min-w-0">
                    <span className="truncate text-xs font-semibold text-foreground">{userName}</span>
                    <span className="truncate text-[11px] text-muted-foreground">{userSubtitle}</span>
                  </div>
                  <ChevronsUpDown className="ml-auto size-3.5 shrink-0 text-muted-foreground/60" />
                </>
              )}
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="start" sideOffset={6} className="w-60 rounded-xl p-1.5 shadow-xl">
            <div className="flex items-center gap-2.5 px-2 py-2">
              <Avatar className="size-8 rounded-lg border border-border/70">
                <AvatarFallback className="rounded-lg bg-primary/10 text-xs font-semibold text-primary">
                  {userInitial}
                </AvatarFallback>
              </Avatar>
              <div className="flex flex-col min-w-0">
                <span className="truncate text-xs font-semibold text-foreground">{userName}</span>
                <span className="truncate text-[11px] text-muted-foreground">{currentTenantName}</span>
              </div>
            </div>
            <DropdownMenuSeparator />
            <div className="px-2 py-1.5 text-[11px] text-muted-foreground flex flex-col gap-1">
              <div className="flex items-center justify-between">
                <span>{t('ui:shell.roleTitle', '身份角色')}</span>
                <Badge variant={isSuperAdmin ? 'default' : 'secondary'} className="text-[10px] py-0">
                  {roleTitle}
                </Badge>
              </div>
              <div className="flex items-center justify-between">
                <span>{t('ui:shell.effectivePermissions', '生效权限')}</span>
                <span className="font-mono text-foreground font-medium">
                  {perms.includes('*')
                    ? t('ui:shell.allPermissions', '通配全量 (*)')
                    : t('ui:shell.itemsCount', { count: perms.length, defaultValue: `${perms.length} 项` })}
                </span>
              </div>
            </div>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onClick={() => spaNavigate('/security')}
              data-testid="sidebar-security-link"
              className="rounded-lg text-xs cursor-pointer py-1.5"
            >
              <ShieldCheck className="size-3.5 mr-2" />
              <span>{t('ui:menu.security', '安全中心')}</span>
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => {
                setUserMenuOpen(false);
                window.setTimeout(() => setAboutOpen(true), 0);
              }}
              data-testid="sidebar-about-aibase"
              className="rounded-lg text-xs cursor-pointer py-1.5"
            >
              <Info className="size-3.5 mr-2" />
              <span>{t('ui:menu.aboutAibase', '关于 AIBase')}</span>
            </DropdownMenuItem>
            <DropdownMenuItem
              variant="destructive"
              onClick={onLogout}
              data-testid="header-logout-button"
              className="rounded-lg text-xs cursor-pointer text-destructive focus:text-destructive py-1.5"
            >
              <LogOut className="size-3.5 mr-2" />
              <span>{t('ui:menu.logout', '退出登录')}</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarFooter>
    </Sidebar>
    <AboutAibaseDialog open={aboutOpen} onOpenChange={setAboutOpen} />
    </>
  );
}
