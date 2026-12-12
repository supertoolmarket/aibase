import { IsString, IsNotEmpty, IsOptional, IsArray, IsIn, MinLength } from 'class-validator';

export class CreateMemberDto {
  @IsString()
  @IsOptional()
  identifier?: string;

  @IsString()
  @IsOptional()
  username?: string;

  @IsString()
  @IsOptional()
  email?: string;

  @IsString()
  @IsOptional()
  phone?: string;

  @IsString()
  @IsNotEmpty({ message: '成员姓名不可为空' })
  name!: string;

  @IsString()
  @IsOptional()
  nickname?: string;

  @IsString()
  @IsOptional()
  @MinLength(8, { message: '初始密码至少需要 8 个字符' })
  password?: string;

  @IsArray()
  @IsOptional()
  roleIds?: string[];

  @IsString()
  @IsOptional()
  @IsIn(['direct', 'invite'], { message: '添加模式必须为 direct 或 invite' })
  mode?: 'direct' | 'invite';

  @IsOptional()
  extensions?: Record<string, any>;
}

export class UpdateMemberStatusDto {
  @IsString()
  @IsIn(['active', 'disabled'], { message: '状态必须为 active 或 disabled' })
  status!: 'active' | 'disabled';
}

export class UpdateMemberDto {
  @IsString()
  @IsOptional()
  name?: string;

  @IsString()
  @IsOptional()
  nickname?: string;

  @IsOptional()
  phone?: string | null;

  @IsOptional()
  email?: string | null;

  @IsArray()
  @IsOptional()
  roleIds?: string[];

  @IsOptional()
  extensions?: Record<string, any>;
}

export class CheckPhoneDto {
  @IsString()
  @IsNotEmpty()
  phone!: string;
}
