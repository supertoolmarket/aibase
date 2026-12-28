import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const pkgDir = path.resolve(__dirname, '..');

function resolveGitSha(cwd) {
  try {
    const sha = execFileSync('git', ['rev-parse', '--short=7', 'HEAD'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (!sha) return 'unknown';
    const dirty = execFileSync('git', ['status', '--porcelain'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return dirty ? `${sha}-dirty` : sha;
  } catch {
    return 'unknown';
  }
}

const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
const gitSha = resolveGitSha(pkgDir);
const buildTime = new Date().toISOString();

const srcPath = path.join(pkgDir, 'src', 'runtime-version.generated.ts');
const nextSrc = [
  '// Auto-generated at build time from package.json',
  `export const CORE_RUNTIME_PACKAGE: string = ${JSON.stringify(pkg.name)};`,
  `export const CORE_RUNTIME_VERSION: string = ${JSON.stringify(pkg.version)};`,
  `export const CORE_RUNTIME_GIT_SHA: string = "dev";`,
  `export const CORE_RUNTIME_BUILD_TIME: string = "";`,
  '',
].join('\n');

if (!fs.existsSync(srcPath) || fs.readFileSync(srcPath, 'utf8') !== nextSrc) {
  fs.writeFileSync(srcPath, nextSrc, 'utf8');
}

const distPath = path.join(pkgDir, 'dist', 'runtime-version.generated.js');
if (fs.existsSync(path.dirname(distPath))) {
  const distContent = [
    '// Stamped at build time from package.json and git metadata',
    `export const CORE_RUNTIME_PACKAGE = ${JSON.stringify(pkg.name)};`,
    `export const CORE_RUNTIME_VERSION = ${JSON.stringify(pkg.version)};`,
    `export const CORE_RUNTIME_GIT_SHA = ${JSON.stringify(gitSha)};`,
    `export const CORE_RUNTIME_BUILD_TIME = ${JSON.stringify(buildTime)};`,
    '',
  ].join('\n');
  fs.writeFileSync(distPath, distContent, 'utf8');
}
