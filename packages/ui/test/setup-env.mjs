/**
 * M2-02 单元测试环境初始化：注册 Happy-DOM 全局对象与 Web API
 * 确保 Radix UI 顶层加载时正确检测到 DOM 环境
 */

import { GlobalWindow } from 'happy-dom';

const window = new GlobalWindow({ url: 'http://localhost:8088' });
globalThis.window = window;
globalThis.document = window.document;
globalThis.localStorage = window.localStorage;
globalThis.Event = window.Event;
globalThis.CustomEvent = window.CustomEvent;
globalThis.PopStateEvent = window.PopStateEvent;
globalThis.MouseEvent = window.MouseEvent;
globalThis.PointerEvent = window.PointerEvent || window.MouseEvent;
globalThis.KeyboardEvent = window.KeyboardEvent;
globalThis.FocusEvent = window.FocusEvent;
globalThis.TouchEvent = window.TouchEvent;
globalThis.Node = window.Node;
globalThis.NodeFilter = window.NodeFilter;
globalThis.Element = window.Element;
globalThis.DocumentFragment = window.DocumentFragment;
globalThis.SVGElement = window.SVGElement;
globalThis.HTMLInputElement = window.HTMLInputElement;
globalThis.HTMLFormElement = window.HTMLFormElement;
globalThis.HTMLButtonElement = window.HTMLButtonElement;
globalThis.HTMLSelectElement = window.HTMLSelectElement;
globalThis.HTMLTextAreaElement = window.HTMLTextAreaElement;
globalThis.HTMLElement = window.HTMLElement;
globalThis.customElements = window.customElements;
globalThis.getComputedStyle = window.getComputedStyle.bind(window);
globalThis.MutationObserver = window.MutationObserver;
globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
if (!globalThis.navigator?.clipboard) {
  try {
    Object.defineProperty(globalThis.navigator, 'clipboard', {
      value: { writeText: async () => {} },
      configurable: true,
    });
  } catch {}
}
if (!globalThis.BroadcastChannel) {
  class MockBroadcastChannel {
    constructor(name) {
      this.name = name;
      this.onmessage = null;
    }
    postMessage(data) {}
    close() {}
  }
  globalThis.BroadcastChannel = MockBroadcastChannel;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
