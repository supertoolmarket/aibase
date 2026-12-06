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
