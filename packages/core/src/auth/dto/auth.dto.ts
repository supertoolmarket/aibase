import { IsNotEmpty, IsOptional, IsString, MinLength, MaxLength, Matches } from 'class-validator';
import { BusinessException, LOGIN_USERNAME_REGEX, LOGIN_USERNAME_FORMAT_MESSAGE } from '@supertoolmarket/admin-common';

export const USERNAME_REGEX = LOGIN_USERNAME_REGEX;
export const USERNAME_FORMAT_MESSAGE = LOGIN_USERNAME_FORMAT_MESSAGE;

export function assertValidUsername(username: string): string {
  if (!username || typeof username !== 'string') {
    throw new BusinessException('BAD_REQUEST', USERNAME_FORMAT_MESSAGE, 400);
  }
  if (username !== username.trim()) {
    throw new BusinessException('BAD_REQUEST', '用户名严禁包含首尾空白字符', 400);
  }
  if (!USERNAME_REGEX.test(username)) {
    throw new BusinessException('BAD_REQUEST', USERNAME_FORMAT_MESSAGE, 400);
  }
  return username.trim();
}

export class RegisterDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(254)
  identifier!: string;

  @IsString()
  @MinLength(6)
  password!: string;

  @IsString()
  @IsOptional()
  displayName?: string;
}

export class LoginDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(254)
  identifier!: string;

  @IsString()
  @IsNotEmpty()
  password!: string;
}

export class MfaLoginDto {
  @IsString()
  @IsNotEmpty()
  mfaToken!: string;

  @IsString()
  @IsNotEmpty()
  code!: string;
}

export class SelectTenantDto {
  @IsString()
  @IsNotEmpty()
  tenantId!: string;
}

export class SwitchTenantDto {
  @IsString()
  @IsNotEmpty()
  tenantId!: string;

  @IsOptional()
  confirmed?: boolean;
}

export class ChangePasswordDto {
  @IsString()
  @MinLength(6)
  newPassword!: string;
}

export class MfaCodeDto {
  @IsString()
  @IsNotEmpty()
  code!: string;
}

export class CreateTenantDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  name!: string;

  @IsString()
  @IsNotEmpty()
  @Matches(/^[a-z0-9_-]+$/, { message: '租户标识仅支持小写字母、数字及中划线' })
  @MaxLength(64)
  slug!: string;

  @IsString()
  @IsNotEmpty()
  ownerAccountId!: string;

  @IsString()
  @IsNotEmpty()
  @Matches(USERNAME_REGEX, {
    message: USERNAME_FORMAT_MESSAGE,
  })
  ownerUsername!: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  ownerDisplayName?: string;
}
