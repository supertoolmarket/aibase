import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import {
  stripMarkdownForSpeech,
  useSpeechSynthesis,
} from '../../src/hooks/useSpeechSynthesis';

function SpeechDemo({ locale = 'zh-CN' }: { locale?: string }) {
  const tts = useSpeechSynthesis({ locale, initialRate: 1 });
  return (
    <div>
      <span data-testid="supported">{String(tts.isSupported)}</span>
      <span data-testid="status">{tts.status}</span>
      <span data-testid="rate">{tts.rate}</span>
      <button type="button" onClick={() => tts.speak('Hello **world**')}>speak</button>
      <button type="button" onClick={() => tts.pause()}>pause</button>
      <button type="button" onClick={() => tts.resume()}>resume</button>
      <button type="button" onClick={() => tts.stop()}>stop</button>
      <button type="button" onClick={() => tts.togglePlayPause('Toggle text')}>toggle</button>
      <button type="button" onClick={() => tts.cycleRate()}>cycle</button>
      <button type="button" onClick={() => tts.setRate(1.5)}>set15</button>
    </div>
  );
}

describe('useSpeechSynthesis & stripMarkdownForSpeech', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    cleanup();
    delete (globalThis as any).SpeechSynthesisUtterance;
    delete (window as any).speechSynthesis;
  });

  it('strips markdown formatting cleanly', () => {
    expect(stripMarkdownForSpeech('')).toBe('');
    const cleaned = stripMarkdownForSpeech(
      '# Title\n> Quote\n**Bold** `code` [link](https://a.com) ![img](a.png)\n```ts\nconst x=1;\n```',
    );
    expect(cleaned).toContain('Title');
    expect(cleaned).toContain('代码片段已略');
    expect(cleaned).not.toContain('**');
  });

  it('degrades gracefully when speechSynthesis is unsupported', () => {
    delete (window as any).speechSynthesis;
    render(<SpeechDemo />);
    expect(screen.getByTestId('supported').textContent).toBe('false');
    fireEvent.click(screen.getByText('speak'));
    fireEvent.click(screen.getByText('pause'));
    fireEvent.click(screen.getByText('resume'));
    fireEvent.click(screen.getByText('stop'));
    fireEvent.click(screen.getByText('toggle'));
  });

  it('exercises full speechSynthesis lifecycle when supported', () => {
    let lastUtterance: any = null;
    (globalThis as any).SpeechSynthesisUtterance = class {
      text: string;
      lang = '';
      rate = 1;
      onstart: any = null;
      onend: any = null;
      onerror: any = null;
      onpause: any = null;
      onresume: any = null;
      constructor(t: string) {
        this.text = t;
        lastUtterance = this;
      }
    };
    (window as any).speechSynthesis = {
      speak: vi.fn((u: any) => u.onstart?.()),
      cancel: vi.fn(),
      pause: vi.fn(() => lastUtterance?.onpause?.()),
      resume: vi.fn(() => lastUtterance?.onresume?.()),
      getVoices: vi.fn(() => [{ lang: 'zh-CN', name: 'Zh' }]),
    };

    const { unmount } = render(<SpeechDemo locale="zh-CN" />);
    expect(screen.getByTestId('supported').textContent).toBe('true');

    fireEvent.click(screen.getByText('speak'));
    expect(screen.getByTestId('status').textContent).toBe('speaking');

    fireEvent.click(screen.getByText('pause'));
    expect(screen.getByTestId('status').textContent).toBe('paused');

    fireEvent.click(screen.getByText('resume'));
    expect(screen.getByTestId('status').textContent).toBe('speaking');

    fireEvent.click(screen.getByText('toggle')); // speaking -> pause
    fireEvent.click(screen.getByText('toggle')); // paused -> resume
    fireEvent.click(screen.getByText('cycle'));
    fireEvent.click(screen.getByText('set15'));
    expect(screen.getByTestId('rate').textContent).toBe('1.5');

    act(() => lastUtterance?.onend?.());
    expect(screen.getByTestId('status').textContent).toBe('idle');

    fireEvent.click(screen.getByText('toggle')); // idle -> speak
    act(() => lastUtterance?.onerror?.());
    expect(screen.getByTestId('status').textContent).toBe('idle');

    fireEvent.click(screen.getByText('stop'));
    unmount();

    // Empty text & en-US locale
    const { unmount: unmount2 } = render(<SpeechDemo locale="en-US" />);
    fireEvent.click(screen.getByText('speak'));
    unmount2();
  });
});
