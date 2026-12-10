import { describe, it, expect } from 'vitest';
import {
  normalizeLocaleCode,
  normalizeLocale,
  formatLanguageSystemPrompt,
  SupportedLocale,
  AgentLocaleMessages,
} from '../../src';

describe('UT-CORE-04: normalizeLocaleCode (Mapping & Fallback)', () => {
  it('should normalize Chinese locale variants to zh-CN', () => {
    expect(normalizeLocaleCode('zh')).toBe('zh-CN');
    expect(normalizeLocaleCode('zh-CN')).toBe('zh-CN');
    expect(normalizeLocaleCode('zh_cn')).toBe('zh-CN');
    expect(normalizeLocaleCode('zh-Hans')).toBe('zh-CN');
    expect(normalizeLocaleCode('zh-TW')).toBe('zh-CN');
    expect(normalizeLocaleCode('zh-HK')).toBe('zh-CN');
  });

  it('should normalize English locale variants to en-US', () => {
    expect(normalizeLocaleCode('en')).toBe('en-US');
    expect(normalizeLocaleCode('en-US')).toBe('en-US');
    expect(normalizeLocaleCode('en_us')).toBe('en-US');
    expect(normalizeLocaleCode('en-GB')).toBe('en-US');
  });

  it('should normalize Japanese locale variants to ja-JP', () => {
    expect(normalizeLocaleCode('ja')).toBe('ja-JP');
    expect(normalizeLocaleCode('ja-JP')).toBe('ja-JP');
    expect(normalizeLocaleCode('ja_jp')).toBe('ja-JP');
  });

  it('should fallback to default or specified fallback on unknown/invalid code', () => {
    expect(normalizeLocaleCode(null)).toBe('zh-CN');
    expect(normalizeLocaleCode(undefined)).toBe('zh-CN');
    expect(normalizeLocaleCode('fr-FR')).toBe('zh-CN');
    expect(normalizeLocaleCode('unknown', 'en-US')).toBe('en-US');
    expect(normalizeLocale('zh')).toBe('zh-CN');
  });
});

describe('UT-CORE-05: formatLanguageSystemPrompt', () => {
  it('should output proper instruction for English (en-US)', () => {
    const prompt = formatLanguageSystemPrompt('en-US');
    expect(prompt).toContain('<language_instruction>');
    expect(prompt).toContain('English (en-US)');
    expect(prompt).toContain('</language_instruction>');
  });

  it('should output proper instruction for Japanese (ja-JP)', () => {
    const prompt = formatLanguageSystemPrompt('ja-JP');
    expect(prompt).toContain('<language_instruction>');
    expect(prompt).toContain('日本語（ja-JP）');
    expect(prompt).toContain('</language_instruction>');
  });

  it('should output proper instruction for Chinese (zh-CN) by default', () => {
    const prompt = formatLanguageSystemPrompt('zh-CN');
    expect(prompt).toContain('<language_instruction>');
    expect(prompt).toContain('简体中文 (zh-CN)');
    expect(prompt).toContain('</language_instruction>');
  });
});

describe('UT-CORE-06: AgentLocaleMessages static contract guard', () => {
  it('should conform to AgentLocaleMessages type structure', () => {
    const mockMessages: AgentLocaleMessages = {
      common: {
        confirm: '确定',
        cancel: '取消',
        close: '关闭',
        copy: '复制',
        copied: '已复制',
        copyFailed: '复制失败',
        retry: '重试',
        loading: '加载中',
      },
      trigger: {
        tooltip: '提示',
        unreadCount: '未读',
        ariaLabel: '标签',
      },
      drawer: {
        title: '标题',
        subtitle: '副标题',
        modeDrawer: '抽屉',
        modeSidebar: '侧栏',
        modeFullscreen: '全屏',
        closeAria: '关闭',
      },
      panel: {
        inputPlaceholder: '输入',
        inputDisabledPlaceholder: '禁用',
        sendButton: '发送',
        stopButton: '停止',
        clearMessages: '清空',
        shortcutHint: '快捷键',
        defaultPromptsTitle: '推荐',
      },
      messageList: {
        userRole: '用户',
        assistantRole: '助手',
        regenerate: '重新生成',
        reasoningToggle: '思考过程',
        reasoningRunning: '正在思考',
        reasoningFinished: '已完成思考',
        emptyPlaceholder: '空',
      },
      error: {
        genericTitle: '错误',
        retryCountdown: '倒计时',
        rateLimitTitle: '限流',
        authFailedTitle: '鉴权失败',
        networkErrorTitle: '网络错误',
        errorCodePrefix: '错误码',
        nonRetryable: '不可重试',
      },
      viewport: {
        badgeLabel: '当前页面',
        badgeTooltip: '视口感知',
        popoverTitle: '页面上下文详情',
        copySuccess: '复制成功',
        currentPath: '当前路径',
        pageTitle: '页面标题',
        metadata: '单据元数据',
        noMetadata: '暂无附加元数据',
      },
      speech: {
        startListening: '开始',
        stopListening: '结束',
        permissionDenied: '拒绝',
        notSupported: '不支持',
      },
    };

    expect(mockMessages.common.confirm).toBe('确定');
    expect(mockMessages.viewport.badgeLabel).toBe('当前页面');
  });
});
