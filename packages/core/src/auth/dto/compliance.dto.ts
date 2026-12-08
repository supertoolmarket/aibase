import { IsBoolean, IsEnum, IsInt, IsOptional, Max, Min, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { ComplianceTier } from '@supertoolmarket/admin-common';

export class ComplianceSettingsDto {
  @IsBoolean()
  mfaRequired!: boolean;

  @IsBoolean()
  elevationRequired!: boolean;

  @IsBoolean()
  auditEnabled!: boolean;

  @IsInt()
  @Min(1)
  @Max(3650)
  auditRetentionDays!: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1440)
  accessTokenTtlMin?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(43200)
  idleTimeoutMin?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100)
  maxSessionsPerAccount?: number;
}

export class SetComplianceDto {
  @IsEnum(ComplianceTier)
  tier!: ComplianceTier;

  @ValidateNested()
  @Type(() => ComplianceSettingsDto)
  settings!: ComplianceSettingsDto;

  @IsOptional()
  @IsBoolean()
  tenantSelfService?: boolean;
}
