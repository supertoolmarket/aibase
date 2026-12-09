#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const TEMPLATE_DIR = path.resolve(__dirname, '../dist/template');
const sourceBuilder = new URL('../scripts/build-template.mjs', import.meta.url);
const PKG_JSON = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../package.json'), 'utf8'));

function printHelp() {
  console.log(`
Usage:
  npx @supertoolmarket/create [project-name] [options]
  pnpm create @supertoolmarket [project-name] [options]

Options:
  -f, --force   Overwrite target directory if not empty
  -y, --yes     Skip interactive prompt (default: my-aibase-app)
  -h, --help    Show this help message
  -v, --version Show CLI version
`);
}

function toPackageName(dirName) {
  return dirName
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/^[._]/, '')
    .replace(/[^a-z0-9-~._]/g, '-') || 'my-aibase-app';
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('-h') || args.includes('--help')) {
    printHelp();
    return;
  }
  if (args.includes('-v') || args.includes('--version')) {
    console.log(PKG_JSON.version);
    return;
  }

  const force = args.includes('-f') || args.includes('--force');
  const yes = args.includes('-y') || args.includes('--yes');
  const positional = args.filter((a) => !a.startsWith('-'));

  let targetArg = positional[0];
  if (!targetArg) {
    if (yes || !process.stdin.isTTY) {
      targetArg = 'my-aibase-app';
    } else {
      const rl = readline.createInterface({ input, output });
      try {
        const answer = await rl.question('Project name (my-aibase-app): ');
        targetArg = answer.trim() || 'my-aibase-app';
      } finally {
        rl.close();
      }
    }
  }

  const targetDir = path.resolve(process.cwd(), targetArg);
  const projectName = toPackageName(path.basename(targetDir));

  if (fs.existsSync(targetDir)) {
    const existing = fs.readdirSync(targetDir);
    if (existing.length > 0 && !force) {
      console.error(`\n[Error] Target directory "${targetArg}" is not empty. Use --force to overwrite.\n`);
      process.exit(1);
    }
  } else {
    fs.mkdirSync(targetDir, { recursive: true });
  }

  console.log(`\nCreating AIBase project in ${targetDir}...\n`);
  if (fs.existsSync(sourceBuilder)) {
    const { buildTemplate } = await import(sourceBuilder.href);
    buildTemplate(targetDir);
  } else {
    fs.cpSync(TEMPLATE_DIR, targetDir, { recursive: true, force: true });
  }

  // Rename dotfile templates so npm pack won't strip or alter them
  const renameMap = [
    ['_gitignore', '.gitignore'],
    ['_env.example', '.env.example'],
  ];
  for (const [srcName, dstName] of renameMap) {
    const srcPath = path.join(targetDir, srcName);
    const dstPath = path.join(targetDir, dstName);
    if (fs.existsSync(srcPath)) {
      fs.renameSync(srcPath, dstPath);
    }
  }

  // Patch package.json project name
  const targetPkgPath = path.join(targetDir, 'package.json');
  if (fs.existsSync(targetPkgPath)) {
    const pkgContent = fs.readFileSync(targetPkgPath, 'utf8').replaceAll('__APP_NAME__', projectName);
    fs.writeFileSync(targetPkgPath, pkgContent, 'utf8');
  }

  // Patch docker-compose.yml container name prefix
  const composePath = path.join(targetDir, 'docker-compose.yml');
  if (fs.existsSync(composePath)) {
    const composeContent = fs.readFileSync(composePath, 'utf8').replaceAll('__APP_NAME__', projectName);
    fs.writeFileSync(composePath, composeContent, 'utf8');
  }

  console.log(`Done! Created "${projectName}" (template v${PKG_JSON.version}).\n`);
  console.log('Next steps:');
  console.log(`  1. cd ${targetArg}`);
  console.log('  2. docker compose up -d --build    # Start PostgreSQL + AIBase in Docker');
  console.log('     # or run locally:');
  console.log('     pnpm install && pnpm dev');
  console.log('\nWrite your custom business plugins under ./plugins/ without modifying core packages.\n');
}

main().catch((err) => {
  console.error('\n[Error]', err.message || err);
  process.exit(1);
});
