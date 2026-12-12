import { createHash } from 'node:crypto';
import dns from 'node:dns/promises';
import { createReadStream } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

export interface ValidatedWebDavTarget {
  origin: string;
  baseUrl: string;
  remoteDir: string;
  hostname: string;
  pinnedAddress: string;
  pinnedFamily: 4 | 6;
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  return false;
}

function isLoopbackOrMetadataIpv4(ip: string): boolean {
  const parts = ip.split('.').map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 127) return true; // 0.0.0.0/8, 127.0.0.0/8
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  return false;
}

function isPrivateIpv6(ip: string): boolean {
  const norm = ip.toLowerCase();
  if (norm.startsWith('fc') || norm.startsWith('fd')) return true;
  if (norm.startsWith('::ffff:')) return isPrivateIpv4(norm.slice(7));
  return false;
}

function isLoopbackOrMetadataIpv6(ip: string): boolean {
  const norm = ip.toLowerCase();
  if (norm === '::' || norm === '::1') return true;
  if (norm.startsWith('fe80:')) return true;
  if (norm.startsWith('::ffff:')) return isLoopbackOrMetadataIpv4(norm.slice(7));
  return false;
}

export function isBlockedIpAddress(ip: string, allowExplicitPrivate = false): boolean {
  const family = net.isIP(ip);
  if (family === 4) {
    if (isLoopbackOrMetadataIpv4(ip)) return true;
    return allowExplicitPrivate ? false : isPrivateIpv4(ip);
  }
  if (family === 6) {
    if (isLoopbackOrMetadataIpv6(ip)) return true;
    return allowExplicitPrivate ? false : isPrivateIpv6(ip);
  }
  return true;
}

export function normalizeRemoteDir(rawDir: string | undefined): string {
  const input = (rawDir || '/aibase-backups').trim();
  if (!input || input.includes('\0') || input.includes('\\') || /[\r\n]/.test(input)) {
    throw new Error('Invalid WebDAV remote directory path');
  }
  const segments = input.split('/').filter((s) => s.length > 0);
  for (const seg of segments) {
    if (seg === '.' || seg === '..') {
      throw new Error('WebDAV remote directory cannot contain "." or ".." path segments');
    }
  }
  return '/' + segments.join('/');
}

function parseAllowedOrigins(): string[] {
  const raw = process.env.BACKUP_ALLOWED_WEBDAV_ORIGINS?.trim();
  if (!raw) return [];
  return raw
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);
}

export async function validateWebDavTarget(
  rawUrl: string,
  rawRemoteDir?: string,
): Promise<ValidatedWebDavTarget> {
  let parsed: URL;
  try {
    parsed = new URL((rawUrl || '').trim());
  } catch {
    throw new Error('Invalid WebDAV URL');
  }

  if (parsed.username || parsed.password) {
    throw new Error('WebDAV URL must not contain embedded credentials');
  }

  const isProd = process.env.NODE_ENV === 'production';
  const allowTestHttp = !isProd && process.env.BACKUP_TEST_ALLOW_HTTP_WEBDAV === 'true';
  if (parsed.protocol !== 'https:' && !(allowTestHttp && parsed.protocol === 'http:')) {
    throw new Error('WebDAV endpoint must use HTTPS');
  }

  const allowedOrigins = parseAllowedOrigins();
  if (allowedOrigins.length === 0) {
    throw new Error(
      'No authorized WebDAV origins configured (BACKUP_ALLOWED_WEBDAV_ORIGINS is required)',
    );
  }
  if (!allowedOrigins.includes(parsed.origin)) {
    throw new Error(`WebDAV origin "${parsed.origin}" is not authorized in BACKUP_ALLOWED_WEBDAV_ORIGINS`);
  }

  const remoteDir = normalizeRemoteDir(rawRemoteDir);
  const allowTestLoopback = !isProd && process.env.BACKUP_TEST_ALLOW_LOOPBACK === 'true';
  const hostname = parsed.hostname.replace(/^\[|\]$/g, '');
  let pinnedAddress: string;
  let pinnedFamily: 4 | 6;

  if (net.isIP(hostname)) {
    const fam = net.isIP(hostname) as 4 | 6;
    if (!(allowTestLoopback && (hostname === '127.0.0.1' || hostname === '::1'))) {
      if (isBlockedIpAddress(hostname, true)) {
        throw new Error(`WebDAV target IP "${hostname}" is blocked by SSRF policy`);
      }
    }
    pinnedAddress = hostname;
    pinnedFamily = fam;
  } else {
    const records = await dns.lookup(hostname, { all: true });
    if (!records.length) {
      throw new Error(`Unable to resolve WebDAV hostname "${hostname}"`);
    }
    for (const rec of records) {
      if (allowTestLoopback && (rec.address === '127.0.0.1' || rec.address === '::1')) {
        continue;
      }
      if (isBlockedIpAddress(rec.address, true)) {
        throw new Error(`WebDAV hostname "${hostname}" resolved to blocked IP "${rec.address}"`);
      }
    }
    pinnedAddress = records[0].address;
    pinnedFamily = records[0].family as 4 | 6;
  }

  const basePathname = parsed.pathname.replace(/\/+$/, '');
  const baseUrl = `${parsed.origin}${basePathname}`;

  return {
    origin: parsed.origin,
    baseUrl,
    remoteDir,
    hostname,
    pinnedAddress,
    pinnedFamily,
  };
}

export interface WebDavTlsOptions {
  ca?: string | Buffer;
}

export class WebDavClient {
  private readonly authHeader: string;
  private readonly tlsCa?: string | Buffer;

  constructor(
    private readonly target: ValidatedWebDavTarget,
    username: string,
    password: string,
    tlsOptions: WebDavTlsOptions = {},
  ) {
    const token = Buffer.from(`${username}:${password}`, 'utf8').toString('base64');
    this.authHeader = `Basic ${token}`;
    this.tlsCa = tlsOptions.ca;
  }

  private buildUrl(remotePath: string): string {
    const cleanPath = remotePath.startsWith('/') ? remotePath : `/${remotePath}`;
    const encoded = cleanPath
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/');
    return `${this.target.baseUrl}${encoded}`;
  }

  private requestRaw(
    method: string,
    remotePath: string,
    options: {
      headers?: Record<string, string>;
      bodyStream?: NodeJS.ReadableStream;
      bodyString?: string;
      signal?: AbortSignal;
      timeoutMs?: number;
    } = {},
  ): Promise<{ status: number; headers: http.IncomingHttpHeaders; stream: http.IncomingMessage }> {
    const fullUrl = new URL(this.buildUrl(remotePath));
    const isHttps = fullUrl.protocol === 'https:';
    const timeoutMs = options.timeoutMs ?? 60_000;
    const pinnedIp = this.target.pinnedAddress;
    const pinnedFam = this.target.pinnedFamily;

    return new Promise((resolve, reject) => {
      const reqOptions: https.RequestOptions = {
        protocol: fullUrl.protocol,
        hostname: fullUrl.hostname,
        port: fullUrl.port ? Number(fullUrl.port) : isHttps ? 443 : 80,
        path: fullUrl.pathname + fullUrl.search,
        method,
        headers: {
          Authorization: this.authHeader,
          ...(options.headers || {}),
        },
        timeout: timeoutMs,
        lookup: (_host, opts, cb) => {
          if (opts && typeof opts === 'object' && (opts as any).all) {
            cb(null, [{ address: pinnedIp, family: pinnedFam }] as any);
          } else {
            cb(null, pinnedIp, pinnedFam);
          }
        },
        ...(isHttps
          ? {
              servername: this.target.hostname,
              rejectUnauthorized: true,
              ...(this.tlsCa ? { ca: this.tlsCa } : {}),
            }
          : {}),
      };

      const mod = isHttps ? https : http;
      const req = mod.request(reqOptions, (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400) {
          res.resume();
          reject(new Error(`WebDAV endpoint returned redirect (${status}), which is forbidden`));
          return;
        }
        resolve({ status, headers: res.headers, stream: res });
      });

      const onAbort = () => {
        req.destroy(new Error('WebDAV request aborted'));
      };
      if (options.signal) {
        if (options.signal.aborted) {
          req.destroy(new Error('WebDAV request aborted'));
          return;
        }
        options.signal.addEventListener('abort', onAbort, { once: true });
      }

      req.on('timeout', () => {
        req.destroy(new Error(`WebDAV request timed out after ${timeoutMs}ms`));
      });
      req.on('error', (err) => {
        options.signal?.removeEventListener('abort', onAbort);
        reject(err);
      });
      req.on('close', () => {
        options.signal?.removeEventListener('abort', onAbort);
      });

      if (options.bodyStream) {
        options.bodyStream.on('error', (err) => req.destroy(err));
        options.bodyStream.pipe(req);
      } else if (options.bodyString !== undefined) {
        req.end(options.bodyString, 'utf8');
      } else {
        req.end();
      }
    });
  }

  async testConnection(instanceDir: string): Promise<{ latencyMs: number }> {
    const start = Date.now();
    // Re-validate target & DNS before probing
    await validateWebDavTarget(this.target.baseUrl, this.target.remoteDir);

    const probe = await this.requestRaw('PROPFIND', this.target.remoteDir, {
      headers: { Depth: '0' },
      timeoutMs: 15_000,
    });
    probe.stream.resume();

    if (probe.status === 401 || probe.status === 403) {
      throw new Error(`WebDAV authentication failed (HTTP ${probe.status})`);
    }
    if (probe.status === 405) {
      throw new Error('WebDAV endpoint does not support PROPFIND (HTTP 405)');
    }
    if (probe.status === 404) {
      await this.ensureDir(instanceDir);
      const verifyDir = await this.requestRaw('PROPFIND', instanceDir, {
        headers: { Depth: '0' },
        timeoutMs: 15_000,
      });
      verifyDir.stream.resume();
      if (verifyDir.status !== 207 && verifyDir.status !== 200 && verifyDir.status !== 204) {
        throw new Error(`WebDAV directory verification failed (HTTP ${verifyDir.status})`);
      }
    } else if (probe.status !== 207 && probe.status !== 200 && probe.status !== 204) {
      throw new Error(`WebDAV PROPFIND probe failed (HTTP ${probe.status})`);
    }
    return { latencyMs: Date.now() - start };
  }

  async ensureDir(dirPath: string, signal?: AbortSignal): Promise<void> {
    const normalized = normalizeRemoteDir(dirPath);
    const parts = normalized.split('/').filter(Boolean);
    let current = '';
    for (const part of parts) {
      current += `/${part}`;
      const res = await this.requestRaw('MKCOL', current, { signal, timeoutMs: 15_000 });
      res.stream.resume();
      if (res.status === 201 || res.status === 200 || res.status === 204 || res.status === 405) {
        continue;
      }
      if (res.status === 401 || res.status === 403) {
        throw new Error(`WebDAV directory creation unauthorized (HTTP ${res.status})`);
      }
      if (res.status >= 400) {
        throw new Error(`WebDAV MKCOL failed for "${current}" (HTTP ${res.status})`);
      }
    }
  }

  async putFileFromDisk(
    remotePath: string,
    localFilePath: string,
    sizeBytes: number,
    signal?: AbortSignal,
  ): Promise<void> {
    const stream = createReadStream(localFilePath);
    const res = await this.requestRaw('PUT', remotePath, {
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(sizeBytes),
      },
      bodyStream: stream,
      signal,
      timeoutMs: 15 * 60 * 1000,
    });
    res.stream.resume();
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`WebDAV PUT failed (HTTP ${res.status})`);
    }
  }

  async putJson(remotePath: string, data: unknown, signal?: AbortSignal): Promise<void> {
    const body = JSON.stringify(data, null, 2);
    const res = await this.requestRaw('PUT', remotePath, {
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': String(Buffer.byteLength(body, 'utf8')),
      },
      bodyString: body,
      signal,
      timeoutMs: 30_000,
    });
    res.stream.resume();
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`WebDAV manifest PUT failed (HTTP ${res.status})`);
    }
  }

  async move(fromPath: string, toPath: string, signal?: AbortSignal): Promise<void> {
    const destUrl = this.buildUrl(toPath);
    const res = await this.requestRaw('MOVE', fromPath, {
      headers: {
        Destination: destUrl,
        Overwrite: 'F',
      },
      signal,
      timeoutMs: 60_000,
    });
    res.stream.resume();
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`WebDAV MOVE failed (HTTP ${res.status})`);
    }
  }

  async getAndHash(
    remotePath: string,
    signal?: AbortSignal,
  ): Promise<{ sha256: string; bytes: number }> {
    const res = await this.requestRaw('GET', remotePath, {
      signal,
      timeoutMs: 15 * 60 * 1000,
    });
    if (res.status < 200 || res.status >= 300) {
      res.stream.resume();
      throw new Error(`WebDAV read-back GET failed (HTTP ${res.status})`);
    }
    const hash = createHash('sha256');
    let bytes = 0;
    for await (const chunk of res.stream) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytes += buf.byteLength;
      hash.update(buf);
    }
    return { sha256: hash.digest('hex'), bytes };
  }

  async deleteFile(remotePath: string): Promise<void> {
    const res = await this.requestRaw('DELETE', remotePath, { timeoutMs: 30_000 });
    res.stream.resume();
    if (res.status === 404) return;
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`WebDAV DELETE failed (HTTP ${res.status})`);
    }
  }
}
