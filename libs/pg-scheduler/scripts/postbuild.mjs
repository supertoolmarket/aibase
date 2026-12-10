// 构建后标记 dist 为 CommonJS（根 package.json 是 ESM，dist 需独立标记供 CJS 宿主 require）。
import { writeFileSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const distDir = join(__dirname, '../dist');

writeFileSync(new URL('../dist/package.json', import.meta.url), JSON.stringify({ type: 'commonjs' }) + '\n');
console.log('[postbuild] wrote dist/package.json {"type":"commonjs"}');

// 递归修复 dist/**/*.d.ts 中未被 tsc 转换的 .ts 相对导入扩展名为 .js，保证 TS 模块解析器与 VS Code 正确寻址
function fixDtsImports(dir) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      fixDtsImports(full);
    } else if (full.endsWith('.d.ts')) {
      const content = readFileSync(full, 'utf8');
      const fixed = content.replace(/(from\s+['"][^'"]+)\.ts(['"])/g, '$1.js$2');
      if (fixed !== content) {
        writeFileSync(full, fixed, 'utf8');
      }
    }
  }
}

fixDtsImports(distDir);
console.log('[postbuild] fixed .d.ts import extensions in dist');
