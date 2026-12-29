import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NestFactory, Reflector } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { loadAppEnv, resolveDevEnvConfig } from '../scripts/env.mjs';

const __currentDir = path.dirname(fileURLToPath(import.meta.url));
const __appRoot = existsSync(path.join(__currentDir, '../package.json'))
  ? path.resolve(__currentDir, '..')
  : path.resolve(__currentDir, '../..');
loadAppEnv(__appRoot);
if (!process.env.ADMIN_ENV_FILE_PATH) {
  process.env.ADMIN_ENV_FILE_PATH = path.join(__appRoot, '.env');
}
const DEV_ENV = resolveDevEnvConfig();
const CLIENT_DIST_DIR = path.join(__appRoot, 'dist');

const STATIC_MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.eot': 'application/vnd.ms-fontobject',
  '.ttf': 'font/ttf',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

function tryServeSpaStatic(reqPath: string, method: string | undefined, res: any): boolean {
  if (method !== 'GET' && method !== 'HEAD') return false;
  const indexHtml = path.join(CLIENT_DIST_DIR, 'index.html');
  if (!existsSync(indexHtml)) return false;

  let normalizedPath: string;
  try { normalizedPath = decodeURIComponent((reqPath || '/').split('?')[0]); } catch { return false; }
  if (normalizedPath === '/api' || normalizedPath.startsWith('/api/')) return false;

  // Vite plugin emits the actual build base, so startup need not repeat build-time configuration.
  let mountPath = '/';
  const deploymentFile = path.join(CLIENT_DIST_DIR, 'aibase-deployment.json');
  if (existsSync(deploymentFile)) {
    try {
      let configured = JSON.parse(readFileSync(deploymentFile, 'utf8')).basePath;
      if (typeof configured === 'string') {
        if (/^https?:\/\//i.test(configured)) configured = new URL(configured).pathname;
        if (configured.startsWith('/') && !configured.startsWith('//')) {
          mountPath = configured.replace(/\/+$/, '') + '/';
        }
      }
    } catch { return false; }
  }
  if (mountPath !== '/') {
    if (normalizedPath === mountPath.slice(0, -1)) {
      res.writeHead(308, { Location: mountPath });
      res.end();
      return true;
    }
    if (!normalizedPath.startsWith(mountPath)) return false;
    normalizedPath = '/' + normalizedPath.slice(mountPath.length);
  }

  const relPath = normalizedPath.replace(/^\/+/, '');
  const candidate = relPath ? path.resolve(CLIENT_DIST_DIR, relPath) : indexHtml;
  const isInsideDist = candidate === CLIENT_DIST_DIR || candidate.startsWith(CLIENT_DIST_DIR + path.sep);

  let targetFile = indexHtml;
  if (isInsideDist && relPath && existsSync(candidate)) {
    try {
      if (statSync(candidate).isFile()) {
        targetFile = candidate;
      }
    } catch {
      targetFile = indexHtml;
    }
  }

  const ext = path.extname(targetFile).toLowerCase();
  const contentType = STATIC_MIME_TYPES[ext] || 'application/octet-stream';
  const cacheControl =
    targetFile === indexHtml ? 'no-cache' : 'public, max-age=31536000, immutable';
  const body = readFileSync(targetFile);
  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': body.byteLength,
    'Cache-Control': cacheControl,
  });
  if (method === 'HEAD') {
    res.end();
  } else {
    res.end(body);
  }
  return true;
}

function ensureProductionSecretsPersisted() {
  if (process.env.NODE_ENV !== 'production' && process.env.NODE_ENV !== 'staging') {
    return;
  }
  const missingJwt = !process.env.JWT_SECRET?.trim();
  const missingMasterKey =
    !process.env.AI_PROVIDER_MASTER_KEY?.trim() && !process.env.ADMIN2_CONTEXT_HMAC_SECRET?.trim();
  if (!missingJwt && !missingMasterKey) {
    return;
  }

  const envPath = process.env.ADMIN_ENV_FILE_PATH || path.join(__appRoot, '.env');
  const existing = existsSync(envPath) ? readFileSync(envPath, 'utf8') : '';
  const lines = existing ? existing.split(/\r?\n/) : [];
  const fileValues: Record<string, string> = {};
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) continue;
    const k = trimmed.slice(0, eqIdx).trim();
    const v = trimmed.slice(eqIdx + 1).trim();
    if (v) fileValues[k] = v;
  }

  const generated: Record<string, string> = {};
  if (missingJwt) {
    if (fileValues.JWT_SECRET) {
      process.env.JWT_SECRET = fileValues.JWT_SECRET;
    } else {
      generated.JWT_SECRET = randomBytes(24).toString('hex');
    }
  }
  if (missingMasterKey) {
    if (fileValues.AI_PROVIDER_MASTER_KEY) {
      process.env.AI_PROVIDER_MASTER_KEY = fileValues.AI_PROVIDER_MASTER_KEY;
    } else {
      generated.AI_PROVIDER_MASTER_KEY = randomBytes(24).toString('hex');
    }
  }

  const keysToPersist = Object.keys(generated);
  if (keysToPersist.length === 0) return;

  try {
    const nextLines = [...lines];
    for (const [k, v] of Object.entries(generated)) {
      nextLines.push(`${k}=${v}`);
    }
    const finalText = nextLines.filter((l, i, arr) => i < arr.length - 1 || l !== '').join('\n') + '\n';
    writeFileSync(envPath, finalText, 'utf8');
    for (const [k, v] of Object.entries(generated)) {
      process.env[k] = v;
    }
    console.log(
      `[Admin 2.0 Server] Generated & persisted missing secret(s) (${keysToPersist.join(', ')}) to ${envPath}`,
    );
  } catch (err: any) {
    console.warn(
      `[Admin 2.0 Server] Could not write generated secrets to ${envPath}: ${err?.message || err}`,
    );
  }
}
import pg from 'pg';
import {
  Module,
  Controller,
  Get,
  ValidationPipe,
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import type { Response, Request } from 'express';
import cookieParser from 'cookie-parser';
import { map } from 'rxjs/operators';
import { Observable } from 'rxjs';
import {
  DatabaseModule,
  AuthModule,
  Public,
  BYPASS_TRANSFORM,
  assertM13DbConfig,
  resolveRestrictedDbPassword,
  SetupService,
  isDatabaseMissingError,
  isDbAuthError,
} from '@supertoolmarket/admin-core';
import {
  BusinessException,
  DEFAULT_ERROR_CODE_HTTP_STATUS,
  isBusinessException,
} from '@supertoolmarket/admin-common';
import { PluginBootstrapper } from './bootstrapper.js';

const PORT = parseInt(DEV_ENV.serverPort, 10);
const CLIENT_DEV_PORT = parseInt(DEV_ENV.clientPort, 10);
const SERVER_HOST = DEV_ENV.serverHost;
const startTime = Date.now();

@Controller()
export class SystemController {
  @Public()
  @Get('health')
  getHealth() {
    return {
      status: 'ok',
      timestamp: new Date().toISOString(),
    };
  }

  @Public()
  @Get('system/info')
  getInfo() {
    return {
      systemName: 'Admin 2.0 Enterprise Control Center',
      version: '2.0.0-M1',
      isInitialized: true,
      modules: [
        { name: '@supertoolmarket/admin-common', role: 'Public SPI & Contract Core', status: 'ready' },
        { name: '@supertoolmarket/admin-core', role: 'Micro-kernel & Lifecycle Orchestrator', status: 'ready' },
        { name: '@supertoolmarket/admin-ui', role: 'Frontend Container & Plugin Host', status: 'ready' },
        { name: '@supertoolmarket/admin-app', role: 'Lightweight Host & Distribution Base', status: 'active' },
      ],
      activeProfile: 'greenfield-standalone',
    };
  }
}

export class TransformInterceptor implements NestInterceptor {
  private readonly reflector: Reflector;
  constructor(reflector: Reflector) {
    this.reflector = reflector;
  }

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const bypass = this.reflector.getAllAndOverride<boolean>(BYPASS_TRANSFORM, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (bypass) {
      return next.handle();
    }
    return next.handle().pipe(
      map((data) => ({
        code: 200,
        data,
        message: 'ok',
      })),
    );
  }
}

export function createCorsOriginValidator(allowedOrigins: string[]) {
  return (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) =>
    validateCorsOrigin(origin, allowedOrigins, callback);
}

export function validateCorsOrigin(
  origin: string | undefined,
  allowedOrigins: string[],
  callback: (err: Error | null, allow?: boolean) => void,
) {
  if (!origin || allowedOrigins.includes(origin)) {
    return callback(null, true);
  }
  return callback(new Error(`CORS blocked for untrusted origin: ${origin}`), false);
}

function formatListenError(err: any, port: number | string): Error {
  if (err?.code === 'EADDRINUSE') {
    const wrapped = new Error(
      `[Admin 2.0 Server] Port ${port} is already in use. Stop the existing AIBase / Node process and retry (e.g. lsof -ti:${port} | xargs kill -9).`,
    ) as Error & { code?: string };
    wrapped.code = 'EADDRINUSE';
    return wrapped;
  }
  return err instanceof Error ? err : new Error(String(err));
}

export async function bootstrap(options: { listen?: boolean | number; initOnly?: boolean } = {}) {
  const runtimeRole = process.env.DB_APP_USER || 'admin2_app_user';
  const rlsUser = process.env.DB_RLS_USER || process.env.DB_APP_USER || 'admin2_app_user';
  const schedulerUser = process.env.DB_SCHEDULER_USER || 'admin2_scheduler_worker';
  const adminUser = process.env.DB_ADMIN_USER || process.env.DB_OWNER_USER || process.env.DB_USER || '';
  const adminPassword = process.env.DB_ADMIN_PASSWORD || process.env.DB_OWNER_PASSWORD || process.env.DB_PASSWORD;
  const insecureDevPasswords = new Set([
    'admin2_app_user_dev_pw',
    'admin2_scheduler_dev_pw',
    'app_runtime_user_pw',
    'app_scheduler_user_pw',
  ]);
  const appPassword = resolveRestrictedDbPassword('app');
  const schedulerPassword = resolveRestrictedDbPassword('scheduler');
  if (
    insecureDevPasswords.has(appPassword) ||
    insecureDevPasswords.has(schedulerPassword)
  ) {
    throw new Error('[Admin 2.0 Server] Hardcoded default database passwords are forbidden. Configure credentials via the Setup Wizard.');
  }

  const { backendPlugins, frontendPlugins } = await PluginBootstrapper.resolvePluginsFromConfig();

  let dbReachable = false;
  let coreTablesReady = false;
  let probeErr: any = null;

  if (adminUser) {
    const probe = await probeDatabaseState(adminUser, adminPassword);
    dbReachable = probe.dbReachable;
    coreTablesReady = probe.coreTablesReady;
    probeErr = probe.probeErr;
  }

  if (!dbReachable) {
    if (options.listen === false) {
      throw probeErr || new Error('[Admin 2.0 Server] Missing required database credentials (DB_ADMIN_USER / DB_USER)');
    }
    const envFilePath = process.env.ADMIN_ENV_FILE_PATH || path.join(__appRoot, '.env');
    if (
      shouldEnterSetupOnProbeError({
        adminUser,
        probeErr,
        envFilePath,
        nodeEnv: process.env.NODE_ENV,
      })
    ) {
      const reason = !adminUser
        ? 'database credentials not configured yet'
        : probeErr?.message || probeErr || 'target database missing';
      // Normal cold-start fallback logs to stdout so dev.mjs does not label it as an ERROR
      console.log(
        `\x1b[33m[Admin 2.0 Server] Entering first-run setup mode (${reason}) -> http://localhost:${CLIENT_DEV_PORT}\x1b[0m`,
      );
      return startSetupOnlyFallbackServer(options, backendPlugins, frontendPlugins);
    }

    const reason = probeErr?.message || String(probeErr || 'database unreachable');
    console.error(
      `\x1b[31m[Admin 2.0 Server] Database is unreachable (${reason}); serving HTTP 503 maintenance mode instead of setup wizard -> http://localhost:${CLIENT_DEV_PORT}\x1b[0m`,
    );
    return startDbUnavailableFallbackServer(options, backendPlugins, frontendPlugins, reason, adminUser, adminPassword);
  }

  if (!coreTablesReady && options.listen !== false) {
    console.log(
      `\x1b[33m[Admin 2.0 Server] Database reachable without core tables; entering first-run setup mode -> http://localhost:${CLIENT_DEV_PORT}\x1b[0m`,
    );
    return startSetupOnlyFallbackServer(options, backendPlugins, frontendPlugins);
  }

  if (process.env.NODE_ENV === 'production') {
    if (!adminUser || !adminPassword) {
      throw new Error('[Admin 2.0 Server] Missing required production database credentials (DB_ADMIN_USER / DB_ADMIN_PASSWORD)');
    }
    if (!appPassword || !schedulerPassword) {
      throw new Error('[Admin 2.0 Server] Missing production app/scheduler database password (DB_APP_PASSWORD / DB_SCHEDULER_PASSWORD or DB_ADMIN_PASSWORD)');
    }
  }

  const validatedAdminDb = assertM13DbConfig({
    host: process.env.DB_HOST,
    port: process.env.DB_PORT,
    database: process.env.DB_NAME,
    user: adminUser,
    purpose: 'admin',
  });
  assertM13DbConfig({
    host: validatedAdminDb.host,
    port: validatedAdminDb.port,
    database: validatedAdminDb.database,
    user: runtimeRole,
    purpose: 'runtime',
  });
  assertM13DbConfig({
    host: validatedAdminDb.host,
    port: validatedAdminDb.port,
    database: validatedAdminDb.database,
    user: rlsUser,
    purpose: 'runtime',
  });
  assertM13DbConfig({
    host: validatedAdminDb.host,
    port: validatedAdminDb.port,
    database: validatedAdminDb.database,
    user: schedulerUser,
    purpose: 'scheduler',
  });

  const adminPool = new pg.Pool({
    host: validatedAdminDb.host,
    port: validatedAdminDb.port,
    user: validatedAdminDb.user,
    password: adminPassword,
    database: validatedAdminDb.database,
  });

  try {
    await PluginBootstrapper.installPluginsSchema(adminPool, backendPlugins, frontendPlugins, {
      ownerRole: validatedAdminDb.user,
      runtimeRole,
      schedulerRole: schedulerUser,
    });
  } finally {
    await adminPool.end();
  }

  ensureProductionSecretsPersisted();

  const AppModule = PluginBootstrapper.createAppModule(backendPlugins, frontendPlugins, {
    controllers: [SystemController],
  });

  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    logger: false,
    bodyParser: false,
    abortOnError: false,
  });
  const apiBodyLimit = process.env.API_BODY_LIMIT || '20mb';
  app.useBodyParser('json', { limit: apiBodyLimit });
  app.useBodyParser('urlencoded', { limit: apiBodyLimit, extended: true });

  if (process.env.TRUST_PROXY) {
    (app.getHttpAdapter().getInstance() as any).set?.('trust proxy', process.env.TRUST_PROXY);
  } else {
    (app.getHttpAdapter().getInstance() as any).set?.('trust proxy', false);
  }

  app.use(cookieParser());
  app.setGlobalPrefix('api');

  const defaultOrigins = [
    `http://localhost:${CLIENT_DEV_PORT}`,
    `http://127.0.0.1:${CLIENT_DEV_PORT}`,
    `http://localhost:${PORT}`,
    `http://127.0.0.1:${PORT}`,
    'http://localhost:8088',
    'http://127.0.0.1:8088',
    'http://localhost:5173',
  ];
  const allowedOrigins = process.env.ALLOWED_ORIGINS
    ? Array.from(
        new Set([
          ...defaultOrigins,
          ...process.env.ALLOWED_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean),
        ]),
      )
    : defaultOrigins;

  app.enableCors({
    origin: createCorsOriginValidator(allowedOrigins),
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'X-Tenant-Id', 'Accept-Language'],
  });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
    }),
  );

  app.useGlobalInterceptors(new TransformInterceptor(app.get(Reflector)));

  // Serve built Vite SPA static bundle in single-process / production mode
  const expressInstance = app.getHttpAdapter().getInstance() as any;
  expressInstance?.use?.((req: Request, res: Response, next: any) => {
    const reqPath = (req.path || req.url || '/').split('?')[0];
    if (reqPath === '/api' || reqPath.startsWith('/api/')) {
      return next();
    }
    if (tryServeSpaStatic(reqPath, req.method, res)) {
      return;
    }
    return next();
  });

  if (options.initOnly) {
    await app.init();
    return app;
  }

  if (typeof options.listen === 'number') {
    try {
      await app.listen(options.listen, SERVER_HOST);
    } catch (err: any) {
      throw formatListenError(err, options.listen);
    }
    console.log(`[Admin 2.0 Server] Micro-kernel API server is running on http://localhost:${options.listen}/api (Web: http://localhost:${CLIENT_DEV_PORT})`);
  }
  return app;
}

async function probeDatabaseState(adminUser: string, adminPassword: string | undefined) {
  const probeHost = (process.env.DB_HOST || '').trim() || '127.0.0.1';
  const probePort = parseInt(process.env.DB_PORT || '5432', 10) || 5432;
  const probeDb = (process.env.DB_NAME || '').trim() || 'admin2_dev';
  const probePool = new pg.Pool({
    host: probeHost,
    port: probePort,
    user: adminUser,
    password: adminPassword,
    database: probeDb,
    connectionTimeoutMillis: 3000,
  });
  let dbReachable = false;
  let coreTablesReady = false;
  let probeErr: any = null;
  try {
    await probePool.query('SELECT 1');
    dbReachable = true;
    const tblRes = await probePool.query(
      "SELECT to_regclass('public.admin_tenants') IS NOT NULL AS ready",
    );
    coreTablesReady = Boolean(tblRes.rows?.[0]?.ready);
  } catch (err: any) {
    probeErr = err;
  } finally {
    await probePool.end();
  }
  return { dbReachable, coreTablesReady, probeErr };
}

export function hasConfiguredDbEnvFile(envFilePath?: string): boolean {
  if (!envFilePath || !existsSync(envFilePath)) return false;
  try {
    const content = readFileSync(envFilePath, 'utf8');
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const cleaned = line.startsWith('export ') ? line.slice(7).trim() : line;
      const eqIdx = cleaned.indexOf('=');
      if (eqIdx <= 0) continue;
      const key = cleaned.slice(0, eqIdx).trim();
      const val = cleaned.slice(eqIdx + 1).trim();
      if (
        val &&
        (key === 'DB_HOST' ||
          key === 'DB_NAME' ||
          key === 'DB_ADMIN_USER' ||
          key === 'DB_USER' ||
          key === 'DATABASE_URL')
      ) {
        return true;
      }
    }
  } catch {
    return false;
  }
  return false;
}

/**
 * Distinguishes unconfigured/fresh-install states (like WordPress missing wp-config.php or empty DB)
 * from connectivity outages on an already-configured deployment (WordPress dead_db 503).
 */
export function shouldEnterSetupOnProbeError(opts: {
  adminUser: string;
  probeErr: unknown;
  envFilePath?: string;
  nodeEnv?: string;
}): boolean {
  if (!opts.adminUser) return true;
  if (isDatabaseMissingError(opts.probeErr)) return true;
  if (
    isDbAuthError(opts.probeErr) &&
    opts.nodeEnv !== 'production' &&
    !hasConfiguredDbEnvFile(opts.envFilePath)
  ) {
    return true;
  }
  return false;
}

function sendFallbackJson(res: any, status: number, payload: any) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With',
  });
  res.end(JSON.stringify(payload));
}

function readFallbackJsonBody(req: any): Promise<any> {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk: any) => { raw += chunk; });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new BusinessException('BAD_REQUEST', 'Invalid JSON request body', 400));
      }
    });
    req.on('error', reject);
  });
}

async function startFallbackHttpServer(
  listenPort: number,
  logBanner: string,
  createHandler: (controls: {
    setHandler: (h: (req: any, res: any) => void) => void;
    setApp: (app: NestExpressApplication) => void;
  }) => (req: any, res: any) => void,
) {
  const { createServer } = await import('node:http');
  let activeApp: NestExpressApplication | null = null;
  let activeHandler: (req: any, res: any) => void = () => {};

  activeHandler = createHandler({
    setHandler: (h) => { activeHandler = h; },
    setApp: (app) => { activeApp = app; },
  });

  const server = createServer((req, res) => activeHandler(req, res));

  await new Promise<void>((resolve, reject) => {
    const onError = (err: any) => {
      server.off('listening', onListening);
      reject(formatListenError(err, listenPort));
    };
    const onListening = () => {
      server.off('error', onError);
      const addr = server.address();
      const actualPort = typeof addr === 'object' && addr ? addr.port : listenPort;
      console.log(`${logBanner} http://${SERVER_HOST}:${actualPort}/api`);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(listenPort, SERVER_HOST);
  });

  return {
    getHttpServer: () => server,
    close: async () => {
      try {
        await activeApp?.close?.();
      } catch {}
      await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    },
  };
}

function createSetupFallbackHandler(
  options: { listen?: boolean | number },
  backendPlugins: any[],
  setHandler: (h: (req: any, res: any) => void) => void,
  setApp: (app: NestExpressApplication) => void,
  listenPort: number,
) {
  const pluginSchemas = [...backendPlugins]
    .filter((p) => p?.schemaSql)
    .map((p) => ({
      pluginName: p.name,
      schemaSql: p.schemaSql,
      targetSchema: p.targetSchema,
      schedulerTables: p.schedulerTables,
      tablePrivileges: p.tablePrivileges,
      functionGrants: p.functionGrants,
      postInstallSql: p.postInstallSql,
    }));
  const setupSvc = new SetupService(null as any, null as any, undefined, pluginSchemas);

  const resolveErrStatus = (err: any) =>
    isBusinessException(err)
      ? (err.httpStatus ?? 400)
      : (err?.status || err?.statusCode || 500);

  let hotSwitching = false;

  return (req: any, res: any) => {
    void (async () => {
      if (req.method === 'OPTIONS') {
        sendFallbackJson(res, 204, {});
        return;
      }
      const pathname = (req.url || '/').split('?')[0];
      try {
        if ((req.method === 'GET' || req.method === 'HEAD') && pathname !== '/api' && !pathname.startsWith('/api/')) {
          if (tryServeSpaStatic(pathname, req.method, res)) {
            return;
          }
        }
        if (req.method === 'GET' && pathname === '/api/health') {
          sendFallbackJson(res, 200, {
            code: 200,
            data: { status: hotSwitching ? 'initializing' : 'setup_required', service: 'admin2-app-server' },
            message: 'ok',
          });
          return;
        }
        if (req.method === 'GET' && pathname === '/api/setup/status') {
          sendFallbackJson(res, 200, { code: 200, data: { setupCompleted: false }, message: 'ok' });
          return;
        }
        if (req.method === 'GET' && pathname === '/api/setup/db-status') {
          // While NestJS is initializing in the background, keep returning HTTP 200 so polling never hits 503
          if (hotSwitching) {
            sendFallbackJson(res, 200, {
              code: 200,
              data: { ok: true, connected: false, tablesCreated: false, switching: true },
              message: 'ok',
            });
            return;
          }
          const data = await setupSvc.getDbStatus();
          sendFallbackJson(res, 200, { code: 200, data, message: 'ok' });
          return;
        }
        if (req.method === 'POST' && pathname === '/api/setup/test-db') {
          const body = await readFallbackJsonBody(req);
          const data = await setupSvc.testDbConnection(body);
          sendFallbackJson(res, 200, { code: 200, data, message: 'ok' });
          return;
        }
        if (req.method === 'POST' && pathname === '/api/setup/init-db') {
          const body = await readFallbackJsonBody(req);
          const data = await setupSvc.initDbTables(body);
          const shouldSwitch = Boolean(data?.ok) && !hotSwitching;
          if (shouldSwitch) {
            hotSwitching = true;
          }
          sendFallbackJson(res, 200, { code: 200, data, message: 'ok' });
          if (shouldSwitch) {
            setImmediate(async () => {
              try {
                console.log('\x1b[32m[Admin 2.0 Server] Database setup initialized; switching to full API server...\x1b[0m');
                const fullApp = (await bootstrap({ ...options, listen: false, initOnly: true })) as NestExpressApplication;
                const expressHandler = fullApp.getHttpAdapter().getInstance() as (req: any, res: any) => void;
                // Swap request handler in place on the open HTTP server for zero-downtime transition
                setApp(fullApp);
                setHandler(expressHandler);
                hotSwitching = false;
                console.log(`[Admin 2.0 Server] Micro-kernel API server is running on http://localhost:${listenPort}/api (Web: http://localhost:${CLIENT_DEV_PORT})`);
              } catch (bootErr) {
                hotSwitching = false;
                console.error('[Admin 2.0 Server] Hot-switch startup failed:', bootErr);
              }
            });
          }
          return;
        }
        sendFallbackJson(res, 404, { code: 404, message: 'System is not initialized yet; complete setup first.' });
      } catch (err: any) {
        const status = resolveErrStatus(err);
        const message = err?.message || 'Internal Server Error';
        sendFallbackJson(res, status, { code: status, message, error: message });
      }
    })();
  };
}

async function startSetupOnlyFallbackServer(
  options: { listen?: boolean | number },
  backendPlugins: any[],
  _frontendPlugins: any[],
) {
  const listenPort = typeof options.listen === 'number' ? options.listen : PORT;
  return startFallbackHttpServer(
    listenPort,
    '🚀 Admin 2.0 Setup-Only Fallback listening on',
    ({ setHandler, setApp }) => createSetupFallbackHandler(options, backendPlugins, setHandler, setApp, listenPort),
  );
}

/**
 * Fallback HTTP 503 maintenance mode when database credentials already exist
 * but the database/network is temporarily unreachable (WordPress dead_db pattern).
 * Never serves setupCompleted: false or exposes setup endpoints while offline.
 */
async function startDbUnavailableFallbackServer(
  options: { listen?: boolean | number },
  backendPlugins: any[],
  _frontendPlugins: any[],
  initialReason: string,
  adminUser: string,
  adminPassword: string | undefined,
) {
  const listenPort = typeof options.listen === 'number' ? options.listen : PORT;
  let lastReason = initialReason;
  let lastProbeAt = 0;
  let inflightRecovery: Promise<((req: any, res: any) => void) | null> | null = null;

  return startFallbackHttpServer(
    listenPort,
    '⚠️ Admin 2.0 DB-Unavailable Maintenance Server (HTTP 503) listening on',
    ({ setHandler, setApp }) => {
      const tryRecover = async (): Promise<((req: any, res: any) => void) | null> => {
        if (inflightRecovery) return inflightRecovery;
        const now = Date.now();
        if (now - lastProbeAt < 1000) return null;
        lastProbeAt = now;
        inflightRecovery = (async () => {
          try {
            const probe = await probeDatabaseState(adminUser, adminPassword);
            if (!probe.dbReachable) {
              if (probe.probeErr) {
                lastReason = probe.probeErr?.message || String(probe.probeErr);
              }
              return null;
            }
            if (probe.coreTablesReady) {
              const fullApp = (await bootstrap({ ...options, listen: false, initOnly: true })) as NestExpressApplication;
              const expressHandler = fullApp.getHttpAdapter().getInstance() as (req: any, res: any) => void;
              setApp(fullApp);
              setHandler(expressHandler);
              console.log('\x1b[32m[Admin 2.0 Server] Database connection restored; switched to full API server.\x1b[0m');
              return expressHandler;
            }
            const setupHandler = createSetupFallbackHandler(options, backendPlugins, setHandler, setApp, listenPort);
            setHandler(setupHandler);
            console.log('\x1b[33m[Admin 2.0 Server] Database reachable without core tables; switched to setup mode.\x1b[0m');
            return setupHandler;
          } catch (recoverErr: any) {
            lastReason = recoverErr?.message || String(recoverErr);
            return null;
          } finally {
            inflightRecovery = null;
          }
        })();
        return inflightRecovery;
      };

      return (req: any, res: any) => {
        void (async () => {
          if (req.method === 'OPTIONS') {
            sendFallbackJson(res, 204, {});
            return;
          }
          const pathname = (req.url || '/').split('?')[0];
          if ((req.method === 'GET' || req.method === 'HEAD') && pathname !== '/api' && !pathname.startsWith('/api/')) {
            if (tryServeSpaStatic(pathname, req.method, res)) {
              return;
            }
          }

          if (req.method === 'GET' && (pathname === '/api/setup/status' || pathname === '/api/health')) {
            const recovered = await tryRecover();
            if (recovered) {
              recovered(req, res);
              return;
            }
          }

          const message = 'Database service is unavailable. Please verify network connectivity and database availability.';
          if (req.method === 'GET' && pathname === '/api/health') {
            sendFallbackJson(res, 503, {
              code: 503,
              data: {
                status: 'db_unavailable',
                service: 'admin2-app-server',
                errorCode: 'DB_UNAVAILABLE',
                reason: lastReason,
              },
              message,
            });
            return;
          }

          sendFallbackJson(res, 503, {
            code: 503,
            message,
            error: {
              code: 'DB_UNAVAILABLE',
              message,
              i18nKey: 'errors:error.db_unavailable',
              extra: { reason: lastReason },
            },
          });
        })();
      };
    },
  );
}

export function checkAndRunMainCli(entryArg = process.argv[1], bootstrapFn = bootstrap, listenPort = PORT) {
  if (entryArg && (entryArg.endsWith('server/main.ts') || entryArg.endsWith('server/main.js') || entryArg === fileURLToPath(import.meta.url))) {
    return bootstrapFn({ listen: listenPort }).catch((err) => {
      if (err?.code === 'EADDRINUSE') {
        console.error(`\x1b[31m${err.message}\x1b[0m`);
      } else {
        console.error('[Admin 2.0 Server] Fatal startup error:', err);
      }
      process.exit(1);
    });
  }
  return null;
}

checkAndRunMainCli();
