#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadAppEnv, resolveDevEnvConfig } from './env.mjs';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const serverEntry = path.join(appRoot, 'dist-server/server/main.js');
const clientIndex = path.join(appRoot, 'dist/index.html');

if (!existsSync(serverEntry) || !existsSync(clientIndex)) {
  console.error(
    '\x1b[31m[admin2-prod] Build artifacts missing (dist-server/server/main.js or dist/index.html). Run "pnpm build" first.\x1b[0m',
  );
  process.exit(1);
}

loadAppEnv(appRoot);
if (!process.env.NODE_ENV) {
  process.env.NODE_ENV = 'production';
}
if (!process.env.ADMIN_ENV_FILE_PATH) {
  process.env.ADMIN_ENV_FILE_PATH = path.join(appRoot, '.env');
}

const { serverPort, serverHost, dbName } = resolveDevEnvConfig();
const childEnv = {
  ...process.env,
  PORT: serverPort,
  SERVER_PORT: serverPort,
  SERVER_HOST: serverHost,
};

console.log(
  `\x1b[36m[admin2-prod] Starting compiled AIBase (${process.env.NODE_ENV}) on http://localhost:${serverPort} | DB: ${dbName}\x1b[0m`,
);

const child = spawn(process.execPath, [serverEntry], {
  cwd: appRoot,
  env: childEnv,
  stdio: 'inherit',
});

const forwardSignal = (sig) => {
  try {
    child.kill(sig);
  } catch {}
};

process.on('SIGINT', () => forwardSignal('SIGINT'));
process.on('SIGTERM', () => forwardSignal('SIGTERM'));

child.on('exit', (code) => {
  process.exit(code ?? 0);
});
