import { SupportedLocale, LocaleInput } from '../contracts/i18n-locale';

/**
 * 将任意语言输入（包括宿主常用的短码 zh/en/ja、区域码 zh-Hans/zh-HK 等）标准化归一化为核心支持的标准语言代码
 */
export function normalizeLocaleCode(
  input?: LocaleInput | null,
  fallback: SupportedLocale = 'zh-CN'
): SupportedLocale {
  if (!input || typeof input !== 'string') {
    return fallback;
  }

  const clean = input.trim().toLowerCase();

  // 1. 中文匹配
  if (
    clean === 'zh' ||
    clean === 'zh-cn' ||
    clean === 'zh_cn' ||
    clean.startsWith('zh-hans') ||
    clean.startsWith('zh-sg')
  ) {
    return 'zh-CN';
  }

  // 繁体中文也优雅归一为 zh-CN 或支持语言
  if (clean === 'zh-tw' || clean === 'zh-hk' || clean.startsWith('zh-hant')) {
    return 'zh-CN';
  }

  // 2. 英语匹配
  if (
    clean === 'en' ||
    clean === 'en-us' ||
    clean === 'en_us' ||
    clean.startsWith('en-') ||
    clean.startsWith('en_')
  ) {
    return 'en-US';
  }

  // 3. 日语匹配
  if (
    clean === 'ja' ||
    clean === 'ja-jp' ||
    clean === 'ja_jp' ||
    clean.startsWith('ja-') ||
    clean.startsWith('ja_')
  ) {
    return 'ja-JP';
  }

  return fallback;
}

/** 语言码归一化函数常用别名 */
export const normalizeLocale = normalizeLocaleCode;

/**
 * 生成大模型语言响应引导指令
 */
export function formatLanguageSystemPrompt(locale?: SupportedLocale | string): string {
  const norm = normalizeLocaleCode(locale, 'zh-CN');

  if (norm === 'en-US') {
    return [
      '<language_instruction>',
      'User preferred language is English (en-US).',
      'Please respond in fluent, professional English, while keeping code keywords and technical terms accurate.',
      '</language_instruction>',
    ].join('\n');
  }

  if (norm === 'ja-JP') {
    return [
      '<language_instruction>',
      'ユーザーの希望言語は日本語（ja-JP）です。',
      '自然で丁寧な日本語（敬体・「です・ます」調）で回答してください。コードのキーワードや専門用語は正確に維持してください。',
      '</language_instruction>',
    ].join('\n');
  }

  // 默认简体中文
  return [
    '<language_instruction>',
    '用户当前首选语言为简体中文 (zh-CN)。',
    '请使用规范、专业、自然的简体中文作答，保持代码语法与专有名词的准确性。',
    '</language_instruction>',
  ].join('\n');
}
