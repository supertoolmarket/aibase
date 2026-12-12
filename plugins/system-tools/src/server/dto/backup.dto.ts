import { IsBoolean, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

export class SaveBackupConfigDto {
  @IsBoolean()
  enabled!: boolean;

  @IsString()
  @MaxLength(512)
  webdavUrl!: string;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  remoteDir?: string;

  @IsString()
  @MaxLength(256)
  username!: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  password?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(365)
  retentionDays?: number;
}

export class TestBackupConnectionDto {
  @IsOptional()
  @IsString()
  @MaxLength(512)
  webdavUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  remoteDir?: string;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  username?: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  password?: string;
}
