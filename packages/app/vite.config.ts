import os from 'node:os';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { adminPlugin } from '@stm/admin-vite-plugin';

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

  return {
    plugins: [adminPlugin(), react(), tailwindcss()],
    optimizeDeps: {
      exclude: [
        '@stm/admin-common',
        '@stm/admin-ui',
        '@stm/admin-plugin-audit',
        '@stm/admin-plugin-dict',
        '@stm/admin-plugin-org',
        '@stm/admin-plugin-storage',
        '@stm/admin-plugin-api-key',
        '@stm/admin-plugin-message',
        '@stm/admin-plugin-bpmn',
        '@stm/admin-plugin-ai-agent',
        '@stm/ai-agent-core',
        '@stm/ai-agent-react',
        '@stm/ai-agent-ui',
      ],
    },
    server: {
      host: clientHost,
      port: clientPort,
      strictPort: true,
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
                res.end(JSON.stringify({ code: 503, message: '后端服务启动中，请稍候...' }));
              }
            });
          },
        },
      },
    },
  };
}

export default defineConfig(({ mode }) => createViteConfig({ mode }));
