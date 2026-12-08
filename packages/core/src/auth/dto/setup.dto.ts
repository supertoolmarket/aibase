import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  MinLength,
  ValidateNested,
} from 'class-validator';
import type { EditableComplianceSettings } from '@supertoolmarket/admin-common';
import type { LoginMethods } from '../platform-settings.util.js';

export class DbConfigDto {
  @IsOptional()
  @IsString()
  host?: string;

  @IsOptional()
  port?: number | string;

  @IsOptional()
  @IsString()
  database?: string;

  @IsOptional()
  @IsString()
  username?: string;

  @IsOptional()
  @IsString()
  password?: string;

  @IsOptional()
  @IsString()
  connectionString?: string;

  @IsOptional()
  @IsBoolean()
  confirmOverwrite?: boolean;

  @IsOptional()
  @IsBoolean()
  createDatabaseIfMissing?: boolean;

  @IsOptional()
  @IsString()
  appUser?: string;

  @IsOptional()
  @IsString()
  appPassword?: string;

  @IsOptional()
  @IsString()
  schedulerUser?: string;

  @IsOptional()
  @IsString()
  schedulerPassword?: string;

  @IsOptional()
  @IsBoolean()
  writeEnvFile?: boolean;
}

export class SetupAdminDto {
  @IsString()
  @IsNotEmpty({ message: '请填写初始管理员登录标识（手机号或邮箱）' })
  identifier!: string;

  @IsString()
  @MinLength(8, { message: '管理员密码至少 8 位' })
  @Matches(/^(?=.*[A-Za-z])(?=.*\d).+$/, { message: '管理员密码需同时包含字母和数字' })
  password!: string;

  @IsOptional()
  @IsString()
  displayName?: string;
}

export class SetupInitialTenantAdminDto {
  @IsString()
  @IsNotEmpty()
  identifier!: string;

  @IsOptional()
  @IsString()
  @MinLength(8)
  password?: string;

  @IsOptional()
  @IsString()
  displayName?: string;
}

export class SetupInitialTenantDto {
  @IsString()
  @IsNotEmpty()
  tenantName!: string;

  @IsOptional()
  @IsString()
  slug?: string;

  @ValidateNested()
  @Type(() => SetupInitialTenantAdminDto)
  admin!: SetupInitialTenantAdminDto;
}

export class SetupDto {
  @IsIn(['singleTenant', 'multiTenant'], { message: '部署模式仅支持 singleTenant / multiTenant' })
  mode!: 'singleTenant' | 'multiTenant';

  @ValidateNested()
  @Type(() => SetupAdminDto)
  admin!: SetupAdminDto;

  @IsOptional()
  @IsString()
  orgName?: string;

  @IsOptional()
  @IsObject()
  loginMethods?: Partial<LoginMethods>;

  @IsOptional()
  @IsIn(['basic', 'standard', 'strict'])
  complianceTier?: 'basic' | 'standard' | 'strict';

  @IsOptional()
  @IsObject()
  complianceSettings?: EditableComplianceSettings;

  @IsOptional()
  @ValidateNested()
  @Type(() => SetupInitialTenantDto)
  initialTenant?: SetupInitialTenantDto;

  @IsOptional()
  @IsBoolean()
  loadSampleData?: boolean;
}

export class QuickSetupDto {
  @IsIn(['singleTenant', 'multiTenant'], { message: '部署模式仅支持 singleTenant / multiTenant' })
  mode!: 'singleTenant' | 'multiTenant';

  @IsString()
  @MinLength(8, { message: '体验初始密码至少 8 位' })
  @Matches(/^(?=.*[A-Za-z])(?=.*\d).+$/, { message: '体验初始密码需同时包含字母和数字' })
  password!: string;

  @IsOptional()
  @IsIn(['basic', 'standard', 'strict'])
  complianceTier?: 'basic' | 'standard' | 'strict';
}
