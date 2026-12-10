import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { execSync } from 'node:child_process';

describe('Tailwind CSS Build & Artifact Verification (TC-UI-STYLE-01)', () => {
  const uiPackageDir = path.resolve(__dirname, '../..');
  const tempOutputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-build-test-'));
  const tempRawCssPath = path.join(tempOutputDir, 'test-raw.css');
  const tempScopedCssPath = path.join(tempOutputDir, 'test-scoped.css');
  const cssSourcePath = path.resolve(uiPackageDir, 'src/styles/index.css');

  beforeAll(() => {
    // 1. 确保源样式文件 index.css 存在 (统一入口为 src/styles/index.css)
    expect(fs.existsSync(cssSourcePath)).toBe(true);

    // 2. 在独立测试临时目录执行完整两阶段构建：Tailwind 编译 + scope-css 作用域隔离转换
    // 严禁并发测试修改共享 dist/index.css 造成竞态冲突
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
  });

  afterAll(() => {
    if (fs.existsSync(tempOutputDir)) {
      fs.rmSync(tempOutputDir, { recursive: true, force: true });
    }
  });

  it('执行完整构建流水线成功，生成有效产物且体积与原子类正确', () => {
    // 3. 验证构建生成的产物文件物理存在
    expect(fs.existsSync(tempScopedCssPath)).toBe(true);

    const stats = fs.statSync(tempScopedCssPath);
    expect(stats.size).toBeGreaterThan(100);

    const cssContent = fs.readFileSync(tempScopedCssPath, 'utf-8');
    expect(cssContent.length).toBeGreaterThan(50);

    // 4. 校验 Tailwind v4 语义主题映射与关键原子类已正确编译入产物
    expect(cssContent).toContain('bg-primary');
    expect(cssContent).toContain('bg-background');
    expect(cssContent).toContain('text-foreground');
    expect(cssContent).toContain('border-border');

    // 5. 校验 scope-css 正确将原子类严格收敛于 .stm-agent-root 作用域
    expect(cssContent).toContain(':is(.stm-agent-root, .stm-agent-root *).bg-primary');
    expect(cssContent).not.toMatch(/(^|\})\.bg-primary\{/);

    // 6. 校验无宿主全局 preflight 破坏性 reset
    expect(cssContent).not.toMatch(/box-sizing:\s*border-box/);
    expect(cssContent).not.toMatch(/button,input,select,optgroup,textarea/);
  });
});
