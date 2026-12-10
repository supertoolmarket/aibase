import { describe, it, expect } from 'vitest';
import { zhCN, enUS, jaJP, getLocaleDictionary, BUILTIN_LOCALES } from '../../src/locales';

describe('UT-UI-01: UI Locales & Dictionary Helper', () => {
  it('should have complete and aligned dictionary structures across all supported languages', () => {
    const requiredSections = [
      'common',
      'trigger',
      'drawer',
      'panel',
      'messageList',
      'error',
      'viewport',
      'speech',
    ] as const;

    const locales = [zhCN, enUS, jaJP];

    for (const loc of locales) {
      for (const sec of requiredSections) {
        expect(loc[sec]).toBeDefined();
        expect(typeof loc[sec]).toBe('object');
        // 保证每个 section 内的值都是非空字符串
        for (const [key, val] of Object.entries(loc[sec])) {
          expect(typeof val).toBe('string');
          expect((val as string).length).toBeGreaterThan(0);
        }
      }
    }

    // 检查字段键名 100% 对齐
    const zhKeys = Object.keys(zhCN).sort();
    const enKeys = Object.keys(enUS).sort();
    const jaKeys = Object.keys(jaJP).sort();
    expect(enKeys).toEqual(zhKeys);
    expect(jaKeys).toEqual(zhKeys);
  });

  it('should normalize locale code and return corresponding dictionary', () => {
    expect(getLocaleDictionary('zh-CN')).toBe(zhCN);
    expect(getLocaleDictionary('zh')).toBe(zhCN);
    expect(getLocaleDictionary('zh-Hans')).toBe(zhCN);

    expect(getLocaleDictionary('en-US')).toBe(enUS);
    expect(getLocaleDictionary('en')).toBe(enUS);
    expect(getLocaleDictionary('en-GB')).toBe(enUS);

    expect(getLocaleDictionary('ja-JP')).toBe(jaJP);
    expect(getLocaleDictionary('ja')).toBe(jaJP);

    // 未知语言优雅回退到 zh-CN
    expect(getLocaleDictionary('fr-FR')).toBe(zhCN);
    expect(getLocaleDictionary(undefined)).toBe(zhCN);
  });

  it('should deeply merge custom overrides into base dictionary', () => {
    const custom = getLocaleDictionary('en-US', {
      common: { confirm: 'CustomOK' } as any,
      panel: { sendButton: 'Go!' } as any,
    });

    expect(custom.common.confirm).toBe('CustomOK');
    expect(custom.common.cancel).toBe('Cancel'); // 保留英文底座
    expect(custom.panel.sendButton).toBe('Go!');
    expect(custom.panel.stopButton).toBe('Stop'); // 保留英文底座
    expect(custom.drawer.title).toBe('AI Business Assistant');
  });
});
