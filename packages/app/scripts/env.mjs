import fs from 'node:fs';
import path from 'node:path';

function parseEnvContent(content) {
  const result = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const cleaned = line.startsWith('export ') ? line.slice(7).trim() : line;
    const eqIndex = cleaned.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = cleaned.slice(0, eqIndex).trim();
    let val = cleaned.slice(eqIndex + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    } else {
      const commentIdx = val.indexOf(' #');
      if (commentIdx >= 0) val = val.slice(0, commentIdx).trim();
    }
    result[key] = val;
  }
  return result;
}

/**
 * 按 Admin 1.0 优先级约定加载 .env 文件（shell 显式传入 > .env.local > .env > 默认值）
 */
export function loadAppEnv(appRoot, shellEnv = process.env) {
  const lockedKeys = new Set(Object.keys(shellEnv));
  const files = [path.join(appRoot, '.env'), path.join(appRoot, '.env.local')];
  for (const filePath of files) {
    if (!fs.existsSync(filePath)) continue;
    const parsed = parseEnvContent(fs.readFileSync(filePath, 'utf8'));
    for (const [k, v] of Object.entries(parsed)) {
      if (!lockedKeys.has(k)) {
        process.env[k] = v;
      }
    }
  }
}

/**
 * 统一解析开发端口与隔离配置
 */
export function resolveDevEnvConfig(env = process.env) {
  const serverPort = String(env.SERVER_PORT || env.PORT || '3008');
  const clientPort = String(env.WEB_PORT || env.CLIENT_DEV_PORT || env.VITE_PORT || '8088');
  const serverHost = env.SERVER_HOST || '0.0.0.0';
  const clientHost = env.CLIENT_DEV_HOST || '0.0.0.0';
  const dbName = env.DB_NAME || 'admin2_dev';
  const refreshCookieName =
    env.REFRESH_COOKIE_NAME ||
    (clientPort === '8088' ? 'admin2_refreshToken' : `admin2_refreshToken_${clientPort}`);
  return {
    serverPort,
    clientPort,
    serverHost,
    clientHost,
    dbName,
    refreshCookieName,
  };
}
