import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import { isPrivateOrReservedIp, SafeFetchService } from '../../src/security/safe-fetch';
import { BusinessException, ErrorCode } from '@supertoolmarket/ai-agent-core';

describe('isPrivateOrReservedIp & SafeFetchService Branches', () => {
  let localServer: http.Server;
  let serverPort: number;

  beforeAll(async () => {
    localServer = http.createServer((req, res) => {
      if (req.url === '/hang') {
        // Do not respond, used for client timeout test
        return;
      }
      if (req.url === '/truncate') {
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.write('12345678901234567890');
        res.end();
        return;
      }
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        res.writeHead(200, {
          'content-type': 'application/json',
          'set-cookie': ['c1=v1', 'c2=v2'],
        });
        res.end(JSON.stringify({ ok: true, receivedBody: body }));
      });
    });

    await new Promise<void>((resolve) => {
      localServer.listen(0, '127.0.0.1', () => {
        serverPort = (localServer.address() as any).port;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => localServer.close(() => resolve()));
  });

  it('identifies private, loopback, link-local, and public IPv4/IPv6 addresses and edge branches', () => {
    // Basic IPv4
    expect(isPrivateOrReservedIp('127.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('10.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('172.16.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('192.168.1.1')).toBe(true);
    expect(isPrivateOrReservedIp('169.254.169.254')).toBe(true);
    expect(isPrivateOrReservedIp('100.64.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('0.0.0.0')).toBe(true);
    expect(isPrivateOrReservedIp('8.8.8.8')).toBe(false);

    // Malformed IPv4 (parts length !== 4, non-digit, octet range)
    expect(isPrivateOrReservedIp('1.2.3')).toBe(true);
    expect(isPrivateOrReservedIp('1.2.3.4.5')).toBe(true);
    expect(isPrivateOrReservedIp('1.2.3.abc')).toBe(true);
    expect(isPrivateOrReservedIp('1.2.3.256')).toBe(true);
    expect(isPrivateOrReservedIp('1.2.3.-1')).toBe(true);

    // Reserved IPv4 ranges
    expect(isPrivateOrReservedIp('192.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('192.0.2.1')).toBe(true);
    expect(isPrivateOrReservedIp('198.18.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('198.19.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('198.51.100.1')).toBe(true);
    expect(isPrivateOrReservedIp('203.0.113.1')).toBe(true);
    expect(isPrivateOrReservedIp('224.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('240.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('255.255.255.255')).toBe(true);

    // Basic IPv6
    expect(isPrivateOrReservedIp('::')).toBe(true);
    expect(isPrivateOrReservedIp('::1')).toBe(true);
    expect(isPrivateOrReservedIp('fc00::1')).toBe(true);
    expect(isPrivateOrReservedIp('fe80::1')).toBe(true);
    expect(isPrivateOrReservedIp('fec0::1')).toBe(true);
    expect(isPrivateOrReservedIp('ff02::1')).toBe(true);
    expect(isPrivateOrReservedIp('2606:4700:4700::1111')).toBe(false);

    // Mapped IPv4
    expect(isPrivateOrReservedIp('::ffff:127.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('::ffff:8.8.8.8')).toBe(false);

    // Malformed IPv6
    expect(isPrivateOrReservedIp('1::2::3')).toBe(true); // multiple ::
    expect(isPrivateOrReservedIp('1:2:3:4:5:6:7')).toBe(true); // 7 groups without ::
    expect(isPrivateOrReservedIp('1:2:3:4:5:6:7:8::9')).toBe(true); // missing < 1
    expect(isPrivateOrReservedIp('1:2:3:xyz')).toBe(true); // invalid hex token
    expect(isPrivateOrReservedIp('1:192.168.1.1:2')).toBe(true); // embedded ipv4 not at end
    expect(isPrivateOrReservedIp('not-an-ip')).toBe(true);
    expect(isPrivateOrReservedIp('')).toBe(true);
  });

  it('blocks SSRF targets, invalid URLs, redirects, and handles valid fetches', async () => {
    const dnsPrivate = vi.fn(async () => [{ address: '127.0.0.1', family: 4 }]);
    const svcPrivate = new SafeFetchService();
    (svcPrivate as any).dnsLookup = dnsPrivate;

    await expect(svcPrivate.fetch('not-a-url')).rejects.toBeInstanceOf(BusinessException);
    await expect(svcPrivate.fetch('ftp://example.com/file')).rejects.toBeInstanceOf(BusinessException);
    await expect(svcPrivate.fetch('http://localhost/secret')).rejects.toBeInstanceOf(BusinessException);
    await expect(svcPrivate.fetch('https://internal.corp/api')).rejects.toBeInstanceOf(BusinessException);
    await expect(svcPrivate.fetch('http://user:pass@example.com/')).rejects.toBeInstanceOf(BusinessException);

    // Blocked hosts
    await expect(
      (svcPrivate as any).resolveAndPinTarget('https://evil.com/', { blockedHosts: ['evil.com'] }),
    ).rejects.toMatchObject({ code: ErrorCode.AI_SSRF_BLOCKED });

    // Allowed hosts wildcard matching and failure
    const allowedOpts = { allowedHosts: ['*.trusted.com', 'exact.com'] };
    await expect(
      (svcPrivate as any).resolveAndPinTarget('https://untrusted.com/', allowedOpts),
    ).rejects.toMatchObject({ code: ErrorCode.AI_SSRF_BLOCKED });

    const dnsPublic = vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]);
    (svcPrivate as any).dnsLookup = dnsPublic;
    const pinWildcard = await (svcPrivate as any).resolveAndPinTarget('https://sub.trusted.com/', allowedOpts);
    expect(pinWildcard.pinnedAddress).toBe('93.184.216.34');

    // Allowed ports failure
    await expect(
      (svcPrivate as any).resolveAndPinTarget('http://example.com:8080/', { allowedPorts: [80, 443] }),
    ).rejects.toMatchObject({ code: ErrorCode.AI_SSRF_BLOCKED });

    // Hostname that is already an IP address
    const pinPublicIp = await (svcPrivate as any).resolveAndPinTarget('http://93.184.216.34/', {});
    expect(pinPublicIp.pinnedAddress).toBe('93.184.216.34');
    expect(pinPublicIp.pinnedFamily).toBe(4);

    // Audit service recording on SSRF block
    const auditService = { recordBestEffort: vi.fn() };
    const svcAudit = new SafeFetchService(undefined, auditService as any);
    (svcAudit as any).dnsLookup = dnsPrivate;
    await expect(
      svcAudit.fetch('http://127.0.0.1/secret', { auditContext: { tenantId: 't1', memberId: 'm1' } }),
    ).rejects.toBeInstanceOf(BusinessException);
    expect(auditService.recordBestEffort).toHaveBeenCalled();

    // Aborted signal before request
    const svcPublic = new SafeFetchService();
    (svcPublic as any).dnsLookup = dnsPublic;
    const ac = new AbortController();
    ac.abort();
    await expect(svcPublic.fetch('https://example.com', { signal: ac.signal })).rejects.toBeInstanceOf(
      BusinessException,
    );

    // Redirect hop exhaustion
    let hopCount = 0;
    vi.spyOn(svcPublic as any, 'executePinnedHttpRequest').mockImplementation(async () => {
      hopCount++;
      return {
        status: 302,
        headers: { location: `https://example.com/hop${hopCount}` },
        body: Buffer.from(''),
        text: () => '',
        json: () => ({}),
      } as any;
    });
    await expect(svcPublic.fetch('https://example.com/start', { maxRedirects: 2 })).rejects.toMatchObject({
      code: ErrorCode.AI_SSRF_BLOCKED,
      message: 'Exceeded maximum redirect hops (2)',
    });

    // Cross-origin redirect stripping sensitive headers and 303 POST -> GET
    let receivedHeaders: any = null;
    let receivedMethod: any = null;
    vi.spyOn(svcPublic as any, 'executePinnedHttpRequest').mockImplementation(async (url, addr, fam, opts) => {
      receivedHeaders = opts.headers;
      receivedMethod = opts.method;
      if (opts.method === 'POST') {
        return {
          status: 303,
          headers: { location: 'https://other-domain.com/landing' },
          body: Buffer.from(''),
          text: () => '',
          json: () => ({}),
        } as any;
      }
      return {
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: Buffer.from('{"ok":true}'),
        text: () => '{"ok":true}',
        json: () => ({ ok: true }),
      } as any;
    });
    const redirectRes = await svcPublic.fetch('https://first.com/submit', {
      method: 'POST',
      body: 'foo=bar',
      headers: { authorization: 'Bearer 123', cookie: 'sid=1', 'custom-header': 'val' },
    });
    expect(redirectRes.status).toBe(200);
    expect(receivedMethod).toBe('GET');
    expect(receivedHeaders.authorization).toBeUndefined();
    expect(receivedHeaders.cookie).toBeUndefined();
    expect(receivedHeaders['custom-header']).toBe('val');
  });

  it('tests resolveDnsLookupCallback', () => {
    const svc = new SafeFetchService();
    const cb1 = vi.fn();
    (svc as any).resolveDnsLookupCallback('93.184.216.34', 4, cb1);
    expect(cb1).toHaveBeenCalledWith(null, '93.184.216.34', 4);

    const cbAll = vi.fn();
    (svc as any).resolveDnsLookupCallback('93.184.216.34', 4, { all: true }, cbAll);
    expect(cbAll).toHaveBeenCalledWith(null, [{ address: '93.184.216.34', family: 4 }]);

    const cbSingle = vi.fn();
    (svc as any).resolveDnsLookupCallback('93.184.216.34', 4, { all: false }, cbSingle);
    expect(cbSingle).toHaveBeenCalledWith(null, '93.184.216.34', 4);
  });

  it('tests executePinnedHttpRequest with real local server', async () => {
    const svc = new SafeFetchService();

    // 1. Pre-aborted signal
    const preAc = new AbortController();
    preAc.abort();
    await expect(
      (svc as any).executePinnedHttpRequest(
        new URL(`http://127.0.0.1:${serverPort}/`),
        '127.0.0.1',
        4,
        { method: 'GET', timeoutMs: 1000, maxResponseBytes: 1000, signal: preAc.signal },
      ),
    ).rejects.toMatchObject({ code: ErrorCode.AI_TOOL_EXECUTION_FAILED, message: 'SafeFetch request aborted by AbortSignal' });

    // 2. Real successful request with body and headers
    const resp = await (svc as any).executePinnedHttpRequest(
      new URL(`http://127.0.0.1:${serverPort}/echo`),
      '127.0.0.1',
      4,
      { method: 'POST', body: 'request_payload', timeoutMs: 3000, maxResponseBytes: 1000 },
    );
    expect(resp.status).toBe(200);
    expect(resp.statusText).toBe('OK');
    expect(resp.headers['set-cookie']).toBe('c1=v1, c2=v2');
    expect(resp.json()).toEqual({ ok: true, receivedBody: 'request_payload' });
    expect(resp.text()).toContain('request_payload');

    // 3. Truncate on maxResponseBytes
    const respTrunc = await (svc as any).executePinnedHttpRequest(
      new URL(`http://127.0.0.1:${serverPort}/truncate`),
      '127.0.0.1',
      4,
      { method: 'GET', timeoutMs: 3000, maxResponseBytes: 5, truncateOnMaxBytes: true },
    );
    expect(respTrunc.text()).toBe('12345');

    // 4. MaxResponseBytes exceeded without truncate
    await expect(
      (svc as any).executePinnedHttpRequest(
        new URL(`http://127.0.0.1:${serverPort}/truncate`),
        '127.0.0.1',
        4,
        { method: 'GET', timeoutMs: 3000, maxResponseBytes: 5, truncateOnMaxBytes: false },
      ),
    ).rejects.toMatchObject({ code: ErrorCode.AI_SSRF_BLOCKED });

    // 5. Request timeout
    await expect(
      (svc as any).executePinnedHttpRequest(
        new URL(`http://127.0.0.1:${serverPort}/hang`),
        '127.0.0.1',
        4,
        { method: 'GET', timeoutMs: 50, maxResponseBytes: 1000 },
      ),
    ).rejects.toThrow('timed out after 50ms');

    // 6. Request error on invalid/closed port
    await expect(
      (svc as any).executePinnedHttpRequest(
        new URL('http://127.0.0.1:59999/'),
        '127.0.0.1',
        4,
        { method: 'GET', timeoutMs: 1000, maxResponseBytes: 1000 },
      ),
    ).rejects.toThrow();

    // 7. In-flight abort signal
    const inflightAc = new AbortController();
    const pInflight = (svc as any).executePinnedHttpRequest(
      new URL(`http://127.0.0.1:${serverPort}/hang`),
      '127.0.0.1',
      4,
      { method: 'GET', timeoutMs: 3000, maxResponseBytes: 1000, signal: inflightAc.signal },
    );
    setTimeout(() => inflightAc.abort(), 20);
    await expect(pInflight).rejects.toMatchObject({ code: ErrorCode.AI_TOOL_EXECUTION_FAILED });
  });

  it('covers all remaining configuration, redirect, DNS, and HTTP edge branches', async () => {
    // 1. IPv6 without :: (8 groups)
    expect(isPrivateOrReservedIp('2001:0db8:0000:0000:0000:0000:0000:0001')).toBe(false);
    expect(isPrivateOrReservedIp('0000:0000:0000:0000:0000:0000:0000:0000')).toBe(true);
    expect(isPrivateOrReservedIp('0000:0000:0000:0000:0000:0000:0000:0001')).toBe(true);
    // IPv4-mapped IPv6 ranges
    expect(isPrivateOrReservedIp('::ffff:10.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('::ffff:100.64.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('::ffff:169.254.1.1')).toBe(true);
    expect(isPrivateOrReservedIp('::ffff:172.16.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('::ffff:192.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('::ffff:192.0.2.1')).toBe(true);
    expect(isPrivateOrReservedIp('::ffff:192.168.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('::ffff:198.18.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('::ffff:198.51.100.1')).toBe(true);
    expect(isPrivateOrReservedIp('::ffff:203.0.113.1')).toBe(true);
    expect(isPrivateOrReservedIp('::ffff:224.0.0.1')).toBe(true);

    // 2. setDnsLookup and empty DNS results
    const svc = new SafeFetchService();
    svc.setDnsLookup(async () => []);
    await expect(svc.fetch('http://example.com')).rejects.toMatchObject({
      code: ErrorCode.AI_SSRF_BLOCKED,
      message: expect.stringContaining('DNS resolution returned no addresses'),
    });

    // 3. DNS returning resolved with family 0 (fallback to net.isIP)
    svc.setDnsLookup(async () => [{ address: '93.184.216.34', family: 0 }]);
    const target = await (svc as any).resolveAndPinTarget('http://example.com', {});
    expect(target.pinnedFamily).toBe(4);

    // 4. Fallback to securityConfig options
    const configuredSvc = new SafeFetchService({
      safeFetch: {
        blockedHosts: ['blocked-config.com'],
        allowedHosts: ['allowed-config.com'],
        allowedPorts: [80, 8080],
        maxRedirects: 1,
        timeoutMs: 1500,
        maxResponseBytes: 500,
      },
    } as any);
    // Blocked by config
    await expect(
      (configuredSvc as any).resolveAndPinTarget('http://blocked-config.com', {}),
    ).rejects.toMatchObject({ code: ErrorCode.AI_SSRF_BLOCKED });
    // Not in allowedHosts by config
    await expect(
      (configuredSvc as any).resolveAndPinTarget('http://other.com', {}),
    ).rejects.toMatchObject({ code: ErrorCode.AI_SSRF_BLOCKED });
    // Allowed by config and reaches allowedPorts & options fallback
    configuredSvc.setDnsLookup(async () => [{ address: '93.184.216.34', family: 4 }]);
    const pinConf = await (configuredSvc as any).resolveAndPinTarget('http://allowed-config.com:8080', {});
    expect(pinConf.pinnedAddress).toBe('93.184.216.34');
    vi.spyOn(configuredSvc as any, 'executePinnedHttpRequest').mockResolvedValueOnce({
      status: 200,
      headers: {},
      body: Buffer.from('ok'),
      text: () => 'ok',
      json: () => ({ ok: true }),
    } as any);
    const confRes = await configuredSvc.fetch('http://allowed-config.com:8080');
    expect(confRes.status).toBe(200);

    // 5. Redirect when headers is undefined (stripSensitiveHeaders(undefined))
    const redirectSvc = new SafeFetchService();
    redirectSvc.setDnsLookup(async () => [{ address: '93.184.216.34', family: 4 }]);
    let callIdx = 0;
    vi.spyOn(redirectSvc as any, 'executePinnedHttpRequest').mockImplementation(async () => {
      callIdx++;
      if (callIdx === 1) {
        return {
          status: 302,
          headers: { location: 'http://other-domain.com/landing' },
          body: Buffer.from(''),
          text: () => '',
          json: () => ({}),
        } as any;
      }
      return {
        status: 200,
        headers: {},
        body: Buffer.from('done'),
        text: () => 'done',
        json: () => ({}),
      } as any;
    });
    const resNoHeaders = await redirectSvc.fetch('http://first.com/page');
    expect(resNoHeaders.status).toBe(200);

    // 6. Abort signal inside redirect loop (hop >= 1)
    const abortAc = new AbortController();
    let hopNum = 0;
    vi.spyOn(redirectSvc as any, 'executePinnedHttpRequest').mockImplementation(async () => {
      hopNum++;
      if (hopNum === 1) {
        abortAc.abort();
        return {
          status: 302,
          headers: { location: 'http://first.com/hop2' },
          body: Buffer.from(''),
          text: () => '',
          json: () => ({}),
        } as any;
      }
      return { status: 200, headers: {}, body: Buffer.from(''), text: () => '', json: () => ({}) } as any;
    });
    await expect(redirectSvc.fetch('http://first.com/start', { signal: abortAc.signal })).rejects.toMatchObject({
      code: ErrorCode.AI_TOOL_EXECUTION_FAILED,
      message: 'SafeFetch request aborted by AbortSignal',
    });

    // 7. HTTPS protocol branch in default lib and lookup callback on domain URL
    const httpsMockSvc = new SafeFetchService();
    const abortAcHttps = new AbortController();
    abortAcHttps.abort();
    await expect(
      (httpsMockSvc as any).executePinnedHttpRequest(
        new URL('https://example.com/api'),
        '93.184.216.34',
        4,
        { method: 'GET', timeoutMs: 1000, maxResponseBytes: 100, signal: abortAcHttps.signal },
      ),
    ).rejects.toMatchObject({ code: ErrorCode.AI_TOOL_EXECUTION_FAILED });

    // Call with domain name so Node http.request invokes lookup: callback
    const lookupDomainRes = await (httpsMockSvc as any).executePinnedHttpRequest(
      new URL(`http://local.test:${serverPort}/echo`),
      '127.0.0.1',
      4,
      { method: 'GET', timeoutMs: 1000, maxResponseBytes: 100 },
    );
    expect(lookupDomainRes.status).toBe(200);

    // 8. Event listener branches when settled is true
    // Simulate events on a fake req/res to exercise all settled guards
    const fakeEventsSvc = new SafeFetchService();
    const EventEmitter = (await import('node:events')).EventEmitter;
    const fakeReq = new EventEmitter() as any;
    fakeReq.destroy = vi.fn();
    fakeReq.write = vi.fn();
    fakeReq.end = vi.fn();
    const fakeRes = new EventEmitter() as any;
    fakeRes.statusCode = 200;
    fakeRes.statusMessage = 'OK';
    fakeRes.headers = { 'x-test': undefined, 'x-multi': ['a', 'b'] };

    const fakeLib = {
      request: (_url: any, _opts: any, cb: any) => {
        setTimeout(() => {
          cb(fakeRes);
          // Fire data
          fakeRes.emit('data', Buffer.from('hello'));
          // Fire data again after exceeding limit to trigger settled guard
          fakeRes.emit('data', Buffer.from('world'));
          // Fire timeout after settled
          fakeReq.emit('timeout');
          // Fire error after settled
          fakeReq.emit('error', new Error('late error'));
          // Fire abort after settled
          testAbortController.abort();
          fakeRes.emit('end');
        }, 10);
        return fakeReq;
      },
    };

    const testAbortController = new AbortController();
    await expect(
      (fakeEventsSvc as any).executePinnedHttpRequest(
        new URL('https://example.com/api'),
        '93.184.216.34',
        4,
        {
          method: 'GET',
          timeoutMs: 1000,
          maxResponseBytes: 2, // Exceeds on 'hello' (5 bytes), causing settled = true
          signal: testAbortController.signal,
        },
        fakeLib,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.AI_SSRF_BLOCKED });
  });
});
