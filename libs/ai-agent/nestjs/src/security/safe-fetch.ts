import * as dns from 'node:dns';
import * as http from 'node:http';
import * as https from 'node:https';
import * as net from 'node:net';
import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  AI_SECURITY_OPTIONS_TOKEN,
  BusinessException,
  ErrorCode,
  type AiSecurityModuleConfig,
  type SafeFetchOptions,
  type SafeFetchResponse,
} from '@supertoolmarket/ai-agent-core';
import { AiAuditService } from '../audit/ai-audit.service';

const SENSITIVE_REDIRECT_HEADERS = new Set([
  'authorization',
  'cookie',
  'proxy-authorization',
  'x-api-key',
]);

function stripSensitiveHeaders(
  headers?: Record<string, string>,
): Record<string, string> | undefined {
  if (!headers) return undefined;
  const cleaned: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    if (!SENSITIVE_REDIRECT_HEADERS.has(k.toLowerCase())) {
      cleaned[k] = v;
    }
  }
  return cleaned;
}

const DEFAULT_ALLOWED_PORTS = [80, 443];
const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_REDIRECTS = 3;

export type DnsLookupFn = (
  hostname: string,
) => Promise<Array<{ address: string; family: number }>>;

function parseIpv4ToInt(ip: string): number {
  return ip
    .split('.')
    .reduce((acc, octet) => ((acc << 8) | Number(octet)) >>> 0, 0);
}

function isIpv4OctetsPrivate(first: number, second: number, third: number): boolean {
  if (first === 0) return true; // 0.0.0.0/8
  if (first === 10) return true; // 10.0.0.0/8
  if (first === 100 && second >= 64 && second <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (first === 127) return true; // 127.0.0.0/8 (loopback)
  if (first === 169 && second === 254) return true; // 169.254.0.0/16 (link-local / cloud metadata)
  if (first === 172 && second >= 16 && second <= 31) return true; // 172.16.0.0/12
  if (first === 192 && second === 0 && third === 0) return true; // 192.0.0.0/24
  if (first === 192 && second === 0 && third === 2) return true; // 192.0.2.0/24 (TEST-NET-1)
  if (first === 192 && second === 168) return true; // 192.168.0.0/16
  if (first === 198 && (second === 18 || second === 19)) return true; // 198.18.0.0/15
  if (first === 198 && second === 51 && third === 100) return true; // 198.51.100.0/24
  if (first === 203 && second === 0 && third === 113) return true; // 203.0.113.0/24
  if (first >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved

  return false;
}

function expandIpv6Groups(rawIp: string): number[] {
  const withoutZone = rawIp.split('%')[0].toLowerCase();
  const parts = withoutZone.split('::');
  const parseSide = (side: string): number[] => {
    if (!side) return [];
    return side.split(':').flatMap((tok) => {
      if (tok.includes('.')) {
        const n = parseIpv4ToInt(tok);
        return [(n >>> 16) & 0xffff, n & 0xffff];
      }
      return [parseInt(tok, 16)];
    });
  };

  if (parts.length === 1) {
    return parseSide(parts[0]);
  }
  const left = parseSide(parts[0]);
  const right = parseSide(parts[1]);
  const missing = 8 - (left.length + right.length);
  return [...left, ...new Array(missing).fill(0), ...right];
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = rawIp.trim().replace(/^\[|\]$/g, '').split('%')[0];
  if (!ip) return true;

  const version = net.isIP(ip);
  if (version === 4) {
    const n = parseIpv4ToInt(ip);
    const first = (n >>> 24) & 0xff;
    const second = (n >>> 16) & 0xff;
    const third = (n >>> 8) & 0xff;
    return isIpv4OctetsPrivate(first, second, third);
  }
  if (version === 6) {
    const groups = expandIpv6Groups(ip);
    const allZero = groups.every((g) => g === 0);
    if (allZero) return true; // ::/128
    if (groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1) return true; // ::1/128

    // IPv4-mapped IPv6 ::ffff:0:0/96
    const isIpv4Mapped =
      groups[0] === 0 &&
      groups[1] === 0 &&
      groups[2] === 0 &&
      groups[3] === 0 &&
      groups[4] === 0 &&
      groups[5] === 0xffff;
    if (isIpv4Mapped) {
      const first = (groups[6] >>> 8) & 0xff;
      const second = groups[6] & 0xff;
      const third = (groups[7] >>> 8) & 0xff;
      return isIpv4OctetsPrivate(first, second, third);
    }

    // fc00::/7 (ULA)
    if ((groups[0] & 0xfe00) === 0xfc00) return true;
    // fe80::/10 (Link-Local)
    if ((groups[0] & 0xffc0) === 0xfe80) return true;
    // fec0::/10 (Deprecated Site-Local)
    if ((groups[0] & 0xffc0) === 0xfec0) return true;
    // ff00::/8 (Multicast)
    if ((groups[0] & 0xff00) === 0xff00) return true;

    return false;
  }

  return true;
}

@Injectable()
export class SafeFetchService {
  private dnsLookup: DnsLookupFn = async (hostname: string) => {
    return dns.promises.lookup(hostname, { all: true });
  };

  constructor(
    @Optional()
    @Inject(AI_SECURITY_OPTIONS_TOKEN)
    private readonly securityConfig?: AiSecurityModuleConfig,
    @Optional()
    @Inject(AiAuditService)
    private readonly auditService?: AiAuditService,
  ) {}

  private recordSsrfBlockedAudit(
    targetUrl: string,
    reason: string,
    options: SafeFetchOptions,
  ): void {
    if (!this.auditService || !options.auditContext?.tenantId) return;
    void this.auditService.recordBestEffort(options.auditContext, {
      tenantId: options.auditContext.tenantId,
      traceId: options.traceId || `ssrf_${Date.now()}`,
      actorMemberId: options.auditContext.memberId,
      actorAccountId: options.auditContext.accountId,
      eventType: 'ssrf_blocked',
      inputSnapshot: { url: targetUrl },
      outcome: 'BLOCKED',
      errorCode: ErrorCode.AI_SSRF_BLOCKED,
      errorMessage: reason,
    });
  }

  setDnsLookup(lookupFn: DnsLookupFn): void {
    this.dnsLookup = lookupFn;
  }

  private async resolveAndPinTarget(
    rawUrl: string,
    options: SafeFetchOptions,
  ): Promise<{
    parsedUrl: URL;
    pinnedAddress: string;
    pinnedFamily: number;
  }> {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(rawUrl);
    } catch {
      throw new BusinessException(ErrorCode.AI_SSRF_BLOCKED, `Invalid outbound URL: ${rawUrl}`);
    }

    if (parsedUrl.protocol !== 'https:' && (parsedUrl.protocol !== 'http:' || options.allowHttp === false)) {
      throw new BusinessException(
        ErrorCode.AI_SSRF_BLOCKED,
        `Disallowed outbound URL protocol: ${parsedUrl.protocol}`,
      );
    }

    if (parsedUrl.username || parsedUrl.password) {
      throw new BusinessException(
        ErrorCode.AI_SSRF_BLOCKED,
        'Outbound URL with embedded credentials is forbidden',
      );
    }

    const hostname = parsedUrl.hostname.replace(/^\[|\]$/g, '').toLowerCase();

    const blockedHosts = options.blockedHosts || this.securityConfig?.safeFetch?.blockedHosts || [];
    if (blockedHosts.some((h) => h.toLowerCase() === hostname)) {
      throw new BusinessException(
        ErrorCode.AI_SSRF_BLOCKED,
        `Outbound host [${hostname}] is explicitly blocked`,
      );
    }

    const allowedHosts = options.allowedHosts || this.securityConfig?.safeFetch?.allowedHosts;
    if (Array.isArray(allowedHosts) && allowedHosts.length > 0) {
      const matched = allowedHosts.some((h) => {
        const clean = h.toLowerCase();
        return clean === hostname || (clean.startsWith('*.') && hostname.endsWith(clean.slice(1)));
      });
      if (!matched) {
        throw new BusinessException(
          ErrorCode.AI_SSRF_BLOCKED,
          `Outbound host [${hostname}] is not in allowedHosts`,
        );
      }
    }

    const effectivePort = parsedUrl.port
      ? Number(parsedUrl.port)
      : parsedUrl.protocol === 'https:'
      ? 443
      : 80;
    const allowedPorts =
      options.allowedPorts || this.securityConfig?.safeFetch?.allowedPorts || DEFAULT_ALLOWED_PORTS;
    if (!allowedPorts.includes(effectivePort)) {
      throw new BusinessException(
        ErrorCode.AI_SSRF_BLOCKED,
        `Outbound port ${effectivePort} is not allowed`,
      );
    }

    if (net.isIP(hostname) !== 0) {
      if (isPrivateOrReservedIp(hostname)) {
        throw new BusinessException(
          ErrorCode.AI_SSRF_BLOCKED,
          `Outbound IP [${hostname}] hits private or reserved address space`,
        );
      }
      return {
        parsedUrl,
        pinnedAddress: hostname,
        pinnedFamily: net.isIP(hostname),
      };
    }

    const resolved = await this.dnsLookup(hostname);
    if (!Array.isArray(resolved) || resolved.length === 0) {
      throw new BusinessException(
        ErrorCode.AI_SSRF_BLOCKED,
        `DNS resolution returned no addresses for ${hostname}`,
      );
    }

    for (const entry of resolved) {
      if (isPrivateOrReservedIp(entry.address)) {
        throw new BusinessException(
          ErrorCode.AI_SSRF_BLOCKED,
          `DNS resolution for [${hostname}] returned private/reserved IP [${entry.address}]`,
        );
      }
    }

    return {
      parsedUrl,
      pinnedAddress: resolved[0].address,
      pinnedFamily: resolved[0].family || net.isIP(resolved[0].address),
    };
  }

  async fetch(rawUrl: string, options: SafeFetchOptions = {}): Promise<SafeFetchResponse> {
    const maxRedirects =
      options.maxRedirects ?? this.securityConfig?.safeFetch?.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
    const timeoutMs =
      options.timeoutMs ?? this.securityConfig?.safeFetch?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const maxResponseBytes =
      options.maxResponseBytes ??
      this.securityConfig?.safeFetch?.maxResponseBytes ??
      DEFAULT_MAX_RESPONSE_BYTES;

    let currentUrl = rawUrl;
    let currentMethod = (options.method || 'GET').toUpperCase();
    let currentBody = options.body;
    let currentHeaders = options.headers ? { ...options.headers } : undefined;

    if (options.signal?.aborted) {
      throw new BusinessException(
        ErrorCode.AI_TOOL_EXECUTION_FAILED,
        'SafeFetch request aborted by AbortSignal',
      );
    }

    try {
      let hop = 0;
      while (true) {
        if (options.signal?.aborted) {
          throw new BusinessException(
            ErrorCode.AI_TOOL_EXECUTION_FAILED,
            'SafeFetch request aborted by AbortSignal',
          );
        }
        const { parsedUrl, pinnedAddress, pinnedFamily } = await this.resolveAndPinTarget(
          currentUrl,
          options,
        );

        const res = await this.executePinnedHttpRequest(
          parsedUrl,
          pinnedAddress,
          pinnedFamily,
          {
            method: currentMethod,
            headers: currentHeaders,
            body: currentBody,
            timeoutMs,
            maxResponseBytes,
            truncateOnMaxBytes: options.truncateOnMaxBytes,
            signal: options.signal,
          },
        );

        if ([301, 302, 303, 307, 308].includes(res.status) && res.headers.location) {
          if (hop >= maxRedirects) {
            throw new BusinessException(
              ErrorCode.AI_SSRF_BLOCKED,
              `Exceeded maximum redirect hops (${maxRedirects})`,
            );
          }
          hop++;
          const nextParsedUrl = new URL(res.headers.location, parsedUrl);
          if (nextParsedUrl.origin !== parsedUrl.origin) {
            currentHeaders = stripSensitiveHeaders(currentHeaders);
          }
          currentUrl = nextParsedUrl.toString();
          if (res.status === 303 || ((res.status === 301 || res.status === 302) && currentMethod === 'POST')) {
            currentMethod = 'GET';
            currentBody = undefined;
          }
          continue;
        }

        return res;
      }
    } catch (err: any) {
      if (err instanceof BusinessException && err.code === ErrorCode.AI_SSRF_BLOCKED) {
        this.recordSsrfBlockedAudit(currentUrl, err.message, options);
      }
      throw err;
    }
  }

  public resolveDnsLookupCallback(
    pinnedAddress: string,
    pinnedFamily: number,
    lookupOpts: any,
    cb?: any,
  ): void {
    if (typeof lookupOpts === 'function') {
      (lookupOpts as Function)(null, pinnedAddress, pinnedFamily);
      return;
    }
    if ((lookupOpts as any)?.all) {
      (cb as Function)(null, [{ address: pinnedAddress, family: pinnedFamily }]);
    } else {
      (cb as Function)(null, pinnedAddress, pinnedFamily);
    }
  }

  private executePinnedHttpRequest(
    parsedUrl: URL,
    pinnedAddress: string,
    pinnedFamily: number,
    reqOpts: {
      method: string;
      headers?: Record<string, string>;
      body?: string | Buffer | Uint8Array;
      timeoutMs: number;
      maxResponseBytes: number;
      truncateOnMaxBytes?: boolean;
      signal?: AbortSignal;
    },
    lib: { request: (...args: any[]) => any } = parsedUrl.protocol === 'https:' ? https : http,
  ): Promise<SafeFetchResponse> {
    return new Promise((resolve, reject) => {
      let settled = false;
      let onAbort: (() => void) | undefined;
      const cleanupSignal = () => {
        if (reqOpts.signal && onAbort) {
          reqOpts.signal.removeEventListener('abort', onAbort);
        }
      };

      if (reqOpts.signal?.aborted) {
        reject(
          new BusinessException(
            ErrorCode.AI_TOOL_EXECUTION_FAILED,
            'SafeFetch request aborted by AbortSignal',
          ),
        );
        return;
      }

      const req = lib.request(
        parsedUrl,
        {
          method: reqOpts.method,
          headers: reqOpts.headers,
          timeout: reqOpts.timeoutMs,
          lookup: (_hostname: string, lookupOpts: any, cb: any) =>
            this.resolveDnsLookupCallback(pinnedAddress, pinnedFamily, lookupOpts, cb),
        },
        (res: any) => {
          const chunks: Buffer[] = [];
          let totalBytes = 0;

          const finishResolve = () => {
            if (settled) return;
            settled = true;
            cleanupSignal();
            const bodyBuffer = Buffer.concat(chunks);
            const normalizedHeaders: Record<string, string> = {};
            for (const [k, v] of Object.entries(res.headers)) {
              if (v !== undefined) {
                normalizedHeaders[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : String(v);
              }
            }
            resolve({
              status: res.statusCode as number,
              statusText: res.statusMessage as string,
              headers: normalizedHeaders,
              url: parsedUrl.toString(),
              body: bodyBuffer,
              text: () => bodyBuffer.toString('utf8'),
              json: <T = any>() => JSON.parse(bodyBuffer.toString('utf8')) as T,
            });
          };

          res.on('data', (chunk: Buffer) => {
            if (settled) return;
            if (totalBytes + chunk.length > reqOpts.maxResponseBytes) {
              if (reqOpts.truncateOnMaxBytes) {
                const remaining = reqOpts.maxResponseBytes - totalBytes;
                if (remaining > 0) {
                  chunks.push(chunk.subarray(0, remaining));
                  totalBytes += remaining;
                }
                res.removeAllListeners('data');
                finishResolve();
                req.destroy();
                return;
              }
              settled = true;
              cleanupSignal();
              const limitErr = new BusinessException(
                ErrorCode.AI_SSRF_BLOCKED,
                `Outbound response exceeded maxResponseBytes (${reqOpts.maxResponseBytes})`,
              );
              req.destroy(limitErr);
              reject(limitErr);
              return;
            }
            totalBytes += chunk.length;
            chunks.push(chunk);
          });

          res.on('end', () => {
            finishResolve();
          });
        },
      );

      onAbort = () => {
        settled = true;
        cleanupSignal();
        const abortErr = new BusinessException(
          ErrorCode.AI_TOOL_EXECUTION_FAILED,
          'SafeFetch request aborted by AbortSignal',
        );
        req.destroy(abortErr);
        reject(abortErr);
      };
      if (reqOpts.signal) {
        reqOpts.signal.addEventListener('abort', onAbort, { once: true });
      }

      req.on('timeout', () => {
        if (settled) return;
        req.destroy(new Error(`SafeFetch request timed out after ${reqOpts.timeoutMs}ms`));
      });

      req.on('error', (err: any) => {
        if (settled) return;
        settled = true;
        cleanupSignal();
        reject(err);
      });

      if (reqOpts.body !== undefined) {
        req.write(reqOpts.body);
      }
      req.end();
    });
  }
}
