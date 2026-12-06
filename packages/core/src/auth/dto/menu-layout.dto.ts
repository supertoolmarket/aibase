import { Type } from 'class-transformer';
import { IsArray, IsBoolean, IsInt, IsOptional, IsString, MaxLength, ValidateNested } from 'class-validator';

export class MenuLayoutOverrideItemDto {
  @IsString()
  @MaxLength(100)
  menuCode!: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  parentCode?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  groupCode?: string | null;

  @IsInt()
  sortOrder!: number;

  @IsBoolean()
  disabled!: boolean;
}

export class SaveTenantMenuLayoutDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => MenuLayoutOverrideItemDto)
  items!: MenuLayoutOverrideItemDto[];
}
