import { IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { Type } from 'class-transformer';

/** 会话列表筛选 */
export class ListSessionsDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number;

  /** 账号关键字（display_name / member.name） */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  keyword?: string;

  /** 租户筛选（仅平台运营生效） */
  @IsOptional()
  @IsString()
  tenantId?: string;

  /** 状态筛选 */
  @IsOptional()
  @IsIn(['all', 'online', 'active'])
  status?: 'all' | 'online' | 'active';
}

/** 踢出会话 */
export class RevokeSessionDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  reason?: string;
}
