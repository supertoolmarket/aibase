import { useTranslation } from 'react-i18next';
import i18n, { SUPPORTED_LANGUAGES, type SupportedLanguage } from '../i18n/index.js';
import { apiClient } from '../http/client.js';

export function switchLanguage(lang: SupportedLanguage): void {
  document.cookie = `lang=${lang};path=/;max-age=${365 * 24 * 60 * 60};SameSite=Lax`;
  document.documentElement.lang = lang;
  localStorage.setItem('lang', lang);
  apiClient.defaults.headers.common['Accept-Language'] = lang;
  void i18n.changeLanguage(lang);
}

export function useLanguageSwitch() {
  const { i18n: instance } = useTranslation();
  const lang = (instance.language || 'zh').toLowerCase();
  const current: SupportedLanguage =
    SUPPORTED_LANGUAGES.find((l) => lang.startsWith(l)) || 'zh';

  return {
    current,
    supported: SUPPORTED_LANGUAGES,
    switchLanguage,
  };
}
