import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { Languages } from 'lucide-react';

import { cn } from '../../lib/utils.js';
import { Button } from '../ui/button.js';
import { Input } from '../ui/input.js';
import { Label } from '../ui/label.js';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '../ui/dialog.js';

// ── 类型与常量 ──

/** 多语言值：default 为默认名称，其余为各语种版本（未填则展示默认名称） */
export interface MultiLangValue {
  default: string;
  zh: string;
  en: string;
  ja: string;
}

export type LangCode = keyof Omit<MultiLangValue, 'default'>;

export const MULTI_LANG_OPTIONS: { code: LangCode }[] = [
  { code: 'zh' },
  { code: 'en' },
  { code: 'ja' },
];

export const EMPTY_MULTI_LANG_VALUE: MultiLangValue = { default: '', zh: '', en: '', ja: '' };

/** 从原始值归一化为 MultiLangValue（兼容部分字段缺失/多余语言） */
export function toMultiLangValue(v?: Partial<MultiLangValue> | null): MultiLangValue {
  return { ...EMPTY_MULTI_LANG_VALUE, ...(v ?? {}) };
}

// ── 与后端存储格式互转（飞书标准） ──

/** i18next 语言码 → 飞书存储 key */
const LANG_TO_FEISHU: Record<LangCode, string> = { zh: 'zh_cn', en: 'en_us', ja: 'ja_jp' };

/** MultiLangValue → 后端 i18n_name（飞书格式 {"zh_cn":..,"en_us":..,"ja_jp":..}，不含 default，空值剔除） */
export function toI18nName(v: Partial<MultiLangValue> | null | undefined): Record<string, string> | null {
  const val = toMultiLangValue(v);
  const out: Record<string, string> = {};
  for (const lang of MULTI_LANG_OPTIONS) {
    const text = val[lang.code]?.trim();
    if (text) out[LANG_TO_FEISHU[lang.code]] = text;
  }
  return Object.keys(out).length ? out : null;
}

/** 后端 i18n_name（飞书格式）→ MultiLangValue；default 回退到主名称 */
export function fromI18nName(
  i18n: Record<string, string> | null | undefined,
  fallbackDefault = '',
): MultiLangValue {
  const feishuToLang: Record<string, LangCode> = { zh_cn: 'zh', en_us: 'en', ja_jp: 'ja' };
  const out: MultiLangValue = { default: fallbackDefault, zh: '', en: '', ja: '' };
  for (const [feishuKey, lang] of Object.entries(feishuToLang)) {
    out[lang] = i18n?.[feishuKey] ?? '';
  }
  return out;
}

// ── 组件 ──

export interface MultiLangInputProps {
  value?: Partial<MultiLangValue> | null;
  onChange?: (value: MultiLangValue) => void;
  /** 主输入框占位符 */
  placeholder?: string;
  disabled?: boolean;
  className?: string;
}

/**
 * 多语言输入框：主输入框录入默认名称，右侧地球按钮打开「添加其他语种版本」弹窗，
 * 为简体中文 / 英文 / 日文分别录入翻译。参考飞书管理后台交互。
 */
export function MultiLangInput({
  value,
  onChange,
  placeholder,
  disabled,
  className,
}: MultiLangInputProps) {
  const { t } = useTranslation();
  const normalized = React.useMemo(() => toMultiLangValue(value), [value]);

  const [open, setOpen] = React.useState(false);
  const [draft, setDraft] = React.useState<MultiLangValue>(EMPTY_MULTI_LANG_VALUE);

  const openDialog = () => {
    setDraft(toMultiLangValue(value));
    setOpen(true);
  };

  const handleConfirm = () => {
    onChange?.(draft);
    setOpen(false);
  };

  const handleMainChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    onChange?.({ ...normalized, default: e.target.value });
  };

  return (
    <>
      <div className={cn('flex items-stretch rounded-md border border-input bg-transparent transition-[color,box-shadow] focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/20', className)}>
        <Input
          value={normalized.default}
          onChange={handleMainChange}
          placeholder={placeholder}
          disabled={disabled}
          className="rounded-r-none border-0 bg-transparent shadow-none focus-visible:ring-0 focus-visible:ring-offset-0"
          aria-label={t('ui:multiLang.defaultName')}
        />
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={openDialog}
          disabled={disabled}
          aria-label={t('ui:multiLang.addOtherLang')}
          title={t('ui:multiLang.addOtherLang')}
          className="h-9 w-10 shrink-0 rounded-l-none border-0 border-l hover:bg-accent"
        >
          <Languages className="h-4 w-4" />
        </Button>
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('ui:multiLang.dialogTitle')}</DialogTitle>
          </DialogHeader>

          <p className="text-sm text-muted-foreground">
            {t('ui:multiLang.desc')}
          </p>

          <div className="space-y-1.5">
            <Label>
              {t('ui:multiLang.defaultName')} <span className="text-destructive">*</span>
            </Label>
            <Input
              value={draft.default}
              onChange={(e) => setDraft((p) => ({ ...p, default: e.target.value }))}
              placeholder={t('ui:multiLang.defaultNamePlaceholder')}
            />
          </div>

          <div className="space-y-4 rounded-lg bg-muted/40 p-4">
            {MULTI_LANG_OPTIONS.map((lang) => (
              <div key={lang.code} className="space-y-1.5">
                <Label>{t(`common:lang.${lang.code}`)}</Label>
                <Input
                  value={draft[lang.code]}
                  onChange={(e) => setDraft((p) => ({ ...p, [lang.code]: e.target.value }))}
                  placeholder={t('ui:multiLang.placeholder', { lang: t(`common:lang.${lang.code}`) })}
                />
              </div>
            ))}
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              {t('common:cancel')}
            </Button>
            <Button type="button" onClick={handleConfirm}>
              {t('common:confirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

// ── 工具函数 ──

/** 按语言取展示文本；对应语言为空时回退默认名称 */
export function getMultiLangText(
  v: Partial<MultiLangValue> | null | undefined,
  lang: LangCode,
): string {
  const val = toMultiLangValue(v);
  return (val[lang]?.trim() || val.default?.trim() || '—') as string;
}

/** 已填写的语种数量（不含默认名称） */
export function getMultiLangFilledCount(v: Partial<MultiLangValue> | null | undefined): number {
  const val = toMultiLangValue(v);
  return MULTI_LANG_OPTIONS.filter((l) => val[l.code]?.trim()).length;
}
