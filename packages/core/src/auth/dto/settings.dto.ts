import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsNumber,
  IsBoolean,
  IsObject,
  IsArray,
  IsIn,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

export class SecurityPolicyDto {
  @IsNumber()
  @IsOptional()
  passwordMinLength?: number;

  @IsBoolean()
  @IsOptional()
  passwordRequireComplexity?: boolean;

  @IsNumber()
  @IsOptional()
  sessionIdleTimeoutMinutes?: number;
}

export class UpdateTenantSettingsDto {
  @IsString()
  @IsOptional()
  name?: string;

  @IsString()
  @IsOptional()
  logo?: string;

  @IsString()
  @IsOptional()
  @MaxLength(80)
  brandTitle?: string;

  @ValidateNested()
  @Type(() => SecurityPolicyDto)
  @IsOptional()
  securityPolicy?: SecurityPolicyDto;
}

/** 当前租户资料更新白名单（严禁通过此接口修改 settings 安全策略或 status 停用租户） */
export class UpdateTenantDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  name?: string;

  @IsOptional()
  @IsObject()
  i18n_name?: Record<string, string> | null;

  @IsOptional()
  @IsString()
  logo?: string;
}

/** 平台运营创建租户 DTO */
export class PlatformCreateTenantDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  name!: string;

  @IsOptional()
  @IsObject()
  i18n_name?: Record<string, string> | null;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  @Matches(/^[a-z0-9-]+$/, { message: 'slug 仅允许小写字母、数字、连字符' })
  slug!: string;

  @IsOptional()
  @IsString()
  @MaxLength(10)
  region?: string;

  @IsOptional()
  @IsString()
  adminAccountId?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  adminAccountIds?: string[];
}

/** 平台运营更新租户 DTO（允许改名、多语言、Logo、启停状态及同步管理员团队） */
export class PlatformUpdateTenantDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  name?: string;

  @IsOptional()
  @IsObject()
  i18n_name?: Record<string, string> | null;

  @IsOptional()
  @IsString()
  logo?: string;

  @IsOptional()
  @IsIn(['active', 'disabled'])
  status?: 'active' | 'disabled';

  @IsOptional()
  @IsString()
  adminAccountId?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  adminAccountIds?: string[];
}
