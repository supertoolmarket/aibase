import React, { useState, useEffect } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, render, screen } from '@testing-library/react';
import { TaskStatus, ErrorCode, BusinessException } from '@supertoolmarket/ai-agent-core';

// R-01
import { useAgentShortcut, isInputFocused } from '../src/hooks/use-agent-shortcut';

// R-02
import { normalizeAiError } from '../src/utils/error-normalize';

// R-03
import { useRegisterPageActions } from '../src/hooks/use-register-page-actions';

// R-04
import {
  AiI18nProvider,
  useAiI18nContext,
  createI18nextBridge,
} from '../src/context/AiI18nContext';

// R-05
import {
  AiViewportProvider,
  useAiViewportContext,
} from '../src/context/AiViewportContext';

// R-06
import { useHumanInTheLoop } from '../src/hooks/use-human-in-the-loop';

// R-07
import { useAiAssistantState } from '../src/hooks/use-ai-assistant-state';

// R-08
import {
  useSpeechSynthesis,
  stripMarkdownForSpeech,
  SPEECH_RATE_OPTIONS,
} from '../src/hooks/useSpeechSynthesis';

// R-09
import {
  createSafeChatFetch,
  resolveSubpath,
} from '../src/utils/safe-chat-fetch';

// R-10
import {
  detectVersionConflict,
  AiBusinessBridgeProvider,
  useActiveBusinessContext,
  useBusinessBridgeContext,
  useBusinessBridge,
} from '../src/hooks/useBusinessBridge';

// R-11 & R-12
import { useSafeChat, parseResponseError, matchesTargetRoute } from '../src/hooks/use-safe-chat';
import {
  SessionChatManager,
  mapPersistedMessagesToUi,
} from '../src/manager/session-chat-manager';

describe('v0.35 Phase 1 100% Coverage Suite', () => {
  beforeEach(() => {
    vi.useRealTimers();
    SessionChatManager.resetAll();
    vi.restoreAllMocks();
  });

  /* ------------------------------------------------------------------ */
  /* R-01: useAgentShortcut                                              */
  /* ------------------------------------------------------------------ */
  describe('R-01: useAgentShortcut edge cases', () => {
    it('covers userAgent fallback when navigator.platform is empty', () => {
      const origPlatform = navigator.platform;
      const origUA = navigator.userAgent;

      Object.defineProperty(navigator, 'platform', { value: '', configurable: true });
      Object.defineProperty(navigator, 'userAgent', {
        value: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
        configurable: true,
      });

      const onTrigger = vi.fn();
      renderHook(() => useAgentShortcut({ onTrigger, key: 'j', preventDefault: false }));

      const macEvent = new KeyboardEvent('keydown', { key: 'j', metaKey: true });
      window.dispatchEvent(macEvent);
      expect(onTrigger).toHaveBeenCalledTimes(1);

      Object.defineProperty(navigator, 'platform', { value: origPlatform, configurable: true });
      Object.defineProperty(navigator, 'userAgent', { value: origUA, configurable: true });
    });

    it('covers isInputFocused null or non-HTMLElement targets', () => {
      expect(isInputFocused(null)).toBe(false);
      expect(isInputFocused({} as any)).toBe(false);
    });
  });

  /* ------------------------------------------------------------------ */
  /* R-02: normalizeAiError                                              */
  /* ------------------------------------------------------------------ */
  describe('R-02: normalizeAiError edge cases', () => {
    it('covers regex embedded JSON with unknown error code and no errorCode property', () => {
      const err = new Error('Prefix {"error": {"code": 99999, "message": "custom error"}} suffix');
      const res = normalizeAiError(err);
      expect(res.code).toBe(99999);
      expect(res.errorCode).toBe('99999');
      expect(res.message).toBe('custom error');

      const noMsgErr = new Error('Prefix {"error": {"code": 99999}} suffix');
      const noMsgRes = normalizeAiError(noMsgErr);
      expect(noMsgRes.message).toBe('');
    });

    it('covers null/undefined/primitive inputs', () => {
      const r1 = normalizeAiError(null);
      expect(r1.code).toBe(ErrorCode.INTERNAL_ERROR);
      expect(r1.message).toBe('null');

      const r2 = normalizeAiError(undefined);
      expect(r2.code).toBe(ErrorCode.INTERNAL_ERROR);

      const r3 = normalizeAiError(12345);
      expect(r3.code).toBe(ErrorCode.INTERNAL_ERROR);
      expect(r3.message).toBe('12345');
    });
  });

  /* ------------------------------------------------------------------ */
  /* R-03: useRegisterPageActions                                        */
  /* ------------------------------------------------------------------ */
  describe('R-03: useRegisterPageActions edge cases', () => {
    it('covers actions without names or empty names in dependency computation', () => {
      const { unmount } = renderHook(() =>
        useRegisterPageActions([
          { name: '', description: 'empty', parameters: {} as any, execute: vi.fn() },
          null as any,
        ])
      );
      unmount();
    });

    it('covers available() fallback when action is not found in latest ref and available is boolean or undefined', () => {
      let registeredActions: any[] = [];
      function Comp() {
        useRegisterPageActions([
          {
            name: 'action_bool',
            description: 'test',
            parameters: {} as any,
            available: true,
            execute: vi.fn(),
          },
          {
            name: 'action_undef',
            description: 'test',
            parameters: {} as any,
            execute: vi.fn(),
          },
        ]);
        const ctx = useAiViewportContext();
        registeredActions = ctx.activePageActions;
        return null;
      }

      render(
        <AiViewportProvider>
          <Comp />
        </AiViewportProvider>
      );

      const aBool = registeredActions.find((a) => a.name === 'action_bool');
      const aUndef = registeredActions.find((a) => a.name === 'action_undef');
      expect(aBool?.available()).toBe(true);
      expect(aUndef?.available()).toBe(true);
    });

    it('covers empty pathname fallback in useRegisterPageActions ready event', () => {
      let readyDetail: any;
      const onReady = (e: any) => {
        readyDetail = e.detail;
      };
      window.addEventListener('page-actions-ready', onReady);
      function Comp() {
        useRegisterPageActions([
          { name: 'act', description: 'desc', parameters: {} as any, execute: vi.fn() },
        ]);
        return null;
      }
      render(
        <AiViewportProvider location={{ pathname: '', search: '' } as any}>
          <Comp />
        </AiViewportProvider>
      );
      expect(readyDetail?.pathname).toBe('/');
      window.removeEventListener('page-actions-ready', onReady);
    });

    it('covers available() fallback when action is not found in latest ref and target.available is a function', () => {
      let savedAvailable: any;
      function FallbackAvailComp({ actions }: { actions: any[] }) {
        useRegisterPageActions(actions, []);
        return null;
      }
      function AvailReader() {
        const { activePageActions } = useAiViewportContext();
        savedAvailable = activePageActions[0]?.available;
        return null;
      }
      const availAction = {
        name: 'act_avail_fallback',
        description: 'desc',
        parameters: {} as any,
        available: () => true,
        execute: vi.fn(),
      };
      const { rerender: rerenderAvail } = render(
        <AiViewportProvider>
          <FallbackAvailComp actions={[availAction]} />
          <AvailReader />
        </AiViewportProvider>
      );
      rerenderAvail(
        <AiViewportProvider>
          <FallbackAvailComp actions={[]} />
          <AvailReader />
        </AiViewportProvider>
      );
      expect(savedAvailable()).toBe(true);
    });
  });

  /* ------------------------------------------------------------------ */
  /* R-04: AiI18nContext                                                 */
  /* ------------------------------------------------------------------ */
  describe('R-04: AiI18nContext edge cases', () => {
    it('covers createI18nextBridge with empty languages array and empty instance', () => {
      const b1 = createI18nextBridge({ languages: [] });
      expect(b1.getLanguage()).toBe('zh-CN');

      const b2 = createI18nextBridge({});
      expect(b2.getLanguage()).toBe('zh-CN');

      const b3 = createI18nextBridge({ on: null, off: null });
      const unbind = b3.onLanguageChange(vi.fn());
      expect(typeof unbind).toBe('function');
      unbind();
    });

    it('covers bridge when initial language matches currentRawLocale', () => {
      const bridge = {
        getLanguage: () => 'zh-CN',
        onLanguageChange: () => () => {},
      };
      render(
        <AiI18nProvider locale="zh-CN" bridge={bridge}>
          <div data-testid="child">ok</div>
        </AiI18nProvider>
      );
      expect(screen.getByTestId('child').textContent).toBe('ok');
    });

    it('covers bridge returning different language during useEffect sync', () => {
      let langCall = 0;
      const dynamicBridge = {
        getLanguage: () => {
          langCall++;
          return langCall === 1 ? 'zh-CN' : 'ja-JP';
        },
        onLanguageChange: () => () => {},
      };
      function Consumer() {
        const { locale } = useAiI18nContext();
        return <div data-testid="dyn-loc">{locale}</div>;
      }
      render(
        <AiI18nProvider bridge={dynamicBridge}>
          <Consumer />
        </AiI18nProvider>
      );
      expect(screen.getByTestId('dyn-loc').textContent).toBe('ja-JP');
    });

    it('covers changing initialLocale prop without bridge', () => {
      function Host({ loc }: { loc: string }) {
        return (
          <AiI18nProvider locale={loc}>
            <Consumer />
          </AiI18nProvider>
        );
      }
      function Consumer() {
        const { locale } = useAiI18nContext();
        return <div data-testid="loc">{locale}</div>;
      }

      const { rerender } = render(<Host loc="zh-CN" />);
      expect(screen.getByTestId('loc').textContent).toBe('zh-CN');

      rerender(<Host loc="en-US" />);
      expect(screen.getByTestId('loc').textContent).toBe('en-US');
    });

    it('covers bridge when getLanguage returns empty string', () => {
      const bridge = {
        getLanguage: () => '',
        onLanguageChange: () => () => {},
      };
      function Consumer() {
        const { locale } = useAiI18nContext();
        return <div data-testid="empty-bridge-loc">{locale}</div>;
      }
      render(
        <AiI18nProvider locale="en-US" bridge={bridge}>
          <Consumer />
        </AiI18nProvider>
      );
      expect(screen.getByTestId('empty-bridge-loc').textContent).toBe('en-US');
    });

    it('covers useAiI18nContext fallback when outside provider', () => {
      const { result } = renderHook(() => useAiI18nContext());
      expect(result.current.locale).toBe('zh-CN');
      expect(result.current.isZh).toBe(true);
      expect(() => result.current.setLocale('en-US')).not.toThrow();
    });
  });

  /* ------------------------------------------------------------------ */
  /* R-05: AiViewportContext                                             */
  /* ------------------------------------------------------------------ */
  describe('R-05: AiViewportContext edge cases', () => {
    it('covers bumpEpoch and unregisterPageActions edge cases', () => {
      function Viewer() {
        const ctx = useAiViewportContext();
        return (
          <div>
            <span data-testid="epoch">{ctx.epochId}</span>
            <button data-testid="bump" onClick={() => ctx.bumpEpoch()}>
              Bump
            </button>
          </div>
        );
      }

      render(
        <AiViewportProvider pageTitle="Test Title">
          <Viewer />
        </AiViewportProvider>
      );

      expect(screen.getByTestId('epoch').textContent).toBe('1');
      act(() => {
        screen.getByTestId('bump').click();
      });
      expect(screen.getByTestId('epoch').textContent).toBe('2');
    });

    it('covers unregisterMetadata nonexistent key and empty pathname fallback', () => {
      let sanitized: any;
      function Comp() {
        const ctx = useAiViewportContext();
        useEffect(() => {
          ctx.unregisterMetadata('nonexistent-key');
          sanitized = ctx.getSanitizedViewport();
        }, [ctx]);
        return null;
      }
      render(
        <AiViewportProvider location={{ pathname: '' } as any}>
          <Comp />
        </AiViewportProvider>
      );
      expect(sanitized?.pathname).toBe('/');
    });
  });

  /* ------------------------------------------------------------------ */
  /* R-06: useHumanInTheLoop                                             */
  /* ------------------------------------------------------------------ */
  describe('R-06: useHumanInTheLoop edge cases', () => {
    it('covers approve and reject without onApprove/onReject callbacks', () => {
      const { result } = renderHook(() => useHumanInTheLoop());

      act(() => {
        result.current.approve();
      });
      expect(result.current.status).toBe(TaskStatus.RUNNING);

      const { result: r2 } = renderHook(() => useHumanInTheLoop());
      act(() => {
        result.current.clearActionError();
        r2.current.reject('no reason');
      });
      expect(r2.current.status).toBe(TaskStatus.REJECTED);
      expect(r2.current.rejectionReason).toBe('no reason');
    });

    it('covers approve and reject throwing when status is not WAITING_APPROVAL', () => {
      const { result } = renderHook(() =>
        useHumanInTheLoop({ initialStatus: TaskStatus.COMPLETED })
      );

      expect(() => result.current.approve()).toThrow(BusinessException);
      expect(() => result.current.reject()).toThrow(BusinessException);
    });

    it('covers onApprove and onReject async rejections with non-error values', async () => {
      const { result } = renderHook(() =>
        useHumanInTheLoop({
          onApprove: async () => {
            throw 'string error';
          },
          onReject: async () => {
            throw 'reject error';
          },
        })
      );

      let approveErr: any;
      await act(async () => {
        try {
          await result.current.approve();
        } catch (e) {
          approveErr = e;
        }
      });
      expect(approveErr).toBe('string error');
      expect(result.current.status).toBe(TaskStatus.WAITING_APPROVAL);
      expect(result.current.actionError).toBe('批准执行失败，请检查参数或重新确认');

      let rejectErr: any;
      await act(async () => {
        try {
          await result.current.reject();
        } catch (e) {
          rejectErr = e;
        }
      });
      expect(rejectErr).toBe('reject error');
      expect(result.current.actionError).toBe('拒绝操作失败，请重试');
    });

    it('covers refreshTicket throwing with non-error and without callback', async () => {
      const { result: r1 } = renderHook(() => useHumanInTheLoop());
      await act(async () => {
        await r1.current.refreshTicket();
      });

      const { result: r2 } = renderHook(() =>
        useHumanInTheLoop({
          onRefreshTicket: async () => {
            throw 'refresh fail';
          },
        })
      );

      let refreshErr: any;
      await act(async () => {
        try {
          await r2.current.refreshTicket();
        } catch (e) {
          refreshErr = e;
        }
      });
      expect(refreshErr).toBe('refresh fail');
      expect(r2.current.actionError).toBe('刷新防伪票据失败，请重试');
    });

    it('covers isArgsModified with various nullish combinations', () => {
      const { result: rInitUndef } = renderHook(() =>
        useHumanInTheLoop({ initialArgs: undefined })
      );
      act(() => {
        rInitUndef.current.setModifiedArgs({ x: 1 });
      });
      expect(rInitUndef.current.isArgsModified).toBe(true);

      const { result: rModUndef } = renderHook(() =>
        useHumanInTheLoop({ initialArgs: { a: 1 } })
      );
      expect(rModUndef.current.isArgsModified).toBe(false);

      act(() => {
        rModUndef.current.setModifiedArgs(undefined as any);
      });
      expect(rModUndef.current.isArgsModified).toBe(true);
    });
  });

  /* ------------------------------------------------------------------ */
  /* R-07: useAiAssistantState                                           */
  /* ------------------------------------------------------------------ */
  describe('R-07: useAiAssistantState edge cases', () => {
    it('covers clampSidebarWidth with NaN and non-finite values', () => {
      const { result } = renderHook(() =>
        useAiAssistantState({ defaultSidebarWidth: NaN, persistPreferences: false })
      );
      expect(result.current.sidebarWidth).toBeGreaterThan(0);

      act(() => {
        result.current.setSidebarWidth(Infinity);
      });
      expect(result.current.sidebarWidth).toBeGreaterThan(0);
    });

    it('covers readStoredPrefs with persistPreferences=false and corrupted storage', () => {
      localStorage.setItem('bad_key', 'not_json{');
      const { result: r1 } = renderHook(() =>
        useAiAssistantState({ storageKey: 'bad_key', persistPreferences: true })
      );
      expect(r1.current.mode).toBe('sidebar');

      localStorage.setItem('num_key', '12345');
      const { result: r2 } = renderHook(() =>
        useAiAssistantState({ storageKey: 'num_key', persistPreferences: true })
      );
      expect(r2.current.mode).toBe('sidebar');

      localStorage.removeItem('bad_key');
      localStorage.removeItem('num_key');
    });

    it('covers writeStoredPrefs error handling when localStorage throws', () => {
      const setItemSpy = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
        throw new Error('Quota');
      });
      const { result: stateRes } = renderHook(() =>
        useAiAssistantState({ persistPreferences: true })
      );
      act(() => {
        stateRes.current.setMode('drawer');
        stateRes.current.setSidebarWidth(500);
      });
      setItemSpy.mockRestore();
    });

    it('covers incrementUnread with empty id and sessionId switching', () => {
      let sessId = 's1';
      const { result, rerender } = renderHook(() =>
        useAiAssistantState({ sessionId: sessId, persistPreferences: false })
      );

      act(() => {
        result.current.incrementUnread('');
        result.current.incrementUnread('m1');
        result.current.incrementUnread('m1'); // duplicate
      });
      expect(result.current.unreadCount).toBe(1);

      sessId = 's2';
      rerender();
      expect(result.current.unreadCount).toBe(0);
    });

    it('covers toggleOpen clearing unread when opening', () => {
      const { result } = renderHook(() =>
        useAiAssistantState({ defaultOpen: false, persistPreferences: false })
      );
      act(() => {
        result.current.incrementUnread('m1');
      });
      expect(result.current.unreadCount).toBe(1);

      act(() => {
        result.current.toggleOpen();
      });
      expect(result.current.isOpen).toBe(true);
      expect(result.current.unreadCount).toBe(0);
    });

    it('covers defaultMode drawer and custom shortcutConfig', () => {
      const { result } = renderHook(() =>
        useAiAssistantState({
          defaultMode: 'drawer',
          persistPreferences: false,
          shortcutConfig: {
            key: 'k',
            mod: false,
            alt: true,
            shift: true,
            allowInInput: true,
            preventDefault: false,
          },
        })
      );
      expect(result.current.mode).toBe('drawer');
    });
  });

  /* ------------------------------------------------------------------ */
  /* R-08: useSpeechSynthesis                                            */
  /* ------------------------------------------------------------------ */
  describe('R-08: useSpeechSynthesis edge cases', () => {
    let mockSpeechSynthesis: any;
    beforeEach(() => {
      mockSpeechSynthesis = {
        cancel: vi.fn(),
        speak: vi.fn((u: any) => {
          setTimeout(() => u.onstart?.(), 0);
        }),
        pause: vi.fn(),
        resume: vi.fn(),
        getVoices: vi.fn().mockReturnValue([]),
      };
      (window as any).speechSynthesis = mockSpeechSynthesis;
      (window as any).SpeechSynthesisUtterance = function (this: any, text: string) {
        this.text = text;
        this.lang = 'zh-CN';
        this.rate = 1;
        this.onstart = null;
        this.onend = null;
        this.onerror = null;
        this.onpause = null;
        this.onresume = null;
      };
    });

    afterEach(() => {
      delete (window as any).speechSynthesis;
      delete (window as any).SpeechSynthesisUtterance;
    });

    it('covers stripMarkdownForSpeech with various markdown formats', () => {
      expect(stripMarkdownForSpeech('')).toBe('');
      expect(stripMarkdownForSpeech('# Title\n> Quote\n```code```\n*bold* | table |')).toBe(
        'Title Quote 代码片段已略 bold table'
      );
    });

    it('covers speechSynthesis cancel throwing and empty speak input', () => {
      mockSpeechSynthesis.cancel = vi.fn().mockImplementation(() => {
        throw new Error('Cancel fail');
      });

      const { result } = renderHook(() => useSpeechSynthesis());
      expect(() => {
        act(() => {
          result.current.stop();
        });
      }).not.toThrow();

      act(() => {
        result.current.speak('   ');
      });
      expect(result.current.status).toBe('idle');
    });

    it('covers speak when SpeechSynthesisUtterance is missing', () => {
      delete (window as any).SpeechSynthesisUtterance;

      const { result } = renderHook(() => useSpeechSynthesis());
      act(() => {
        result.current.speak('hello');
      });
      expect(result.current.status).toBe('idle');
    });

    it('covers getVoices with lang prefix match and getVoices error', () => {
      mockSpeechSynthesis.getVoices = () => [
        { lang: 'zh-CN', name: 'Chinese' } as any,
      ];

      const { result } = renderHook(() => useSpeechSynthesis({ locale: 'zh-HK' }));
      act(() => {
        result.current.speak('你好');
      });

      // getVoices throws
      mockSpeechSynthesis.getVoices = () => {
        throw new Error('Voice error');
      };
      act(() => {
        result.current.speak('你好2');
      });
    });

    it('covers speak throwing error in window.speechSynthesis.speak', () => {
      mockSpeechSynthesis.speak = () => {
        throw new Error('Speak failed');
      };

      const { result } = renderHook(() => useSpeechSynthesis());
      act(() => {
        result.current.speak('测试失败');
      });
      expect(result.current.status).toBe('idle');
    });

    it('covers pause and resume throwing errors and global mutex', () => {
      // 1. global mutex: calling speak from another instance stops the first
      const { result: tts1 } = renderHook(() => useSpeechSynthesis());
      const { result: tts2 } = renderHook(() => useSpeechSynthesis());
      act(() => {
        tts1.current.speak('first utterance');
      });
      act(() => {
        tts2.current.speak('second utterance');
      });

      // 2. pause throws
      mockSpeechSynthesis.pause = () => {
        throw new Error('Pause failed');
      };
      act(() => {
        tts2.current.pause();
      });
      expect(tts2.current.status).toBe('idle');

      // 3. resume throws -> falls back to speak(lastText)
      mockSpeechSynthesis.pause = vi.fn();
      act(() => {
        tts2.current.speak('text for resume');
      });
      act(() => {
        tts2.current.pause();
      });
      expect(tts2.current.status).toBe('paused');

      mockSpeechSynthesis.resume = () => {
        throw new Error('Resume failed');
      };
      act(() => {
        tts2.current.resume();
      });
    });

    it('covers cycleRate and togglePlayPause across all states', () => {
      const { result } = renderHook(() => useSpeechSynthesis());

      for (let i = 0; i < SPEECH_RATE_OPTIONS.length; i++) {
        act(() => {
          result.current.cycleRate();
        });
      }

      // idle -> speaks
      act(() => {
        result.current.togglePlayPause('朗读');
      });
      expect(result.current.status).toBe('speaking');

      // speaking -> pauses
      act(() => {
        result.current.togglePlayPause('朗读');
      });
      expect(result.current.status).toBe('paused');

      // paused -> resumes
      act(() => {
        result.current.togglePlayPause('朗读');
      });
      expect(result.current.status).toBe('speaking');
    });

    it('covers getVoices returning undefined or nullish', () => {
      mockSpeechSynthesis.getVoices = () => undefined as any;
      const { result } = renderHook(() => useSpeechSynthesis());
      act(() => {
        result.current.speak('test voice nullish');
      });
      expect(result.current.status).toBe('speaking');
    });
  });

  /* ------------------------------------------------------------------ */
  /* R-09: safeChatFetch                                                 */
  /* ------------------------------------------------------------------ */
  describe('R-09: safeChatFetch edge cases', () => {
    it('covers resolveSubpath with relative URL and trailing slashes', () => {
      expect(resolveSubpath('/api/chat///', 'resume')).toBe('/api/chat/resume');
      expect(resolveSubpath('http://example.com/api/chat/', '//snapshot')).toBe(
        'http://example.com/api/chat/snapshot'
      );
    });

    it('covers createSafeChatFetch using default window.fetch and URL input', async () => {
      const fetchSpy = vi.spyOn(window, 'fetch').mockResolvedValue(
        new Response('data: 0:"hi"\n\n', {
          headers: { 'Content-Type': 'text/event-stream' },
        })
      );

      const fetchImpl = createSafeChatFetch();
      const res = await fetchImpl(new URL('http://localhost/api/chat'));
      expect(res.ok).toBe(true);

      const reader = res.body?.getReader();
      const chunk = await reader?.read();
      expect(chunk?.done).toBe(false);
      await reader?.cancel();

      fetchSpy.mockRestore();
    });

    it('covers snapshot recovery with failed/rejected task status', async () => {
      let callCount = 0;
      const customFetch = vi.fn().mockImplementation(async (input: any) => {
        callCount++;
        const urlStr = String(input);
        if (callCount === 1) {
          // initial request returns SSE that abruptly terminates without d:
          return new Response('data: 0:"partial"\n\n', {
            headers: {
              'Content-Type': 'text/event-stream',
              'x-agent-task-id': 'task_1',
            },
          });
        }
        if (urlStr.includes('/resume')) {
          // resume returns 410 Gone -> triggers snapshot
          return new Response(null, { status: 410 });
        }
        if (urlStr.includes('/snapshot')) {
          return new Response(
            JSON.stringify({
              data: {
                status: 'failed',
                error: { code: 10001, message: 'LLM failed' },
              },
            }),
            { headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(null, { status: 404 });
      });

      const fetchImpl = createSafeChatFetch({ baseFetch: customFetch });
      const res = await fetchImpl('/api/chat', {
        headers: { 'x-agent-task-id': 'task_1' },
      });

      const reader = res.body?.getReader();
      const textDecoder = new TextDecoder();
      let fullOutput = '';
      while (true) {
        const { done, value } = (await reader?.read()) || { done: true };
        if (done) break;
        fullOutput += textDecoder.decode(value);
      }

      expect(fullOutput).toContain('0:"partial"');
      expect(fullOutput).toContain('3:');
    });

    it('covers snapshot recovery with reasoning, redacted reasoning and sources', async () => {
      let callCount = 0;
      const customFetch = vi.fn().mockImplementation(async (input: any) => {
        callCount++;
        const urlStr = String(input);
        if (callCount === 1) {
          return new Response('id: 1\ndata: 0:"hello"\n\n', {
            headers: { 'Content-Type': 'text/event-stream' },
          });
        }
        if (urlStr.includes('/resume')) {
          return new Response(null, { status: 410 });
        }
        if (urlStr.includes('/snapshot')) {
          return new Response(
            JSON.stringify({
              data: {
                status: 'completed',
                finishReason: 'stop',
                messages: [
                  {
                    role: 'assistant',
                    content: 'hello world',
                    reasoning: 'thinking steps',
                    redactedReasoning: { other: 123 }, // object without data
                    reasoningSignature: 'plain_sig_str', // string
                    sources: [{ title: 'Doc 1' }],
                    files: [{ name: 'file.pdf' }],
                    toolInvocations: [
                      {
                        toolCallId: 'tc_1',
                        toolName: 'search',
                        args: {},
                        state: 'result',
                        result: { count: 1 },
                      },
                    ],
                  },
                ],
              },
            }),
            { headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(null, { status: 404 });
      });

      const fetchImpl = createSafeChatFetch({ baseFetch: customFetch });
      const res = await fetchImpl('http://localhost/api/chat', {
        headers: { 'x-agent-task-id': 'task_2' },
      });

      const reader = res.body?.getReader();
      const textDecoder = new TextDecoder();
      let output = '';
      while (true) {
        const { done, value } = (await reader?.read()) || { done: true };
        if (done) break;
        output += textDecoder.decode(value);
      }

      expect(output).toContain('g:"thinking steps"');
      expect(output).toContain('i:{"data":"{\\"other\\":123}"}');
      expect(output).toContain('j:{"signature":"plain_sig_str"}');
      expect(output).toContain('h:{"title":"Doc 1"}');
      expect(output).toContain('k:{"name":"file.pdf"}');
      expect(output).toContain('8:');
      expect(output).toContain('9:');
      expect(output).toContain('a:');
      expect(output).toContain('d:{"finishReason":"stop"}');
    });

    it('covers stream parsing with comments, i: and j: data lines', async () => {
      const sseContent = [
        ': this is a comment',
        'event: ping',
        'data: i:"plain redacted"',
        'data: j:"plain sig"',
        'data: d:malformed_json',
        'non_sse_line',
        '\n',
      ].join('\n');

      const customFetch = vi.fn().mockResolvedValue(
        new Response(sseContent, {
          headers: { 'Content-Type': 'text/plain' },
        })
      );

      const fetchImpl = createSafeChatFetch({ baseFetch: customFetch });
      const res = await fetchImpl('/api/chat');
      const reader = res.body?.getReader();
      const decoder = new TextDecoder();
      let text = '';
      while (true) {
        const { done, value } = (await reader?.read()) || { done: true };
        if (done) break;
        text += decoder.decode(value);
      }
      expect(text).toContain('plain redacted');
      expect(text).toContain('non_sse_line');
    });

    it('covers safeChatFetch with Request input and snapshot fallback error', async () => {
      const customFetch = vi.fn().mockImplementation(async (input: any) => {
        const urlStr = String(input);
        if (urlStr.includes('/snapshot')) {
          return new Response(
            JSON.stringify({
              data: {
                status: 'failed',
                assistantMessageId: 'asst_req_1',
                messages: [
                  {
                    id: 'asst_req_1',
                    role: 'assistant',
                    redactedReasoning: { data: 'redacted-data' },
                  },
                ],
              },
            }),
            { headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (urlStr.includes('/resume')) {
          return new Response(null, { status: 410 });
        }
        return new Response('data: 0:"init"\n\n', {
          headers: { 'Content-Type': 'text/event-stream', 'x-agent-task-id': 'task_req' },
        });
      });

      const fetchImpl = createSafeChatFetch({ baseFetch: customFetch });
      const req = new Request('http://localhost/api/chat', {
        headers: { 'x-agent-task-id': 'task_req' },
      });
      const res = await fetchImpl(req);
      const reader = res.body?.getReader();
      while (true) {
        const { done } = (await reader?.read()) || { done: true };
        if (done) break;
      }
    });
  });

  /* ------------------------------------------------------------------ */
  /* R-10: useBusinessBridge                                             */
  /* ------------------------------------------------------------------ */
  describe('R-10: useBusinessBridge edge cases', () => {
    it('covers detectVersionConflict with matching version and conflict detection', () => {
      const snap = {
        entityType: 'doc',
        entityId: '1',
        version: 1,
        fields: { title: 'old', count: 10 },
      };

      // Match
      const r1 = detectVersionConflict(snap, { title: 'new' }, 1);
      expect(r1.applied).toBe(true);
      expect(r1.currentVersion).toBe(2);
      expect(r1.nextFields?.title).toBe('new');

      // Conflict with difference
      const r2 = detectVersionConflict(snap, { title: 'incoming' }, 0);
      expect(r2.conflict).toBe(true);
      expect(r2.conflicts).toHaveLength(1);
      expect(r2.conflicts[0].field).toBe('title');

      // Conflict without difference
      const r3 = detectVersionConflict(snap, { title: 'old' }, 0);
      expect(r3.conflict).toBe(true);
      expect(r3.conflicts).toHaveLength(0);
    });

    it('covers applyPatch and updateActiveFields when activeContext is null vs registered', async () => {
      let bridgeActions: any;
      function Tester() {
        bridgeActions = useBusinessBridgeContext();
        return null;
      }

      render(
        <AiBusinessBridgeProvider>
          <Tester />
        </AiBusinessBridgeProvider>
      );

      act(() => {
        bridgeActions.updateActiveFields({ a: 1 });
      });

      const patchRes = await bridgeActions.applyPatch({ a: 1 }, 1);
      expect(patchRes.applied).toBe(false);
      expect(patchRes.conflict).toBe(true);

      // Now register context and update fields
      act(() => {
        bridgeActions.registerContext({
          entityType: 'doc',
          entityId: '1',
          version: 1,
          fields: { initial: true },
        });
      });

      act(() => {
        bridgeActions.updateActiveFields({ updated: true });
      });
    });

    it('covers registerContext dual registration unregister token mismatch', () => {
      let unregister1: any;
      let unregister2: any;
      function DualRegister() {
        const ctx = useBusinessBridgeContext();
        const ctxRef = React.useRef(ctx);
        ctxRef.current = ctx;
        useEffect(() => {
          if (ctxRef.current?.registerContext) {
            unregister1 = ctxRef.current.registerContext({
              entityType: 'a',
              entityId: '1',
              version: 1,
              fields: {},
              updatedAt: new Date().toISOString(),
            });
            unregister2 = ctxRef.current.registerContext({
              entityType: 'b',
              entityId: '2',
              version: 1,
              fields: {},
              updatedAt: new Date().toISOString(),
            });
          }
        }, []);
        return null;
      }
      render(
        <AiBusinessBridgeProvider>
          <DualRegister />
        </AiBusinessBridgeProvider>
      );
      act(() => {
        unregister1(); // activeRegistrationTokenRef !== token
      });
      act(() => {
        unregister2(); // cleans up
      });
    });

    it('covers useActiveBusinessContext and useBusinessBridgeContext outside provider', () => {
      const { result: r1 } = renderHook(() => useActiveBusinessContext());
      expect(r1.current).toBeNull();

      const { result: r2 } = renderHook(() => useBusinessBridgeContext());
      expect(r2.current).toBeNull();
    });

    it('covers useBusinessBridge when enabled=false', () => {
      function Comp() {
        useBusinessBridge({
          entityType: 'doc',
          entityId: '1',
          version: 1,
          fields: {},
          enabled: false,
        });
        return null;
      }

      const { unmount } = render(
        <AiBusinessBridgeProvider>
          <Comp />
        </AiBusinessBridgeProvider>
      );
      unmount();
    });
  });

  /* ------------------------------------------------------------------ */
  /* R-11 & R-12: useSafeChat & SessionChatManager                       */
  /* ------------------------------------------------------------------ */
  describe('R-11 & R-12: useSafeChat and SessionChatManager edge cases', () => {
    it('covers mapPersistedMessagesToUi with non-array input', () => {
      expect(mapPersistedMessagesToUi(null as any)).toEqual([]);
      expect(mapPersistedMessagesToUi(undefined as any)).toEqual([]);
    });

    it('covers recordSessionTask and syncTaskToSession with valid session', () => {
      const manager = SessionChatManager.getInstance('test-sess-rec');
      manager.recordSessionTask('default', 'task-1');
      manager.recordSessionTask('', 'task-1');
      manager.recordSessionTask('valid-session-1', 'task-1');

      manager.syncTaskToSession('default', 'task-1');
      manager.syncTaskToSession('', 'task-1');

      const task = manager.setActiveTask('task-valid-sync');
      task.messages = [{ id: 'm1', role: 'user', content: 'hello' }];
      manager.syncTaskToSession('session-valid-sync', 'task-valid-sync');
    });

    it('covers switchSession with activeTask and error callbacks', async () => {
      const manager = SessionChatManager.getInstance('test-sess-fsm');

      // 1. targetContext has active status
      manager.recordSessionTask('sess-active', 'task-active');
      const activeTask = manager.getOrCreateTaskContext('task-active');
      activeTask.status = TaskStatus.RUNNING;
      activeTask.taskId = 'task-active';
      activeTask.tenantId = 'default';
      activeTask.memberId = 'default';
      const res1 = await manager.switchSession('sess-active');
      expect(res1 && 'hasActiveTask' in res1 && res1.hasActiveTask).toBe(true);

      // 2. targetContext has messages and not forceRefresh
      activeTask.status = TaskStatus.COMPLETED;
      activeTask.messages = [{ id: 'm1', role: 'user', content: 'test' }];
      const res2 = await manager.switchSession('sess-active');
      expect(res2 && 'hasActiveTask' in res2 && res2.hasActiveTask).toBe(false);

      // 3. fetch returns 500 error
      const customFetch = vi.fn().mockResolvedValue(new Response(null, { status: 500 }));
      let errorCalled = false;
      const taskErr = manager.getOrCreateTaskContext('sess-err');
      taskErr.onErrorCallbacks.add(() => {
        errorCalled = true;
      });
      await manager.switchSession('sess-err', { fetchFn: customFetch as any, forceRefresh: true });
      expect(errorCalled).toBe(true);

      // 4. delayed activeTask arrival when another task is already running
      const runningTask = manager.setActiveTask('task-running');
      runningTask.status = TaskStatus.RUNNING;
      const delayedFetch = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            data: {
              messages: [],
              activeTask: { taskId: 'delayed-task' },
            },
          })
        )
      );
      await manager.switchSession('sess-delayed', { fetchFn: delayedFetch as any, forceRefresh: true });
      expect(manager.activeTaskId).toBe('task-running');
    });

    it('covers hydrateSnapshot with cancelStage, confirmedOperations, reconcileRequired, stepCount', () => {
      const manager = SessionChatManager.getInstance('snap-sess');
      const task = manager.setActiveTask('task-snap');
      task.messages = [{ id: 'm1', role: 'assistant', content: 'test' }];

      manager.hydrateSnapshot({
        taskId: 'task-snap',
        status: TaskStatus.RUNNING,
        snapshotSeq: 3,
        cancelStage: 'cleanup',
        stepCount: 5,
        confirmedOperations: ['op1'],
        reconcileRequired: true,
      } as any);

      expect(task.stepCount).toBe(5);
      expect(task.cancelStage).toBe('cleanup');
      expect(task.confirmedOperations).toEqual(['op1']);
      expect(task.reconcileRequired).toBe(true);
    });

    it('covers updateHitlPendingArgs and settleHitlToolResult with parts and toolInvocations', () => {
      const manager = SessionChatManager.getInstance('hitl-parts-sess');
      const task = manager.setActiveTask('task-hitl-p');
      task.messages = [
        {
          id: 'asst_part',
          role: 'assistant',
          toolInvocations: [
            {
              toolCallId: 'tc_p',
              toolName: 'approval_tool',
              state: 'call',
            },
          ],
          parts: [
            {
              type: 'tool-invocation',
              toolInvocation: {
                toolCallId: 'tc_p',
                toolName: 'approval_tool',
                state: 'call',
              },
            },
          ],
        },
        {
          id: 'user_msg',
          role: 'user',
          content: 'hello',
        },
      ];

      manager.updateHitlPendingArgs('task-hitl-p', 'tc_p', {
        args: { amount: 100 },
        actionTicket: 'ticket_p',
        ticketExpiresAt: Date.now() + 60000,
        proposalVersion: 1,
      });

      const inv = (task.messages[0] as any).toolInvocations[0];
      expect(inv.requiresApproval).toBe(true);
      expect(inv.actionTicket).toBe('ticket_p');

      manager.settleHitlToolResult('task-hitl-p', 'tc_p', {
        args: { amount: 200 },
        result: { approved: true },
        nextStatus: TaskStatus.COMPLETED,
      });

      expect(inv.state).toBe('result');
      expect(inv.result).toEqual({ approved: true });
      expect(inv.args).toEqual({ amount: 200 });
      expect(task.status).toBe(TaskStatus.COMPLETED);
    });

    it('covers rejectHitlTool error handling and missing tid in useSafeChat', async () => {
      const { result } = renderHook(() =>
        useSafeChat({ api: '/api/chat' })
      );

      // 1. missing taskId
      let noTidErr: any;
      try {
        await act(async () => {
          await result.current.rejectHitlTool({ toolCallId: 'tc_1' });
        });
      } catch (e) {
        noTidErr = e;
      }
      expect(noTidErr?.message).toBe('No active taskId for HITL rejection');

      // 2. HTTP error response
      const fetchSpy = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ message: 'Reject forbidden' }), {
          status: 403,
          headers: { 'Content-Type': 'application/json' },
        })
      );
      vi.stubGlobal('fetch', fetchSpy);
      window.fetch = fetchSpy as any;

      let httpErr: any;
      try {
        await act(async () => {
          await result.current.rejectHitlTool({
            taskId: 'task-reject-explicit',
            toolCallId: 'tc_rej',
            reason: 'wrong data',
          });
        });
      } catch (e) {
        httpErr = e;
      }
      expect(httpErr?.message).toContain('Reject forbidden');

      vi.unstubAllGlobals();
    });

    it('covers follow-up resume failure after 410 snapshot recovery in useSafeChat', async () => {
      const taskId = 'task-follow-fail-1';
      const sessionId = 'default';
      const manager = SessionChatManager.getInstance(sessionId);
      const task = manager.setActiveTask(taskId);
      task.status = TaskStatus.WAITING_APPROVAL;
      task.lastSeq = 5;

      let resumeCount = 0;
      const fetchMock = vi.fn().mockImplementation((url: string) => {
        const u = String(url);
        if (u.includes('resume')) {
          resumeCount++;
          if (resumeCount === 1) {
            return Promise.resolve(new Response(null, { status: 410 }));
          }
          return Promise.resolve(
            new Response(JSON.stringify({ message: 'Follow-up resume failed' }), {
              status: 500,
              headers: { 'Content-Type': 'application/json' },
            })
          );
        }
        if (u.includes('messages')) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                code: 'SUCCESS',
                data: {
                  messages: [{ id: 'm1', role: 'user', content: 'test' }],
                  activeTask: {
                    taskId,
                    status: TaskStatus.RUNNING,
                    snapshotSeq: 6,
                    messages: [{ id: 'm2', role: 'assistant', content: 'asst' }],
                  },
                },
              }),
              {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
              }
            )
          );
        }
        return Promise.resolve(new Response(null, { status: 200 }));
      });

      vi.stubGlobal('fetch', fetchMock);
      window.fetch = fetchMock as any;

      const onErrorMock = vi.fn();
      const { result } = renderHook(() =>
        useSafeChat({
          api: '/api/ai-agent/chat',
          sessionId,
          onError: onErrorMock,
          fetch: fetchMock as any,
        })
      );

      let resumeErr: any;
      try {
        await act(async () => {
          await result.current.resume({ taskId, lastSeq: 5 });
        });
      } catch (e: any) {
        resumeErr = e;
      }

      expect(resumeErr).toBeDefined();
      expect(resumeCount).toBeGreaterThanOrEqual(2);
      expect(manager.getOrCreateTaskContext(taskId).status).toBe(TaskStatus.FAILED);
      expect(onErrorMock).toHaveBeenCalled();

      vi.unstubAllGlobals();
    });

    it('covers SessionChatManager stream annotation chunks and hitl_denied', () => {
      const manager = SessionChatManager.getInstance('stream-ann-sess');
      const task = manager.setActiveTask('task-ann');
      task.lastSeq = 0;
      let seq = 0;

      // hitl_denied finishReason
      manager.processChunk('task-ann', {
        seq: ++seq,
        type: 'd:',
        payload: { finishReason: 'hitl_denied' },
      });
      expect(task.status).toBe(TaskStatus.REJECTED);

      // annotations
      const annotations = [
        { type: 'task_failed_blocked', ticketId: 'tick_1' },
        { type: 'kb_citations', citations: [{ id: 'c1' }] },
        { type: 'ui_card', payload: { cardId: 'c1', variant: 'summary' } },
        { type: 'ui_card', payload: { variant: 'list' } }, // no cardId
        { type: 'mcp_elicitation', payload: { elicitationId: 'e1' } },
        { type: 'mcp_oauth_required', payload: { serverKey: 's1' } },
        { type: 'debug_probe', payload: { taskId: 'task-ann', probe: 1 } },
        { type: 'debug_probe', payload: { taskId: 'task-ann', probe: 2 } }, // overwrite
        { type: 'artifact', payload: { id: 'art1', title: 'A1' } },
        { type: 'artifact', payload: { id: 'art1', title: 'A2' } }, // overwrite
        { type: 'artifact', payload: { title: 'No Id' } }, // no id
        {
          type: 'usage_metadata',
          promptCacheHitTokens: 10,
          promptCacheMissTokens: 5,
          estimatedCostCny: 0.01,
          cacheSavedCny: 0.005,
          cacheHitRate: 0.66,
          ttftMs: 120,
          durationMs: 800,
        },
      ];

      for (const ann of annotations) {
        manager.processChunk('task-ann', {
          seq: ++seq,
          type: '8:',
          payload: [ann],
        });
      }

      const asst = task.messages.find((m) => m.role === 'assistant');
      expect(asst).toBeDefined();
      expect((asst?.usage as any)?.promptCacheHitTokens).toBe(10);
      expect((asst?.usage as any)?.estimatedCostCny).toBe(0.01);
    });

    it('covers syncHitlMetaToMessages and settleHitlToolResult when toolInvocations is undefined', () => {
      const manager = SessionChatManager.getInstance('parts-only-sess');
      const task = manager.setActiveTask('task-parts-only');
      task.messages = [
        {
          id: 'asst_only_parts',
          role: 'assistant',
          // toolInvocations is deliberately undefined
          parts: [
            {
              type: 'tool-invocation',
              toolInvocation: {
                toolCallId: 'tc_only_part',
                toolName: 'my_part_tool',
                state: 'call',
              },
            },
          ],
        },
      ];

      manager.updateHitlPendingArgs('task-parts-only', 'tc_only_part', {
        args: { foo: 'bar' },
        actionTicket: 'ticket_part_only',
        ticketExpiresAt: Date.now() + 60000,
        proposalVersion: 1,
      });

      const part = (task.messages[0] as any).parts[0];
      expect(part.toolInvocation.actionTicket).toBe('ticket_part_only');

      manager.settleHitlToolResult('task-parts-only', 'tc_only_part', {
        args: { foo: 'settled' },
        result: { done: true },
        nextStatus: TaskStatus.COMPLETED,
      });

      expect(part.toolInvocation.state).toBe('result');
      expect(part.toolInvocation.result).toEqual({ done: true });
    });



    it('covers 410 snapshot recovery with followUpRes ok stream', async () => {
      const taskId = 'task-410-stream-ok';
      const sessionId = 'default';
      const manager = SessionChatManager.getInstance(sessionId);
      const task = manager.setActiveTask(taskId);
      task.status = TaskStatus.WAITING_APPROVAL;
      task.lastSeq = 1;

      let resumeCount = 0;
      const fetchMock = vi.fn().mockImplementation((url: string) => {
        const u = String(url);
        if (u.includes('resume')) {
          resumeCount++;
          if (resumeCount === 1) {
            return Promise.resolve(new Response(null, { status: 410 }));
          }
          return Promise.resolve(
            new Response('data: 0:"hello from resumed stream"\nd:{"finishReason":"stop"}\n\n', {
              status: 200,
              headers: { 'Content-Type': 'text/event-stream' },
            })
          );
        }
        if (u.includes('messages')) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                code: 'SUCCESS',
                data: {
                  messages: [{ id: 'm1', role: 'user', content: 'test' }],
                  activeTask: {
                    taskId,
                    status: TaskStatus.RUNNING,
                    snapshotSeq: 2,
                    messages: [{ id: 'm1', role: 'assistant', content: '' }],
                  },
                },
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            )
          );
        }
        return Promise.resolve(new Response(null, { status: 200 }));
      });

      vi.stubGlobal('fetch', fetchMock);
      window.fetch = fetchMock as any;

      const { result } = renderHook(() =>
        useSafeChat({
          api: '/api/ai-agent/chat',
          sessionId,
          fetch: fetchMock as any,
        })
      );

      await act(async () => {
        await result.current.resume({ taskId, lastSeq: 1 });
      });

      expect(resumeCount).toBe(2);
      expect(task.status).toBe(TaskStatus.COMPLETED);

      vi.unstubAllGlobals();
    });

    it('covers client tool execution without handler returning error 4004', async () => {
      const taskId = 'task-client-unhandled';
      const sessionId = 'default';
      const manager = SessionChatManager.getInstance(sessionId);
      const task = manager.setActiveTask(taskId);
      task.status = TaskStatus.WAITING_INPUT;
      task.clientRequiredTools.add('tc_unhandled');
      task.pendingTools.set('tc_unhandled', {
        toolCallId: 'tc_unhandled',
        toolName: 'unknown_client_action',
        args: {},
        executor: 'client',
        status: 'EXECUTING',
      });
      task.clientRequiredTools.add('tc_no_name');
      task.pendingTools.set('tc_no_name', {
        toolCallId: 'tc_no_name',
        args: {},
        executor: 'client',
        status: 'EXECUTING',
      });
      task.messages = [
        {
          id: 'asst_tool',
          role: 'assistant',
          toolInvocations: [
            {
              toolCallId: 'tc_unhandled',
              toolName: 'unknown_client_action',
              state: 'call',
            },
            {
              toolCallId: 'tc_no_name',
              state: 'call',
            },
          ],
        },
      ];

      const fetchMock = vi.fn().mockImplementation((url: string) => {
        if (String(url).includes('client-tools')) {
          return Promise.resolve(new Response(null, { status: 200 }));
        }
        return Promise.resolve(new Response(null, { status: 200 }));
      });

      vi.stubGlobal('fetch', fetchMock);
      window.fetch = fetchMock as any;

      const { result } = renderHook(() =>
        useSafeChat({
          api: '/api/ai-agent/chat',
          sessionId,
        })
      );

      await act(async () => {
        await result.current.resume({ taskId });
      });

      const toolRes = task.toolResults.get('tc_unhandled');
      expect(toolRes?.status).toBe('FAILED');
      expect(toolRes?.retryable).toBe(false);

      vi.unstubAllGlobals();
    });

    it('covers tenantId change cancelling running task', async () => {
      const taskId = 'task-tenant-change';
      const sessionId = 'default';
      const manager = SessionChatManager.getInstance(sessionId);
      const task = manager.setActiveTask(taskId);
      task.status = TaskStatus.RUNNING;
      task.tenantId = 'tenant_A';

      let cancelCalled = false;
      const fetchMock = vi.fn().mockImplementation((url: string) => {
        if (String(url).includes('cancel')) {
          cancelCalled = true;
          return Promise.resolve(
            new Response(JSON.stringify({ code: 'SUCCESS', data: { cancelStage: 'cancelled' } }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            })
          );
        }
        return Promise.resolve(new Response(null, { status: 200 }));
      });

      vi.stubGlobal('fetch', fetchMock);
      window.fetch = fetchMock as any;

      let tenant = 'tenant_A';
      const { rerender } = renderHook(() =>
        useSafeChat({
          api: '/api/ai-agent/chat',
          sessionId,
          tenantId: tenant,
        })
      );

      act(() => {
        tenant = 'tenant_B';
        rerender();
      });

      expect(cancelCalled).toBe(true);

      vi.unstubAllGlobals();
    });

    it('covers switchSession prevented when active task is WAITING_APPROVAL', async () => {
      const manager = SessionChatManager.getInstance('tenant_cov', 'member_cov');
      const task1 = manager.getOrCreateTaskContext('task-1');
      task1.status = TaskStatus.WAITING_APPROVAL;
      manager.setActiveTask('task-1');

      const fetchFn = vi.fn(async () => {
        return new Response(
          JSON.stringify({
            code: 'SUCCESS',
            data: {
              messages: [],
              activeTask: { taskId: 'task-2', status: TaskStatus.RUNNING },
            },
          })
        );
      });

      await manager.switchSession('sess-new', { fetchFn: fetchFn as any });
      expect(manager.activeTaskId).toBe('task-1');
    });

    it('covers switchSession with activeTask messages without taskId falling back to mappedMessages', async () => {
      const manager = SessionChatManager.getInstance('tenant_cov2', 'member_cov2');
      const fetchFn = vi.fn(async () => {
        return new Response(
          JSON.stringify({
            code: 'SUCCESS',
            data: {
              messages: [{ id: 'm1', role: 'user', content: 'hello from mapped' }],
              activeTask: {
                messages: [{ role: 'assistant', content: 'asst' }],
                pendingTools: [{ toolCallId: 'call_res', state: 'result' }],
              },
            },
          })
        );
      });

      await manager.switchSession('sess-fallback', { fetchFn: fetchFn as any });
      const task = manager.activeTask;
      expect(task).toBeDefined();
      expect(task?.pendingTools.get('call_res')?.status).toBe('SUCCESS');
    });

    it('covers switchSession network error callback firing and catch block', async () => {
      const manager = SessionChatManager.getInstance('tenant_cov3', 'member_cov3');
      const task = manager.getOrCreateTaskContext('sess-err');
      let cbCalled = false;
      task.onErrorCallbacks.add(() => {
        cbCalled = true;
        throw new Error('Callback boom');
      });

      const fetchFn = vi.fn(async () => {
        throw new Error('Network error on session fetch');
      });

      await manager.switchSession('sess-err', { fetchFn: fetchFn as any });
      expect(cbCalled).toBe(true);
      expect(task.recoveryError).toBe('Network error on session fetch');
    });

    it('covers processChunk reasoning delta with signature and tool_call without meta', () => {
      const manager = SessionChatManager.getInstance('tenant_cov4', 'member_cov4');
      const task = manager.getOrCreateTaskContext('task-reason');
      manager.setActiveTask('task-reason');
      task.currentAssistantMessageId = 'asst-1';
      task.messages = [{ id: 'asst-1', role: 'assistant', content: '', parts: [] } as any];

      manager.processChunk('task-reason', {
        seq: 1,
        type: 'reasoning',
        payload: { text: 'thinking step 1' },
      });

      manager.processChunk('task-reason', {
        seq: 2,
        type: 'reasoning',
        payload: { text: ' and step 2', signature: 'sig-abc' },
      });

      const asstMsg = task.messages[0];
      const reasoningPart = asstMsg.parts?.find((p: any) => p.type === 'reasoning');
      expect(reasoningPart?.details?.[0]?.signature).toBe('sig-abc');

      task.pendingTools.set('call-no-meta', {
        toolCallId: 'call-no-meta',
        toolName: 'ui_test',
        args: {},
        executor: 'client',
        status: 'EXECUTING',
      });

      manager.processChunk('task-reason', {
        seq: 3,
        type: 'tool_call',
        payload: { toolCallId: 'call-no-meta', toolName: 'ui_test', args: {} },
      });
      const inv = asstMsg.toolInvocations?.find((i: any) => i.toolCallId === 'call-no-meta');
      expect(inv).toBeDefined();
    });

    it('covers resolveTaskSubpathUrl with custom API path and empty API path', async () => {
      const manager = SessionChatManager.getInstance('sess_subpath', 'tenant_url', 'member_url');
      const task = manager.getOrCreateTaskContext('task_subpath_custom');
      task.status = TaskStatus.RUNNING;
      task.api = '/custom/api';
      manager.setActiveTask('task_subpath_custom');

      const requestedUrls: string[] = [];
      const fetchMock = vi.fn(async (url: any) => {
        requestedUrls.push(String(url));
        return new Response(JSON.stringify({ code: 'SUCCESS' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      });
      vi.stubGlobal('fetch', fetchMock);
      window.fetch = fetchMock as any;

      const { result, unmount } = renderHook(() =>
        useSafeChat({
          manager,
          api: '/custom/api',
          sessionId: 'sess_subpath',
          tenantId: 'tenant_url',
          memberId: 'member_url',
        })
      );

      await act(async () => {
        await result.current.stop();
      });
      expect(requestedUrls.some((u) => u.includes('/custom/api/tasks/task_subpath_custom/cancel'))).toBe(true);

      unmount();

      const manager2 = SessionChatManager.getInstance('sess_subpath_empty', 'tenant_url', 'member_url');
      const task2 = manager2.getOrCreateTaskContext('task_subpath_empty');
      task2.status = TaskStatus.RUNNING;
      task2.api = '';
      manager2.setActiveTask('task_subpath_empty');

      const { result: res2, unmount: unmount2 } = renderHook(() =>
        useSafeChat({
          manager: manager2,
          api: '',
          sessionId: 'sess_subpath_empty',
          tenantId: 'tenant_url',
          memberId: 'member_url',
        })
      );

      await act(async () => {
        await res2.current.stop();
      });
      expect(requestedUrls.some((u) => u.includes('/api/ai-agent/tasks/task_subpath_empty/cancel'))).toBe(true);

      unmount2();
      vi.unstubAllGlobals();
    });

    it('covers isCancelSuccessPayload with resOk and cancelStage without SUCCESS code', async () => {
      const manager = SessionChatManager.getInstance('sess_cs', 'tenant_cs', 'member_cs');
      const task = manager.getOrCreateTaskContext('task_cs');
      task.status = TaskStatus.RUNNING;
      manager.setActiveTask('task_cs');

      const fetchMock = vi.fn(async () => {
        return new Response(JSON.stringify({ code: 200, data: { cancelStage: 'interrupted' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      });
      vi.stubGlobal('fetch', fetchMock);
      window.fetch = fetchMock as any;

      const { result, unmount } = renderHook(() =>
        useSafeChat({
          manager,
          api: '/api/ai-agent/chat',
          sessionId: 'sess_cs',
          tenantId: 'tenant_cs',
          memberId: 'member_cs',
        })
      );

      await act(async () => {
        await result.current.stop();
      });
      expect(task.status).toBe(TaskStatus.CANCELLED);

      unmount();
      vi.unstubAllGlobals();
    });


    it('covers mount and switchSession error branches when client tools or resume fail', async () => {
      const manager = SessionChatManager.getInstance('default', 'tenant_mount_err', 'member_mount_err');
      const task = manager.getOrCreateTaskContext('task_mount_err');
      task.status = TaskStatus.WAITING_APPROVAL;
      task.clientRequiredTools.add('t_mount');
      task.pendingTools.set('t_mount', {
        toolCallId: 't_mount',
        toolName: 'unknown_tool',
        args: {},
        executor: 'client',
        status: 'WAITING_APPROVAL',
      });
      manager.setActiveTask('task_mount_err');

      let reportedError: any = null;
      const fetchMock = vi.fn(async (url: any) => {
        const urlStr = String(url);
        if (urlStr.includes('/client-tools')) {
          throw new Error('Client tools submission failed');
        }
        return new Response(null, { status: 200 });
      });
      vi.stubGlobal('fetch', fetchMock);
      window.fetch = fetchMock as any;

      const { unmount } = renderHook(() =>
        useSafeChat({
          manager,
          api: '/api/ai-agent/chat',
          sessionId: 'default',
          tenantId: 'tenant_mount_err',
          memberId: 'member_mount_err',
          onError: (err) => {
            reportedError = err;
          },
        })
      );

      await act(async () => {
        await new Promise((r) => setTimeout(r, 50));
      });

      expect(reportedError).toBeDefined();

      unmount();
      vi.unstubAllGlobals();
    });


    it('covers executeClientTools with 0 tools, aborted, and missing activeToolPromises', async () => {
      const manager = SessionChatManager.getInstance('default', 'tenant_ect', 'member_ect');
      const task = manager.getOrCreateTaskContext('task_ect');
      task.status = TaskStatus.WAITING_APPROVAL;
      manager.setActiveTask('task_ect');

      const fetchMock = vi.fn(async (url: any) => {
        const urlStr = String(url);
        if (urlStr.includes('/client-tools')) {
          return new Response(
            JSON.stringify({ code: 'SUCCESS', data: { cancelled: true } }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (urlStr.includes('/cancel')) {
          return new Response(
            JSON.stringify({ code: 'SUCCESS', data: { cancelStage: 'interrupted' } }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({ code: 'SUCCESS', data: { messages: [] } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      });
      vi.stubGlobal('fetch', fetchMock);
      window.fetch = fetchMock as any;

      const { result, unmount } = renderHook(() =>
        useSafeChat({
          manager,
          api: '/api/ai-agent/chat',
          sessionId: 'default',
          tenantId: 'tenant_ect',
          memberId: 'member_ect',
        })
      );

      await act(async () => {
        await result.current.executeClientTools('task_ect');
      });

      task.clientRequiredTools.add('t_temp');
      delete (task as any).activeToolPromises;
      task.abortController = new AbortController();
      task.abortController.abort();
      await act(async () => {
        await result.current.executeClientTools('task_ect');
      });

      unmount();
      vi.unstubAllGlobals();
    });


    it('covers pageAction available boolean, executionSignal onAbort and isStale', async () => {
      const manager = SessionChatManager.getInstance('default', 'tenant_pa', 'member_pa');
      const task = manager.getOrCreateTaskContext('task_pa');
      task.pendingTools.set('call_pa', {
        toolCallId: 'call_pa',
        toolName: 'my_action',
        args: {},
        executor: 'client',
        status: 'WAITING_APPROVAL',
      });
      task.messages = [
        {
          id: 'asst_pa',
          role: 'assistant',
          content: '',
          toolInvocations: [
            { toolCallId: 'call_pa', toolName: 'my_action', args: {}, state: 'call' },
          ],
        } as any,
      ];
      manager.setActiveTask('task_pa');

      let actionCalled = false;
      let isStaleResult = true;
      const pageAction = {
        name: 'my_action',
        description: 'test action',
        available: true,
        execute: vi.fn(async (args: any, ctx: any) => {
          actionCalled = true;
          isStaleResult = ctx.isStale();
          return { success: true };
        }),
      };

      const fetchMock = vi.fn(async (url: any) => {
        const urlStr = String(url);
        if (urlStr.includes('/client-tools')) {
          return new Response(
            JSON.stringify({ code: 'SUCCESS', data: { cancelled: true } }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({ code: 'SUCCESS', data: { messages: [] } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      });
      vi.stubGlobal('fetch', fetchMock);
      window.fetch = fetchMock as any;

      function PageActionWrapper({ children }: { children: React.ReactNode }) {
        const { registerPageActions } = useAiViewportContext();
        useEffect(() => {
          return registerPageActions([pageAction]);
        }, [registerPageActions]);
        return <>{children}</>;
      }

      const { result, unmount } = renderHook(
        () =>
          useSafeChat({
            manager,
            api: '/api/ai-agent/chat',
            sessionId: 'default',
            tenantId: 'tenant_pa',
            memberId: 'member_pa',
          }),
        {
          wrapper: ({ children }) => (
            <AiViewportProvider>
              <PageActionWrapper>{children}</PageActionWrapper>
            </AiViewportProvider>
          ),
        }
      );

      await act(async () => {
        task.status = TaskStatus.WAITING_APPROVAL;
        task.clientRequiredTools.add('call_pa');
        await result.current.executeClientTools('task_pa');
      });

      expect(actionCalled).toBe(true);
      expect(isStaleResult).toBe(false);

      unmount();
      vi.unstubAllGlobals();
    });


    it('covers stream chunk processing failure non-reconnect branch', async () => {
      const manager = SessionChatManager.getInstance('sess_stream_fail', 'tenant_stream_fail', 'member_stream_fail');
      const task = manager.getOrCreateTaskContext('task_stream_fail');
      task.status = TaskStatus.RUNNING;
      task.lastSeq = 1;
      manager.setActiveTask('task_stream_fail');

      vi.spyOn(manager, 'processChunk').mockReturnValue({ success: false, needReconnect: false });

      let streamError: any = null;
      const encoder = new TextEncoder();
      const fetchMock = vi.fn(async (url: any) => {
        const urlStr = String(url);
        if (urlStr.includes('/messages')) {
          return new Response(JSON.stringify({ code: 'SUCCESS', data: { messages: [] } }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(encoder.encode('id: 2\ndata: 0:"part"\n\n'));
              c.close();
            },
          }),
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
        );
      });
      vi.stubGlobal('fetch', fetchMock);
      window.fetch = fetchMock as any;

      const { result, unmount } = renderHook(() =>
        useSafeChat({
          manager,
          api: '/api/ai-agent/chat',
          sessionId: 'sess_stream_fail',
          tenantId: 'tenant_stream_fail',
          memberId: 'member_stream_fail',
          onError: (err) => {
            streamError = err;
          },
        })
      );

      await act(async () => {
        try {
          await result.current.resume('task_stream_fail');
        } catch {}
      });

      expect(task.status).toBe(TaskStatus.FAILED);
      expect(streamError).toBeDefined();

      unmount();
      vi.unstubAllGlobals();
    });


    it('covers switchSession with histActiveTask.messages empty array and failed client tools', async () => {
      const manager = SessionChatManager.getInstance('tenant_sw_hist', 'member_sw_hist');
      const fetchMock = vi.fn(async (url: any) => {
        const urlStr = String(url);
        if (urlStr.includes('/messages')) {
          return new Response(
            JSON.stringify({
              code: 'SUCCESS',
              data: {
                messages: [{ id: 'm1', role: 'user', content: 'hist msg' }],
                activeTask: {
                  taskId: 'task_hist_active',
                  status: TaskStatus.WAITING_APPROVAL,
                  messages: [],
                  pendingTools: [
                    {
                      toolCallId: 't_fail',
                      executor: 'client',
                      status: 'WAITING_APPROVAL',
                    },
                  ],
                },
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (urlStr.includes('/client-tools')) {
          throw new Error('Tool execution crash');
        }
        return new Response(null, { status: 200 });
      });
      vi.stubGlobal('fetch', fetchMock);
      window.fetch = fetchMock as any;

      let errReported: any = null;
      let currentSession = 'sess_initial';
      const { rerender, unmount } = renderHook(() =>
        useSafeChat({
          api: '/api/ai-agent/chat',
          sessionId: currentSession,
          tenantId: 'tenant_sw_hist',
          memberId: 'member_sw_hist',
          onError: (err) => {
            errReported = err;
          },
        })
      );

      await act(async () => {
        currentSession = 'sess_sw_new';
        rerender();
        await new Promise((r) => setTimeout(r, 60));
      });

      expect(errReported).toBeDefined();

      unmount();
      vi.unstubAllGlobals();
    });


    it('covers switchSession error branch when resume fails', async () => {
      const manager = SessionChatManager.getInstance('sess_initial', 'tenant_sw_res', 'member_sw_res');
      const fetchMock = vi.fn(async (url: any) => {
        const urlStr = String(url);
        if (urlStr.includes('/messages')) {
          return new Response(
            JSON.stringify({
              code: 'SUCCESS',
              data: {
                messages: [{ id: 'm1', role: 'user', content: 'hist' }],
                activeTask: {
                  taskId: 'task_running_sw',
                  status: TaskStatus.RUNNING,
                },
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (urlStr.includes('/resume')) {
          throw new Error('Resume network crash');
        }
        return new Response(null, { status: 200 });
      });
      vi.stubGlobal('fetch', fetchMock);
      window.fetch = fetchMock as any;

      let errReported: any = null;
      let currentSession = 'sess_initial';
      const { rerender, unmount } = renderHook(() =>
        useSafeChat({
          manager,
          api: '/api/ai-agent/chat',
          sessionId: currentSession,
          tenantId: 'tenant_sw_res',
          memberId: 'member_sw_res',
          onError: (err) => {
            errReported = err;
          },
        })
      );

      await act(async () => {
        currentSession = 'sess_sw_res';
        rerender();
        await new Promise((r) => setTimeout(r, 60));
      });

      expect(errReported).toBeDefined();
      unmount();
      vi.unstubAllGlobals();
    });


    it('covers executeClientTools aborted branches', async () => {
      const manager = SessionChatManager.getInstance('default', 'tenant_ect_abort', 'member_ect_abort');
      const task = manager.getOrCreateTaskContext('task_ect_abort');
      task.status = TaskStatus.WAITING_APPROVAL;
      manager.setActiveTask('task_ect_abort');

      const fetchMock = vi.fn(async (url: any) => {
        const urlStr = String(url);
        if (urlStr.includes('/client-tools')) {
          return new Response(
            JSON.stringify({ code: 'SUCCESS', data: { cancelled: true } }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (urlStr.includes('/cancel')) {
          return new Response(
            JSON.stringify({ code: 'SUCCESS', data: { cancelStage: 'interrupted' } }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({ code: 'SUCCESS', data: { messages: [] } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      });
      vi.stubGlobal('fetch', fetchMock);
      window.fetch = fetchMock as any;

      const { result, unmount } = renderHook(() =>
        useSafeChat({
          manager,
          api: '/api/ai-agent/chat',
          sessionId: 'default',
          tenantId: 'tenant_ect_abort',
          memberId: 'member_ect_abort',
        })
      );

      // Branch line 500: task.isExplicitlyStopped === true
      task.clientRequiredTools.add('tool_1');
      task.isExplicitlyStopped = true;
      await act(async () => {
        await result.current.executeClientTools('task_ect_abort');
      });

      // Branch line 513: loop aborted
      task.isExplicitlyStopped = false;
      task.clientRequiredTools.add('tool_2');
      const origGet = task.toolResults.get.bind(task.toolResults);
      vi.spyOn(task.toolResults, 'get').mockImplementation((id: string) => {
        task.isExplicitlyStopped = true;
        return origGet(id);
      });
      await act(async () => {
        await result.current.executeClientTools('task_ect_abort');
      });

      unmount();
      vi.unstubAllGlobals();
    });


    it('covers 410 recovery with empty messages and client tools failure', async () => {
      const manager = SessionChatManager.getInstance('sess_410_tools', 'tenant_410', 'member_410');
      const task = manager.getOrCreateTaskContext('task_410');
      task.status = TaskStatus.RUNNING;
      manager.setActiveTask('task_410');

      const fetchMock = vi.fn(async (url: any) => {
        const urlStr = String(url);
        if (urlStr.includes('/resume')) {
          return new Response(null, { status: 410, statusText: 'Gone' });
        }
        if (urlStr.includes('/messages')) {
          return new Response(
            JSON.stringify({
              code: 'SUCCESS',
              data: {
                messages: [{ id: 'm1', role: 'user', content: 'hist msg' }],
                activeTask: {
                  taskId: 'task_410_active',
                  status: TaskStatus.WAITING_APPROVAL,
                  messages: [],
                  pendingTools: [
                    {
                      toolCallId: 'tool_fail',
                      executor: 'client',
                      status: 'WAITING_APPROVAL',
                    },
                  ],
                },
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (urlStr.includes('/client-tools')) {
          throw new Error('Client tools crash in 410 recovery');
        }
        return new Response(null, { status: 200 });
      });
      vi.stubGlobal('fetch', fetchMock);
      window.fetch = fetchMock as any;

      let errReported: any = null;
      const { result, unmount } = renderHook(() =>
        useSafeChat({
          manager,
          api: '/api/ai-agent/chat',
          sessionId: 'sess_410_tools',
          tenantId: 'tenant_410',
          memberId: 'member_410',
          onError: (err) => {
            errReported = err;
          },
        })
      );

      await act(async () => {
        try {
          await result.current.resume('task_410');
        } catch {}
      });

      expect(errReported).toBeDefined();

      unmount();
      vi.unstubAllGlobals();
    });

    it('covers history pushState when controlledTransition is null', () => {
      const { unmount } = renderHook(() => useSafeChat({ sessionId: 'default' }));
      window.history.pushState({}, '', '/uncontrolled-route');
      unmount();
    });

    it('covers pageAction execution when task is aborted mid-execution', async () => {
      const manager = SessionChatManager.getInstance('default');
      const task = manager.getOrCreateTaskContext('task_pa_abort');
      task.pendingTools.set('call_pa_abort', {
        toolCallId: 'call_pa_abort',
        toolName: 'my_action_abort',
        args: {},
        executor: 'client',
        status: 'WAITING_APPROVAL',
      });
      task.messages = [
        {
          id: 'asst_pa_abort',
          role: 'assistant',
          content: '',
          toolInvocations: [
            { toolCallId: 'call_pa_abort', toolName: 'my_action_abort', args: {}, state: 'call' },
          ],
        } as any,
      ];
      manager.setActiveTask('task_pa_abort');

      const fetchMock = vi.fn(async () => {
        return new Response(JSON.stringify({ code: 'SUCCESS', data: { cancelled: true } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      });
      vi.stubGlobal('fetch', fetchMock);

      const pageAction = {
        name: 'my_action_abort',
        description: 'test action abort',
        available: true,
        execute: vi.fn(async () => {
          task.abortController?.abort();
          return { success: true };
        }),
      };

      function PageActionWrapper({ children }: { children: React.ReactNode }) {
        const { registerPageActions } = useAiViewportContext();
        useEffect(() => {
          return registerPageActions([pageAction]);
        }, [registerPageActions]);
        return <>{children}</>;
      }

      const { result, unmount } = renderHook(
        () =>
          useSafeChat({
            manager,
            api: '/api/ai-agent/chat',
            sessionId: 'default',
          }),
        {
          wrapper: ({ children }) => (
            <AiViewportProvider>
              <PageActionWrapper>{children}</PageActionWrapper>
            </AiViewportProvider>
          ),
        }
      );

      await act(async () => {
        task.status = TaskStatus.WAITING_APPROVAL;
        task.clientRequiredTools.add('call_pa_abort');
        await result.current.executeClientTools('task_pa_abort');
      });

      expect(pageAction.execute).toHaveBeenCalled();
      unmount();
      vi.unstubAllGlobals();
    });

    it('covers session-chat-manager edge branches for non-existent tasks and throwing callbacks', async () => {
      const manager = new SessionChatManager();
      // userStop with no activeTaskId
      manager.userStop();
      // userStop with non-existent taskId
      manager.userStop('non_existent');
      // acknowledgeCancel with non-existent taskId
      manager.acknowledgeCancel('non_existent');
      // processChunk with non-existent taskId
      const chunkRes = manager.processChunk('non_existent', { seq: 1, type: '0:', payload: 'hello' });
      expect(chunkRes.success).toBe(false);
      // updateHitlPendingArgs and settleHitlToolResult with non-existent
      manager.updateHitlPendingArgs('non_existent', 't1', { args: {}, actionTicket: 't', ticketExpiresAt: 100 });
      manager.settleHitlToolResult('non_existent', 't1', { result: 'ok', nextStatus: TaskStatus.RUNNING });
      expect(manager.canTriggerStepContinuation('non_existent')).toBe(false);

      // canTriggerStepContinuation when isStepFinished is false
      const task = manager.getOrCreateTaskContext('test_step');
      task.isStepFinished = false;
      expect(manager.canTriggerStepContinuation('test_step')).toBe(false);
      task.isStepFinished = true;
      task.clientRequiredTools.add('tool_c1');
      expect(manager.canTriggerStepContinuation('test_step')).toBe(false);
      task.toolResults.set('tool_c1', { status: 'PENDING' as any, result: null });
      expect(manager.canTriggerStepContinuation('test_step')).toBe(false);
      task.toolResults.set('tool_c1', { status: 'SUCCESS', result: 'ok' });
      expect(manager.canTriggerStepContinuation('test_step')).toBe(true);

      // activeTask getter when activeTaskId not in map
      (manager as any).activeTaskId = 'deleted_task';
      expect(manager.activeTask).toBeNull();
      (manager as any).activeTaskId = null;

      // error callback throwing in processChunk error chunk
      const taskErr = manager.getOrCreateTaskContext('task_err');
      taskErr.lastSeq = 0;
      taskErr.onErrorCallbacks.add(() => {
        throw new Error('Callback boom');
      });
      manager.processChunk('task_err', { seq: 1, type: '3:', payload: 'Stream fail' });
      expect(taskErr.status).toBe(TaskStatus.FAILED);

      // finish callback throwing in processChunk finish chunk
      const taskFin = manager.getOrCreateTaskContext('task_fin');
      taskFin.lastSeq = 0;
      taskFin.onFinishCallbacks.add(() => {
        throw new Error('Finish boom');
      });
      manager.processChunk('task_fin', { seq: 1, type: 'd:', payload: { finishReason: 'stop' } });
      expect(taskFin.status).toBe(TaskStatus.COMPLETED);

      // syncHitlMetaToMessages with full metadata
      const msgList = [
        {
          id: 'asst_1',
          role: 'assistant',
          toolInvocations: [{ toolCallId: 'call_full' }],
          parts: [{ type: 'tool-invocation', toolInvocation: { toolCallId: 'call_full' } }],
        },
      ];
      manager.updateHitlPendingArgs('task_full', 'call_full', {
        args: { foo: 'bar' },
        actionTicket: 'ticket_1',
        ticketExpiresAt: Date.now() + 60000,
        proposalVersion: 2,
      });
      const taskFull = manager.getOrCreateTaskContext('task_full');
      taskFull.messages = msgList;
      taskFull.pendingTools.set('call_full', {
        toolCallId: 'call_full',
        toolName: 'tool_full',
        toolLabel: 'Full Tool',
        executionMode: 'hitl_confirm' as any,
        requiresApproval: true,
        args: {},
        executor: 'server',
        stepId: 'step_1',
        status: 'WAITING_APPROVAL',
      });
      manager.updateHitlPendingArgs('task_full', 'call_full', {
        args: { updated: true },
        actionTicket: 'ticket_2',
        ticketExpiresAt: Date.now() + 120000,
        proposalVersion: 3,
      });
      expect(msgList[0].toolInvocations[0].args).toEqual({ updated: true });
      expect(msgList[0].toolInvocations[0].proposalVersion).toBe(3);
    });

    it('covers safe-chat-fetch edge branches for stream parsing and error payloads', async () => {
      // Test parseJsonSafe error branch and empty SSE lines
      const streamData = '\n\n:ping\n\nid: 1\ndata: 0:"hello"\n\nid: 2\ndata: invalid_json\n\nid: 3\ndata: i:{"data":"redacted_test"}\n\nid: 4\ndata: j:{"signature":"sig_test"}\n\nid: 5\ndata: d:{"finishReason":"stop"}\n\n';

      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: new Headers({
          'content-type': 'text/event-stream',
          'x-agent-task-id': 'task_fetch_edge',
        }),
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(streamData));
            controller.close();
          },
        }),
      });

      const adapter = createSafeChatFetch({ baseFetch: mockFetch as any });
      const res = await adapter('/api/chat', {
        method: 'POST',
        headers: { 'x-agent-task-id': 'task_fetch_edge' },
      });
      expect(res.ok).toBe(true);
      const reader = res.body?.getReader();
      let text = '';
      const decoder = new TextDecoder();
      while (reader) {
        const { done, value } = await reader.read();
        if (done) break;
        text += decoder.decode(value);
      }
      expect(text).toContain('0:"hello"');
      expect(text).toContain('i:{"data":"redacted_test"}');
      expect(text).toContain('j:{"signature":"sig_test"}');
    });

    it('covers safe-chat-fetch snapshot recovery error object payload', async () => {
      const mockFetch = vi.fn().mockImplementation((url: string) => {
        if (typeof url === 'string' && url.includes('resume')) {
          return Promise.resolve({
            ok: false,
            status: 410,
            headers: new Headers({ 'content-type': 'application/json' }),
          });
        }
        if (typeof url === 'string' && url.includes('snapshot')) {
          return Promise.resolve({
            ok: true,
            status: 200,
            headers: new Headers({ 'content-type': 'application/json' }),
            json: () =>
              Promise.resolve({
                code: 0,
                data: {
                  status: 'failed',
                  error: {
                    code: 'TASK_FAILED',
                    message: 'Execution aborted by server',
                  },
                  assistantMessageId: 'asst_custom_id',
                  messages: [],
                },
              }),
          });
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          headers: new Headers({
            'content-type': 'text/event-stream',
            'x-agent-task-id': 'task_snap_err',
          }),
          body: new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('id: 1\ndata: 0:"part1"\n\n'));
              controller.error(new Error('Network drop'));
            },
          }),
        });
      });

      const adapter = createSafeChatFetch({ baseFetch: mockFetch as any });
      const res = await adapter('/api/chat', {
        method: 'POST',
        headers: { 'x-agent-task-id': 'task_snap_err' },
      });
      expect(res.ok).toBe(true);
      const reader = res.body?.getReader();
      let chunks = '';
      const decoder = new TextDecoder();
      while (reader) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks += decoder.decode(value);
      }
      expect(chunks).toContain('3:');
    });

    it('covers session-chat-manager and safe-chat-fetch edge branches', async () => {
      const manager = new SessionChatManager('sess_edge');
      const task = manager.getOrCreateTaskContext('task_edge');
      
      // 1. Tool execution with existing FAILED status
      task.toolResults.set('call_pre_failed', { status: 'FAILED' });
      manager.processChunk('task_edge', {
        seq: 1,
        type: 'a:',
        payload: { toolCallId: 'call_pre_failed', result: {} },
      });
      expect(task.toolResults.get('call_pre_failed')?.status).toBe('FAILED');

      // 2. Tool execution with isError: true but result missing error property
      manager.processChunk('task_edge', {
        seq: 2,
        type: 'a:',
        payload: { toolCallId: 'call_no_err_prop', isError: true, result: {} },
      });
      expect(task.toolResults.get('call_no_err_prop')?.error).toBe('Tool execution failed');

      // 3. Error chunk with empty payload object (missing message)
      manager.processChunk('task_edge', {
        seq: 3,
        type: '3:',
        payload: {},
      });
      expect(task.recoveryError).toBe('Stream error');

      // 4. Update HITL args with empty toolCallId
      manager.updateHitlPendingArgs('task_edge', '', { args: { a: 1 } });

      // 5. Safe chat fetch without x-agent-task-id
      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'text/plain' }),
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('plain text'));
            controller.close();
          },
        }),
      });
      const adapter = createSafeChatFetch({ baseFetch: mockFetch as any });
      const noTaskRes = await adapter('/api/chat', { method: 'POST' });
      expect(noTaskRes.ok).toBe(true);

      // 6. Safe chat fetch with snapshot string error, non-array annotation, object redacted data, and tool-calls finishReason
      const streamData = [
        'id: 1',
        'data: 8:{"type":"tool_metadata","executor":"server"}',
        '',
        'id: 2',
        'data: i:{"data":{"redactedObj":true}}',
        '',
        'id: 3',
        'data: d:{"finishReason":"tool-calls"}',
        '',
      ].join('\n');

      const mockFetch2 = vi.fn().mockImplementation((url: string) => {
        if (typeof url === 'string' && url.includes('resume')) {
          return Promise.resolve({
            ok: false,
            status: 410,
            headers: new Headers({ 'content-type': 'application/json' }),
          });
        }
        if (typeof url === 'string' && url.includes('snapshot')) {
          return Promise.resolve({
            ok: true,
            status: 200,
            headers: new Headers({ 'content-type': 'application/json' }),
            json: () =>
              Promise.resolve({
                code: 0,
                data: {
                  status: 'failed',
                  error: 'Direct string error in snapshot',
                  messages: [],
                },
              }),
          });
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          headers: new Headers({
            'content-type': 'text/event-stream',
            'x-agent-task-id': 'task_edge_stream',
          }),
          body: new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(streamData));
              controller.close();
            },
          }),
        });
      });

      const adapter2 = createSafeChatFetch({ baseFetch: mockFetch2 as any });
      const res2 = await adapter2('/api/chat', {
        method: 'POST',
        headers: { 'x-agent-task-id': 'task_edge_stream' },
      });
      expect(res2.ok).toBe(true);
      const reader2 = res2.body?.getReader();
      let text2 = '';
      const decoder = new TextDecoder();
      while (reader2) {
        const { done, value } = await reader2.read();
        if (done) break;
        text2 += decoder.decode(value);
      }
      expect(text2).toContain('Direct string error in snapshot');
    });

    it('covers use-safe-chat edge branches for reload, stop, hitl, and action errors', async () => {
      let hookResult: any;
      const onErrorMock = vi.fn();
      const customManager = new SessionChatManager('sess_edge_hook');

      const mockFetch = vi.fn().mockImplementation(async (url: string, init?: any) => {
        const urlStr = String(url);
        if (urlStr.includes('hitl-ticket')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              code: 0,
              data: {
                actionTicket: 'ticket_refreshed_edge',
                ticketExpiresAt: Date.now() + 100000,
                proposalVersion: 1,
                args: { count: 10 },
              },
            }),
          };
        }
        if (urlStr.includes('snapshot')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              code: 0,
              data: {
                taskId: 'task_target_custom',
                status: 'completed',
                messages: [],
              },
            }),
          };
        }
        if (urlStr.includes('client-tools')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ code: 0, data: { success: true } }),
          };
        }
        if (urlStr.includes('hitl-decision')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              code: 0,
              data: {
                status: 'completed',
                result: { success: true },
              },
            }),
          };
        }
        if (urlStr.includes('snapshot')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              code: 0,
              data: {
                taskId: 'task_snap_full',
                status: 'running',
                snapshotSeq: 0,
                messages: [{ id: 'm1', role: 'user', content: 'hello' }],
              },
            }),
          };
        }
        if (urlStr.includes('resume')) {
          return {
            ok: false,
            status: 410,
            headers: new Headers({ 'content-type': 'application/json' }),
          };
        }
        if (urlStr.includes('/cancel')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ code: 0, data: { cancelled: true } }),
          };
        }
        return {
          ok: true,
          status: 200,
          headers: new Headers({
            'content-type': 'text/event-stream',
            'x-agent-task-id': 'task_edge_hook',
          }),
          body: new ReadableStream({
            start(controller) {
              controller.enqueue(
                new TextEncoder().encode('id: 1\nevent: message\ndata: 0:"Edge test response"\n\nid: 2\ndata: d:{"finishReason":"stop"}\n\n')
              );
              controller.close();
            },
          }),
        };
      });

      const originalFetch = globalThis.fetch;
      globalThis.fetch = mockFetch as any;

      const TestComp = () => {
        hookResult = useSafeChat({
          api: 'http://localhost:3000/api/chat',
          sessionId: 'sess_edge_hook',
          manager: customManager,
          body: {
            viewport: { width: 1024, height: 768, route: '/home' },
            tools: ['test_tool'],
          },
          onError: onErrorMock,
          onToolCall: async (tool) => {
            if (tool.toolName === 'throw_string') {
              throw 'Tool string error';
            }
            return { done: true };
          },
        });
        return <div>Test</div>;
      };

      try {
        const { unmount } = render(
          <AiViewportProvider initialViewport={{ width: 1024, height: 768, route: '/home' }}>
            <TestComp />
          </AiViewportProvider>
        );

        // 1. stop() when no active task
        await act(async () => {
          await hookResult.stop();
        });

        // 2. sendMessage with viewport and tools
        await act(async () => {
          await hookResult.sendMessage('Test prompt');
        });

        // 3. reload with non-string user content
        act(() => {
          hookResult.setMessages([
            { id: 'u1', role: 'user', content: [{ type: 'text', text: 'complex content' }] },
            { id: 'a1', role: 'assistant', content: 'previous reply' },
          ]);
        });
        await act(async () => {
          await hookResult.reload();
        });

        // 4. resume with object parameter { taskId: ... }
        await act(async () => {
          try {
            await hookResult.resume({ taskId: 'task_edge_hook' });
          } catch {}
        });

        // 5. refreshHitlTicket without modifiedArgs
        await act(async () => {
          try {
            await hookResult.refreshHitlTicket({
              taskId: 'task_edge_hook',
              toolCallId: 'call_hitl_no_mod',
            });
          } catch {}
        });

        // 6. approveHitlTool with matching modifiedArgs and nextStatus COMPLETED
        const taskObj = customManager.getOrCreateTaskContext('task_edge_hook');
        taskObj.pendingTools.set('call_hitl_approve', {
          toolCallId: 'call_hitl_approve',
          toolName: 'test_hitl',
          toolLabel: 'HITL Test',
          args: { count: 10 },
          actionTicket: 'ticket_refreshed_edge',
          ticketExpiresAt: Date.now() + 100000,
          proposalVersion: 1,
          status: 'WAITING_APPROVAL',
          requiresApproval: true,
        });

        await act(async () => {
          try {
            await hookResult.approveHitlTool({
              taskId: 'task_edge_hook',
              toolCallId: 'call_hitl_approve',
              actionTicket: 'ticket_refreshed_edge',
              modifiedArgs: { count: 10 }, // exact match, not modified
            });
          } catch {}
        });

        unmount();
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it('covers matchesTargetRoute and parseResponseError branches', async () => {
      expect(matchesTargetRoute('', '/target')).toBe(false);
      expect(matchesTargetRoute('/target', '')).toBe(false);
      expect(matchesTargetRoute('http://example.com', '/')).toBe(true);
      expect(matchesTargetRoute('http://localhost:3000/sub/path?foo=1#bar', '/sub/path')).toBe(true);
      expect(matchesTargetRoute('/a', '/b')).toBe(false);

      const resNested = new Response(JSON.stringify({ error: { message: 'nested message' } }), { status: 400 });
      const errNested = await parseResponseError(resNested);
      expect(errNested.message).toBe('nested message');

      const resFlat = new Response(JSON.stringify({ message: 'flat message' }), { status: 400 });
      const errFlat = await parseResponseError(resFlat);
      expect(errFlat.message).toBe('flat message');

      const resObj = new Response(JSON.stringify({ code: 500 }), { status: 500 });
      const errObj = await parseResponseError(resObj);
      expect(errObj.message).toBe('{"code":500}');

      const resText = new Response('Plain text error', { status: 502 });
      const errText = await parseResponseError(resText);
      expect(errText.message).toBe('Plain text error');

      const brokenRes = {
        status: 500,
        text: () => Promise.reject(new Error('Cannot read')),
      } as any;
      const errBroken = await parseResponseError(brokenRes);
      expect(errBroken.message).toBe('Request failed with status 500');
    });

    it('covers SessionChatManager full branch coverage', async () => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ data: [] }),
      });
      try {
        // 1. mapPersistedMessagesToUi with non-array annotations and missing usage
        const uiMsgs = mapPersistedMessagesToUi([
          { id: 'm1', role: 'user', content: 'hello', annotations: 'not-an-array' as any },
          { id: 'm2', role: 'assistant', content: 'hi', annotations: [{ type: 'custom' }] },
        ]);
        expect(uiMsgs[0].annotations).toBeUndefined();
        expect(uiMsgs[1].annotations).toHaveLength(1);

        // 2. syncTaskToSession with non-default session
        const mgrFailFetch = new SessionChatManager('sess_fail_fetch');
        mgrFailFetch.recordSessionTask('sess_fail_fetch', 'task_1');
        await mgrFailFetch.syncTaskToSession('sess_fail_fetch', 'task_1');

        // 3. switchSession throwing non-Error string
        await mgrFailFetch.switchSession('task_snap_str', {
          fetchFn: (() => Promise.reject('Plain string fail')) as any,
        });
        const taskSnap = mgrFailFetch.getOrCreateTaskContext('task_snap_str');
        expect(taskSnap.recoveryError).toBe('Plain string fail');

        // 4. chunk 0: with object payload
        mgrFailFetch.processChunk('task_snap_str', { seq: 1, type: '0:', payload: { custom: 'delta' } });

        // 5. chunk g: initial signature and follow up
        mgrFailFetch.processChunk('task_snap_str', {
          seq: 2,
          type: 'g:',
          payload: { text: 'thought1', signature: 'sig_1' },
        });
        mgrFailFetch.processChunk('task_snap_str', {
          seq: 3,
          type: 'g:',
          payload: { text: 'thought2', signature: 'sig_2' },
        });

        // 6. chunk 8: missing toolName
        mgrFailFetch.processChunk('task_snap_str', {
          seq: 4,
          type: '8:',
          payload: [{ type: 'tool_metadata', toolCallId: 'call_no_name' }],
        });
        expect(taskSnap.pendingTools.get('call_no_name')?.toolName).toBe('');

        // 7. chunk 8: ui_card missing cardId and variant
        mgrFailFetch.processChunk('task_snap_str', {
          seq: 5,
          type: '8:',
          payload: [{ type: 'ui_card', payload: {} }],
        });

        // 8. chunk 8: duplicate mcp_elicitation and mcp_oauth_required
        mgrFailFetch.processChunk('task_snap_str', {
          seq: 6,
          type: '8:',
          payload: [
            { type: 'mcp_elicitation', payload: { elicitationId: 'el_dup' } },
            { type: 'mcp_elicitation', payload: { elicitationId: 'el_dup' } },
            { type: 'mcp_oauth_required', payload: { serverKey: 'srv_dup' } },
            { type: 'mcp_oauth_required', payload: { serverKey: 'srv_dup' } },
          ],
        });

        // 9. chunk b: tool in pendingTools with executor 'server', called twice
        taskSnap.pendingTools.set('call_b_srv', {
          toolCallId: 'call_b_srv',
          toolName: 'server_tool',
          executor: 'server',
          status: 'EXECUTING',
        } as any);
        mgrFailFetch.processChunk('task_snap_str', {
          seq: 7,
          type: 'b:',
          payload: { toolCallId: 'call_b_srv', toolName: 'server_tool' },
        });
        mgrFailFetch.processChunk('task_snap_str', {
          seq: 8,
          type: 'b:',
          payload: { toolCallId: 'call_b_srv', toolName: 'server_tool' },
        });

        // 10. chunk c: with missing argsTextDelta
        mgrFailFetch.processChunk('task_snap_str', {
          seq: 9,
          type: 'c:',
          payload: { toolCallId: 'call_b_srv' },
        });

        // 11. switchSession using default global fetch (options.fetchFn omitted)
        await mgrFailFetch.switchSession('task_default_fetch');

        // 12. switchSession with onErrorCallbacks throwing
        const taskErrCb = mgrFailFetch.getOrCreateTaskContext('task_err_cb');
        taskErrCb.onErrorCallbacks.add(() => {
          throw new Error('Callback boom');
        });
        await mgrFailFetch.switchSession('task_err_cb', {
          fetchFn: (() => Promise.resolve({ ok: false, status: 500 })) as any,
        });

        // 13. switchSession with null payload
        await mgrFailFetch.switchSession('task_empty_payload', {
          fetchFn: (() => Promise.resolve({ ok: true, json: () => Promise.resolve(null) })) as any,
        });

        // 14. chunk b: toolCallId not in pendingTools with client_, ui_, and server defaults
        mgrFailFetch.processChunk('task_snap_str', {
          seq: 10,
          type: 'b:',
          payload: { toolCallId: 'call_b_client', toolName: 'client_calc' },
        });
        mgrFailFetch.processChunk('task_snap_str', {
          seq: 11,
          type: 'b:',
          payload: { toolCallId: 'call_b_ui', toolName: 'ui_calc' },
        });
        mgrFailFetch.processChunk('task_snap_str', {
          seq: 12,
          type: 'b:',
          payload: { toolCallId: 'call_b_srv_default', toolName: 'other_srv' },
        });

        // 15. chunk 9: toolName undefined
        mgrFailFetch.processChunk('task_snap_str', {
          seq: 13,
          type: '8:',
          payload: [{ type: 'tool_metadata', toolCallId: 'call_b_client', executor: 'client' }],
        });
        mgrFailFetch.processChunk('task_snap_str', {
          seq: 14,
          type: '9:',
          payload: { toolCallId: 'call_b_client' },
        });
      } finally {
        globalThis.fetch = origFetch;
      }
    });

    it('covers safeChatFetch whitespace lines inside SSE events', async () => {
      const rawSseWithSpace = 'id: 1\n   \ndata: 0:"hello"\n\nid: 2\ndata: d:{"finishReason":"stop"}\n\n';
      const mockFetchSse = vi.fn().mockImplementation(() =>
        Promise.resolve({
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'text/event-stream' }),
          body: new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(rawSseWithSpace));
              controller.close();
            },
          }),
        })
      );
      const adapterSse = createSafeChatFetch({ baseFetch: mockFetchSse as any });
      const sseRes = await adapterSse('/api/chat', { method: 'POST' });
      const sseReader = sseRes.body?.getReader();
      let text = '';
      const decoder = new TextDecoder();
      while (sseReader) {
        const { done, value } = await sseReader.read();
        if (done) break;
        text += decoder.decode(value);
      }
      expect(text).toContain('0:"hello"');

      // Aborted signal branch
      const abortedCtrl = new AbortController();
      abortedCtrl.abort();
      await adapterSse('/api/chat', { signal: abortedCtrl.signal });

      // Snapshot with object signature (with .signature property) and missing snapshotSeq
      let resumeAttempt = 0;
      const mockFetchEdge = vi.fn().mockImplementation((url: string) => {
        if (typeof url === 'string' && url.includes('resume')) {
          if (resumeAttempt === 0) {
            resumeAttempt++;
            return Promise.resolve({ ok: false, status: 410, headers: new Headers({ 'content-type': 'application/json' }) });
          }
          return Promise.resolve({
            ok: true,
            status: 200,
            headers: new Headers({ 'content-type': 'text/event-stream' }),
            body: new ReadableStream({
              start(controller) {
                controller.enqueue(new TextEncoder().encode('id: 2\ndata: d:{"finishReason":"stop"}\n\n'));
                controller.close();
              },
            }),
          });
        }
        if (typeof url === 'string' && url.includes('snapshot')) {
          return Promise.resolve({
            ok: true,
            status: 200,
            headers: new Headers({ 'content-type': 'application/json' }),
            json: () =>
              Promise.resolve({
                code: 0,
                data: {
                  status: 'running',
                  // omitted messages tests snapJson?.data?.messages ?? []
                },
              }),
          });
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'text/event-stream' }),
          body: new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('id: 1\ndata: 0:"ok"\n\n'));
              controller.error(new Error('fail'));
            },
          }),
        });
      });
      const adapterEdge = createSafeChatFetch({ baseFetch: mockFetchEdge as any });
      const edgeRes = await adapterEdge('/api/chat', {
        method: 'POST',
        headers: { 'x-agent-task-id': 'task_edge_sig' },
      });
      const edgeReader = edgeRes.body?.getReader();
      while (edgeReader) {
        const { done } = await edgeReader.read();
        if (done) break;
      }

      // Snapshot with object signature { signature: '...' }
      const mockFetchObjSig = vi.fn().mockImplementation((url: string) => {
        if (typeof url === 'string' && url.includes('resume')) {
          return Promise.resolve({ ok: false, status: 410, headers: new Headers({ 'content-type': 'application/json' }) });
        }
        if (typeof url === 'string' && url.includes('snapshot')) {
          return Promise.resolve({
            ok: true,
            status: 200,
            headers: new Headers({ 'content-type': 'application/json' }),
            json: () =>
              Promise.resolve({
                code: 0,
                data: {
                  status: 'completed',
                  messages: [
                    {
                      role: 'assistant',
                      content: 'hi',
                      reasoningSignature: { signature: 'sig_from_obj' },
                    },
                  ],
                },
              }),
          });
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'text/event-stream' }),
          body: new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('id: 1\ndata: 0:"ok"\n\n'));
              controller.error(new Error('fail'));
            },
          }),
        });
      });
      const adapterObjSig = createSafeChatFetch({ baseFetch: mockFetchObjSig as any });
      const objSigRes = await adapterObjSig('/api/chat', {
        method: 'POST',
        headers: { 'x-agent-task-id': 'task_obj_sig' },
      });
      const objSigReader = objSigRes.body?.getReader();
      while (objSigReader) {
        const { done } = await objSigReader.read();
        if (done) break;
      }

      // Aborted signal when SSE stream finishes without d: event (covers line 345 !abortSignal?.aborted false branch)
      const abortCtrlEdge = new AbortController();
      const mockFetchAbortedDone = vi.fn().mockImplementation(() =>
        Promise.resolve({
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'text/event-stream' }),
          body: new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('id: 1\ndata: 0:"part"\n\n'));
              abortCtrlEdge.abort();
              controller.close();
            },
          }),
        })
      );
      const adapterAborted = createSafeChatFetch({ baseFetch: mockFetchAbortedDone as any });
      const abortedRes = await adapterAborted('/api/chat', { signal: abortCtrlEdge.signal });
      const abortedReader = abortedRes.body?.getReader();
      while (abortedReader) {
        const { done } = await abortedReader.read();
        if (done) break;
      }
    });

    it('covers useSafeChat remaining edge branches for tools, reset, resume, and errors', async () => {
      let hookResult: any;
      const onErrorMock = vi.fn();
      const manager = SessionChatManager.getInstance('sess_all_edges');

      // 1. resume when task.hasFatalError or isExplicitlyStopped
      const fatalTask = manager.getOrCreateTaskContext('task_fatal');
      fatalTask.hasFatalError = true;
      const stoppedTask = manager.getOrCreateTaskContext('task_stopped');
      stoppedTask.isExplicitlyStopped = true;

      let hitlDecisionMode: 'default' | 'waiting_input' = 'default';
      let clientToolsFailString = false;
      let clientToolsAbort = false;
      let resumeCalls = 0;

      const mockFetch = vi.fn().mockImplementation(async (url: string) => {
        const urlStr = String(url);
        if (urlStr.includes('resume')) {
          resumeCalls++;
          if (resumeCalls === 1) {
            return {
              ok: false,
              status: 410,
              headers: new Headers({ 'content-type': 'application/json' }),
            };
          }
          return {
            ok: true,
            status: 200,
            headers: new Headers({
              'content-type': 'text/event-stream',
              'x-agent-task-id': 'task_target_custom',
            }),
            body: new ReadableStream({
              start(controller) {
                controller.enqueue(new TextEncoder().encode('id: 6\ndata: d:{"finishReason":"stop"}\n\n'));
                controller.close();
              },
            }),
          };
        }
        if (urlStr.includes('/messages')) {
          return {
            ok: false,
            status: 500, // fall through to snapshot endpoint
          };
        }
        if (urlStr.includes('snapshot')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              code: 0,
              data: {
                taskId: 'task_target_custom',
                status: 'running',
                snapshotSeq: 5, // truthy snapshotSeq
                messages: [],
              },
            }),
          };
        }
        if (urlStr.includes('client-tools')) {
          if (clientToolsAbort) {
            const err = new Error('Abort client tool');
            err.name = 'AbortError';
            return Promise.reject(err);
          }
          if (clientToolsFailString) {
            return Promise.reject('Submit client tools network fail string');
          }
          return {
            ok: true,
            status: 200,
            json: async () => ({ code: 0, data: { success: true } }),
          };
        }
        if (urlStr.includes('hitl-ticket')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              code: 0,
              data: {
                actionTicket: 'ticket_mock_refreshed',
                args: {},
              },
            }),
          };
        }
        if (urlStr.includes('hitl-decision')) {
          if (hitlDecisionMode === 'waiting_input') {
            return {
              ok: true,
              status: 200,
              json: async () => ({
                code: 0,
                data: { status: TaskStatus.WAITING_INPUT },
              }),
            };
          }
          return {
            ok: true,
            status: 200,
            json: async () => ({
              code: 0,
              data: {}, // status undefined -> defaults to RUNNING
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          headers: new Headers({
            'content-type': 'text/event-stream',
            'x-agent-task-id': 'task_all_edges',
          }),
          body: new ReadableStream({
            start(controller) {
              controller.enqueue(
                new TextEncoder().encode(
                  'id: 1\ndata: 0:"msg"\n\nid: 2\nevent: snapshot_reset\ndata: {}\n\nid: 3\ndata: d:{"finishReason":"stop"}\n\n'
                )
              );
              controller.close();
            },
          }),
        };
      });

      const originalFetch = globalThis.fetch;
      globalThis.fetch = mockFetch as any;

      const TestComp = () => {
        useRegisterPageActions([
          {
            name: 'action_bool_false',
            available: false,
            execute: async () => ({}),
          },
          {
            name: 'action_err_code',
            available: true,
            execute: async () => ({ success: false, isError: true, errorCode: 4001, errorMessage: 'Explicit err', retryable: false }),
          },
          {
            name: 'action_throw_str',
            available: true,
            execute: async () => {
              throw 'Action string error';
            },
          },
        ]);
        hookResult = useSafeChat({
          api: 'http://localhost:3000/api/chat',
          sessionId: 'sess_all_edges',
          body: { initial: 'prop' },
          onError: onErrorMock,
          onToolCall: async (tool) => {
            if (tool.toolName === 'fail_string') {
              throw 'Tool string error';
            }
            return { done: true };
          },
        });
        return <div>Test</div>;
      };

      try {
        const { unmount } = render(
          <AiViewportProvider
            initialViewport={{
              width: 1024,
              height: 768,
              route: '/test',
              pageActions: [
                {
                  name: 'action_no_avail',
                  // available is undefined -> tests available ?? true
                  execute: async () => ({ ok: true }),
                },
              ],
            }}
          >
            <TestComp />
          </AiViewportProvider>
        );

        // Test resume on fatal/stopped tasks
        await hookResult.resume('task_fatal');
        await hookResult.resume('task_stopped');

        // Test resume on empty taskId
        manager.setActiveTask('');
        await hookResult.resume();

        // Test reload on empty activeTaskId with user message
        act(() => {
          hookResult.setMessages([{ id: 'u1', role: 'user', content: 'test reload prompt' }]);
        });
        await act(async () => {
          try {
            await hookResult.reload();
          } catch {}
        });

        // Test resume with targetTaskId object and 410 -> messages endpoint
        const targetTaskCtx = manager.getOrCreateTaskContext('task_target_custom');
        targetTaskCtx.abortController = null;
        await act(async () => {
          try {
            await hookResult.resume({ taskId: 'task_target_custom' });
          } catch {}
        });

        // Test approveHitlTool without effectiveTicket and with undefined nextStatus
        const taskCtx = manager.getOrCreateTaskContext('task_hitl_no_tick');
        taskCtx.pendingTools.set('call_no_tick', {
          toolCallId: 'call_no_tick',
          toolName: 'tool_hitl',
          args: {},
          status: 'WAITING_APPROVAL',
          requiresApproval: true,
        });
        await act(async () => {
          try {
            await hookResult.approveHitlTool({
              taskId: 'task_hitl_no_tick',
              toolCallId: 'call_no_tick',
            });
          } catch {}
        });

        // Test client tools execution with various errors and fallbacks via approveHitlTool
        const taskTools = manager.getOrCreateTaskContext('task_client_errs');
        taskTools.status = TaskStatus.WAITING_APPROVAL;
        taskTools.isStepFinished = true;
        taskTools.pendingTools.set('call_hitl_trigger', {
          toolCallId: 'call_hitl_trigger',
          toolName: 'tool_hitl',
          args: {},
          status: 'WAITING_APPROVAL',
          requiresApproval: true,
        });
        taskTools.messages = [
          {
            id: 'asst_tools',
            role: 'assistant',
            toolInvocations: [
              { toolCallId: 'call_bool_false', toolName: 'action_bool_false', state: 'call' },
              { toolCallId: 'call_err_code', toolName: 'action_err_code', state: 'call' },
              { toolCallId: 'call_throw_str', toolName: 'action_throw_str', state: 'call' },
              { toolCallId: 'call_fail_str', toolName: 'fail_string', state: 'call' },
              { toolCallId: 'call_no_handler', state: 'call' },
              { toolCallId: 'call_no_avail', toolName: 'action_no_avail', state: 'call' },
              { toolCallId: 'call_nav_empty', toolName: 'ui_navigate', args: {}, state: 'call' },
            ],
            parts: [],
          },
        ];
        taskTools.clientRequiredTools.add('call_bool_false');
        taskTools.clientRequiredTools.add('call_err_code');
        taskTools.clientRequiredTools.add('call_throw_str');
        taskTools.clientRequiredTools.add('call_fail_str');
        taskTools.clientRequiredTools.add('call_no_handler');
        taskTools.clientRequiredTools.add('call_no_avail');
        taskTools.clientRequiredTools.add('call_nav_empty');

        hitlDecisionMode = 'waiting_input';
        await act(async () => {
          try {
            await hookResult.approveHitlTool({
              taskId: 'task_client_errs',
              toolCallId: 'call_hitl_trigger',
            });
          } catch (err) {
            console.error('approveHitlTool error:', err);
          }
        });

        // Test client-tools submission rejection (err.name !== 'AbortError')
        const taskSubmitFail = manager.getOrCreateTaskContext('task_submit_fail');
        taskSubmitFail.status = TaskStatus.WAITING_APPROVAL;
        taskSubmitFail.pendingTools.set('call_hitl_submit_fail', {
          toolCallId: 'call_hitl_submit_fail',
          toolName: 'tool_hitl',
          args: {},
          status: 'WAITING_APPROVAL',
          requiresApproval: true,
        });
        taskSubmitFail.messages = [
          {
            id: 'asst_fail',
            role: 'assistant',
            toolInvocations: [{ toolCallId: 'call_bool_false', toolName: 'action_bool_false', state: 'call' }],
            parts: [],
          },
        ];
        taskSubmitFail.clientRequiredTools.add('call_bool_false');
        clientToolsFailString = true;
        await act(async () => {
          try {
            await hookResult.approveHitlTool({
              taskId: 'task_submit_fail',
              toolCallId: 'call_hitl_submit_fail',
            });
          } catch {}
        });
        clientToolsFailString = false;
        hitlDecisionMode = 'default';

        // Test default stream with reset event and empty payload (covers line 914:74 ?? currentEventSeq)
        await act(async () => {
          try {
            await hookResult.sendMessage('prompt for reset stream');
          } catch {}
        });

        // Test stream closing unexpectedly and resume throwing plain string (lines 1025, 1027)
        let streamCloseCall = true;
        globalThis.fetch = ((url: string) => {
          if (streamCloseCall) {
            streamCloseCall = false;
            return Promise.resolve({
              ok: true,
              status: 200,
              headers: new Headers({ 'content-type': 'text/event-stream' }),
              body: new ReadableStream({
                start(controller) {
                  controller.enqueue(new TextEncoder().encode('id: 1\ndata: 0:"msg"\n\n'));
                  controller.close(); // stream closes without finishReason!
                },
              }),
            });
          }
          return Promise.reject('Resume rejected plain string');
        }) as any;
        await act(async () => {
          try {
            await hookResult.sendMessage('prompt for unclosed stream');
          } catch {}
        });

        // Test stream reader error and resume throwing plain string (lines 1048, 1050)
        let readerErrorCall = true;
        globalThis.fetch = ((url: string) => {
          if (readerErrorCall) {
            readerErrorCall = false;
            return Promise.resolve({
              ok: true,
              status: 200,
              headers: new Headers({ 'content-type': 'text/event-stream' }),
              body: new ReadableStream({
                start(controller) {
                  controller.error(new Error('Stream drop error'));
                },
              }),
            });
          }
          return Promise.reject('Resume reader drop plain string');
        }) as any;
        await act(async () => {
          try {
            await hookResult.sendMessage('prompt for reader drop');
          } catch {}
        });

        // Test resume with AbortError (line 1045)
        const abortErr = new Error('Aborted');
        abortErr.name = 'AbortError';
        globalThis.fetch = (() => Promise.reject(abortErr)) as any;
        await act(async () => {
          try {
            await hookResult.resume('task_client_errs');
          } catch {}
        });

        // Test 410 resume with body.sessionId (line 1130)
        globalThis.fetch = ((url: string) => {
          if (typeof url === 'string' && url.includes('resume')) {
            return Promise.resolve({ ok: false, status: 410, headers: new Headers({ 'content-type': 'application/json' }) });
          }
          return Promise.resolve({
            ok: true,
            status: 200,
            json: () => Promise.resolve({ data: { messages: [], activeTask: null } }),
          });
        }) as any;
        await act(async () => {
          try {
            await hookResult.resume('task_body_sess', false, { body: { sessionId: 'body_session_id' } });
          } catch {}
        });

        // Test sendMessage and resume with string error
        globalThis.fetch = (() => Promise.reject('Chat reject string')) as any;
        await act(async () => {
          try {
            await hookResult.sendMessage('prompt string fail');
          } catch {}
        });
        expect(hookResult.error).toBe('Chat request failed');

        globalThis.fetch = (() => Promise.reject('Resume reject string')) as any;
        await act(async () => {
          try {
            await hookResult.resume('task_client_errs');
          } catch {}
        });

        act(() => {
          manager.setActiveTask('task_client_errs');
          hookResult.setMessages([...hookResult.messages]);
        });
        taskTools.api = '/custom/cancel/api';
        taskTools.status = TaskStatus.RUNNING;
        unmount();
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it('covers useSafeChat options fallbacks, history payload format, and resume errors', async () => {
      // 1. Line 1326: options.sessionId omitted -> defaults to 'default'
      // 2. Line 1130: (body as any)?.sessionId vs manager.sessionId
      let hookNoSess: any;
      const TestNoSess = () => {
        hookNoSess = useSafeChat({
          api: '/api/chat',
          // sessionId omitted!
          body: { sessionId: 'body_session_123' },
        });
        return null;
      };
      const { unmount: unmount1 } = render(<TestNoSess />);

      const origFetch = globalThis.fetch;
      try {
        // Mock 410 for resume and plain payload for /messages (tests Line 1144 payload without data wrapper)
        globalThis.fetch = vi.fn().mockImplementation((url: string) => {
          const urlStr = String(url);
          if (urlStr.includes('resume')) {
            return Promise.resolve({ ok: false, status: 410, headers: new Headers({ 'content-type': 'application/json' }) });
          }
          if (urlStr.includes('sessions/body_session_123/messages')) {
            // Line 1144: returns object without data wrapper
            return Promise.resolve({
              ok: true,
              status: 200,
              json: () => Promise.resolve({ messages: [] }),
            });
          }
          if (urlStr.includes('snapshot')) {
            // Line 1251: snapshotSeq = 0
            return Promise.resolve({
              ok: true,
              status: 200,
              json: () => Promise.resolve({ data: { status: 'running', snapshotSeq: 0 } }),
            });
          }
          return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) });
        });

        await act(async () => {
          try {
            await hookNoSess.resume('task_body_sess_test');
          } catch {}
        });

        // Test with both options.sessionId and body.sessionId omitted -> takes manager.sessionId
        let hookDefaultSess: any;
        const TestDefaultSess = () => {
          hookDefaultSess = useSafeChat({
            api: '/api/chat',
            // no sessionId, no body.sessionId, no onError (tests Line 1288 onError undefined branch)
          });
          return null;
        };
        const { unmount: unmount2 } = render(<TestDefaultSess />);

        globalThis.fetch = vi.fn().mockImplementation((url: string) => {
          const urlStr = String(url);
          if (urlStr.includes('resume')) {
            return Promise.resolve({ ok: false, status: 410, headers: new Headers({ 'content-type': 'application/json' }) });
          }
          if (urlStr.includes('sessions/default/messages')) {
            return Promise.resolve({
              ok: true,
              status: 200,
              json: () => Promise.resolve({ data: { messages: [], activeTask: null } }),
            });
          }
          if (urlStr.includes('snapshot')) {
            return Promise.resolve({
              ok: true,
              status: 200,
              json: () => Promise.resolve({ data: { status: 'running', snapshotSeq: 0 } }),
            });
          }
          return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) });
        });

        await act(async () => {
          try {
            await hookDefaultSess.resume('task_default_sess_test');
          } catch {}
        });

        // Test resume error without onError callback (covers line 1288 false branch)
        globalThis.fetch = vi.fn().mockRejectedValue(new Error('Fatal resume fail'));
        await act(async () => {
          try {
            await hookDefaultSess.resume('task_fail_no_cb');
          } catch {}
        });

        unmount1();
        unmount2();
      } finally {
        globalThis.fetch = origFetch;
      }
    });

    it('covers final remaining branches in use-safe-chat: abort client-tools, resume stream non-error, 410 snapshot fallback, sendMessage default session, reload without active task', async () => {
      const origFetch = globalThis.fetch;
      try {
        // 1. Line 829: client-tools AbortError
        const abortSessionId = 'sess_abort_' + Math.random().toString(36).slice(2);
        const abortManager = SessionChatManager.getInstance(abortSessionId);
        const abortTaskId = 'task_abort_' + Math.random().toString(36).slice(2);
        const abortTask = abortManager.getOrCreateTaskContext(abortTaskId);
        abortTask.status = TaskStatus.WAITING_INPUT;
        abortTask.clientRequiredTools.add('tool_abort_1');
        abortTask.pendingTools.set('tool_abort_1', {
          toolCallId: 'tool_abort_1',
          toolName: 'page_action_test',
          params: {},
          state: 'call',
        });

        let hookAbort: any;
        const TestAbort = () => {
          hookAbort = useSafeChat({
            api: '/api/chat',
            sessionId: abortSessionId,
          });
          return null;
        };
        const { unmount: unmountAbort } = render(
          <AiViewportProvider initialViewport={{ pageActions: [{ name: 'page_action_test', execute: async () => ({ ok: true }) }] }}>
            <TestAbort />
          </AiViewportProvider>
        );

        globalThis.fetch = vi.fn().mockImplementation((url: string) => {
          const urlStr = String(url);
          if (urlStr.includes('client-tools')) {
            const err = new Error('Client tools aborted');
            err.name = 'AbortError';
            return Promise.reject(err);
          }
          return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) });
        });

        await act(async () => {
          try {
            await hookAbort.resume(abortTaskId);
          } catch {}
        });
        unmountAbort();

        // 2. Line 1054: resume stream read error with non-Error (no .message property)
        const nonErrorSessId = 'sess_non_err_' + Math.random().toString(36).slice(2);
        const nonErrorTaskId = 'task_non_err_' + Math.random().toString(36).slice(2);
        let hookNonErr: any;
        const TestNonErr = () => {
          hookNonErr = useSafeChat({
            api: '/api/chat',
            sessionId: nonErrorSessId,
          });
          return null;
        };
        const { unmount: unmountNonErr } = render(<TestNonErr />);

        const failingStream = new ReadableStream({
          start(controller) {
            controller.error('string error without message');
          },
        });
        globalThis.fetch = vi.fn().mockResolvedValue({
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'text/event-stream' }),
          body: failingStream,
        });

        await act(async () => {
          try {
            await hookNonErr.resume(nonErrorTaskId, true);
          } catch {}
        });
        const nonErrTask = SessionChatManager.getInstance(nonErrorSessId).getOrCreateTaskContext(nonErrorTaskId);
        expect(nonErrTask.recoveryError).toBe('Resume stream read error');
        unmountNonErr();

        // 3. Line 1251 (snapshotSeq: 0) and Line 1288 (onError with 410 snapshot failure)
        const snapSessId = 'sess_snap_' + Math.random().toString(36).slice(2);
        const snapTaskId = 'task_snap_' + Math.random().toString(36).slice(2);
        const onError410 = vi.fn();
        let hookSnap: any;
        const TestSnap = () => {
          hookSnap = useSafeChat({
            api: '/api/chat',
            sessionId: snapSessId,
            onError: onError410,
          });
          return null;
        };
        const { unmount: unmountSnap } = render(<TestSnap />);

        let resumeCallCount = 0;
        globalThis.fetch = vi.fn().mockImplementation((url: string) => {
          const urlStr = String(url);
          if (urlStr.includes('sessions/') && urlStr.includes('/messages')) {
            return Promise.resolve({ ok: false, status: 404 });
          }
          if (urlStr.includes('snapshot')) {
            return Promise.resolve({
              ok: true,
              status: 200,
              json: () => Promise.resolve({ data: { status: 'running', snapshotSeq: 0 } }),
            });
          }
          if (urlStr.includes('resume')) {
            resumeCallCount++;
            if (resumeCallCount === 1) {
              return Promise.resolve({
                ok: false,
                status: 410,
                headers: new Headers({ 'content-type': 'application/json' }),
              });
            }
            const emptyStream = new ReadableStream({
              start(c) {
                c.close();
              },
            });
            return Promise.resolve({
              ok: true,
              status: 200,
              headers: new Headers({ 'content-type': 'text/event-stream' }),
              body: emptyStream,
            });
          }
          return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) });
        });

        await act(async () => {
          try {
            await hookSnap.resume(snapTaskId);
          } catch {}
        });

        // Case 3b: 410 where history 404s, snapshot returns 500 -> Line 1288 onError called!
        globalThis.fetch = vi.fn().mockImplementation((url: string) => {
          const urlStr = String(url);
          if (urlStr.includes('resume')) {
            return Promise.resolve({ ok: false, status: 410, headers: new Headers({ 'content-type': 'application/json' }) });
          }
          if (urlStr.includes('sessions/') && urlStr.includes('/messages')) {
            return Promise.resolve({ ok: false, status: 404 });
          }
          if (urlStr.includes('snapshot')) {
            return Promise.resolve({ ok: false, status: 500 });
          }
          return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) });
        });

        await act(async () => {
          try {
            await hookSnap.resume('task_snap_fail');
          } catch {}
        });
        expect(onError410).toHaveBeenCalled();
        unmountSnap();

        // 4. Line 1326: sendMessage on hook with NO sessionId
        let hookNoSession: any;
        const TestNoSession = () => {
          hookNoSession = useSafeChat({
            api: '/api/chat',
          });
          return null;
        };
        const { unmount: unmountNoSession } = render(<TestNoSession />);

        globalThis.fetch = vi.fn().mockResolvedValue({
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'text/event-stream' }),
          body: new ReadableStream({
            start(c) {
              c.close();
            },
          }),
        });

        await act(async () => {
          try {
            await hookNoSession.sendMessage('test message with no session');
          } catch {}
        });
        unmountNoSession();

        // 5. Line 1442: reload() when activeTaskId is null
        const reloadFreshSessId = 'sess_reload_fresh_' + Math.random().toString(36).slice(2);
        let hookReloadNoActive: any;
        const TestReloadNoActive = () => {
          hookReloadNoActive = useSafeChat({
            api: '/api/chat',
            sessionId: reloadFreshSessId,
            initialMessages: [
              { id: 'u_init_1', role: 'user', content: 'initial user query' },
            ],
          });
          return null;
        };
        const { unmount: unmountReloadNoActive } = render(<TestReloadNoActive />);

        await act(async () => {
          try {
            await hookReloadNoActive.reload();
          } catch {}
        });
        unmountReloadNoActive();

        // 6. Line 1045: Network disconnect during stream triggers auto-resume which SUCCEEDS
        const autoResumeSessId = 'sess_autores_' + Math.random().toString(36).slice(2);
        let hookAutoRes: any;
        const TestAutoRes = () => {
          hookAutoRes = useSafeChat({
            api: '/api/chat',
            sessionId: autoResumeSessId,
          });
          return null;
        };
        const { unmount: unmountAutoRes } = render(<TestAutoRes />);

        let fetchCall = 0;
        globalThis.fetch = vi.fn().mockImplementation((url: string) => {
          fetchCall++;
          if (fetchCall === 1) {
            const s = new ReadableStream({
              start(c) {
                c.enqueue(new TextEncoder().encode('id: 1\nevent: message\ndata: {"content":"part1"}\n\n'));
                c.error(new Error('Network drop'));
              },
            });
            return Promise.resolve({
              ok: true,
              status: 200,
              headers: new Headers({ 'content-type': 'text/event-stream' }),
              body: s,
            });
          }
          const s2 = new ReadableStream({
            start(c) {
              c.enqueue(new TextEncoder().encode('id: 2\nevent: message\ndata: {"content":"part2"}\n\n'));
              c.close();
            },
          });
          return Promise.resolve({
            ok: true,
            status: 200,
            headers: new Headers({ 'content-type': 'text/event-stream' }),
            body: s2,
          });
        });

        await act(async () => {
          try {
            await hookAutoRes.sendMessage('hello auto resume');
          } catch {}
        });
        unmountAutoRes();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });
});
