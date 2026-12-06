import {
  Injectable,
  type CanActivate,
  type ExecutionContext,
  Logger,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Reflector } from '@nestjs/core';
import { BusinessException } from '@stm/admin-common';
import { ApiKeyService } from './api-key.service.js';
import { ApiKeyRateLimiterService } from './api-key-rate-limiter.service.js';
import { API_KEY_SCOPES_KEY } from './api-key-scope.decorator.js';

function ipToInt(ip: string): number {
  return ip.split('.').reduce((acc, octet) => ((acc << 8) + parseInt(octet, 10)) >>> 0, 0);
}

function matchesCidr(ip: string, cidr: string): boolean {
  const [range, bitsStr] = cidr.split('/');
  const bits = parseInt(bitsStr, 10);
  if (isNaN(bits) || bits < 0 || bits > 32) return false;

  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return (ipToInt(ip) & mask) === (ipToInt(range) & mask);
}

function isIpInWhitelist(clientIp: string, allowIps: string[]): boolean {
  // 标准化客户端 IP（剥离 IPv6 映射前缀 ::ffff:）
  const cleanIp = clientIp.replace(/^::ffff:/, '');

  for (const entry of allowIps) {
    const trimmed = entry.trim();
    if (trimmed === cleanIp) return true;
    if (trimmed.includes('/') && matchesCidr(cleanIp, trimmed)) return true;
  }
  return false;
}

@Injectable()
export class ApiTokenAuthGuard implements CanActivate {
  private readonly logger = new Logger(ApiTokenAuthGuard.name);

  constructor(
    private readonly apiKeyService: ApiKeyService,
    private readonly rateLimiter: ApiKeyRateLimiterService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest();
    const authHeader = req.headers['authorization'];

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new BusinessException('UNAUTHORIZED', '缺少或非法的 Authorization Bearer 访问令牌', 401);
    }

    const tokenString = authHeader.slice(7).trim();
    if (!tokenString) {
      throw new BusinessException('UNAUTHORIZED', '令牌内容为空', 401);
    }

    // 1. 调用受控函数核验 Token 有效性并解析主体（权威携带租户、应用、白名单与限流配置）
    const principal = await this.apiKeyService.authenticateToken(tokenString);

    // 2. IP 白名单校验（使用 Express trust proxy 安全计算出的 req.ip，严禁手动信任未校验的 x-forwarded-for，防止伪造绕过）
    const rawIp = req.ip || req.socket?.remoteAddress || '127.0.0.1';
    const clientIp = rawIp.replace(/^::ffff:/, '');

    const allowIps = principal.allowIps || [];
    if (allowIps.length > 0) {
      if (!isIpInWhitelist(clientIp, allowIps)) {
        throw new BusinessException('FORBIDDEN', `客户端 IP「${clientIp}」不在开放应用允许白名单内`, 403);
      }
    }

    // 3. 细粒度 Scope 校验
    const requiredScopes = this.reflector.getAllAndOverride<string[]>(API_KEY_SCOPES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (requiredScopes && requiredScopes.length > 0) {
      const appScopes = new Set(principal.scopes || []);
      const missingScopes = requiredScopes.filter((s) => !appScopes.has(s));
      if (missingScopes.length > 0) {
        throw new BusinessException(
          'INSUFFICIENT_SCOPE',
          `当前开放应用缺少必需的 Scope 权限: [${missingScopes.join(', ')}]`,
          403,
        );
      }
    }

    // 4. 持久化分钟级滑动窗口原子限流（由数据库权威凭证 Token Hash 校验与计数，杜绝调用方伪造）
    const tokenHash = createHash('sha256').update(tokenString).digest('hex');
    await this.rateLimiter.checkRateLimit(tokenHash);

    // 5. 挂载主体至请求对象，供后续拦截器注入安全上下文
    req.user = principal;
    return true;
  }
}
