import React, { useState } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { AiAttachmentItem } from '@supertoolmarket/ai-agent-core';
import { stripMarkdownForSpeech } from '@supertoolmarket/ai-agent-react';
import { AiReasoningCard } from '../src/cards/AiReasoningCard';
import { AiAttachmentUploader } from '../src/components/AiAttachmentUploader';
import { AiSpeechOutputButton, AiVoiceController } from '../src/components/AiVoiceController';

describe('M17 思考链渲染、多模态附件与双向语音通道', () => {
  describe('1. [REQ-01-08] AiReasoningCard', () => {
    it('推演中应自动展开，推演完毕后自动折叠；用户手动展开后保持展开并支持复制', () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText },
        configurable: true,
      });

      const { rerender } = render(
        <AiReasoningCard
          reasoning="第一步：分析审批流条件分支..."
          isStreaming={true}
          hasFinalContent={false}
          locale="zh-CN"
        />,
      );

      expect(screen.getByTestId('reasoning-content')).toBeTruthy();

      // 开始输出最终正文时应自动折叠
      rerender(
        <AiReasoningCard
          reasoning="第一步：分析审批流条件分支..."
          isStreaming={true}
          hasFinalContent={true}
          locale="zh-CN"
        />,
      );
      expect(screen.queryByTestId('reasoning-content')).toBeNull();

      // 手动点击展开并复制思维链
      fireEvent.click(screen.getByTestId('reasoning-toggle'));
      expect(screen.getByTestId('reasoning-content')).toBeTruthy();

      fireEvent.click(screen.getByTestId('reasoning-copy-btn'));
      expect(writeText).toHaveBeenCalledWith('第一步：分析审批流条件分支...');
    });
  });

  describe('2. [REQ-01-05] AiAttachmentUploader', () => {
    function UploaderHarness(props: {
      initial?: AiAttachmentItem[];
      tokenBudget?: number;
      onParseFile?: (file: File) => Promise<any>;
    }) {
      const [items, setItems] = useState<AiAttachmentItem[]>(props.initial || []);
      return (
        <AiAttachmentUploader
          attachments={items}
          onChange={setItems}
          tokenBudget={props.tokenBudget}
          onParseFile={props.onParseFile}
        />
      );
    }

    it('超 10MB 体积文件应在前端预校验拦截并提示错误', async () => {
      render(<UploaderHarness />);
      const input = screen.getByTestId('ai-attachment-file-input') as HTMLInputElement;
      const hugeFile = new File(['x'], 'huge.pdf', { type: 'application/pdf' });
      Object.defineProperty(hugeFile, 'size', { value: 11 * 1024 * 1024 });

      fireEvent.change(input, { target: { files: [hugeFile] } });

      await waitFor(() => {
        expect(screen.getByTestId('attachment-upload-error').textContent).toContain('10MB');
      });
    });

    it('附件估算 Token 超出预算时应渲染超预算预警条', () => {
      render(
        <UploaderHarness
          tokenBudget={1000}
          initial={[
            {
              id: 'att_1',
              name: 'contract.pdf',
              mimeType: 'application/pdf',
              sizeBytes: 2048,
              kind: 'document',
              extractedText: '合同文本',
              estimatedTokens: 2500,
              status: 'ready',
            },
          ]}
        />,
      );

      expect(screen.getByTestId('attachment-token-warning')).toBeTruthy();
      expect(screen.getByTestId('attachment-chip').textContent).toContain('contract.pdf');
    });
  });

  describe('3. [REQ-01-06] 双向语音交互 (STT / TTS)', () => {
    const origSpeechSynthesis = (window as any).speechSynthesis;
    const origUtterance = (window as any).SpeechSynthesisUtterance;
    const origRecognition = (window as any).SpeechRecognition;

    beforeEach(() => {
      (window as any).SpeechSynthesisUtterance = class MockUtterance {
        text: string;
        lang = '';
        rate = 1;
        voice: any;
        onstart: any;
        onend: any;
        onerror: any;
        onpause: any;
        onresume: any;
        constructor(text: string) {
          this.text = text;
        }
      };
      (window as any).speechSynthesis = {
        speak: vi.fn((u: any) => u.onstart?.()),
        pause: vi.fn(),
        resume: vi.fn(),
        cancel: vi.fn(),
        getVoices: vi.fn(() => [{ lang: 'zh-CN', name: 'Mock ZH' }]),
      };
    });

    afterEach(() => {
      (window as any).speechSynthesis = origSpeechSynthesis;
      (window as any).SpeechSynthesisUtterance = origUtterance;
      (window as any).SpeechRecognition = origRecognition;
    });

    it('stripMarkdownForSpeech 应清洗代码块与 Markdown 符号', () => {
      const cleaned = stripMarkdownForSpeech(
        '### 审批结果\n**同意**通过，详见 [单据](https://example.com)。\n```ts\nconst a = 1;\n```',
      );
      expect(cleaned).toContain('审批结果');
      expect(cleaned).toContain('同意通过');
      expect(cleaned).toContain('代码片段已略');
      expect(cleaned).not.toContain('```');
      expect(cleaned).not.toContain('https://example.com');
    });

    it('AiSpeechOutputButton 应支持朗读、暂停、切换倍速与停止', () => {
      render(<AiSpeechOutputButton text="您好，审批单已通过。" locale="zh-CN" />);

      const toggleBtn = screen.getByTestId('ai-voice-tts-toggle-btn');
      fireEvent.click(toggleBtn);
      expect((window as any).speechSynthesis.speak).toHaveBeenCalledTimes(1);

      const rateBtn = screen.getByTestId('ai-voice-tts-rate-btn');
      expect(rateBtn.textContent).toBe('1x');
      fireEvent.click(rateBtn);
      expect(rateBtn.textContent).toBe('1.25x');

      // 暂停 -> 停止
      fireEvent.click(toggleBtn);
      expect((window as any).speechSynthesis.pause).toHaveBeenCalled();

      fireEvent.click(screen.getByTestId('ai-voice-tts-stop-btn'));
      expect((window as any).speechSynthesis.cancel).toHaveBeenCalled();
    });

    it('AiVoiceController 在支持 SpeechRecognition 时应展示录音按钮并触发结果回填，非安全上下文应静默隐藏', () => {
      let instance: any;
      (window as any).SpeechRecognition = class MockRecognition {
        continuous = false;
        interimResults = false;
        lang = '';
        onstart: any;
        onresult: any;
        onerror: any;
        onend: any;
        start() {
          instance = this;
          this.onstart?.();
        }
        stop() {
          this.onend?.();
        }
        abort() {}
      };

      const origSecure = Object.getOwnPropertyDescriptor(window, 'isSecureContext');
      Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });

      const onResult = vi.fn();
      const { unmount } = render(<AiVoiceController onSpeechResult={onResult} locale="zh-CN" />);

      fireEvent.click(screen.getByTestId('ai-voice-stt-btn'));
      expect(screen.getByTestId('voice-ripple-indicator')).toBeTruthy();

      instance.onresult({
        resultIndex: 0,
        results: [{ isFinal: true, 0: { transcript: '帮我查一下待办' } }],
      });
      expect(onResult).toHaveBeenCalledWith('帮我查一下待办');
      unmount();

      // 非安全上下文 (isSecureContext=false) 时必须隐藏麦克风按钮
      Object.defineProperty(window, 'isSecureContext', { value: false, configurable: true });
      render(<AiVoiceController onSpeechResult={onResult} locale="zh-CN" />);
      expect(screen.queryByTestId('ai-voice-stt-btn')).toBeNull();

      if (origSecure) {
        Object.defineProperty(window, 'isSecureContext', origSecure);
      }
    });
  });
});
