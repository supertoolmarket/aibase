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

export function toMultiLangValue(v?: Partial<MultiLangValue> | null): MultiLangValue {
  return { ...EMPTY_MULTI_LANG_VALUE, ...(v ?? {}) };
}

const LANG_TO_FEISHU: Record<LangCode, string> = { zh: 'zh_cn', en: 'en_us', ja: 'ja_jp' };

export function toI18nName(v: Partial<MultiLangValue> | null | undefined): Record<string, string> | null {
  const val = toMultiLangValue(v);
  const out: Record<string, string> = {};
  for (const lang of MULTI_LANG_OPTIONS) {
    const text = val[lang.code]?.trim();
    if (text) out[LANG_TO_FEISHU[lang.code]] = text;
  }
  return Object.keys(out).length ? out : null;
}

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

export interface MultiLangInputProps {
  value?: Partial<MultiLangValue> | null;
  onChange?: (value: MultiLangValue) => void;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
}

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

export function getMultiLangText(
  v: Partial<MultiLangValue> | null | undefined,
  lang: LangCode,
): string {
  const val = toMultiLangValue(v);
  return (val[lang]?.trim() || val.default?.trim() || '—') as string;
}

export function getMultiLangFilledCount(v: Partial<MultiLangValue> | null | undefined): number {
  const val = toMultiLangValue(v);
  return MULTI_LANG_OPTIONS.filter((l) => val[l.code]?.trim()).length;
}
