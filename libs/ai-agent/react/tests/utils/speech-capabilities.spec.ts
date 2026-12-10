import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { detectSpeechCapabilities } from '../../src/utils/speech-capabilities';

describe('Spike V-02: Web Speech API 浏览器支持率与优雅隐藏降级探针 (TC-V02-01 ~ TC-V02-05)', () => {
  const originalWindow = globalThis.window;

  beforeEach(() => {
    // 默认重置 window 属性
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.window = originalWindow;
  });

  it('TC-V02-01: 非安全 HTTP IP 上下文保守降级断言', () => {
    // 模拟 HTTP IP 访问环境 (如 http://192.168.1.100:8080)
    Object.defineProperty(window, 'isSecureContext', {
      value: false,
      writable: true,
      configurable: true,
    });
    (window as any).SpeechRecognition = vi.fn();
    (window as any).speechSynthesis = {};

    const caps = detectSpeechCapabilities();

    expect(caps.secureContext).toBe(false);
    expect(caps.recognitionSupported).toBe(false);
    expect(caps.reason).toContain('非安全上下文');
  });

  it('TC-V02-02: 非安全父页面嵌入 HTTPS iframe 权威判定断言', () => {
    // 页面处于 HTTPS，但作为 iframe 嵌入 HTTP 父页面，浏览器权威判定 window.isSecureContext === false
    Object.defineProperty(window, 'isSecureContext', {
      value: false,
      writable: true,
      configurable: true,
    });
    delete (window as any).location;
    (window as any).location = { protocol: 'https:', hostname: 'app.example.com' };
    (window as any).SpeechRecognition = vi.fn();

    const caps = detectSpeechCapabilities();

    // 必须权威以 window.isSecureContext 为准，坚决判定为 false
    expect(caps.secureContext).toBe(false);
    expect(caps.recognitionSupported).toBe(false);
    expect(caps.reason).toContain('非安全上下文');
  });

  it('TC-V02-03: 缺失 SpeechRecognition API 优雅隐藏断言', () => {
    // 模拟裁剪版 Chromium 或 Firefox，无 SpeechRecognition
    Object.defineProperty(window, 'isSecureContext', {
      value: true,
      writable: true,
      configurable: true,
    });
    delete (window as any).SpeechRecognition;
    delete (window as any).webkitSpeechRecognition;
    (window as any).speechSynthesis = {};

    expect(() => {
      const caps = detectSpeechCapabilities();
      expect(caps.hasRecognition).toBe(false);
      expect(caps.recognitionSupported).toBe(false);
      expect(caps.reason).toContain('未实现或已裁剪');
    }).not.toThrow();
  });

  it('TC-V02-04: 安全环境与 API 均就绪完整支持断言', () => {
    // 标准 HTTPS 域名环境且 API 就绪
    Object.defineProperty(window, 'isSecureContext', {
      value: true,
      writable: true,
      configurable: true,
    });
    (window as any).SpeechRecognition = vi.fn();
    (window as any).speechSynthesis = {};

    const caps = detectSpeechCapabilities();

    expect(caps.secureContext).toBe(true);
    expect(caps.hasRecognition).toBe(true);
    expect(caps.hasSynthesis).toBe(true);
    expect(caps.recognitionSupported).toBe(true);
    expect(caps.synthesisSupported).toBe(true);
    expect(caps.reason).toBeUndefined();
  });

  it('TC-V02-05: 语音输入与语音合成独立性判定断言', () => {
    // 支持 TTS，但不支持 STT
    Object.defineProperty(window, 'isSecureContext', {
      value: true,
      writable: true,
      configurable: true,
    });
    delete (window as any).SpeechRecognition;
    delete (window as any).webkitSpeechRecognition;
    (window as any).speechSynthesis = {};

    const caps = detectSpeechCapabilities();

    expect(caps.synthesisSupported).toBe(true);
    expect(caps.recognitionSupported).toBe(false);
  });

  it('SSR / Node.js 运行时优雅兜底断言', () => {
    // 模拟非浏览器环境
    const currentWindow = globalThis.window;
    delete (globalThis as any).window;

    const caps = detectSpeechCapabilities();

    expect(caps.recognitionSupported).toBe(false);
    expect(caps.synthesisSupported).toBe(false);
    expect(caps.reason).toContain('非浏览器');

    globalThis.window = currentWindow;
  });

  it('window.isSecureContext 为 undefined 时的 fallback 逻辑断言', () => {
    // 模拟不支持 window.isSecureContext 的古老浏览器
    delete (window as any).isSecureContext;
    delete (window as any).location;
    (window as any).location = { protocol: 'https:', hostname: 'secure.local' };
    (window as any).SpeechRecognition = vi.fn();

    const caps = detectSpeechCapabilities();
    expect(caps.secureContext).toBe(true);
    expect(caps.recognitionSupported).toBe(true);

    // 非安全 host/protocol
    (window as any).location = { protocol: 'http:', hostname: '192.168.1.1' };
    const capsInsecure = detectSpeechCapabilities();
    expect(capsInsecure.secureContext).toBe(false);
    expect(capsInsecure.recognitionSupported).toBe(false);

    // localhost 判定
    (window as any).location = { protocol: 'http:', hostname: 'localhost' };
    expect(detectSpeechCapabilities().secureContext).toBe(true);

    // 127.0.0.1 判定
    (window as any).location = { protocol: 'http:', hostname: '127.0.0.1' };
    expect(detectSpeechCapabilities().secureContext).toBe(true);

    // window.location 不存在时的兜底保护
    delete (window as any).location;
    expect(detectSpeechCapabilities().secureContext).toBe(false);
  });

});
