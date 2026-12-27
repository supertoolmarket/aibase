import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Response, Request } from 'express';
import { formatDataStreamPart } from '../utils/ai-sdk-bridge';
import {
  BusinessException,
  ErrorCode,
} from '@supertoolmarket/ai-agent-core';
import { normalizeProviderError } from '../utils/normalize-provider-error';

/**
 * ErrorCode 到标准 HTTP 状态码映射表
 * 归属于 @supertoolmarket/ai-agent-nestjs 并从 index.ts 公开导出
 */
export const ERROR_CODE_TO_HTTP_STATUS_MAP: Record<ErrorCode, HttpStatus> = {
  [ErrorCode.SUCCESS]: HttpStatus.OK,
  [ErrorCode.INTERNAL_ERROR]: HttpStatus.INTERNAL_SERVER_ERROR,    // 500 未知底层内部错误
  [ErrorCode.AI_PROVIDER_ERROR]: HttpStatus.BAD_GATEWAY,           // 502 模型提供商网络/接口异常
  [ErrorCode.AI_TOOL_NOT_FOUND]: HttpStatus.NOT_FOUND,             // 404 工具未注册或被权限剪枝
  [ErrorCode.AI_TOOL_VALIDATION_FAILED]: HttpStatus.BAD_REQUEST,   // 400 工具入参校验失败
  [ErrorCode.AI_PERMISSION_DENIED]: HttpStatus.FORBIDDEN,          // 403 CASL 权限不足
  [ErrorCode.AI_HUMAN_CONFIRMATION_REQUIRED]: HttpStatus.PRECONDITION_REQUIRED, // 428 需要真人在场确认
  [ErrorCode.AI_HUMAN_ONLY_ACTION]: HttpStatus.FORBIDDEN,          // 403 人工排他动作，禁止 AI 代签
  [ErrorCode.AI_QUOTA_EXCEEDED]: HttpStatus.TOO_MANY_REQUESTS,     // 429 租户配额熔断
  [ErrorCode.AI_RATE_LIMITED]: HttpStatus.TOO_MANY_REQUESTS,       // 429 租户频率受限
  [ErrorCode.AI_SANDBOX_UNAVAILABLE]: HttpStatus.SERVICE_UNAVAILABLE, // 503 沙箱未就绪 (Fail-Close)
  [ErrorCode.AI_CIRCUIT_BROKEN]: HttpStatus.SERVICE_UNAVAILABLE,   // 503 熔断保护中
  [ErrorCode.AI_SESSION_NOT_FOUND]: HttpStatus.NOT_FOUND,          // 404 会话不存在
  [ErrorCode.AI_STREAM_BUFFER_OVERFLOW]: HttpStatus.GONE,          // 410 缓冲溢出
  [ErrorCode.AI_PROTOCOL_VIOLATION]: HttpStatus.BAD_REQUEST,       // 400 协议格式错误
  [ErrorCode.AI_TASK_TIMEOUT]: HttpStatus.GATEWAY_TIMEOUT,         // 504 任务超时
  [ErrorCode.AI_REQUEST_TIMEOUT]: HttpStatus.REQUEST_TIMEOUT,       // 408 请求超时 (时效门禁)
  [ErrorCode.AI_CONCURRENT_CONFLICT]: HttpStatus.CONFLICT,         // 409 并发冲突
  [ErrorCode.AI_TASK_NOT_FOUND]: HttpStatus.NOT_FOUND,             // 404 任务不存在

  // M06: 统一工具契约与服务端安全执行专有错误码
  [ErrorCode.UNAUTHORIZED]: HttpStatus.UNAUTHORIZED,               // 401 身份未认证
  [ErrorCode.NOT_FOUND]: HttpStatus.NOT_FOUND,                     // 404 业务单据或资源不存在
  [ErrorCode.AI_TOOL_EXECUTION_FAILED]: HttpStatus.UNPROCESSABLE_ENTITY, // 422 工具执行失败或 HITL 阻断
  [ErrorCode.AI_TOOL_OUTPUT_VALIDATION_FAILED]: HttpStatus.INTERNAL_SERVER_ERROR, // 500 工具返回值 Schema 校验失败
  [ErrorCode.AI_TOOL_NAME_CONFLICT]: HttpStatus.CONFLICT,          // 409 客户端工具与服务端重名冲突

  // M07: 工具自愈与严格结构化输出专有错误码
  [ErrorCode.AI_STRUCTURED_OUTPUT_FAILED]: HttpStatus.UNPROCESSABLE_ENTITY, // 422 结构化对象提取或流式校验最终失败

  // M11: 会话存储与断网续传专有错误码
  [ErrorCode.SESSION_RESUME_EXPIRED]: HttpStatus.GONE, // 410 续流过期
  [ErrorCode.TASK_ID_MISMATCH]: HttpStatus.BAD_REQUEST, // 400 显式任务 ID 与游标任务 ID 冲突

  // M15: 安全边界防护与出网沙箱专有错误码
  [ErrorCode.AI_PROMPT_INJECTION_BLOCKED]: HttpStatus.BAD_REQUEST, // 400 提示词越狱或注入拦截
  [ErrorCode.AI_POLICY_VIOLATION]: HttpStatus.FORBIDDEN, // 403 确定性业务安全策略硬拒绝
  [ErrorCode.AI_SSRF_BLOCKED]: HttpStatus.FORBIDDEN, // 403 出网安全沙箱 SSRF 拦截

  // M03: 模型与网关专有错误码
  [ErrorCode.MODEL_CAPABILITY_MISMATCH]: HttpStatus.BAD_REQUEST,         // 400
  [ErrorCode.MODEL_AUTH_FAILED]: HttpStatus.UNAUTHORIZED,                // 401
  [ErrorCode.RATE_LIMIT_EXCEEDED]: HttpStatus.TOO_MANY_REQUESTS,         // 429
  [ErrorCode.MODEL_SERVICE_UNAVAILABLE]: HttpStatus.SERVICE_UNAVAILABLE, // 503
  [ErrorCode.MODEL_GATEWAY_TIMEOUT]: HttpStatus.GATEWAY_TIMEOUT,         // 504
  [ErrorCode.CONTEXT_LENGTH_EXCEEDED]: HttpStatus.BAD_REQUEST,           // 400
};

/**
 * 专职捕获 @supertoolmarket/ai-agent-core 抛出的 BusinessException
 * 1. 显式绑定于控制器 (@UseFilters(AiExceptionFilter))，严格优先于全局通配 Filter 执行；
 * 2. 具备 headersSent 双态防护：流建立前返回 JSON，首帧发出后下发 AI SDK 4 数据流错误分块 (Part 3) 并优雅收口。
 */
@Catch(BusinessException)
export class AiExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(AiExceptionFilter.name);

  catch(exception: BusinessException, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    const httpStatus =
      ERROR_CODE_TO_HTTP_STATUS_MAP[exception.code] ?? HttpStatus.BAD_REQUEST;

    const acceptLang = request?.headers?.['accept-language'] as string | undefined;
    const normalized = normalizeProviderError(exception, acceptLang);

    const responsePayload = {
      code: normalized.code,
      message: normalized.message,
      data: normalized.data,
      error: normalized.error,
    };

    const reqInfo = request && request.method ? `${request.method} ${request.url}` : '(no request)';
    if (httpStatus >= 500) {
      this.logger.error(`[${reqInfo}] ${httpStatus} AI Exception: ${exception.message}`, exception.stack);
    } else {
      this.logger.warn(`[${reqInfo}] ${httpStatus} AI Exception: ${exception.message} (${normalized.error?.errorCode})`);
    }

    // 关键安全防护：检测 HTTP 响应头是否已经发送（SSE/数据流首帧输出后 headersSent 为 true）
    if (response.headersSent) {
      // 流已建立，严禁调用 response.status().json()，避免触发 ERR_HTTP_HEADERS_SENT
      // 严格遵循 AI SDK 4 UI Stream Protocol (Part 3: 3:"<error_string>"\n)
      this.logger.warn(`[${reqInfo}] 流响应已开始，转换为 AI SDK 4 数据流错误块 (Part 3) 下发并关闭流`);
      response.write(formatDataStreamPart('error', JSON.stringify(responsePayload)));
      response.end();
      return;
    }

    // 响应尚未开始：正常以对应 HTTP 状态码下发结构化 JSON 响应
    response.status(httpStatus).json(responsePayload);
  }
}
