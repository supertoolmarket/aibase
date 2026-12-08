import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import LanguageDetector from 'i18next-browser-languagedetector';

import zhCommon from '@supertoolmarket/admin-common/locales/zh/common.json' with { type: 'json' };
import zhUi from '@supertoolmarket/admin-common/locales/zh/ui.json' with { type: 'json' };
import zhValidation from '@supertoolmarket/admin-common/locales/zh/validation.json' with { type: 'json' };
import zhErrors from '@supertoolmarket/admin-common/locales/zh/errors.json' with { type: 'json' };
import enCommon from '@supertoolmarket/admin-common/locales/en/common.json' with { type: 'json' };
import enUi from '@supertoolmarket/admin-common/locales/en/ui.json' with { type: 'json' };
import enValidation from '@supertoolmarket/admin-common/locales/en/validation.json' with { type: 'json' };
import enErrors from '@supertoolmarket/admin-common/locales/en/errors.json' with { type: 'json' };
import jaCommon from '@supertoolmarket/admin-common/locales/ja/common.json' with { type: 'json' };
import jaUi from '@supertoolmarket/admin-common/locales/ja/ui.json' with { type: 'json' };
import jaValidation from '@supertoolmarket/admin-common/locales/ja/validation.json' with { type: 'json' };
import jaErrors from '@supertoolmarket/admin-common/locales/ja/errors.json' with { type: 'json' };

import { apiClient } from '../http/client.js';

export const SUPPORTED_LANGUAGES = ['zh', 'en', 'ja'] as const;
export type SupportedLanguage = (typeof SUPPORTED_LANGUAGES)[number];

export const LANGUAGE_LABELS: Record<SupportedLanguage, string> = {
  zh: '简体中文',
  en: 'English',
  ja: '日本語',
};

export const LANGUAGE_GLYPHS: Record<SupportedLanguage, string> = {
  zh: '中',
  en: 'E',
  ja: '日',
};

void i18n
  .use(LanguageDetector)
  .use(initReactI18next)
  .init({
    resources: {
      zh: { common: zhCommon, ui: zhUi, validation: zhValidation, errors: zhErrors },
      en: { common: enCommon, ui: enUi, validation: enValidation, errors: enErrors },
      ja: { common: jaCommon, ui: jaUi, validation: jaValidation, errors: jaErrors },
    },
    fallbackLng: 'en',
    supportedLngs: [...SUPPORTED_LANGUAGES],
    load: 'languageOnly',
    defaultNS: 'common',
    ns: ['common', 'ui', 'validation', 'errors'],
    detection: {
      order: ['cookie', 'localStorage', 'navigator'],
      lookupCookie: 'lang',
      lookupLocalStorage: 'lang',
      caches: ['cookie', 'localStorage'],
    },
    interpolation: { escapeValue: false },
  });

apiClient.defaults.headers.common['Accept-Language'] = i18n.language;
if (typeof document !== 'undefined') {
  document.documentElement.lang = i18n.language;
  i18n.on('languageChanged', (lng) => {
    document.documentElement.lang = lng;
    apiClient.defaults.headers.common['Accept-Language'] = lng;
  });
}

export { i18n };
export default i18n;

