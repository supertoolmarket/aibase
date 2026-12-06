/**
 * dict.controller.ts — 租户数据字典管理与通用消费 REST 控制器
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
import { BusinessException } from '@stm/admin-common';
import { DictService } from './dict.service.js';

@Controller('dict')
@UseGuards(JwtAuthGuard, PermissionGuard)
export class DictController {
  constructor(private readonly dictService: DictService) {}

  // ==========================================================================
  // 1. 租户字典类型端点与消费端探活
  // ==========================================================================

  @Get('types/active/:code')
  async getActiveType(
    @CurrentUser() user: RequestContext,
    @Param('code') code: string,
  ) {
    const res = await this.dictService.getActiveType(code, user?.tenantId);
    if (!res.exists) {
      throw new BusinessException('NOT_FOUND', `字典类型 "${code}" 不存在`, 404);
    }
    return res;
  }

  @Get('types')
  @RequirePermissions('dict:type:view')
  async listTypes(
    @CurrentUser() user: RequestContext,
    @Query('keyword') keyword?: string,
    @Query('isEnabled') isEnabledStr?: string,
  ) {
    const tenantId = this.#requireTenant(user);
    const isEnabled = isEnabledStr !== undefined ? isEnabledStr === 'true' : undefined;
    return this.dictService.listTenantTypes(tenantId, keyword, isEnabled);
  }

  @Post('types')
  @RequirePermissions('dict:type:manage')
  async createType(
    @CurrentUser() user: RequestContext,
    @Body()
    dto: {
      code: string;
      name: string;
      i18n_name?: Record<string, string>;
      description?: string;
      sortOrder?: number;
    },
  ) {
    const tenantId = this.#requireTenant(user);
    return this.dictService.createTenantType(tenantId, user.accountId, dto);
  }

  @Put('types/:id')
  @RequirePermissions('dict:type:manage')
  async updateType(
    @CurrentUser() user: RequestContext,
    @Param('id') id: string,
    @Body()
    dto: {
      name?: string;
      i18n_name?: Record<string, string>;
      description?: string;
      isEnabled?: boolean;
      sortOrder?: number;
    },
  ) {
    const tenantId = this.#requireTenant(user);
    return this.dictService.updateTenantType(tenantId, id, user.accountId, dto);
  }

  @Delete('types/:id')
  @RequirePermissions('dict:type:manage')
  async deleteType(@CurrentUser() user: RequestContext, @Param('id') id: string) {
    const tenantId = this.#requireTenant(user);
    const success = await this.dictService.deleteTenantType(tenantId, id);
    return { success };
  }

  // ==========================================================================
  // 2. 共享模板发现与克隆派生端点
  // ==========================================================================

  @Get('templates')
  @RequirePermissions('dict:type:view')
  async listTemplates(@CurrentUser() user: RequestContext) {
    const tenantId = this.#requireTenant(user);
    return this.dictService.getSharedTemplates(tenantId);
  }

  @Get('templates/:id/preview')
  @RequirePermissions('dict:type:view')
  async previewTemplate(@CurrentUser() user: RequestContext, @Param('id') id: string) {
    const tenantId = this.#requireTenant(user);
    return this.dictService.previewTemplate(tenantId, id);
  }

  @Post('templates/:id/clone')
  @RequirePermissions('dict:type:manage')
  async cloneTemplate(
    @CurrentUser() user: RequestContext,
    @Param('id') id: string,
    @Body() options?: { targetCode?: string; targetName?: string },
  ) {
    const tenantId = this.#requireTenant(user);
    return this.dictService.cloneTemplate(tenantId, id, user.accountId, options);
  }

  // ==========================================================================
  // 3. 租户字典条目端点
  // ==========================================================================

  @Get('types/:id/items')
  @RequirePermissions('dict:item:view')
  async listItems(
    @CurrentUser() user: RequestContext,
    @Param('id') dictTypeId: string,
    @Query('includeDisabled') includeDisabledStr?: string,
  ) {
    const tenantId = this.#requireTenant(user);
    const includeDisabled = includeDisabledStr === 'true';
    return this.dictService.listTenantItems(tenantId, dictTypeId, includeDisabled);
  }

  @Post('items')
  @RequirePermissions('dict:item:manage')
  async createItem(
    @CurrentUser() user: RequestContext,
    @Body()
    dto: {
      dictTypeId: string;
      label: string;
      i18n_label?: Record<string, string>;
      value: string;
      color?: string;
      icon?: string;
      extra?: Record<string, any>;
      isDefault?: boolean;
      isEnabled?: boolean;
      sortOrder?: number;
    },
  ) {
    const tenantId = this.#requireTenant(user);
    return this.dictService.createTenantItem(tenantId, user.accountId, dto);
  }

  @Put('items/:id')
  @RequirePermissions('dict:item:manage')
  async updateItem(
    @CurrentUser() user: RequestContext,
    @Param('id') id: string,
    @Body()
    dto: {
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
    const tenantId = this.#requireTenant(user);
    return this.dictService.updateTenantItem(tenantId, id, user.accountId, dto);
  }

  @Delete('items/:id')
  @RequirePermissions('dict:item:manage')
  async deleteItem(@CurrentUser() user: RequestContext, @Param('id') id: string) {
    const tenantId = this.#requireTenant(user);
    const success = await this.dictService.deleteTenantItem(tenantId, id);
    return { success };
  }

  // ==========================================================================
  // 4. 前端通用消费端点 (已认证租户通行，支持双层确定性回退)
  // ==========================================================================

  @Get('consume/:typeCode')
  async consumeDict(
    @CurrentUser() user: RequestContext,
    @Param('typeCode') typeCode: string,
  ) {
    return this.dictService.consume(typeCode, user?.tenantId);
  }

  #requireTenant(user: RequestContext): string {
    if (!user?.tenantId) {
      throw new BusinessException('FORBIDDEN', '未进入有效租户上下文', 403);
    }
    return user.tenantId;
  }
}
