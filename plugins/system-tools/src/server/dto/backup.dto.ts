import { IsBoolean, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';

export class SaveBackupConfigDto {
  @IsBoolean()
  enabled!: boolean;

  @IsOptional()
  @IsString()
  @Matches(/^([01]\d|2[0-3]):([0-5]\d)$/, { message: '每日备份时刻格式须为 HH:mm（例如 03:00）' })
  dailyTime?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(365)
  retentionDays?: number;

  @IsOptional()
  @IsBoolean()
  remoteSyncEnabled?: boolean;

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
