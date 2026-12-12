import { createHash } from 'node:crypto';
import dns from 'node:dns/promises';
import { createReadStream } from 'node:fs';
import net from 'node:net';

export interface ValidatedWebDavTarget {
  origin: string;
  baseUrl: string;
  remoteDir: string;
  hostname: string;
}

function isPrivateOrBlockedIpv4(ip: string): boolean {
  const parts = ip.split('.').map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 127) return true; // 0.0.0.0/8, 127.0.0.0/8
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  return false;
}

function isPrivateOrBlockedIpv6(ip: string): boolean {
  const norm = ip.toLowerCase();
  if (norm === '::' || norm === '::1') return true;
  if (norm.startsWith('fe80:') || norm.startsWith('fc') || norm.startsWith('fd')) return true;
  if (norm.startsWith('::ffff:')) {
    return isPrivateOrBlockedIpv4(norm.slice(7));
  }
  return false;
}

export function isBlockedIpAddress(ip: string): boolean {
  const family = net.isIP(ip);
  if (family === 4) return isPrivateOrBlockedIpv4(ip);
  if (family === 6) return isPrivateOrBlockedIpv6(ip);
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

  const allowHttp = process.env.BACKUP_ALLOW_INSECURE_HTTP_WEBDAV === 'true';
  if (parsed.protocol !== 'https:' && !(allowHttp && parsed.protocol === 'http:')) {
    throw new Error('WebDAV endpoint must use HTTPS');
  }

  const allowedOriginsRaw = process.env.BACKUP_ALLOWED_WEBDAV_ORIGINS?.trim();
  const allowedOrigins = allowedOriginsRaw
    ? allowedOriginsRaw.split(',').map((s) => s.trim()).filter(Boolean)
    : null;

  if (allowedOrigins && !allowedOrigins.includes(parsed.origin)) {
    throw new Error(`WebDAV origin "${parsed.origin}" is not in BACKUP_ALLOWED_WEBDAV_ORIGINS`);
  }

  const allowPrivate =
    process.env.BACKUP_ALLOW_PRIVATE_WEBDAV === 'true' ||
    Boolean(allowedOrigins && allowedOrigins.includes(parsed.origin));

  const hostname = parsed.hostname.replace(/^\[|\]$/g, '');
  if (!allowPrivate) {
    if (net.isIP(hostname)) {
      if (isBlockedIpAddress(hostname)) {
        throw new Error(`WebDAV target IP "${hostname}" is blocked by SSRF policy`);
      }
    } else {
      const records = await dns.lookup(hostname, { all: true });
      if (!records.length) {
        throw new Error(`Unable to resolve WebDAV hostname "${hostname}"`);
      }
      for (const rec of records) {
        if (isBlockedIpAddress(rec.address)) {
          throw new Error(`WebDAV hostname "${hostname}" resolved to blocked IP "${rec.address}"`);
        }
      }
    }
  }

  const remoteDir = normalizeRemoteDir(rawRemoteDir);
  const basePathname = parsed.pathname.replace(/\/+$/, '');
  const baseUrl = `${parsed.origin}${basePathname}`;

  return {
    origin: parsed.origin,
    baseUrl,
    remoteDir,
    hostname,
  };
}

export class WebDavClient {
  private readonly authHeader: string;

  constructor(
    private readonly target: ValidatedWebDavTarget,
    username: string,
    password: string,
  ) {
    const token = Buffer.from(`${username}:${password}`, 'utf8').toString('base64');
    this.authHeader = `Basic ${token}`;
  }

  private buildUrl(remotePath: string): string {
    const cleanPath = remotePath.startsWith('/') ? remotePath : `/${remotePath}`;
    const encoded = cleanPath
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/');
    return `${this.target.baseUrl}${encoded}`;
  }

  private async request(
    method: string,
    remotePath: string,
    options: {
      headers?: Record<string, string>;
      body?: any;
      signal?: AbortSignal;
      timeoutMs?: number;
      duplex?: 'half';
    } = {},
  ): Promise<Response> {
    const url = this.buildUrl(remotePath);
    const timeoutSignal = AbortSignal.timeout(options.timeoutMs ?? 60_000);
    const signal = options.signal
      ? AbortSignal.any([options.signal, timeoutSignal])
      : timeoutSignal;

    const res = await fetch(url, {
      method,
      headers: {
        Authorization: this.authHeader,
        ...(options.headers || {}),
      },
      body: options.body,
      redirect: 'manual',
      signal,
      ...(options.duplex ? { duplex: options.duplex } : {}),
    } as any);

    if (res.status >= 300 && res.status < 400) {
      throw new Error(`WebDAV endpoint returned redirect (${res.status}), which is forbidden`);
    }
    return res;
  }

  async testConnection(instanceDir: string): Promise<{ latencyMs: number }> {
    const start = Date.now();
    // Re-validate DNS right before connecting to mitigate DNS rebinding
    await validateWebDavTarget(this.target.baseUrl, this.target.remoteDir);

    const res = await this.request('PROPFIND', this.target.remoteDir, {
      headers: { Depth: '0' },
      timeoutMs: 15_000,
    });
    if (res.status === 401 || res.status === 403) {
      throw new Error(`WebDAV authentication failed (HTTP ${res.status})`);
    }
    if (res.status === 404) {
      await this.ensureDir(instanceDir);
    } else if (res.status >= 400 && res.status !== 405) {
      throw new Error(`WebDAV probe failed (HTTP ${res.status})`);
    }
    return { latencyMs: Date.now() - start };
  }

  async ensureDir(dirPath: string, signal?: AbortSignal): Promise<void> {
    const normalized = normalizeRemoteDir(dirPath);
    const parts = normalized.split('/').filter(Boolean);
    let current = '';
    for (const part of parts) {
      current += `/${part}`;
      const res = await this.request('MKCOL', current, { signal, timeoutMs: 15_000 });
      // 201 Created, 405 Method Not Allowed (already exists), 301/409 handled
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
    const res = await this.request('PUT', remotePath, {
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(sizeBytes),
      },
      body: stream as any,
      duplex: 'half',
      signal,
      timeoutMs: 15 * 60 * 1000,
    });
    if (!res.ok) {
      throw new Error(`WebDAV PUT failed (HTTP ${res.status})`);
    }
  }

  async putJson(remotePath: string, data: unknown, signal?: AbortSignal): Promise<void> {
    const body = JSON.stringify(data, null, 2);
    const res = await this.request('PUT', remotePath, {
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': String(Buffer.byteLength(body, 'utf8')),
      },
      body,
      signal,
      timeoutMs: 30_000,
    });
    if (!res.ok) {
      throw new Error(`WebDAV manifest PUT failed (HTTP ${res.status})`);
    }
  }

  async move(fromPath: string, toPath: string, signal?: AbortSignal): Promise<void> {
    const destUrl = this.buildUrl(toPath);
    const res = await this.request('MOVE', fromPath, {
      headers: {
        Destination: destUrl,
        Overwrite: 'F',
      },
      signal,
      timeoutMs: 60_000,
    });
    if (!res.ok) {
      throw new Error(`WebDAV MOVE failed (HTTP ${res.status})`);
    }
  }

  async getAndHash(
    remotePath: string,
    signal?: AbortSignal,
  ): Promise<{ sha256: string; bytes: number }> {
    const res = await this.request('GET', remotePath, {
      signal,
      timeoutMs: 15 * 60 * 1000,
    });
    if (!res.ok || !res.body) {
      throw new Error(`WebDAV read-back GET failed (HTTP ${res.status})`);
    }
    const hash = createHash('sha256');
    let bytes = 0;
    for await (const chunk of res.body as any) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytes += buf.byteLength;
      hash.update(buf);
    }
    return { sha256: hash.digest('hex'), bytes };
  }

  async deleteFile(remotePath: string): Promise<void> {
    const res = await this.request('DELETE', remotePath, { timeoutMs: 30_000 });
    if (res.status === 404) return;
    if (!res.ok) {
      throw new Error(`WebDAV DELETE failed (HTTP ${res.status})`);
    }
  }
}
