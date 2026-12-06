/**
 * bpmn-wc-loader.ts
 * 引用式加载 @stm/bpmn-ui Web Component 资源（JS + CSS）。
 */

const BASE_URL = '/stm-wc-v2';

function getWcJsUrl(): string {
  return `${BASE_URL}/stm-bpmn-wc.js`;
}

function getWcCssUrl(): string {
  return `${BASE_URL}/stm-bpmn-wc.css`;
}

let wcPromise: Promise<void> | null = null;

function loadCss(): Promise<void> {
  const existing = document.querySelector<HTMLLinkElement>('link[data-stm-bpmn-wc]');
  if (existing) return Promise.resolve();

  return new Promise<void>((resolve, reject) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = getWcCssUrl();
    link.setAttribute('data-stm-bpmn-wc', '');
    link.onload = () => resolve();
    link.onerror = () => {
      link.remove();
      reject(new Error(`[bpmn-wc-loader] 加载样式失败: ${link.href}`));
    };
    document.head.appendChild(link);
  });
}

function loadScript(): Promise<void> {
  if (typeof customElements !== 'undefined' && customElements.get('stm-bpmn-process-manage')) {
    return Promise.resolve();
  }
  const existing = document.querySelector<HTMLScriptElement>('script[data-stm-bpmn-wc]');
  if (existing) return Promise.resolve();

  return new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.type = 'module';
    script.src = getWcJsUrl();
    script.setAttribute('data-stm-bpmn-wc', '');
    script.onload = () => resolve();
    script.onerror = () => {
      script.remove();
      reject(new Error(`[bpmn-wc-loader] 加载脚本失败: ${script.src}`));
    };
    document.head.appendChild(script);
  });
}

export function ensureWcAssets(): Promise<void> {
  if (wcPromise) return wcPromise;

  wcPromise = Promise.all([loadCss(), loadScript()])
    .then(() => undefined)
    .catch((err) => {
      wcPromise = null;
      throw err;
    });

  return wcPromise;
}

export function resetWcLoaderForTest(): void {
  wcPromise = null;
}
export { loadCss, loadScript, getWcJsUrl, getWcCssUrl };
