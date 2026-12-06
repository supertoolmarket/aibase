
import { GlobalWindow } from 'happy-dom';

const window = new GlobalWindow({ url: 'http://localhost:8088' });
globalThis.window = window;
globalThis.document = window.document;
globalThis.localStorage = window.localStorage;
globalThis.localStorage?.setItem('lang', 'zh');
globalThis.Event = window.Event;
globalThis.CustomEvent = window.CustomEvent;
globalThis.Node = window.Node;
globalThis.NodeFilter = window.NodeFilter;
globalThis.HTMLInputElement = window.HTMLInputElement;
globalThis.HTMLElement = window.HTMLElement;
globalThis.customElements = window.customElements;
globalThis.getComputedStyle = window.getComputedStyle.bind(window);
globalThis.MutationObserver = window.MutationObserver;
globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
globalThis.alert = (msg) => { if (typeof window !== 'undefined' && window.alert) window.alert(msg); };
globalThis.confirm = (msg) => { if (typeof window !== 'undefined' && window.confirm) return window.confirm(msg); return true; };
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

import i18n from '../../../packages/ui/node_modules/i18next/index.js';
import { initReactI18next } from 'react-i18next';

if (!i18n.isInitialized) {
  await i18n.use(initReactI18next).init({
    lng: 'zh-CN',
    fallbackLng: 'zh-CN',
    resources: {
      'zh-CN': {},
      'en': {},
    },
    interpolation: { escapeValue: false },
  });
}
