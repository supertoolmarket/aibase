import { IsBoolean, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

/** 在线调整任务运行参数（频率/启停/备注/优先级）。 */
export class UpdateTaskDefinitionDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  cronOrRepeat?: string;

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  remark?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(9)
  priority?: number;
}
