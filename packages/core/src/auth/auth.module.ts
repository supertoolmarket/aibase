import { Module, DynamicModule, Global } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR, APP_FILTER } from '@nestjs/core';
import { PassportModule } from '@nestjs/passport';
import { KernelDatabaseModule } from '../database/kernel-database.module.js';
import { AuthService } from './auth.service.js';
import { AuthController } from './auth.controller.js';
import { RolesService } from './roles.service.js';
import { RolesController } from './roles.controller.js';
import { MembersService } from './members.service.js';
import { MemberQueryService } from './member-query.service.js';
import { MembersController } from './members.controller.js';
import { SettingsService } from './settings.service.js';
import { SettingsController } from './settings.controller.js';
import { SessionService } from './session.service.js';
import { JwtStrategy } from './jwt.strategy.js';
import { RateLimiterService } from './rate-limiter.service.js';
import { PermissionService } from './permission.service.js';
import { PermissionRegistry, defaultPermissionRegistry } from './permission-registry.js';
import { PluginExtensionService, defaultPluginExtensionService } from '../database/plugin-extension.service.js';
import { KernelSpiRegistry } from './kernel-spi.registry.js';
import { JwtAuthGuard } from './jwt-auth.guard.js';
import { PermissionGuard } from './permission.guard.js';
import { PlatformGuard } from './platform.guard.js';
import { PlatformOperatorGuard } from './platform-operator.guard.js';
import { InstanceOperatorGuard } from './instance-operator.guard.js';
import { SecurityContextInterceptor } from './security-context.interceptor.js';
import { BusinessExceptionFilter } from './business-exception.filter.js';
import { ExceptionListenerRegistry } from './exception-listener.registry.js';
import { ComplianceService } from './compliance.service.js';
import { ComplianceController } from './compliance.controller.js';
import { MfaService } from './mfa.service.js';
import { LoginThrottleService } from './login-throttle.service.js';
import { PlatformSettingsController } from './platform-settings.controller.js';
import { SessionAdminService } from './session-admin.service.js';
import { SessionAdminController } from './session-admin.controller.js';
import { SudoService } from './sudo.service.js';
import { SudoController } from './sudo.controller.js';
import { MenuLayoutService } from './menu-layout.service.js';
import { MenuLayoutController } from './menu-layout.controller.js';
import { DataScopeService } from './data-scope.service.js';
import { SetupService } from './setup.service.js';
import { SetupController } from './setup.controller.js';

export interface AuthModuleOptions {
  permissionRegistry?: PermissionRegistry;
  pluginExtensionService?: PluginExtensionService;
  kernelSpiRegistry?: KernelSpiRegistry;
}

@Global()
@Module({
  imports: [
    KernelDatabaseModule,
    PassportModule.register({ defaultStrategy: 'jwt' }),
  ],
  controllers: [
    AuthController,
    RolesController,
    MembersController,
    SettingsController,
    ComplianceController,
    PlatformSettingsController,
    SessionAdminController,
    SudoController,
    MenuLayoutController,
    SetupController,
  ],
  providers: [
    AuthService,
    RolesService,
    MembersService,
    MemberQueryService,
    SettingsService,
    SessionService,
    SessionAdminService,
    SudoService,
    MenuLayoutService,
    DataScopeService,
    SetupService,
    JwtStrategy,
    RateLimiterService,
    LoginThrottleService,
    ComplianceService,
    MfaService,
    PermissionService,
    {
      provide: PermissionRegistry,
      useValue: defaultPermissionRegistry,
    },
    {
      provide: PluginExtensionService,
      useValue: defaultPluginExtensionService,
    },
    {
      provide: KernelSpiRegistry,
      useFactory: () => new KernelSpiRegistry(),
    },
    JwtAuthGuard,
    PermissionGuard,
    PlatformGuard,
    PlatformOperatorGuard,
    InstanceOperatorGuard,
    BusinessExceptionFilter,
    ExceptionListenerRegistry,
    {
      provide: APP_FILTER,
      useClass: BusinessExceptionFilter,
    },
    {
      provide: APP_GUARD,
      useClass: JwtAuthGuard,
    },
    {
      provide: APP_GUARD,
      useClass: PermissionGuard,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: SecurityContextInterceptor,
    },
  ],
  exports: [
    AuthService,
    RolesService,
    MembersService,
    MemberQueryService,
    SettingsService,
    SessionService,
    SessionAdminService,
    SudoService,
    MenuLayoutService,
    DataScopeService,
    SetupService,
    ComplianceService,
    MfaService,
    LoginThrottleService,
    PermissionService,
    PermissionRegistry,
    PluginExtensionService,
    KernelSpiRegistry,
    JwtAuthGuard,
    PermissionGuard,
    PlatformGuard,
    PlatformOperatorGuard,
    InstanceOperatorGuard,
    RateLimiterService,
    BusinessExceptionFilter,
    ExceptionListenerRegistry,
  ],
})
export class AuthModule {
  public static forRoot(options: AuthModuleOptions = {}): DynamicModule {
    const permRegistry = options.permissionRegistry || new PermissionRegistry();
    const extService = options.pluginExtensionService || new PluginExtensionService();
    const spiRegistry = options.kernelSpiRegistry || new KernelSpiRegistry();

    return {
      module: AuthModule,
      global: true,
      providers: [
        {
          provide: PermissionRegistry,
          useValue: permRegistry,
        },
        {
          provide: PluginExtensionService,
          useValue: extService,
        },
        {
          provide: KernelSpiRegistry,
          useValue: spiRegistry,
        },
      ],
    };
  }
}
