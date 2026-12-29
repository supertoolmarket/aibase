#!/usr/bin/env node
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadAppEnv, resolveDevEnvConfig } from './env.mjs';

let defaultSpawn = spawn;

export function setDefaultSpawn(fn) {
  defaultSpawn = fn;
}

export function startDevProcesses(options = {}) {
  const spawnFn = options.spawn || defaultSpawn;
  const targetRoot = options.appRoot || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

  loadAppEnv(targetRoot);
  const {
    serverPort,
    clientPort,
    serverHost,
    clientHost,
    dbName,
    refreshCookieName,
  } = resolveDevEnvConfig();

  console.log('\x1b[1m\x1b[35m[admin2-launcher] 🚀 Starting Admin 2.0 Greenfield Development Environment...\x1b[0m');
  console.log(
    `\x1b[36m[admin2-launcher] 🌐 Web: http://localhost:${clientPort} | 🔌 API: http://localhost:${serverPort} | 💾 DB: ${dbName} | 🍪 Cookie: ${refreshCookieName}\x1b[0m\n`,
  );

  const sharedEnv = {
    ...process.env,
    PORT: serverPort,
    SERVER_PORT: serverPort,
    WEB_PORT: clientPort,
    CLIENT_DEV_PORT: clientPort,
    SERVER_HOST: serverHost,
    CLIENT_DEV_HOST: clientHost,
    DB_NAME: dbName,
    REFRESH_COOKIE_NAME: refreshCookieName,
  };

  const serverProcess = spawnFn('pnpm', ['exec', 'tsx', 'watch', 'server/main.ts'], {
    cwd: targetRoot,
    env: sharedEnv,
    stdio: ['inherit', 'pipe', 'pipe'],
  });

  serverProcess.stdout?.on('data', (data) => {
    const lines = data.toString().trim().split('\n');
    for (const line of lines) {
      if (line) console.log(`\x1b[32m[admin2-server]\x1b[0m ${line}`);
    }
  });

  serverProcess.stderr?.on('data', (data) => {
    const lines = data.toString().trim().split('\n');
    for (const line of lines) {
      if (line) console.error(`\x1b[31m[admin2-server ERROR]\x1b[0m ${line}`);
    }
  });

  const clientProcess = spawnFn(
    'pnpm',
    ['exec', 'vite', '--host', clientHost, '--port', clientPort, '--strictPort'],
    {
      cwd: targetRoot,
      env: sharedEnv,
      stdio: ['inherit', 'pipe', 'pipe'],
    },
  );

  clientProcess.stdout?.on('data', (data) => {
    const lines = data.toString().trim().split('\n');
    for (const line of lines) {
      if (line) console.log(`\x1b[34m[admin2-web]\x1b[0m ${line}`);
    }
  });

  clientProcess.stderr?.on('data', (data) => {
    const lines = data.toString().trim().split('\n');
    for (const line of lines) {
      if (line) console.error(`\x1b[33m[admin2-web LOG]\x1b[0m ${line}`);
    }
  });

  const cleanup = () => {
    console.log('\n\x1b[33m[admin2-launcher] Stopping all Admin 2.0 processes...\x1b[0m');
    try {
      serverProcess.kill('SIGINT');
    } catch (e) {}
    try {
      clientProcess.kill('SIGINT');
    } catch (e) {}
    if (options.exitFn) {
      options.exitFn(0);
    }
  };

  if (!options.skipSignals) {
    process.on('SIGINT', cleanup);
    process.on('SIGTERM', cleanup);
  }

  serverProcess.on?.('exit', (code) => {
    if (code !== 0 && code !== null) {
      console.error(
        `\x1b[31m[admin2-launcher] Backend server exited unexpectedly (code ${code}). Ensure port ${serverPort} is not already in use (e.g. lsof -ti:${serverPort} | xargs kill -9).\x1b[0m`,
      );
    }
  });

  clientProcess.on?.('exit', (code) => {
    if (code !== 0 && code !== null) {
      console.error(
        `\x1b[31m[admin2-launcher] Frontend dev server exited unexpectedly (code ${code}). Ensure port ${clientPort} is not already in use (e.g. lsof -ti:${clientPort} | xargs kill -9).\x1b[0m`,
      );
    }
  });

  return { serverProcess, clientProcess, cleanup };
}

export function checkAndRunDevCli(entryArg = process.argv[1]) {
  if (entryArg && (entryArg.endsWith('scripts/dev.mjs') || entryArg === fileURLToPath(import.meta.url))) {
    return startDevProcesses({ exitFn: () => {} });
  }
  return null;
}

checkAndRunDevCli();
