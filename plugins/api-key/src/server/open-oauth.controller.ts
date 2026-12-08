import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { BusinessException } from '@supertoolmarket/admin-common';
import { Public } from '@supertoolmarket/admin-core';
import { ApiKeyService } from './api-key.service.js';
import { ApiTokenAuthGuard } from './api-key-auth.guard.js';
import { RequireApiScope } from './api-key-scope.decorator.js';

export interface OAuthTokenDto {
  grant_type?: string;
  client_id?: string;
  client_secret?: string;
  appId?: string;
  appSecret?: string;
}

@Public()
@Controller('open')
export class OpenOAuthController {
  constructor(private readonly apiKeyService: ApiKeyService) {}

  @HttpCode(HttpStatus.OK)
  @Post('oauth/token')
  async exchangeToken(@Body() dto: OAuthTokenDto) {
    const clientId = dto.client_id || dto.appId;
    const clientSecret = dto.client_secret || dto.appSecret;

    if (!clientId || !clientSecret) {
      throw new BusinessException(
        'INVALID_REQUEST',
        '缺少 client_id 或 client_secret 凭证参数',
        400,
      );
    }

    return this.apiKeyService.exchangeToken(clientId, clientSecret);
  }

  @UseGuards(ApiTokenAuthGuard)
  @Get('test-echo')
  async testEcho(@Req() req: Request) {
    return {
      message: 'Authentication successful',
      principal: (req as any).user,
      timestamp: new Date().toISOString(),
    };
  }

  @UseGuards(ApiTokenAuthGuard)
  @RequireApiScope('storage:view')
  @Get('test-scope')
  async testScope(@Req() req: Request) {
    return {
      message: 'Scope storage:view verified successfully',
      principal: (req as any).user,
      timestamp: new Date().toISOString(),
    };
  }
}
