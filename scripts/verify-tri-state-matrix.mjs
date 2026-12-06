#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(__dirname, '../packages/app');

const res = spawnSync('pnpm', ['exec', 'tsx', 'server/test/verify-tri-state-matrix.spec.mjs'], {
  cwd: appDir,
  stdio: 'inherit',
});
if (res.error) {
  console.error('[verify-tri-state-matrix] Failed to execute test process:', res.error);
  process.exit(1);
}
if (res.signal) {
  console.error(`[verify-tri-state-matrix] Process terminated by signal ${res.signal}`);
  process.exit(1);
}
if (res.status !== 0) {
  process.exit(res.status ?? 1);
}
process.exit(0);
