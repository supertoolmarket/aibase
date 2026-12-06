import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { RequestContext } from './types.js';

export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): RequestContext => {
    const req = ctx.switchToHttp().getRequest();
    return req.user;
  },
);
