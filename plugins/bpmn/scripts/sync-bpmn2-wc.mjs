#!/usr/bin/env node
/**
 * 隔离宿主专用新版 BPMN2 Web Component 静态构件同步脚本
 * 仅从 bpmn2/packages/ui/dist 同步至 aibase/packages/app/public/stm-wc，并生成可核验 manifest.json
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../../..');
const srcDir = path.join(repoRoot, 'bpmn2/packages/ui/dist');
const uiPkgPath = path.join(repoRoot, 'bpmn2/packages/ui/package.json');
const destDir = path.join(repoRoot, 'aibase/packages/app/public/stm-wc-v2');

if (!fs.existsSync(srcDir)) {
  throw new Error(`[sync-bpmn2-wc] 找不到构建产物目录: ${srcDir}，请先运行 pnpm --filter @stm/bpmn2-ui build`);
}

const uiPkg = JSON.parse(fs.readFileSync(uiPkgPath, 'utf8'));
fs.mkdirSync(destDir, { recursive: true });

const files = fs.readdirSync(srcDir).filter((f) => f.startsWith('stm-bpmn-wc'));
if (files.length === 0) {
  throw new Error(`[sync-bpmn2-wc] ${srcDir} 下未找到 stm-bpmn-wc* 构件`);
}

const checksums = {};
for (const file of files.sort()) {
  const srcPath = path.join(srcDir, file);
  const destPath = path.join(destDir, file);
  const buf = fs.readFileSync(srcPath);
  fs.writeFileSync(destPath, buf);
  checksums[file] = {
    size: buf.length,
    sha256: crypto.createHash('sha256').update(buf).digest('hex'),
  };
}

const manifest = {
  package: uiPkg.name,
  version: uiPkg.version,
  syncedAt: new Date().toISOString(),
  files: checksums,
};
fs.writeFileSync(path.join(destDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(`[sync-bpmn2-wc] 已同步 ${files.length} 个构件至 ${destDir} (${uiPkg.name}@${uiPkg.version})`);
