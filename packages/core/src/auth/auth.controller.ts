import {
  Controller,
  Post,
  Get,
  Body,
  Req,
  Res,
  UseGuards,
  HttpCode,
  HttpStatus,
  Optional,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { BusinessException } from '@supertoolmarket/admin-common';
import { getCurrentSecurityContext, runWithSecurityContext } from '../database/internal-security-context.js';
import { AuthService } from './auth.service.js';
import { PermissionService } from './permission.service.js';
import { MenuLayoutService } from './menu-layout.service.js';
import { MfaService } from './mfa.service.js';
import { RateLimiterService } from './rate-limiter.service.js';
import { SudoService } from './sudo.service.js';
import { ComplianceService } from './compliance.service.js';
import {
  RegisterDto,
  LoginDto,
  MfaLoginDto,
  SelectTenantDto,
  SwitchTenantDto,
  ChangePasswordDto,
  CreateTenantDto,
  MfaCodeDto,
} from './dto/auth.dto.js';
import { JwtAuthGuard } from './jwt-auth.guard.js';
import { CurrentUser } from './current-user.decorator.js';
import { Public } from './public.decorator.js';
import {
  CORE_RUNTIME_BUILD_TIME,
  CORE_RUNTIME_GIT_SHA,
  CORE_RUNTIME_PACKAGE,
  CORE_RUNTIME_VERSION,
} from '../runtime-version.generated.js';
import type { RequestContext } from './types.js';
import type { SessionMeta } from './session.service.js';

function refreshCookieName(): string {
  return process.env.REFRESH_COOKIE_NAME || 'admin2_refreshToken';
}

function isSecureCookieRequest(req?: Request): boolean {
  if (process.env.COOKIE_SECURE === 'true') return true;
  if (process.env.COOKIE_SECURE === 'false') return false;
  if (!req) return process.env.NODE_ENV === 'production';
  if (req.secure) return true;
  const forwardedProto = String(req.headers?.['x-forwarded-proto'] || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  return forwardedProto === 'https';
}

function refreshCookieOptions(req?: Request) {
  return {
    httpOnly: true,
    secure: isSecureCookieRequest(req),
    sameSite: 'lax' as const,
    path: '/api/auth',
    maxAge: 7 * 24 * 60 * 60 * 1000,
  };
}

function reqMeta(req: Request): SessionMeta {
  return {
    ip: req.ip || req.socket?.remoteAddress || 'unknown',
    userAgent: req.headers['user-agent'] as string | undefined,
  };
}

@Controller('auth')
export class AuthController {
  readonly #auth: AuthService;
  readonly #permissions: PermissionService;
  readonly #mfa?: MfaService;
  readonly #rateLimiter?: RateLimiterService;
  readonly #menuLayout?: MenuLayoutService;
  readonly #sudo?: SudoService;
  readonly #compliance?: ComplianceService;

  constructor(
    auth: AuthService,
    permissions: PermissionService,
    @Optional() mfa?: MfaService,
    @Optional() rateLimiter?: RateLimiterService,
    @Optional() menuLayout?: MenuLayoutService,
    @Optional() sudo?: SudoService,
    @Optional() compliance?: ComplianceService,
  ) {
    this.#auth = auth;
    this.#permissions = permissions;
    this.#mfa = mfa;
    this.#rateLimiter = rateLimiter;
    this.#menuLayout = menuLayout;
    this.#sudo = sudo;
    this.#compliance = compliance;
  }

  @Public()
  @Post('register')
  async register(@Body() dto: RegisterDto) {
    return this.#auth.register(dto);
  }

  @Public()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  async login(@Body() dto: LoginDto, @Req() req: Request) {
    return this.#auth.login(dto, reqMeta(req));
  }

  @Public()
  @Post('login/mfa')
  @HttpCode(HttpStatus.OK)
  async loginMfa(@Body() dto: MfaLoginDto, @Req() req: Request) {
    return this.#auth.verifyLoginMfa(dto.mfaToken, dto.code, reqMeta(req));
  }

  @UseGuards(JwtAuthGuard)
  @Get('tenants')
  async tenants(@CurrentUser() user: RequestContext) {
    const current = getCurrentSecurityContext();
    if (!current || !current.accountId || current.accountId !== user?.accountId) {
      throw new BusinessException('UNAUTHORIZED', '未授权或伪造的主体请求');
    }
    if (user.passwordResetRequired) {
      throw new BusinessException('FORBIDDEN', '首次登录必须修改初始密码后才能进入租户');
    }
    return this.#auth.listTenants(user.accountId);
  }

  @UseGuards(JwtAuthGuard)
  @Post('select-tenant')
  async selectTenant(
    @CurrentUser() user: RequestContext,
    @Body() dto: SelectTenantDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const current = getCurrentSecurityContext();
    if (!current || !current.accountId || current.accountId !== user?.accountId) {
      throw new BusinessException('UNAUTHORIZED', '未授权或伪造的主体请求');
    }
    if (user.passwordResetRequired) {
      throw new BusinessException('FORBIDDEN', '首次登录必须修改初始密码后才能进入租户');
    }
    const r = await this.#auth.enterTenant(user.accountId, dto.tenantId, reqMeta(req));
    res.cookie(refreshCookieName(), r.refreshToken, refreshCookieOptions(req));
    const perms = await runWithSecurityContext(
      {
        accountId: user.accountId,
        tenantId: dto.tenantId,
        membershipId: r.member?.id,
        sessionId: r.sessionId,
        isPlatformOperator: !!user.isPlatformOperator,
        tokenType: 'access',
      },
      () => r.member ? this.#permissions.getMemberPermissions(r.member.id, dto.tenantId) : this.#permissions.getPlatformMaintenancePermissions(r.sudoActive),
    );
    const menuLayout = this.#menuLayout
      ? await this.#menuLayout.getLayoutForTenant(dto.tenantId)
      : { overrides: [], disabledCodes: [] };
    return {
      accessToken: r.accessToken,
      isPlatformOperator: !!user.isPlatformOperator,
      member: r.member,
      platformMaintenance: r.platformMaintenance,
      sudoActive: r.sudoActive,
      sudoExpiresAt: r.sudoExpiresAt,
      tenant: r.tenant,
      roles: perms.roles,
      tenantIsSuperAdmin: Boolean(perms.tenantIsSuperAdmin),
      permissions: perms.permissions,
      dataScope: perms.dataScope,
      fieldModes: perms.fieldModes,
      menuLayout,
    };
  }

  @UseGuards(JwtAuthGuard)
  @Post('switch-tenant')
  async switchTenant(
    @CurrentUser() user: RequestContext,
    @Body() dto: SwitchTenantDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const current = getCurrentSecurityContext();
    if (!current || !current.accountId || current.accountId !== user?.accountId) {
      throw new BusinessException('UNAUTHORIZED', '未授权或伪造的主体请求');
    }
    if (user.passwordResetRequired) {
      throw new BusinessException('FORBIDDEN', '首次登录必须修改初始密码后才能进入租户');
    }
    const oldRefreshToken = req.cookies?.[refreshCookieName()];
    const r = await this.#auth.enterTenant(user.accountId, dto.tenantId, reqMeta(req));
    if (oldRefreshToken) {
      await this.#auth.logout(oldRefreshToken, reqMeta(req), 'switch_tenant');
    }
    res.cookie(refreshCookieName(), r.refreshToken, refreshCookieOptions(req));
    const perms = await runWithSecurityContext(
      {
        accountId: user.accountId,
        tenantId: dto.tenantId,
        membershipId: r.member?.id,
        sessionId: r.sessionId,
        isPlatformOperator: !!user.isPlatformOperator,
        tokenType: 'access',
      },
      () => r.member ? this.#permissions.getMemberPermissions(r.member.id, dto.tenantId) : this.#permissions.getPlatformMaintenancePermissions(r.sudoActive),
    );
    const menuLayout = this.#menuLayout
      ? await this.#menuLayout.getLayoutForTenant(dto.tenantId)
      : { overrides: [], disabledCodes: [] };
    return {
      accessToken: r.accessToken,
      isPlatformOperator: !!user.isPlatformOperator,
      member: r.member,
      platformMaintenance: r.platformMaintenance,
      sudoActive: r.sudoActive,
      sudoExpiresAt: r.sudoExpiresAt,
      tenant: r.tenant,
      roles: perms.roles,
      tenantIsSuperAdmin: Boolean(perms.tenantIsSuperAdmin),
      permissions: perms.permissions,
      dataScope: perms.dataScope,
      fieldModes: perms.fieldModes,
      menuLayout,
    };
  }

  @Public()
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const r = await this.#auth.refresh(req.cookies?.[refreshCookieName()], reqMeta(req));
    res.cookie(refreshCookieName(), r.refreshToken, refreshCookieOptions(req));
    return { accessToken: r.accessToken };
  }

  @Public()
  @Post('logout')
  @HttpCode(HttpStatus.OK)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.#auth.logout(req.cookies?.[refreshCookieName()], reqMeta(req));
    res.clearCookie(refreshCookieName(), { path: '/api/auth' });
    return null;
  }

  @UseGuards(JwtAuthGuard)
  @Get('me')
  async me(@CurrentUser() user: RequestContext) {
    const current = getCurrentSecurityContext();
    if (!current || !current.accountId || current.accountId !== user?.accountId) {
      throw new BusinessException('UNAUTHORIZED', '未授权或伪造的主体请求');
    }
    if (user?.tenantId !== current.tenantId) {
      throw new BusinessException('FORBIDDEN', '主体租户不匹配，禁止越权查询其他租户资料');
    }
    return this.#auth.me(user);
  }

  @UseGuards(JwtAuthGuard)
  @Get('my-permissions')
  async myPermissions(@CurrentUser() user: RequestContext) {
    if (user?.passwordResetRequired) {
      throw new BusinessException('FORBIDDEN', '首次登录必须修改初始密码后才能查看权限清单', 403);
    }
    if (!user?.tenantId && !user?.isPlatformOperator) {
      throw new BusinessException('FORBIDDEN', '未选择租户上下文，无法获取权限清单', 403);
    }
    let nativeOnly = false;
    if (user?.isPlatformOperator && user?.tenantId && this.#sudo) {
      const isSys = await (this.#permissions as any)?.isSystemTenant?.(user.tenantId);
      const elevationRequired = this.#compliance?.getConfig().superAdmin.elevationRequired ?? true;
      if (!isSys && elevationRequired) {
        const activeSudo = await this.#sudo.getActiveSession(user.accountId, user.tenantId);
        if (!activeSudo) {
          nativeOnly = true;
        }
      }
    }
    if (user.platformMaintenance) {
      const allowed = new Set(this.#permissions.getPlatformMaintenancePermissions(Boolean(user.sudoActive)).permissions);
      const list = await this.#permissions.getMyPermissions(undefined, user.tenantId, true);
      return nativeOnly ? [] : list.filter(p => allowed.has(p.code));
    }
    return this.#permissions.getMyPermissions(
      user.membershipId,
      user.tenantId,
      !!user.isPlatformOperator,
      nativeOnly ? { nativeOnly: true } : undefined,
    );
  }

  @UseGuards(JwtAuthGuard)
  @Post('change-password')
  async changePassword(@CurrentUser() user: RequestContext, @Body() dto: ChangePasswordDto) {
    const current = getCurrentSecurityContext();
    if (!current || !current.accountId || current.accountId !== user?.accountId) {
      throw new BusinessException('UNAUTHORIZED', '未授权或伪造的主体请求');
    }
    return this.#auth.changePassword(user.accountId, dto.newPassword);
  }

  @UseGuards(JwtAuthGuard)
  @Post('identities/update')
  async updateSelfIdentifiers(
    @CurrentUser() user: RequestContext,
    @Body() dto: { currentPassword: string; phone?: string | null; email?: string | null },
  ) {
    const current = getCurrentSecurityContext();
    if (!current || !current.accountId || current.accountId !== user?.accountId) {
      throw new BusinessException('UNAUTHORIZED', '未授权或伪造的主体请求');
    }
    return this.#auth.updateSelfIdentifiers(user.accountId, dto);
  }

  @UseGuards(JwtAuthGuard)
  @Post('verify-credential-upgrade')
  async verifyCredentialUpgrade(
    @CurrentUser() user: RequestContext,
    @Body() dto: { currentPassword: string; newPassword?: string; tenantId?: string },
  ) {
    const current = getCurrentSecurityContext();
    if (!current || !current.accountId || current.accountId !== user?.accountId) {
      throw new BusinessException('UNAUTHORIZED', '未授权或伪造的主体请求');
    }
    const tenantId = dto.tenantId || user?.tenantId;
    if (!tenantId) {
      throw new BusinessException('BAD_REQUEST', '目标租户 ID 不可为空');
    }
    return this.#auth.verifyCredentialUpgrade(user.accountId, tenantId, dto);
  }

  @UseGuards(JwtAuthGuard)
  @Post('tenants')
  async createTenant(
    @CurrentUser() user: RequestContext,
    @Body() dto: CreateTenantDto,
  ) {
    const current = getCurrentSecurityContext();
    if (!current?.isPlatformOperator) {
      throw new BusinessException('FORBIDDEN', '非平台运营严禁创建租户与初始化管理员', 403);
    }
    if (user?.passwordResetRequired) {
      throw new BusinessException('FORBIDDEN', '首次登录或待改密状态严禁执行租户创建操作，必须先修改密码', {
        httpStatus: 403,
        subCode: 'PASSWORD_RESET_REQUIRED',
      });
    }
    return this.#auth.createTenantWithAdmin(dto);
  }

  @UseGuards(JwtAuthGuard)
  @Get('mfa/status')
  async mfaStatus(@CurrentUser() user: RequestContext) {
    if (!this.#mfa) throw new BusinessException('INTERNAL_ERROR', 'MFA 服务未启用', 500);
    return this.#mfa.status(user.accountId);
  }

  @UseGuards(JwtAuthGuard)
  @Post('mfa/setup')
  async mfaSetup(@CurrentUser() user: RequestContext) {
    if (user.passwordResetRequired) {
      throw new BusinessException('FORBIDDEN', '首次登录必须修改初始密码后才能操作两步验证', 403);
    }
    if (!this.#mfa) throw new BusinessException('INTERNAL_ERROR', 'MFA 服务未启用', 500);
    const meData = await this.#auth.me(user);
    const label =
      (meData.account as { displayName?: string | null })?.displayName ?? user.accountId;
    return this.#mfa.setup(user.accountId, label);
  }

  @UseGuards(JwtAuthGuard)
  @Post('mfa/enable')
  async mfaEnable(
    @CurrentUser() user: RequestContext,
    @Body() dto: MfaCodeDto,
    @Req() req: Request,
  ) {
    if (user.passwordResetRequired) {
      throw new BusinessException('FORBIDDEN', '首次登录必须修改初始密码后才能操作两步验证', 403);
    }
    if (!this.#mfa) throw new BusinessException('INTERNAL_ERROR', 'MFA 服务未启用', 500);
    const mfaKey = `mfa:${user.accountId}`;
    const ip = req.ip || req.socket?.remoteAddress || null;
    await this.#rateLimiter?.checkLimitAsync?.(mfaKey, ip);
    try {
      const res = await this.#mfa.enable(user.accountId, dto.code);
      await this.#rateLimiter?.clearFailureAsync?.(mfaKey, ip);
      return res;
    } catch (err) {
      await this.#rateLimiter?.recordFailureAsync?.(mfaKey, ip, user.accountId);
      throw err;
    }
  }

  @UseGuards(JwtAuthGuard)
  @Post('mfa/disable')
  async mfaDisable(
    @CurrentUser() user: RequestContext,
    @Body() dto: MfaCodeDto,
    @Req() req: Request,
  ) {
    if (user.passwordResetRequired) {
      throw new BusinessException('FORBIDDEN', '首次登录必须修改初始密码后才能操作两步验证', 403);
    }
    if (!this.#mfa) throw new BusinessException('INTERNAL_ERROR', 'MFA 服务未启用', 500);
    const mfaKey = `mfa:${user.accountId}`;
    const ip = req.ip || req.socket?.remoteAddress || null;
    await this.#rateLimiter?.checkLimitAsync?.(mfaKey, ip);
    try {
      const res = await this.#mfa.disable(user.accountId, dto.code);
      await this.#rateLimiter?.clearFailureAsync?.(mfaKey, ip);
      return res;
    } catch (err) {
      await this.#rateLimiter?.recordFailureAsync?.(mfaKey, ip, user.accountId);
      throw err;
    }
  }

  @UseGuards(JwtAuthGuard)
  @Get('runtime-version')
  getRuntimeVersion(@Res({ passthrough: true }) res: Response) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    return {
      package: CORE_RUNTIME_PACKAGE,
      version: CORE_RUNTIME_VERSION,
      gitSha: CORE_RUNTIME_GIT_SHA,
      buildTime: CORE_RUNTIME_BUILD_TIME,
    };
  }
}
