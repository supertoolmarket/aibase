import { Body, Controller, Get, Param, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { IsBoolean, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { SudoService } from './sudo.service.js';
import { JwtAuthGuard } from './jwt-auth.guard.js';
import { PlatformOperatorGuard } from './platform-operator.guard.js';
import { CurrentUser } from './current-user.decorator.js';
import type { RequestContext } from './types.js';

class ActivateSudoDto {
  @IsString()
  @MinLength(8, { message: '提权原因至少 8 个字符' })
  @MaxLength(500)
  reason!: string;
}

class DecideSudoRequestDto {
  @IsBoolean()
  approved!: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  comment?: string;
}

@UseGuards(JwtAuthGuard, PlatformOperatorGuard)
@Controller('auth/sudo')
export class SudoController {
  constructor(private readonly sudo: SudoService) {}

  @Get('targets/:tenantId/status')
  async targetStatus(@CurrentUser() user: RequestContext,@Param('tenantId') tenantId: string) {
    return this.sudo.status(await this.sudo.targetContext(user,tenantId));
  }

  @Post('targets/:tenantId/activate')
  async activateTarget(@CurrentUser() user: RequestContext,@Param('tenantId') tenantId: string,@Body() dto: ActivateSudoDto,@Req() req: Request) {
    return this.sudo.activate(await this.sudo.targetContext(user,tenantId),dto.reason,req.ip);
  }

  @Post('activate')
  activate(@CurrentUser() user: RequestContext, @Body() dto: ActivateSudoDto, @Req() req: Request) {
    return this.sudo.activate(user, dto.reason, req.ip);
  }

  @Post('deactivate')
  deactivate(@CurrentUser() user: RequestContext) {
    return this.sudo.deactivate(user);
  }

  @Get('status')
  status(@CurrentUser() user: RequestContext) {
    return this.sudo.status(user);
  }

  @Get('requests')
  listPendingRequests(@CurrentUser() user: RequestContext) {
    return this.sudo.listPendingRequests(user.accountId);
  }

  @Post('requests/:id/decide')
  decideRequest(
    @CurrentUser() user: RequestContext,
    @Param('id') id: string,
    @Body() dto: DecideSudoRequestDto,
  ) {
    return this.sudo.decideRequest(user.accountId, id, dto.approved, dto.comment);
  }
}
