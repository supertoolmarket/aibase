import { canOperateInstance } from '@supertoolmarket/admin-common';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowDown,
  ArrowUp,
  Eye,
  EyeOff,
  Folder,
  ListTree,
  Loader2,
  Lock,
  RotateCcw,
  Save,
} from 'lucide-react';
import { toast } from 'sonner';
import { apiDelete, apiGet, apiPut } from '../../../http/client.js';
import { useAuthStore, type TenantMenuLayoutItem, type TenantMenuLayoutSnapshot } from '../../../stores/auth.store.js';
import { useExtensionNavItems } from '../../../framework/extensions/ExtensionContext.js';
import { DEFAULT_CORE_NAV_ITEMS, buildMergedNavTree } from '../../../components/sidebar/defaultNav.js';
import { PROTECTED_MENU_CODES, type NavMenuItem } from '../../../components/sidebar/filterMenuByPermissions.js';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../../components/ui/card.js';
import { Button } from '../../../components/ui/button.js';
import { Badge } from '../../../components/ui/badge.js';
import { Alert, AlertDescription } from '../../../components/ui/alert.js';

interface EditableMenuItem {
  code: string;
  label: string;
  i18nKey?: string;
  labelI18n?: Partial<Record<'zh' | 'en' | 'ja', string>>;
  path: string;
  parentCode: string | null;
  sortOrder: number;
  disabled: boolean;
  isContainer: boolean;
  isProtected: boolean;
  platformOnly?: boolean;
}

function buildEditableItems(
  tree: NavMenuItem[],
  overrides: TenantMenuLayoutItem[],
  isPlatformOperator: boolean,
  deploymentMode: string,
  isSystemTenant: boolean,
  isInstanceOperator: boolean,
): EditableMenuItem[] {
  const canSeePlatform = isPlatformOperator && deploymentMode !== 'singleTenant' && isSystemTenant;
  const overrideMap = new Map(overrides.map((o) => [o.menuCode, o]));
  const items: EditableMenuItem[] = [];

  function walk(nodes: NavMenuItem[], defaultParent: string | null) {
    nodes.forEach((n, idx) => {
      if (n.platformOnly && !canSeePlatform) return;
      if (n.instanceOperatorOnly && !isInstanceOperator) return;
      const ov = overrideMap.get(n.code);
      const isContainer = Boolean((n.children && n.children.length > 0) || !n.path);
      const isProtected = PROTECTED_MENU_CODES.has(n.code);
      items.push({
        code: n.code,
        label: n.label,
        i18nKey: n.i18nKey,
        labelI18n: n.labelI18n,
        path: n.path || '',
        parentCode: ov ? ov.parentCode : (n.parentCode ?? defaultParent),
        sortOrder: ov ? ov.sortOrder : (n.order ?? (idx + 1) * 10),
        disabled: isProtected ? false : Boolean(ov?.disabled),
        isContainer,
        isProtected,
        platformOnly: n.platformOnly,
      });
      if (n.children && n.children.length > 0) {
        walk(n.children, n.code);
      }
    });
  }

  walk(tree, null);
  return items.sort((a, b) => a.sortOrder - b.sortOrder);
}

export const MenuLayoutPage: React.FC = () => {
  const { t, i18n } = useTranslation();
  const currentLang = (i18n?.language || 'zh').slice(0, 2) as 'zh' | 'en' | 'ja';
  const customNavItems = useExtensionNavItems();
  const isPlatformOperator = useAuthStore((s) => s.isPlatformOperator);
  const deploymentMode = useAuthStore((s) => s.deploymentMode);
  const currentTenant = useAuthStore((s) => s.currentTenant);
  const isSystemTenant = Boolean(
    currentTenant && (currentTenant.slug === 'platform' || (currentTenant as any).isSystem === true),
  );
  const tenantIsSuperAdmin = useAuthStore((s) => s.tenantIsSuperAdmin);
  const passwordResetRequired = useAuthStore((s) => s.passwordResetRequired);
  const isInstanceOperator = canOperateInstance({ deploymentMode, isSystemTenant, isPlatformOperator, hasTenantContext: Boolean(currentTenant), isTenantSuperAdmin: tenantIsSuperAdmin, passwordResetRequired });
  const refreshMenuLayout = useAuthStore((s) => s.refreshMenuLayout);

  const [items, setItems] = useState<EditableMenuItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const mergedTree = useMemo(
    () => buildMergedNavTree(DEFAULT_CORE_NAV_ITEMS, customNavItems),
    [customNavItems],
  );

  const loadLayout = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiGet<TenantMenuLayoutSnapshot>('/menu-layout');
      const overrides = res?.overrides ?? [];
      setItems(buildEditableItems(mergedTree, overrides, isPlatformOperator, deploymentMode, isSystemTenant, isInstanceOperator));
    } catch (err: any) {
      setError(err?.message);
      setItems(buildEditableItems(mergedTree, [], isPlatformOperator, deploymentMode, isSystemTenant, isInstanceOperator));
    } finally {
      setLoading(false);
    }
  }, [mergedTree, isPlatformOperator, deploymentMode, isSystemTenant, isInstanceOperator]);

  useEffect(() => {
    void loadLayout();
  }, [loadLayout]);

  const containers = useMemo(
    () => items.filter((i) => i.isContainer),
    [items],
  );

  const toggleDisabled = (code: string) => {
    setItems((prev) =>
      prev.map((item) => {
        if (item.code !== code || item.isProtected) return item;
        return { ...item, disabled: !item.disabled };
      }),
    );
  };

  const moveOrder = (code: string, direction: 'up' | 'down') => {
    setItems((prev) => {
      const target = prev.find((i) => i.code === code)!;
      const siblings = prev
        .filter((i) => i.parentCode === target.parentCode)
        .sort((a, b) => a.sortOrder - b.sortOrder);
      const idx = siblings.findIndex((i) => i.code === code);
      const swapIdx = direction === 'up' ? idx - 1 : idx + 1;
      if (swapIdx < 0 || swapIdx >= siblings.length) return prev;

      const reordered = [...siblings];
      const [moved] = reordered.splice(idx, 1);
      reordered.splice(swapIdx, 0, moved);

      const newOrderMap = new Map(reordered.map((s, i) => [s.code, (i + 1) * 10]));
      return prev
        .map((item) =>
          newOrderMap.has(item.code) ? { ...item, sortOrder: newOrderMap.get(item.code)! } : item,
        )
        .sort((a, b) => a.sortOrder - b.sortOrder);
    });
  };

  const changeParent = (code: string, nextParentCode: string | null) => {
    setItems((prev) =>
      prev.map((item) =>
        item.code === code ? { ...item, parentCode: nextParentCode || null } : item,
      ),
    );
  };

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    try {
      await apiPut('/menu-layout', {
        items: items.map((item, idx) => ({
          menuCode: item.code,
          parentCode: item.parentCode,
          groupCode: null,
          sortOrder: (idx + 1) * 10,
          disabled: item.isProtected ? false : item.disabled,
        })),
      });
      await refreshMenuLayout();
      toast.success(t('ui:menuLayout.savedSuccess', '租户菜单布局已保存并即时生效'));
      await loadLayout();
    } catch (err: any) {
      setError(err?.message);
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async () => {
    setSaving(true);
    setError(null);
    try {
      await apiDelete('/menu-layout');
      await refreshMenuLayout();
      toast.success(t('ui:menuLayout.resetSuccess', '已恢复默认菜单布局'));
      await loadLayout();
    } catch (err: any) {
      setError(err?.message);
    } finally {
      setSaving(false);
    }
  };

  const resolveLabel = useCallback(
    (item: EditableMenuItem): string => {
      if (item.labelI18n?.[currentLang]) return item.labelI18n[currentLang]!;
      return item.i18nKey ? t(item.i18nKey, item.label) : item.label;
    },
    [currentLang, t],
  );

  const rootItems = useMemo(
    () => items.filter((i) => !i.parentCode).sort((a, b) => a.sortOrder - b.sortOrder),
    [items],
  );

  const childrenOf = useCallback(
    (parentCode: string) =>
      items.filter((i) => i.parentCode === parentCode).sort((a, b) => a.sortOrder - b.sortOrder),
    [items],
  );

  const renderRow = (item: EditableMenuItem, depth: number, siblingIndex: number, siblingCount: number) => {
    const children = childrenOf(item.code);
    const displayLabel = resolveLabel(item);
    return (
      <React.Fragment key={item.code}>
        <div
          data-testid={`menu-layout-row-${item.code}`}
          className={`flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-lg border p-3 transition-colors ${
            item.disabled ? 'bg-muted/40 opacity-65 border-dashed' : 'bg-card border-border/70'
          }`}
          style={{ marginLeft: depth > 0 ? `${depth * 24}px` : undefined }}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            {item.isContainer ? (
              <Folder className="size-4 text-primary shrink-0" />
            ) : (
              <ListTree className="size-4 text-muted-foreground shrink-0" />
            )}
            <span className="font-medium text-sm truncate">{displayLabel}</span>
            <code className="text-[11px] text-muted-foreground bg-muted px-1.5 py-0.5 rounded font-mono">
              {item.code}
            </code>
            {item.path && (
              <span className="hidden md:inline text-xs text-muted-foreground truncate">
                {item.path}
              </span>
            )}
            {item.isProtected && (
              <Badge variant="outline" className="text-[10px] border-primary/40 text-primary">
                <Lock className="size-2.5 mr-1" />
                {t('ui:menuLayout.protectedBadge', '系统保护')}
              </Badge>
            )}
            {item.disabled && (
              <Badge variant="secondary" className="text-[10px] bg-amber-500/15 text-amber-700 dark:text-amber-300">
                {t('ui:menuLayout.hiddenBadge', '已隐藏')}
              </Badge>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {!item.isProtected && !item.isContainer && (
              <select
                aria-label={t('ui:menuLayout.parentAriaLabel', { label: displayLabel, defaultValue: `归属目录 ${displayLabel}` })}
                value={item.parentCode || ''}
                onChange={(e) => changeParent(item.code, e.target.value || null)}
                className="h-7 rounded-md border border-input bg-background px-2 text-xs text-foreground"
              >
                <option value="">{t('ui:menuLayout.topLevelMenu', '顶级菜单')}</option>
                {containers
                  .filter((c) => c.code !== item.code)
                  .map((c) => {
                    const containerLabel = resolveLabel(c);
                    return (
                      <option key={c.code} value={c.code}>
                        {t('ui:menuLayout.belongsToOption', { label: containerLabel, defaultValue: `归属：${containerLabel}` })}
                      </option>
                    );
                  })}
              </select>
            )}

            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="size-7"
              disabled={siblingIndex === 0}
              onClick={() => moveOrder(item.code, 'up')}
              title={t('ui:menuLayout.moveUp', '上移')}
              data-testid={`menu-up-${item.code}`}
            >
              <ArrowUp className="size-3.5" />
            </Button>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="size-7"
              disabled={siblingIndex === siblingCount - 1}
              onClick={() => moveOrder(item.code, 'down')}
              title={t('ui:menuLayout.moveDown', '下移')}
              data-testid={`menu-down-${item.code}`}
            >
              <ArrowDown className="size-3.5" />
            </Button>
            <Button
              type="button"
              size="icon"
              variant={item.disabled ? 'secondary' : 'ghost'}
              className="size-7"
              disabled={item.isProtected}
              onClick={() => toggleDisabled(item.code)}
              title={
                item.isProtected
                  ? t('ui:menuLayout.protectedHideTooltip', '系统保护菜单禁止隐藏')
                  : item.disabled
                    ? t('ui:menuLayout.restore', '恢复显示')
                    : t('ui:menuLayout.hideMenu', '隐藏此菜单')
              }
              data-testid={`menu-toggle-${item.code}`}
            >
              {item.disabled ? <EyeOff className="size-3.5 text-amber-600" /> : <Eye className="size-3.5" />}
            </Button>
          </div>
        </div>
        {children.map((child, cIdx) => renderRow(child, depth + 1, cIdx, children.length))}
      </React.Fragment>
    );
  };

  return (
    <div className="p-6 max-w-5xl mx-auto space-y-5" data-testid="menu-layout-page">
      <Card>
        <CardHeader className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <CardTitle className="text-lg flex items-center gap-2">
              <ListTree className="size-5 text-primary" />
              <span>{t('ui:menuLayout.pageTitle', '租户菜单布局管理')}</span>
            </CardTitle>
            <CardDescription className="text-xs mt-1">
              {t('ui:menuLayout.pageDesc', '支持按租户自定义侧边栏菜单顺序、归属目录与显隐状态；隐藏后对应路由将被同步拦截。')}
            </CardDescription>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={saving || loading}
              onClick={() => void handleReset()}
              data-testid="menu-layout-reset-btn"
            >
              <RotateCcw className="size-3.5 mr-1.5" />
              {t('ui:menuLayout.reset', '恢复默认')}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={saving || loading}
              onClick={() => void handleSave()}
              data-testid="menu-layout-save-btn"
            >
              {saving ? <Loader2 className="size-3.5 mr-1.5 animate-spin" /> : <Save className="size-3.5 mr-1.5" />}
              {t('ui:menuLayout.save', '保存布局')}
            </Button>
          </div>
        </CardHeader>

        <CardContent className="space-y-3">
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          {loading ? (
            <div className="py-12 flex items-center justify-center text-muted-foreground gap-2 text-sm">
              <Loader2 className="size-5 animate-spin text-primary" />
              <span>{t('ui:menuLayout.loadingTree', '正在加载租户菜单树...')}</span>
            </div>
          ) : (
            <div className="space-y-2">
              {rootItems.map((item, idx) => renderRow(item, 0, idx, rootItems.length))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
};
