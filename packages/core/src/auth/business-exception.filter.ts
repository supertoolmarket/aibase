import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Optional,
} from '@nestjs/common';
import { isBusinessException } from '@supertoolmarket/admin-common';
import type { Response } from 'express';
import { ExceptionListenerRegistry, ExceptionListener } from './exception-listener.registry.js';

export { ExceptionListenerRegistry, type ExceptionListener };

@Catch()
export class BusinessExceptionFilter implements ExceptionFilter {
  constructor(
    @Optional() private readonly registry?: ExceptionListenerRegistry,
  ) {}

  catch(exception: unknown, host: ArgumentsHost) {
    if (this.registry) {
      this.registry.notify(exception, host);
    }

    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();

    const effectiveException = isBusinessException((exception as any)?.cause)
      ? (exception as any).cause
      : exception;

    if (isBusinessException(effectiveException)) {
      const httpStatus = effectiveException.getHttpStatus();
      if (httpStatus === 429) {
        res.setHeader('Retry-After', '60');
      }
      return res.status(httpStatus).json({
        code: httpStatus,
        message: effectiveException.message,
        error: {
          code: effectiveException.code,
          message: effectiveException.message,
          subCode: effectiveException.subCode,
          i18nKey: effectiveException.i18nKey,
          i18nParams: effectiveException.i18nParams,
          fieldErrors: effectiveException.fieldErrors,
          extra: effectiveException.extra,
        },
      });
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      if (status === 429) {
        res.setHeader('Retry-After', '60');
      }
      const response = exception.getResponse();
      const message =
        typeof response === 'string'
          ? response
          : (response as any).message || exception.message;
      return res.status(status).json({
        code: status,
        message: Array.isArray(message) ? message.join('; ') : message,
        error: typeof response === 'object' ? response : { message },
      });
    }

    const err = exception as any;
    return res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
      code: HttpStatus.INTERNAL_SERVER_ERROR,
      message: err?.message || 'Internal Server Error',
    });
  }
}
