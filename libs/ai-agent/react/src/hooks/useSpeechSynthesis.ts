import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { normalizeLocale } from '@supertoolmarket/ai-agent-core';
import { detectSpeechCapabilities } from '../utils/speech-capabilities';

export type SpeechSynthesisStatus = 'idle' | 'speaking' | 'paused';

export const SPEECH_RATE_OPTIONS = [0.75, 1, 1.25, 1.5, 2] as const;

/**
 * 清洗 Markdown 语法与代码块，保证语音朗读自然流畅不逐字播报符号
 */
export function stripMarkdownForSpeech(markdown: string): string {
  if (!markdown) return '';
  return markdown
    .replace(/```[\s\S]*?```/g, ' 代码片段已略 ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^>\s?/gm, '')
    .replace(/[*_~]+/g, '')
    .replace(/\|/g, ' ')
    .replace(/^[-:=]{3,}\s*$/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface UseSpeechSynthesisOptions {
  locale?: string;
  initialRate?: number;
}

export interface UseSpeechSynthesisReturn {
  isSupported: boolean;
  status: SpeechSynthesisStatus;
  rate: number;
  setRate: (rate: number) => void;
  cycleRate: () => number;
  speak: (text: string, overrideRate?: number) => void;
  pause: () => void;
  resume: () => void;
  stop: () => void;
  togglePlayPause: (text: string) => void;
}

let activeStopCallback: (() => void) | null = null;

/**
 * 独立 TTS 语音朗读 Hook ([REQ-01-06])
 * - 封装 Web Speech API speechSynthesis，不支持时静默降级；
 * - 支持播放 / 暂停 / 继续 / 停止、倍速切换与全局互斥播报；
 * - 组件卸载时自动清理活跃朗读任务。
 */
export function useSpeechSynthesis(
  options: UseSpeechSynthesisOptions = {},
): UseSpeechSynthesisReturn {
  const { locale = 'zh-CN', initialRate = 1 } = options;
  const capabilities = useMemo(() => detectSpeechCapabilities(), []);
  const isSupported = capabilities.hasSynthesis;

  const [status, setStatus] = useState<SpeechSynthesisStatus>('idle');
  const [rate, setRateState] = useState<number>(initialRate);
  const utteranceRef = useRef<SpeechSynthesisUtterance | null>(null);
  const lastTextRef = useRef<string>('');
  const statusRef = useRef<SpeechSynthesisStatus>('idle');
  statusRef.current = status;

  const stop = useCallback(() => {
    if ('speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
    }
    if (utteranceRef.current) {
      utteranceRef.current.onstart = null;
      utteranceRef.current.onend = null;
      utteranceRef.current.onerror = null;
      utteranceRef.current.onpause = null;
      utteranceRef.current.onresume = null;
      utteranceRef.current = null;
    }
    setStatus('idle');
  }, []);

  const speak = useCallback(
    (rawText: string, overrideRate?: number) => {
      if (!isSupported) return;
      const cleanText = stripMarkdownForSpeech(rawText);
      if (!cleanText) return;

      // 全局互斥：通知上一条正在朗读的消息复位状态
      if (activeStopCallback && activeStopCallback !== stop) {
        activeStopCallback();
      }
      stop();

      const UtteranceCtor = (window as any).SpeechSynthesisUtterance;
      if (!UtteranceCtor) return;

      const utterance: SpeechSynthesisUtterance = new UtteranceCtor(cleanText);
      const targetLang = normalizeLocale(locale);
      utterance.lang = targetLang;
      utterance.rate = overrideRate ?? rate;

      try {
        const voices = window.speechSynthesis.getVoices?.() || [];
        const langPrefix = targetLang.toLowerCase().split('-')[0];
        const matchedVoice =
          voices.find((v) => v.lang?.toLowerCase() === targetLang.toLowerCase()) ||
          voices.find((v) => v.lang?.toLowerCase().startsWith(langPrefix));
        if (matchedVoice) {
          utterance.voice = matchedVoice;
        }
      } catch {
        // ignore voice lookup errors
      }

      utterance.onstart = () => {
        setStatus('speaking');
      };
      utterance.onpause = () => {
        setStatus('paused');
      };
      utterance.onresume = () => {
        setStatus('speaking');
      };
      utterance.onend = () => {
        utteranceRef.current = null;
        if (activeStopCallback === stop) activeStopCallback = null;
        setStatus('idle');
      };
      utterance.onerror = () => {
        utteranceRef.current = null;
        if (activeStopCallback === stop) activeStopCallback = null;
        setStatus('idle');
      };

      lastTextRef.current = rawText;
      utteranceRef.current = utterance;
      activeStopCallback = stop;
      setStatus('speaking');

      try {
        window.speechSynthesis.speak(utterance);
      } catch {
        utteranceRef.current = null;
        setStatus('idle');
      }
    },
    [isSupported, locale, rate, stop],
  );

  const pause = useCallback(() => {
    if (!isSupported) return;
    if (statusRef.current === 'speaking') {
      try {
        window.speechSynthesis.pause();
        setStatus('paused');
      } catch {
        stop();
      }
    }
  }, [isSupported, stop]);

  const resume = useCallback(() => {
    if (!isSupported) return;
    if (statusRef.current === 'paused') {
      try {
        window.speechSynthesis.resume();
        setStatus('speaking');
      } catch {
        if (lastTextRef.current) {
          speak(lastTextRef.current);
        }
      }
    }
  }, [isSupported, speak]);

  const setRate = useCallback(
    (nextRate: number) => {
      setRateState(nextRate);
      // 若正在朗读，立即以新倍速重播当前文本
      if (statusRef.current === 'speaking' && lastTextRef.current) {
        speak(lastTextRef.current, nextRate);
      }
    },
    [speak],
  );

  const cycleRate = useCallback(() => {
    const idx = SPEECH_RATE_OPTIONS.indexOf(rate as (typeof SPEECH_RATE_OPTIONS)[number]);
    const nextRate = SPEECH_RATE_OPTIONS[(idx + 1) % SPEECH_RATE_OPTIONS.length];
    setRate(nextRate);
    return nextRate;
  }, [rate, setRate]);

  const togglePlayPause = useCallback(
    (text: string) => {
      if (statusRef.current === 'idle') {
        speak(text);
      } else if (statusRef.current === 'speaking') {
        pause();
      } else {
        resume();
      }
    },
    [speak, pause, resume],
  );

  useEffect(() => {
    return () => {
      if (activeStopCallback === stop) {
        activeStopCallback = null;
        stop();
      }
    };
  }, [stop]);

  return {
    isSupported,
    status,
    rate,
    setRate,
    cycleRate,
    speak,
    pause,
    resume,
    stop,
    togglePlayPause,
  };
}
