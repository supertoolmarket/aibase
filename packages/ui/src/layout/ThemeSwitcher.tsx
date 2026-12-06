import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Palette, Sun, Moon, Monitor, Check, Sparkles } from 'lucide-react';
import { Button } from '../components/ui/button.js';
import { Popover, PopoverTrigger, PopoverContent } from '../components/ui/popover.js';
import { Tooltip, TooltipTrigger, TooltipContent } from '../components/ui/tooltip.js';
import { useTheme, SHADCN_THEMES, RADII, type Mode } from '../hooks/use-theme.js';

export function ThemeSwitcher() {
  const { t, i18n } = useTranslation();
  const { mode, setMode, colorTheme, setColorTheme, radius, setRadius, toggleTheme } = useTheme();
  const [open, setOpen] = useState(false);

  const currentThemeObj = SHADCN_THEMES.find((item) => item.id === colorTheme) || SHADCN_THEMES[0];
  const currentThemeLabel = i18n.language?.startsWith('zh') ? currentThemeObj.zhName : currentThemeObj.name;

  return (
    <div className="flex items-center gap-1">
      {/* 快捷明暗模式切换按钮 */}
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className="size-8 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted/60 transition-colors cursor-pointer"
            onClick={toggleTheme}
            aria-label={t('ui:theme.toggleAria', '切换深浅色外观')}
            data-testid="theme-toggle-button"
          >
            {mode === 'light' && <Sun className="size-4 text-amber-500" />}
            {mode === 'dark' && <Moon className="size-4 text-blue-400" />}
            {mode === 'system' && <Monitor className="size-4 text-muted-foreground" />}
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom">
          {mode === 'system'
            ? t('ui:theme.tooltipSystem', '外观：跟随系统 (点击切换)')
            : mode === 'dark'
            ? t('ui:theme.tooltipDark', '外观：深色模式 (点击切换)')
            : t('ui:theme.tooltipLight', '外观：浅色模式 (点击切换)')}
        </TooltipContent>
      </Tooltip>

      {/* 主题定制 Popover */}
      <Popover open={open} onOpenChange={setOpen}>
        <Tooltip>
          <TooltipTrigger asChild>
            <PopoverTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="relative size-8 rounded-lg p-0 text-muted-foreground hover:text-foreground hover:bg-muted/60 transition-colors cursor-pointer"
                aria-label={t('ui:theme.paletteAria', '主题与个性化风格定制')}
                data-testid="theme-palette-button"
              >
                <Palette className="size-4" />
                <span
                  className="absolute bottom-1 right-1 size-2 rounded-full ring-1 ring-background shrink-0"
                  style={{ backgroundColor: currentThemeObj.color }}
                />
              </Button>
            </PopoverTrigger>
          </TooltipTrigger>
          <TooltipContent side="bottom">
            {t('ui:theme.paletteTooltip', { name: currentThemeLabel, defaultValue: `主题风格定制 (${currentThemeLabel})` })}
          </TooltipContent>
        </Tooltip>

        <PopoverContent
          align="end"
          sideOffset={8}
          className="w-72 rounded-xl border border-border/80 bg-popover p-3.5 text-popover-foreground shadow-2xl space-y-3.5 z-50"
        >
          {/* 头部标题 */}
          <div className="flex items-center justify-between border-b border-border/40 pb-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
              <Sparkles className="size-3.5 text-primary" />
              <span>{t('ui:theme.panelTitle', '主题与风格定制')}</span>
            </div>
            <span className="text-[10px] text-muted-foreground font-mono">shadcn/ui</span>
          </div>

          {/* 1. 外观模式切换 */}
          <div className="space-y-1.5">
            <div className="text-[11px] font-medium text-muted-foreground">{t('ui:theme.modeLabel', '外观模式')}</div>
            <div className="grid grid-cols-3 gap-1 bg-muted/50 p-1 rounded-lg border border-border/40">
              {[
                { id: 'light', label: t('ui:theme.modeLight', '浅色'), icon: Sun },
                { id: 'dark', label: t('ui:theme.modeDark', '深色'), icon: Moon },
                { id: 'system', label: t('ui:theme.modeSystem', '系统'), icon: Monitor },
              ].map((item) => {
                const Icon = item.icon;
                const isActive = mode === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setMode(item.id as Mode)}
                    className={`flex items-center justify-center gap-1.5 py-1.5 px-2 rounded-md text-xs font-medium transition-all cursor-pointer ${
                      isActive
                        ? 'bg-background text-foreground shadow-xs font-semibold'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    <Icon className="size-3.5" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 2. 主题主色板 */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px] font-medium text-muted-foreground">
              <span>{t('ui:theme.colorLabel', '主色彩预设')}</span>
              <span className="text-[10px] text-muted-foreground font-mono">
                {currentThemeLabel}
              </span>
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {SHADCN_THEMES.map((themeItem) => {
                const isActive = colorTheme === themeItem.id;
                return (
                  <button
                    key={themeItem.id}
                    type="button"
                    onClick={() => setColorTheme(themeItem.id)}
                    className={`flex items-center gap-1.5 rounded-lg border px-2 py-1.5 text-xs transition-all text-left cursor-pointer ${
                      isActive
                        ? 'border-primary bg-primary/5 text-foreground font-semibold shadow-2xs ring-1 ring-primary/30'
                        : 'border-border/50 hover:bg-muted/60 text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    <span
                      className="size-3 rounded-full shrink-0 flex items-center justify-center shadow-2xs"
                      style={{ backgroundColor: themeItem.color }}
                    >
                      {isActive && <Check className="size-2 text-white stroke-[3]" />}
                    </span>
                    <span className="truncate text-[11px]">{themeItem.name}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 3. 圆角风格调整 */}
          <div className="space-y-1.5">
            <div className="text-[11px] font-medium text-muted-foreground">{t('ui:theme.radiusLabel', '控件圆角 (Radius)')}</div>
            <div className="grid grid-cols-5 gap-1">
              {RADII.map((r) => {
                const isActive = radius === r.value;
                return (
                  <button
                    key={r.value}
                    type="button"
                    onClick={() => setRadius(r.value)}
                    className={`py-1 text-center rounded-md border text-xs font-mono transition-all cursor-pointer ${
                      isActive
                        ? 'border-primary bg-primary text-primary-foreground font-semibold shadow-2xs'
                        : 'border-border/40 hover:bg-muted/60 text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {r.label}
                  </button>
                );
              })}
            </div>
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}

export default ThemeSwitcher;
