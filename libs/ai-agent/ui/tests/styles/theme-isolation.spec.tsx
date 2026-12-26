import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { execSync } from 'node:child_process';
import React from 'react';
import { render, screen } from '@testing-library/react';
import { TaskStatus } from '@supertoolmarket/ai-agent-core';
import CSSStyleDeclarationComputedStyle from 'happy-dom/lib/css/declaration/computed-style/CSSStyleDeclarationComputedStyle.js';
import { AgentFloatingTrigger } from '../../src/components/AgentFloatingTrigger';
import { AgentDrawer } from '../../src/components/AgentDrawer';
import { ToolStateCard } from '../../src/components/ToolStateCard';
import { AgentThemeProvider } from '../../src/components/AgentThemeContext';

// 针对 Happy-DOM 测试环境中贪婪匹配导致的嵌套 var(...) 解析缺陷打上补丁，模拟真实浏览器标准 CSS 括号匹配行为
if ((CSSStyleDeclarationComputedStyle as any)?.prototype) {
  (CSSStyleDeclarationComputedStyle as any).prototype.parseCSSVariablesInValue = function (value: string, cssVariables: Record<string, string>) {
    let result = value;
    let idx;
    let maxIters = 25;
    while ((idx = result.indexOf('var(')) !== -1 && maxIters-- > 0) {
      let depth = 1;
      let end = idx + 4;
      while (end < result.length && depth > 0) {
        if (result[end] === '(') depth++;
        else if (result[end] === ')') depth--;
        end++;
      }
      if (depth !== 0) break;
      const inner = result.slice(idx + 4, end - 1).trim();
      let commaIdx = -1;
      let innerDepth = 0;
      for (let i = 0; i < inner.length; i++) {
        if (inner[i] === '(') innerDepth++;
        else if (inner[i] === ')') innerDepth--;
        else if (inner[i] === ',' && innerDepth === 0) {
          commaIdx = i;
          break;
        }
      }
      let varName: string;
      let fallback: string | undefined;
      if (commaIdx !== -1) {
        varName = inner.slice(0, commaIdx).trim();
        fallback = inner.slice(commaIdx + 1).trim();
      } else {
        varName = inner.trim();
      }
      const val = cssVariables[varName] !== undefined ? cssVariables[varName] : (fallback !== undefined ? fallback : '');
      result = result.slice(0, idx) + val + result.slice(end);
    }
    return result;
  };
}

describe('UI Style Scoping & Theme Isolation Verification (TC-UI-THEME-ISO-01)', () => {
  const uiPackageDir = path.resolve(__dirname, '../..');
  const tempOutputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-theme-iso-test-'));
  const tempRawCssPath = path.join(tempOutputDir, 'test-fresh-raw.css');
  const tempScopedCssPath = path.join(tempOutputDir, 'test-fresh-scoped.css');

  beforeAll(() => {
    // 运行完整流水线至独立临时目录生成最新隔离 CSS 产物，避免读取旧的或未编译产物
    execSync(`pnpm tailwindcss -i ./src/styles/index.css -o "${tempRawCssPath}" --minify`, {
      cwd: uiPackageDir,
      stdio: 'pipe',
      encoding: 'utf-8',
    });

    execSync(`node ./scripts/scope-css.mjs "${tempRawCssPath}" "${tempScopedCssPath}"`, {
      cwd: uiPackageDir,
      stdio: 'pipe',
      encoding: 'utf-8',
    });

    // 加载全新生成的隔离 CSS 注入 DOM，验证真实交付产物的计算样式与隔离性
    const realCss = fs.readFileSync(tempScopedCssPath, 'utf-8');
    const styleEl = document.createElement('style');
    styleEl.setAttribute('id', 'stm-agent-real-dist-style');
    styleEl.textContent = realCss;
    document.head.appendChild(styleEl);
  });

  afterAll(() => {
    const styleEl = document.getElementById('stm-agent-real-dist-style');
    if (styleEl) {
      styleEl.remove();
    }
    if (fs.existsSync(tempOutputDir)) {
      fs.rmSync(tempOutputDir, { recursive: true, force: true });
    }
  });

  afterEach(() => {
    document.body.classList.remove('dark');
    document.documentElement.classList.remove('dark');
    document.documentElement.removeAttribute('style');
  });

  it('产物不含任何全局 preflight 破坏性 reset 规则 (button, table, input 等)', () => {
    const cssContent = fs.readFileSync(tempScopedCssPath, 'utf-8');

    // 严禁存在 Tailwind Preflight 生成的全局通配 reset
    expect(cssContent).not.toMatch(/box-sizing:\s*border-box/);
    expect(cssContent).not.toMatch(/button,input,select,optgroup,textarea/);
    expect(cssContent).not.toMatch(/table\{text-indent:0/);
    expect(cssContent).not.toMatch(/html,:host\{-webkit-text-size-adjust/);
  });

  it('产物杜绝自引用循环依赖，使用私有变量名 --stm-agent-* 区分完整颜色契约与 HSL 通道分量契约', () => {
    const cssContent = fs.readFileSync(tempScopedCssPath, 'utf-8');

    // 严禁自身循环引用，如 --color-primary: var(--color-primary, ...)
    expect(cssContent).not.toMatch(/--color-primary:\s*var\(--color-primary/);
    expect(cssContent).not.toMatch(/--color-background:\s*var\(--color-background/);

    // 默认支持 Shadcn 原生 HSL 分量 (--primary) 与 Tailwind 完整色 (--color-primary)，并提供完整颜色适配选择器
    expect(cssContent).toMatch(/--stm-agent-primary:\s*var\(--color-primary,\s*hsl\(var\(--primary,/);
    expect(cssContent).toMatch(/data-theme-color="full"|theme-full-color/);
    expect(cssContent).toMatch(/\.dark \.stm-agent-root|\.stm-agent-root\.dark/);
  });

  it('产物严禁向宿主全局 :root / :host 写入依赖私有变量的 --color-* 声明，且基础颜色已安全收敛在 .stm-agent-root 内', () => {
    const cssContent = fs.readFileSync(tempScopedCssPath, 'utf-8');
    const rootHostMatch = cssContent.match(/:root,:host\{([^}]*)\}/);
    if (rootHostMatch) {
      const rootHostBody = rootHostMatch[1];
      // 宿主全局 :root, :host 严禁包含 --color-primary 或任意主题覆盖声明
      expect(rootHostBody).not.toMatch(/--color-primary:/);
      expect(rootHostBody).not.toMatch(/--color-background:/);
      expect(rootHostBody).not.toMatch(/--color-card:/);
    }

    // 基础颜色（--color-black, --color-blue-500 等）已被收敛移入 .stm-agent-root 内部
    const agentRootMatch = cssContent.match(/\.stm-agent-root\{([^}]*)\}/);
    expect(agentRootMatch).not.toBeNull();
    const agentRootBody = agentRootMatch ? agentRootMatch[1] : '';
    expect(agentRootBody).toContain('--color-black');
    expect(agentRootBody).toContain('--color-blue-500');
  });

  it('所有 Tailwind 原子工具类严格收敛在 :is(.stm-agent-root, .stm-agent-root *) 作用域下，绝不污染全局', () => {
    const cssContent = fs.readFileSync(tempScopedCssPath, 'utf-8');

    // 原子类必须受作用域严格限制，绝不能出现顶层全局 .bg-primary{
    expect(cssContent).not.toMatch(/(^|\})\.bg-primary\{/);
    expect(cssContent).not.toMatch(/(^|\})\.fixed\{/);

    // 必须为收敛作用域选择器，且内部直接引用 var(--stm-agent-*)
    expect(cssContent).toMatch(/:is\(\.stm-agent-root, \.stm-agent-root \*\)\.bg-primary[,{][^}]*background-color:var\(--stm-agent-primary\)/);
    expect(cssContent).toContain(':is(.stm-agent-root, .stm-agent-root *).text-foreground');
  });

  it('实际渲染与计算样式：基于全新构建 CSS，浅色默认主题正常生效且无变量失效', () => {
    render(<AgentFloatingTrigger />);
    const trigger = screen.getByRole('button', { name: /ai 智能助手/i });

    expect(trigger.classList.contains('stm-agent-root')).toBe(true);
    expect(trigger.classList.contains('bg-primary')).toBe(true);

    const computedStyle = window.getComputedStyle(trigger);
    expect(computedStyle.backgroundColor).toBe('hsl(240, 5.9%, 10%)');
  });

  it('实际渲染与计算样式：基于全新构建 CSS，继承宿主深色主题 (.dark 模式)', () => {
    render(<AgentFloatingTrigger className="dark" />);
    const trigger = screen.getByRole('button', { name: /ai 智能助手/i });

    expect(trigger.classList.contains('stm-agent-root')).toBe(true);
    const computedStyle = window.getComputedStyle(trigger);
    expect(computedStyle.backgroundColor).toBe('hsl(0, 0%, 98%)');
  });

  it('实际渲染与计算样式：宿主注入自定义 Tailwind 主题变量 (--color-primary) 正常穿透继承', () => {
    document.documentElement.style.setProperty('--color-primary', '#7c3aed');
    render(<AgentFloatingTrigger />);
    const trigger = screen.getByRole('button', { name: /ai 智能助手/i });

    expect(trigger.classList.contains('stm-agent-root')).toBe(true);
    expect(trigger.classList.contains('bg-primary')).toBe(true);
    const computedStyle = window.getComputedStyle(trigger);
    expect(computedStyle.backgroundColor).toBe('#7c3aed');
  });

  it('实际渲染与计算样式：宿主注入 Shadcn 原生 HSL 分量主题变量 (--primary) 正常通过 hsl() 转换继承', () => {
    // 模拟宿主使用标准 Shadcn UI 格式定义 --primary 分量通道 (例如 "221.2, 83.2%, 53.3%")
    document.documentElement.style.setProperty('--primary', '221.2, 83.2%, 53.3%');
    render(<AgentFloatingTrigger />);
    const trigger = screen.getByRole('button', { name: /ai 智能助手/i });

    expect(trigger.classList.contains('stm-agent-root')).toBe(true);
    expect(trigger.classList.contains('bg-primary')).toBe(true);
    const computedStyle = window.getComputedStyle(trigger);
    expect(computedStyle.backgroundColor).toBe('hsl(221.2, 83.2%, 53.3%)');
    document.documentElement.style.removeProperty('--primary');
  });

  it('实际渲染与计算样式：宿主注入现代完整颜色格式变量通过 data-theme-color="full" 适配模式原生继承，杜绝非法包裹 hsl()', () => {
    // 1. 验证通过 full 模式适配十六进制完整颜色
    document.documentElement.style.setProperty('--primary', '#2563eb');
    const { unmount } = render(<AgentFloatingTrigger data-theme-color="full" />);
    let trigger = screen.getByRole('button', { name: /ai 智能助手/i });
    let computedStyle = window.getComputedStyle(trigger);
    expect(computedStyle.backgroundColor).toBe('#2563eb');
    unmount();

    // 2. 验证通过 full 模式适配现代 CSS 颜色格式（如 oklch）直接原生透传
    document.documentElement.style.setProperty('--primary', 'oklch(0.205 0 0)');
    render(<AgentFloatingTrigger data-theme-color="full" />);
    trigger = screen.getByRole('button', { name: /ai 智能助手/i });
    computedStyle = window.getComputedStyle(trigger);
    expect(computedStyle.getPropertyValue('--stm-agent-primary')).toBe('oklch(0.205 0 0)');
    document.documentElement.style.removeProperty('--primary');
  });

  it('抽屉 Portal 遮罩具有 .stm-agent-root 且正确应用 fixed, inset-0 与半透明遮罩背景', () => {
    render(
      <AgentDrawer open={true} onOpenChange={() => {}}>
        <div>Drawer Test Content</div>
      </AgentDrawer>,
    );

    // Radix Dialog 会将 Overlay 挂载到 body 下的 Portal
    const overlay = document.querySelector('[data-state="open"].fixed');
    expect(overlay).not.toBeNull();
    if (overlay) {
      expect(overlay.classList.contains('stm-agent-root')).toBe(true);
      expect(overlay.classList.contains('inset-0')).toBe(true);
      expect(overlay.classList.contains('bg-black/40')).toBe(true);

      const computedStyle = window.getComputedStyle(overlay);
      expect(computedStyle.position).toBe('fixed');
    }
  });

  it('隔离验证：宿主外部元素的原生 --color-primary 变量与计算样式不被独立 CSS 篡改', () => {
    // 宿主定义自己的按钮和私有主色
    document.documentElement.style.setProperty('--color-primary', '#ff0055');
    const hostButton = document.createElement('button');
    hostButton.className = 'host-standalone-button';
    hostButton.style.color = 'var(--color-primary)';
    document.body.appendChild(hostButton);

    const computedStyle = window.getComputedStyle(hostButton);
    expect(computedStyle.color).toBe('#ff0055');

    // 验证该宿主元素不属于 .stm-agent-root
    expect(hostButton.closest('.stm-agent-root')).toBeNull();
    document.body.removeChild(hostButton);
  });

  it('独立 CSS 作用域验证：ToolStateCard 状态色类 (text-blue-500, text-amber-500, text-emerald-500) 成功继承 .stm-agent-root 中的基础颜色变量并正常呈现', () => {
    const { container, rerender } = render(
      <ToolStateCard
        toolName="bpm_query"
        status="executing"
      />,
    );

    // 1. 验证 Card 容器属于 .stm-agent-root 且继承了基础色变量
    const cardRoot = container.querySelector('.stm-agent-root');
    expect(cardRoot).not.toBeNull();
    const computedRoot = window.getComputedStyle(cardRoot!);
    expect(computedRoot.getPropertyValue('--color-blue-500')).toBeTruthy();
    expect(computedRoot.getPropertyValue('--color-amber-500')).toBeTruthy();
    expect(computedRoot.getPropertyValue('--color-emerald-500')).toBeTruthy();

    // 2. Running status uses quiet neutral text without loud saturation
    const executingBadge = screen.getByText('执行中');
    expect(executingBadge.classList.contains('text-muted-foreground/80')).toBe(true);

    // 3. Waiting approval pill uses accessible light/dark amber tokens with a static dot
    rerender(
      <ToolStateCard
        toolName="bpm_query"
        status={TaskStatus.WAITING_APPROVAL}
      />,
    );
    const waitingBadge = screen.getByText('待审批确认');
    expect(waitingBadge.classList.contains('bg-amber-500/10')).toBe(true);
    expect(waitingBadge.classList.contains('text-amber-700')).toBe(true);
    expect(waitingBadge.classList.contains('dark:text-amber-300')).toBe(true);
    expect(waitingBadge.querySelector('.bg-amber-500')).not.toBeNull();

    // 4. Failed status resolves red tokens inside .stm-agent-root
    rerender(
      <ToolStateCard
        toolName="bpm_query"
        status={TaskStatus.FAILED}
        errorMessage="Request timed out"
      />,
    );
    const failedBadge = screen.getByText('执行失败');
    expect(failedBadge.classList.contains('text-red-600')).toBe(true);
    expect(failedBadge.classList.contains('dark:text-red-400')).toBe(true);
  });

  it('独立 CSS 遮罩背景验证：抽屉 Overlay (bg-black/40) 依赖的 --color-black 成功在 .stm-agent-root 作用域内解析且宿主全局不被污染', () => {
    render(
      <AgentDrawer open={true} onOpenChange={() => {}}>
        <div>Drawer Content</div>
      </AgentDrawer>,
    );

    const overlay = document.querySelector('[data-state="open"].fixed');
    expect(overlay).not.toBeNull();
    expect(overlay!.classList.contains('stm-agent-root')).toBe(true);
    expect(overlay!.classList.contains('bg-black/40')).toBe(true);

    // 验证 Overlay 在 .stm-agent-root 作用域内成功解析 --color-black 变量
    const overlayStyle = window.getComputedStyle(overlay!);
    expect(overlayStyle.getPropertyValue('--color-black')).toBe('#000');

    // 验证宿主外部 DOM 绝不包含污染的 --color-black 变量
    const hostEl = document.createElement('div');
    document.body.appendChild(hostEl);
    const hostStyle = window.getComputedStyle(hostEl);
    expect(hostStyle.getPropertyValue('--color-black')).toBe('');
    expect(hostStyle.getPropertyValue('--color-blue-500')).toBe('');
    document.body.removeChild(hostEl);
  });

  it('完整颜色模式贯穿验证：AgentThemeProvider 统一将 full-color 传递至 Portal 挂载的抽屉、悬浮球和工具卡片，全链路继承 OKLCH 原生色彩', () => {
    document.documentElement.style.setProperty('--primary', 'oklch(0.6 0.25 240)');

    // 1. 验证悬浮球在 AgentThemeProvider 下继承 full-color
    const { unmount: unmountTrigger } = render(
      <AgentThemeProvider themeColor="full">
        <AgentFloatingTrigger />
      </AgentThemeProvider>,
    );
    const trigger = screen.getByRole('button', { name: /ai 智能助手/i });
    expect(trigger.getAttribute('data-theme-color')).toBe('full');
    expect(window.getComputedStyle(trigger).getPropertyValue('--stm-agent-primary')).toBe('oklch(0.6 0.25 240)');
    unmountTrigger();

    // 2. 验证 Portal 抽屉与抽屉内工具卡片在 AgentThemeProvider 下统一继承 full-color
    const { unmount: unmountDrawer } = render(
      <AgentThemeProvider themeColor="full">
        <AgentDrawer open={true} onOpenChange={() => {}}>
          <ToolStateCard
            toolName="test-portal-tool"
            status={TaskStatus.RUNNING}
          />
        </AgentDrawer>
      </AgentThemeProvider>,
    );

    const overlay = document.querySelector('[data-state="open"].fixed.bg-black\\/40');
    expect(overlay).not.toBeNull();
    expect(overlay!.getAttribute('data-theme-color')).toBe('full');

    const drawerContent = document.querySelector('[role="dialog"]');
    expect(drawerContent).not.toBeNull();
    expect(drawerContent!.getAttribute('data-theme-color')).toBe('full');
    expect(window.getComputedStyle(drawerContent!).getPropertyValue('--stm-agent-primary')).toBe('oklch(0.6 0.25 240)');

    const card = screen.getByTestId('tool-state-card');
    expect(card.getAttribute('data-theme-color')).toBe('full');
    expect(window.getComputedStyle(card).getPropertyValue('--stm-agent-primary')).toBe('oklch(0.6 0.25 240)');

    unmountDrawer();
    document.documentElement.style.removeProperty('--primary');
  });

  it('深色宿主仅配置部分颜色变量时，完整颜色模式正确回退至深色安全兜底（杜绝浅色白屏）', () => {
    // 宿主开启深色模式并仅定义 --primary，不提供 --background / --card
    document.documentElement.classList.add('dark');
    document.documentElement.style.setProperty('--primary', 'oklch(0.65 0.22 260)');

    // 1. 验证悬浮球在深色 full-color 下未定义变量回退至深色安全值
    const { unmount: unmountTrigger } = render(
      <AgentThemeProvider themeColor="full">
        <AgentFloatingTrigger />
      </AgentThemeProvider>,
    );

    const trigger = screen.getByRole('button', { name: /ai 智能助手/i });
    expect(trigger.getAttribute('data-theme-color')).toBe('full');
    expect(window.getComputedStyle(trigger).getPropertyValue('--stm-agent-primary')).toBe('oklch(0.65 0.22 260)');
    // 未定义的背景色在深色下安全回退至深色值 #09090b，而非浅色 #ffffff
    expect(window.getComputedStyle(trigger).getPropertyValue('--stm-agent-bg')).toBe('#09090b');
    unmountTrigger();

    // 2. 验证抽屉与工具卡片在深色 full-color 下未定义变量回退至深色安全值
    const { unmount: unmountDrawer } = render(
      <AgentThemeProvider themeColor="full">
        <AgentDrawer open={true} onOpenChange={() => {}}>
          <ToolStateCard
            toolName="dark-fallback-tool"
            status={TaskStatus.RUNNING}
          />
        </AgentDrawer>
      </AgentThemeProvider>,
    );

    const drawerContent = document.querySelector('[role="dialog"]');
    expect(drawerContent).not.toBeNull();
    expect(window.getComputedStyle(drawerContent!).getPropertyValue('--stm-agent-bg')).toBe('#09090b');
    expect(window.getComputedStyle(drawerContent!).getPropertyValue('--stm-agent-card')).toBe('#09090b');

    const card = screen.getByTestId('tool-state-card');
    expect(card).not.toBeNull();
    expect(window.getComputedStyle(card).getPropertyValue('--stm-agent-card')).toBe('#09090b');

    unmountDrawer();
    document.documentElement.classList.remove('dark');
    document.documentElement.style.removeProperty('--primary');
  });
});
