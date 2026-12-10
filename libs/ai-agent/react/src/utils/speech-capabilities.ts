/**
 * Web Speech API 全环境纯函数能力探针
 * 严格依据《01 M02 实现计划》Spike V-02 与《02 单元测试计划》TC-V02-01 ~ TC-V02-05 规约定义
 */
export interface SpeechCapabilities {
  recognitionSupported: boolean; // 是否支持语音输入 (STT)
  synthesisSupported: boolean;   // 是否支持语音合成 (TTS)
  secureContext: boolean;        // 是否处于安全上下文
  hasRecognition: boolean;       // 是否存在 SpeechRecognition API
  hasSynthesis: boolean;         // 是否存在 SpeechSynthesis API
  reason?: string;               // 不支持的具体原因
}

/**
 * 纯函数能力探针：零外部副作用，全程不实例化构造函数，杜绝控制台抛出 TypeError
 */
export function detectSpeechCapabilities(): SpeechCapabilities {
  if (typeof window === 'undefined') {
    return {
      recognitionSupported: false,
      synthesisSupported: false,
      secureContext: false,
      hasRecognition: false,
      hasSynthesis: false,
      reason: '非浏览器运行环境 (SSR / Node.js 运行时)',
    };
  }

  // 安全上下文权威判定：优先以浏览器标准 window.isSecureContext 为准；
  // 仅在古老环境不支持该属性时，才降级判定 localhost 或 https:
  let secureContext = false;
  if (typeof window.isSecureContext === 'boolean') {
    secureContext = window.isSecureContext;
  } else {
    const hostname = window.location?.hostname || '';
    const protocol = window.location?.protocol || '';
    secureContext = hostname === 'localhost' || hostname === '127.0.0.1' || protocol === 'https:';
  }

  const hasRecognition = Boolean(
    (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition
  );
  const hasSynthesis = typeof window.speechSynthesis !== 'undefined';

  let reason: string | undefined;
  if (!secureContext) {
    reason = '非安全上下文环境 (缺少 HTTPS 或处于非安全顶层页面嵌入)，浏览器策略物理阻断麦克风访问';
  } else if (!hasRecognition) {
    reason = '当前浏览器未实现或已裁剪 Web Speech Recognition API';
  }

  const recognitionSupported = secureContext && hasRecognition;
  const synthesisSupported = hasSynthesis;

  return {
    recognitionSupported,
    synthesisSupported,
    secureContext,
    hasRecognition,
    hasSynthesis,
    reason,
  };
}
