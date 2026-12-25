import { Controller, Get, NotFoundException, Param, Res } from '@nestjs/common';
import { Public } from '@supertoolmarket/admin-core';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import type { Response } from 'express';

const WC_ASSET_FILENAME_RE = /^stm-bpmn-wc[a-zA-Z0-9._-]*\.(js|css|eot|svg|woff2?|ttf|d\.ts)$/;

const MIME_TYPES: Record<string, string> = {
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.eot': 'application/vnd.ms-fontobject',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.ts': 'text/plain; charset=utf-8',
};

let cachedDistDir: string | null = null;

function resolveWcDistDir(): string {
  if (cachedDistDir) return cachedDistDir;
  const envDir = process.env.BPMN_WC_DIST_DIR?.trim();
  if (envDir) {
    const resolvedEnvDir = path.resolve(envDir);
    if (existsSync(resolvedEnvDir) && statSync(resolvedEnvDir).isDirectory()) {
      cachedDistDir = resolvedEnvDir;
      return cachedDistDir;
    }
  }
  const require = createRequire(import.meta.url);
  const wcEntryPath = require.resolve('@supertoolmarket/bpmn2-ui/wc');
  cachedDistDir = path.dirname(wcEntryPath);
  return cachedDistDir;
}

/**
 * Serves prebuilt @supertoolmarket/bpmn2-ui Web Component assets from node_modules
 * so host apps never need to vendor static WC bundles into their git repositories.
 */
@Controller('bpmn/wc')
@Public()
export class WcAssetsController {
  @Get('licensing-config')
  getLicensingConfig(): { offlineLicense: string | null; licenseKey: string | null; gateUrl: string | null } {
    const licenseKey = process.env.STM_LICENSE_KEY?.trim() || null;
    const gateUrl = process.env.STM_GATEWAY_URL?.trim() || (licenseKey ? 'https://supertoolmarket.com' : null);
    const raw = process.env.BPMN_OFFLINE_LICENSE?.trim();
    if (!raw) {
      return { offlineLicense: null, licenseKey, gateUrl };
    }
    if (raw.startsWith('{')) {
      return { offlineLicense: raw, licenseKey, gateUrl };
    }
    const resolved = path.resolve(raw);
    if (existsSync(resolved) && statSync(resolved).isFile()) {
      return { offlineLicense: readFileSync(resolved, 'utf8'), licenseKey, gateUrl };
    }
    return { offlineLicense: null, licenseKey, gateUrl };
  }

  @Get(':filename')
  serveAsset(@Param('filename') filename: string, @Res() res: Response): void {
    if (!WC_ASSET_FILENAME_RE.test(filename)) {
      throw new NotFoundException('Invalid WC asset filename');
    }

    const distDir = resolveWcDistDir();
    const filePath = path.resolve(distDir, filename);
    if (!filePath.startsWith(distDir + path.sep) || !existsSync(filePath) || !statSync(filePath).isFile()) {
      throw new NotFoundException(`WC asset not found: ${filename}`);
    }

    const ext = path.extname(filename).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const isDev = process.env.NODE_ENV !== 'production';
    const body = readFileSync(filePath);

    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Length', body.byteLength);
    res.setHeader('Cache-Control', isDev ? 'no-cache' : 'public, max-age=3600');
    res.send(body);
  }
}
