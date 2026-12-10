import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const defaultCssPath = path.resolve(__dirname, '../dist/index.css');
const inputPath = process.argv[2] ? path.resolve(process.argv[2]) : defaultCssPath;
const outputPath = process.argv[3] ? path.resolve(process.argv[3]) : inputPath;

const postcssPath = require.resolve('postcss', {
  paths: [
    path.resolve(__dirname, '..'),
    path.resolve(__dirname, '../../../admin-template'),
    path.resolve(__dirname, '../../../..'),
  ],
});
const postcss = require(postcssPath);

const css = fs.readFileSync(inputPath, 'utf8');

const varMap = {
  '--color-background': '--stm-agent-bg',
  '--color-foreground': '--stm-agent-fg',
  '--color-card': '--stm-agent-card',
  '--color-card-foreground': '--stm-agent-card-fg',
  '--color-popover': '--stm-agent-popover',
  '--color-popover-foreground': '--stm-agent-popover-fg',
  '--color-primary': '--stm-agent-primary',
  '--color-primary-foreground': '--stm-agent-primary-fg',
  '--color-secondary': '--stm-agent-secondary',
  '--color-secondary-foreground': '--stm-agent-secondary-fg',
  '--color-muted': '--stm-agent-muted',
  '--color-muted-foreground': '--stm-agent-muted-fg',
  '--color-accent': '--stm-agent-accent',
  '--color-accent-foreground': '--stm-agent-accent-fg',
  '--color-destructive': '--stm-agent-destructive',
  '--color-destructive-foreground': '--stm-agent-destructive-fg',
  '--color-border': '--stm-agent-border',
  '--color-input': '--stm-agent-input',
  '--color-ring': '--stm-agent-ring',
};

const collectedBaseDecls = [];
let agentRootRule = null;

const scopingPlugin = {
  postcssPlugin: 'scope-css-to-stm-agent-root',
  Declaration(decl) {
    // 将工具类中对 var(--color-*) 主题变量的引用直接重写为 var(--stm-agent-*)，避免依赖全局主题声明与自引用循环
    for (const [colorVar, agentVar] of Object.entries(varMap)) {
      if (decl.value && decl.value.includes(`var(${colorVar})`)) {
        decl.value = decl.value.replaceAll(`var(${colorVar})`, `var(${agentVar})`);
      }
    }
  },
  Rule(rule) {
    // 忽略 keyframes 关键帧内部规则
    if (rule.parent && rule.parent.type === 'atrule' && rule.parent.name === 'keyframes') {
      return;
    }

    // 记录 .stm-agent-root 规则以便合并基础颜色与变量
    if (rule.selectors.some((s) => s.trim() === '.stm-agent-root')) {
      agentRootRule = rule;
      return;
    }

    // 处理 :root / :host 全局声明：严禁向宿主全局注入污染主题的变量
    if (
      rule.selectors.some(
        (s) => s.includes(':root') || s.includes(':host') || s.includes('::backdrop'),
      )
    ) {
      // 收集非主题变量（如基础色 --color-black, --color-blue-500, --spacing 等），移入 .stm-agent-root
      rule.walkDecls((decl) => {
        if (!Object.keys(varMap).includes(decl.prop)) {
          collectedBaseDecls.push(decl.clone());
        }
        decl.remove();
      });
      // 移除已清空的全局规则
      rule.remove();
      return;
    }

    // 忽略本身已经包含 .stm-agent-root 的变量定义规则
    if (rule.selectors.some((s) => s.includes('.stm-agent-root'))) {
      return;
    }

    rule.selectors = rule.selectors.map((sel) => {
      const cleanSel = sel.trim();
      if (cleanSel.includes('.stm-agent-root')) {
        return cleanSel;
      }
      // 严格收敛至 .stm-agent-root 自身及其后代元素，防止污染宿主全局样式
      return `:is(.stm-agent-root, .stm-agent-root *)${cleanSel}`;
    });
  },
  OnceExit() {
    // 将收集到的所有基础变量（如 --color-black, --color-blue-500 等）挂载到 .stm-agent-root
    if (agentRootRule) {
      for (const decl of collectedBaseDecls) {
        // 避免重复定义
        let exists = false;
        agentRootRule.walkDecls(decl.prop, () => {
          exists = true;
        });
        if (!exists) {
          agentRootRule.prepend(decl);
        }
      }
    }
  },
};

const result = await postcss([scopingPlugin]).process(css, { from: inputPath, to: outputPath });
fs.writeFileSync(outputPath, result.css);
console.log(`[scope-css] CSS successfully scoped to :is(.stm-agent-root, .stm-agent-root *) and written to ${outputPath}`);
