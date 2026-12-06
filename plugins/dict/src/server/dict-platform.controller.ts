/**
 * dict-platform.controller.ts — 平台运营专用全局字典模板与条目维护控制器
 * 由 PlatformOperatorGuard 严格守护，仅限平台超管执行
 */

import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  JwtAuthGuard,
  PermissionGuard,
  RequirePermissions,
  CurrentUser,
  type RequestContext,
} from '@stm/admin-core';
import { PlatformOperatorGuard } from './dict-platform.guard.js';
import { DictService } from './dict.service.js';

@Controller('dict/platform')
@UseGuards(JwtAuthGuard, PermissionGuard, PlatformOperatorGuard)
export class DictPlatformController {
  constructor(private readonly dictService: DictService) {}

  // ==========================================================================
  // 1. 平台全局字典类型端点
  // ==========================================================================

  @Get('types')
  @RequirePermissions('dict:platform:manage')
  async listPlatformTypes(
    @CurrentUser() user: RequestContext,
    @Query('keyword') keyword?: string,
    @Query('isEnabled') isEnabledStr?: string,
  ) {
    const isEnabled = isEnabledStr !== undefined ? isEnabledStr === 'true' : undefined;
    return this.dictService.listPlatformTypes(keyword, isEnabled, user?.tenantId);
  }

  @Post('types')
  @RequirePermissions('dict:platform:manage')
  async createPlatformType(
    @CurrentUser() user: RequestContext,
    @Body()
    dto: {
      id?: string;
      code: string;
      name: string;
      i18n_name?: Record<string, string>;
      description?: string;
      isBuiltin?: boolean;
      isShared?: boolean;
      isEnabled?: boolean;
      sortOrder?: number;
    },
  ) {
    return this.dictService.upsertPlatformType(dto, user?.tenantId);
  }

  @Put('types/:id')
  @RequirePermissions('dict:platform:manage')
  async updatePlatformType(
    @CurrentUser() user: RequestContext,
    @Param('id') id: string,
    @Body()
    dto: {
      name?: string;
      i18n_name?: Record<string, string>;
      description?: string;
      isShared?: boolean;
      isEnabled?: boolean;
      sortOrder?: number;
    },
  ) {
    return this.dictService.upsertPlatformType(
      {
        id,
        code: '', // 受控函数内 code 不可变
        ...dto,
      },
      user?.tenantId,
    );
  }

  @Delete('types/:id')
  @RequirePermissions('dict:platform:manage')
  async deletePlatformType(
    @CurrentUser() user: RequestContext,
    @Param('id') id: string,
  ) {
    const success = await this.dictService.deletePlatformType(id, user?.tenantId);
    return { success };
  }

  // ==========================================================================
  // 2. 平台全局字典条目端点
  // ==========================================================================

  @Get('types/:id/items')
  @RequirePermissions('dict:platform:manage')
  async listPlatformItems(
    @CurrentUser() user: RequestContext,
    @Param('id') dictTypeId: string,
    @Query('includeDisabled') includeDisabledStr?: string,
  ) {
    const includeDisabled = includeDisabledStr === 'true';
    return this.dictService.listPlatformItems(dictTypeId, includeDisabled, user?.tenantId);
  }

  @Post('items')
  @RequirePermissions('dict:platform:manage')
  async createPlatformItem(
    @CurrentUser() user: RequestContext,
    @Body()
    dto: {
      id?: string;
      dictTypeId: string;
      label?: string;
      i18n_label?: Record<string, string>;
      value?: string;
      color?: string;
      icon?: string;
      extra?: Record<string, any>;
      isDefault?: boolean;
      isEnabled?: boolean;
      sortOrder?: number;
    },
  ) {
    return this.dictService.upsertPlatformItem(dto, user?.tenantId);
  }

  @Put('items/:id')
  @RequirePermissions('dict:platform:manage')
  async updatePlatformItem(
    @CurrentUser() user: RequestContext,
    @Param('id') id: string,
    @Body()
    dto: {
      dictTypeId: string;
      label?: string;
      i18n_label?: Record<string, string>;
      value?: string;
      color?: string;
      icon?: string;
      extra?: Record<string, any>;
      isDefault?: boolean;
      isEnabled?: boolean;
      sortOrder?: number;
    },
  ) {
    return this.dictService.upsertPlatformItem(
      {
        id,
        ...dto,
      },
      user?.tenantId,
    );
  }

  @Delete('items/:id')
  @RequirePermissions('dict:platform:manage')
  async deletePlatformItem(
    @CurrentUser() user: RequestContext,
    @Param('id') id: string,
  ) {
    const success = await this.dictService.deletePlatformItem(id, user?.tenantId);
    return { success };
  }
}
