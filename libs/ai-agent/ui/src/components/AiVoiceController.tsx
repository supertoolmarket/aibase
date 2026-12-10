import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Mic, Pause, Play, Square, Volume2 } from 'lucide-react';
import { clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';
import {
  detectSpeechCapabilities,
  useSpeechSynthesis,
} from '@supertoolmarket/ai-agent-react';
import { type AgentLocaleMessages, normalizeLocale } from '@supertoolmarket/ai-agent-core';
import { getLocaleDictionary } from '../locales';

export interface AiVoiceControllerProps {
  /** STT 识别完成后回填文本回调 */
  onSpeechResult?: (text: string) => void;
  /** STT 实时中间转写预览回调 */
  onInterimResult?: (text: string) => void;
  /** 受控录音状态（供 SpeechInputButton 兼容透传） */
  isListening?: boolean;
  /** 自定义点击回调（受控模式） */
  onClick?: () => void;
  /** 自定义测试 ID（默认 ai-voice-stt-btn） */
  buttonTestId?: string;
  disabled?: boolean;
  locale?: string;
  i18n?: Partial<AgentLocaleMessages>;
  className?: string;
}

/**
 * M17 语音输入控制器（STT 独立通道 · 带声波涟漪与实时中间转写）([REQ-01-06])
 */
export function AiVoiceController({
  onSpeechResult,
  onInterimResult,
  isListening: controlledIsListening,
  onClick,
  buttonTestId = 'ai-voice-stt-btn',
  disabled = false,
  locale = 'zh-CN',
  i18n,
  className,
}: AiVoiceControllerProps) {
  const capabilities = useMemo(() => detectSpeechCapabilities(), []);
  const [internalListening, setInternalListening] = useState(false);
  const [interimText, setInterimText] = useState('');
  const recognitionRef = useRef<any>(null);
  const dict = getLocaleDictionary(locale, i18n);
  const isListening =
    typeof controlledIsListening === 'boolean' ? controlledIsListening : internalListening;

  const abortRecognition = useCallback(() => {
    const active = recognitionRef.current;
    if (active) {
      active.onstart = null;
      active.onresult = null;
      active.onerror = null;
      active.onend = null;
      active.abort?.();
      recognitionRef.current = null;
    }
    setInternalListening(false);
    setInterimText('');
    onInterimResult?.('');
  }, [onInterimResult]);

  const stopRecognition = useCallback(() => {
    recognitionRef.current?.stop?.();
  }, []);

  const startRecognition = useCallback(() => {
    const SpeechRecognitionAPI =
      (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRecognitionAPI) return;

    abortRecognition();

    try {
      const recognition = new SpeechRecognitionAPI();
      recognition.continuous = false;
      recognition.interimResults = true;
      recognition.lang = normalizeLocale(locale);

      recognition.onstart = () => {
        if (recognitionRef.current === recognition) {
          setInternalListening(true);
        }
      };

      recognition.onresult = (event: any) => {
        let finalTranscript = '';
        let interimTranscript = '';
        for (let i = event.resultIndex ?? 0; i < (event.results?.length || 0); i++) {
          const res = event.results[i];
          const text = res?.[0]?.transcript || '';
          if (res?.isFinal !== false) {
            finalTranscript += text;
          } else {
            interimTranscript += text;
          }
        }
        if (interimTranscript) {
          setInterimText(interimTranscript);
          onInterimResult?.(interimTranscript);
        }
        if (finalTranscript.trim()) {
          setInterimText('');
          onInterimResult?.('');
          onSpeechResult?.(finalTranscript.trim());
        }
      };

      recognition.onerror = () => {
        if (recognitionRef.current === recognition) {
          recognitionRef.current = null;
          setInternalListening(false);
          setInterimText('');
          onInterimResult?.('');
        }
      };

      recognition.onend = () => {
        if (recognitionRef.current === recognition) {
          recognitionRef.current = null;
          setInternalListening(false);
          setInterimText('');
          onInterimResult?.('');
        }
      };

      recognitionRef.current = recognition;
      recognition.start();
    } catch {
      abortRecognition();
    }
  }, [abortRecognition, locale, onInterimResult, onSpeechResult]);

  useEffect(() => {
    return () => abortRecognition();
  }, [abortRecognition]);

  // 严格使用 recognitionSupported（含 secureContext 安全上下文校验）
  if (!capabilities.recognitionSupported) {
    return null;
  }

  return (
    <div className="relative inline-flex items-center">
      {isListening && interimText && (
        <div
          data-testid="voice-interim-preview"
          className="absolute bottom-full right-0 mb-2 max-w-[240px] truncate rounded-md border border-primary/30 bg-card px-2.5 py-1 text-[11px] text-foreground shadow-md pointer-events-none"
        >
          {interimText}
        </div>
      )}
      <button
        type="button"
        data-testid={buttonTestId}
        onClick={(e) => {
          e.preventDefault();
          if (onClick) {
            onClick();
            return;
          }
          if (isListening) stopRecognition();
          else startRecognition();
        }}
        disabled={disabled}
        title={isListening ? dict.speech.stopListening : dict.speech.startListening}
        aria-label={isListening ? dict.speech.stopListening : dict.speech.startListening}
        className={twMerge(
          clsx(
            'relative inline-flex items-center justify-center rounded-md p-2 transition-colors focus:outline-none focus:ring-2 focus:ring-ring disabled:opacity-50 cursor-pointer',
            isListening
              ? 'bg-red-100 text-red-600 dark:bg-red-900/30 dark:text-red-400'
              : 'text-muted-foreground hover:bg-muted hover:text-foreground',
            className,
          ),
        )}
      >
        {isListening && (
          <span
            data-testid="voice-ripple-indicator"
            className="absolute inset-0 rounded-md bg-red-500/20 animate-ping pointer-events-none"
            aria-hidden="true"
          />
        )}
        <Mic className="w-4 h-4 relative z-10" />
      </button>
    </div>
  );
}

export interface AiSpeechOutputButtonProps {
  /** 待朗读的消息正文（自动清洗 Markdown） */
  text: string;
  locale?: string;
  className?: string;
}

/**
 * M17 语音朗读控制器（TTS 独立通道 · 支持播放/暂停/停止与倍速切换）([REQ-01-06])
 */
export function AiSpeechOutputButton({
  text,
  locale = 'zh-CN',
  className,
}: AiSpeechOutputButtonProps) {
  const { isSupported, status, rate, cycleRate, togglePlayPause, stop } = useSpeechSynthesis({
    locale,
  });
  const isZh = !locale || locale.startsWith('zh');

  if (!isSupported || !text || !text.trim()) {
    return null;
  }

  return (
    <div
      data-testid="ai-voice-tts-controls"
      className={twMerge(clsx('inline-flex items-center gap-1', className))}
    >
      <button
        type="button"
        data-testid="ai-voice-tts-toggle-btn"
        onClick={() => togglePlayPause(text)}
        title={
          status === 'speaking'
            ? isZh ? '暂停朗读' : 'Pause reading'
            : status === 'paused'
              ? isZh ? '继续朗读' : 'Resume reading'
              : isZh ? '朗读此条回复' : 'Read aloud'
        }
        aria-label={
          status === 'speaking'
            ? isZh ? '暂停朗读' : 'Pause reading'
            : isZh ? '朗读回复' : 'Read aloud'
        }
        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] text-muted-foreground hover:text-foreground hover:bg-muted transition-colors cursor-pointer"
      >
        {status === 'speaking' ? (
          <Pause className="w-3.5 h-3.5 text-primary" />
        ) : status === 'paused' ? (
          <Play className="w-3.5 h-3.5 text-primary" />
        ) : (
          <Volume2 className="w-3.5 h-3.5" />
        )}
        <span>
          {status === 'speaking'
            ? isZh ? '暂停' : 'Pause'
            : status === 'paused'
              ? isZh ? '继续' : 'Resume'
              : isZh ? '朗读' : 'Speak'}
        </span>
      </button>

      {status !== 'idle' && (
        <>
          <button
            type="button"
            data-testid="ai-voice-tts-rate-btn"
            onClick={() => cycleRate()}
            title={isZh ? '切换朗读倍速' : 'Change speech rate'}
            className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-muted/80 hover:bg-muted text-foreground transition-colors cursor-pointer"
          >
            {rate}x
          </button>
          <button
            type="button"
            data-testid="ai-voice-tts-stop-btn"
            onClick={() => stop()}
            title={isZh ? '停止朗读' : 'Stop reading'}
            aria-label={isZh ? '停止朗读' : 'Stop reading'}
            className="p-0.5 rounded text-muted-foreground hover:text-destructive hover:bg-muted transition-colors cursor-pointer"
          >
            <Square className="w-3 h-3 fill-current" />
          </button>
        </>
      )}
    </div>
  );
}
