import { IsBoolean, IsEnum, IsInt, IsOptional, Max, Min, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { ComplianceTier } from '@stm/admin-common';

/** 可独立开关的合规项（打平，前端渲染开关） */
export class ComplianceSettingsDto {
  /** 强制 MFA（TOTP） */
  @IsBoolean()
  mfaRequired!: boolean;

  /** 是否需要超管提权（Sudo） */
  @IsBoolean()
  elevationRequired!: boolean;

  /** 是否启用审计日志 */
  @IsBoolean()
  auditEnabled!: boolean;

  /** 审计保留天数（1~3650） */
  @IsInt()
  @Min(1)
  @Max(3650)
  auditRetentionDays!: number;

  /** access token 有效期（分钟，0=回退 env；上限 1440） */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1440)
  accessTokenTtlMin?: number;

  /** 会话空闲超时（分钟，0=不限；上限 43200=30 天） */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(43200)
  idleTimeoutMin?: number;

  /** 每账号最大并发会话数（0=不限；上限 100） */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100)
  maxSessionsPerAccount?: number;
}

/** 设置合规配置：层级（批量预置）+ 开关（相对预置的独立覆盖） */
export class SetComplianceDto {
  @IsEnum(ComplianceTier)
  tier!: ComplianceTier;

  @ValidateNested()
  @Type(() => ComplianceSettingsDto)
  settings!: ComplianceSettingsDto;

  /** 平台默认专用：是否允许各租户独立设置安全等级（租户配置场景不传） */
  @IsOptional()
  @IsBoolean()
  tenantSelfService?: boolean;
}
