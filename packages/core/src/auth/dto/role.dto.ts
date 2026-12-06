import { IsString, IsNotEmpty, IsOptional, MaxLength, Matches, IsArray, IsObject, IsIn } from 'class-validator';

export class CreateRoleDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  @Matches(/^[a-zA-Z0-9_-]+$/, { message: '角色编码仅允许字母、数字、下划线及连字符' })
  code!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name!: string;

  @IsOptional()
  i18n_name?: Record<string, string> | null;

  @IsString()
  @IsOptional()
  @MaxLength(255)
  description?: string;

  @IsOptional()
  @IsString()
  @IsIn(['all', 'dept_and_sub', 'dept_child', 'dept', 'self', 'custom'])
  dataScope?: string;

  @IsOptional()
  @IsObject()
  customScope?: Record<string, unknown> | null;
}

export class UpdateRoleDto {
  @IsString()
  @IsOptional()
  @MaxLength(100)
  name?: string;

  @IsOptional()
  i18n_name?: Record<string, string> | null;

  @IsString()
  @IsOptional()
  status?: string;

  @IsString()
  @IsOptional()
  @MaxLength(255)
  description?: string;

  @IsOptional()
  @IsString()
  @IsIn(['all', 'dept_and_sub', 'dept_child', 'dept', 'self', 'custom'])
  dataScope?: string;

  @IsOptional()
  @IsObject()
  customScope?: Record<string, unknown> | null;
}

export class SetRolePermissionsDto {
  @IsArray()
  @IsString({ each: true })
  permissions!: string[];

  @IsOptional()
  @IsObject()
  fieldModes?: Record<string, 'editable' | 'readonly' | 'hidden'>;
}

export class AssignMemberRolesDto {
  @IsArray()
  @IsString({ each: true })
  roleIds!: string[];
}
