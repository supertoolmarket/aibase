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

export function loadAppEnv(appRoot, shellEnv = process.env) {
  const lockedKeys = new Set(
    Object.keys(shellEnv).filter((k) => shellEnv[k] !== undefined && String(shellEnv[k]).trim() !== ''),
  );
  const files = [path.join(appRoot, '.env'), path.join(appRoot, '.env.local')];
  const explicitEnvPath = shellEnv.ADMIN_ENV_FILE_PATH || process.env.ADMIN_ENV_FILE_PATH;
  if (explicitEnvPath) {
    const resolvedExplicit = path.resolve(explicitEnvPath);
    if (!files.some((filePath) => path.resolve(filePath) === resolvedExplicit)) {
      files.push(resolvedExplicit);
    }
  }
  for (const filePath of files) {
    if (!fs.existsSync(filePath)) continue;
    const parsed = parseEnvContent(fs.readFileSync(filePath, 'utf8'));
    for (const [k, v] of Object.entries(parsed)) {
      if (!lockedKeys.has(k)) {
        process.env[k] = v;
      }
    }
  }
  // Structured settings are authoritative for the server and installation wizard.
  // A base .env URL may name another DB when a dedicated instance overrides DB_NAME.
  const name = shellEnv.DB_NAME || process.env.DB_NAME;
  const host = shellEnv.DB_HOST || process.env.DB_HOST || '127.0.0.1';
  const port = String(shellEnv.DB_PORT || process.env.DB_PORT || '5432');
  const admin = shellEnv.DB_ADMIN_USER || process.env.DB_ADMIN_USER || process.env.DB_OWNER_USER || process.env.DB_USER;
  if (name && admin && process.env.DATABASE_URL) {
    const u = new URL(process.env.DATABASE_URL);
    if (decodeURIComponent(u.pathname.slice(1)) !== name || u.hostname !== host ||
        (u.port || '5432') !== port || decodeURIComponent(u.username) !== admin) {
      // Drop stale URL rather than forwarding its credentials to another server.
      delete process.env.DATABASE_URL;
    }
  }
}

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
