import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { adminPlugin } from '@supertoolmarket/admin-vite-plugin';

export function resolveIsWsl(
  platform: string = process.platform,
  distro: string | undefined = process.env.WSL_DISTRO_NAME,
  release: string = os.release(),
): boolean {
  return platform === 'linux' && (Boolean(distro) || /microsoft/i.test(release));
}

export function createViteConfig(options: { mode?: string; isWsl?: boolean } = {}) {
  const mode = options.mode || 'development';
  const isWsl = options.isWsl !== undefined ? options.isWsl : resolveIsWsl();
  const env = loadEnv(mode, import.meta.dirname, '');
  const clientPort = parseInt(
    process.env.WEB_PORT ||
      process.env.CLIENT_DEV_PORT ||
      process.env.VITE_PORT ||
      env.WEB_PORT ||
      env.CLIENT_DEV_PORT ||
      env.VITE_PORT ||
      '8088',
    10,
  );
  const serverPort = parseInt(
    process.env.SERVER_PORT || process.env.PORT || env.SERVER_PORT || env.PORT || '3008',
    10,
  );
  const clientHost = process.env.CLIENT_DEV_HOST || env.CLIENT_DEV_HOST || '0.0.0.0';
  const rawServerHost = process.env.SERVER_HOST || env.SERVER_HOST || '127.0.0.1';
  const proxyTargetHost =
    rawServerHost === '0.0.0.0' || rawServerHost === 'localhost' ? '127.0.0.1' : rawServerHost;
  // Only exclude workspace packages from pre-bundling during monorepo development.
  // In standalone apps, installed @supertoolmarket/* packages must be pre-bundled so
  // transitive CJS dependencies (e.g. use-sync-external-store/shim) are converted to ESM.
  const isWorkspaceDev = fs.existsSync(path.resolve(import.meta.dirname, '../ui/package.json'));

  return {
    base: process.env.VITE_BASE_URL || env.VITE_BASE_URL || '/',
    plugins: [adminPlugin(), react(), tailwindcss()],
    resolve: {
      dedupe: ['react', 'react-dom', 'react-i18next', 'i18next'],
    },
    build: {
      rolldownOptions: {
        output: {
          // Preserve initialization order when modules from the same dependency span chunks.
          strictExecutionOrder: true,
          codeSplitting: {
            maxSize: 450_000,
            includeDependenciesRecursively: false,
            groups: [
              { name: 'locales', test: /[/\\]locales[/\\]/, priority: 3 },
              {
                name: 'ai-agent',
                test: /[/\\]ai-agent[/\\](?:core|react|ui)[/\\]|[/\\]@supertoolmarket[/\\]ai-agent-(?:core|react|ui)[/\\]/,
                priority: 2,
              },
              { name: 'admin-ui', test: /[/\\]packages[/\\]ui[/\\]dist[/\\]/, priority: 2 },
              { name: 'vendor', test: /[/\\]node_modules[/\\]/, priority: 1 },
            ],
          },
        },
      },
    },
    optimizeDeps: isWorkspaceDev
      ? {
          exclude: [
            '@supertoolmarket/admin-common',
            '@supertoolmarket/admin-ui',
            '@supertoolmarket/admin-plugin-audit',
            '@supertoolmarket/admin-plugin-dict',
            '@supertoolmarket/admin-plugin-org',
            '@supertoolmarket/admin-plugin-storage',
            '@supertoolmarket/admin-plugin-api-key',
            '@supertoolmarket/admin-plugin-message',
            '@supertoolmarket/admin-plugin-bpmn',
            '@supertoolmarket/admin-plugin-hr-leave',
            '@supertoolmarket/admin-plugin-ai-agent',
            '@supertoolmarket/ai-agent-core',
            '@supertoolmarket/ai-agent-react',
            '@supertoolmarket/ai-agent-ui',
          ],
        }
      : {
          include: [
            '@supertoolmarket/admin-ui > react-i18next',
            '@supertoolmarket/admin-ui > react-i18next > use-sync-external-store/shim',
          ],
        },
    server: {
      host: clientHost,
      port: clientPort,
      strictPort: true,
      // Allow custom local hostnames (e.g. hosts-mapped domains) during dev testing.
      allowedHosts: true,
      watch: isWsl
        ? { usePolling: true, interval: 1000, ignored: ['**/.env', '**/.env.*'] }
        : { usePolling: true, ignored: ['**/.env', '**/.env.*'] },
      proxy: {
        '/api/': {
          target: `http://${proxyTargetHost}:${serverPort}`,
          changeOrigin: true,
          configure: (proxy: any) => {
            proxy.on('error', (_err: any, _req: any, res: any) => {
              if (res && 'headersSent' in res && !res.headersSent && 'writeHead' in res) {
                res.writeHead(503, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ code: 503, message: 'Backend server is starting up, please retry shortly...' }));
              }
            });
          },
        },
      },
    },
  };
}

export default defineConfig(({ mode }) => createViteConfig({ mode }));
