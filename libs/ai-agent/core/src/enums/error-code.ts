/**
 * 标准业务错误码枚举 (包含标准 HTTP 对应段与 10000+ AI 专有错误段)
 */
export enum ErrorCode {
  SUCCESS = 0,
  INTERNAL_ERROR = 10000,                  // 内部通用异常 / 未知底层错误 (500)
  AI_PROVIDER_ERROR = 10001,               // 模型提供商网络/接口异常 (502)
  AI_TOOL_NOT_FOUND = 10002,               // 工具未注册或被权限剪枝 (404)
  AI_TOOL_VALIDATION_FAILED = 10003,       // 工具入参校验失败 (400)
  AI_PERMISSION_DENIED = 10004,            // CASL 权限不足 (403)
  AI_HUMAN_CONFIRMATION_REQUIRED = 10005,  // 需要真人在场确认 (428)
  AI_HUMAN_ONLY_ACTION = 10006,            // 人工排他动作，禁止 AI 代签 (403)
  AI_QUOTA_EXCEEDED = 10007,               // 租户配额熔断 (429)
  AI_RATE_LIMITED = 10008,                 // 租户频率受限 (429)
  AI_SANDBOX_UNAVAILABLE = 10009,          // 沙箱未就绪 (Fail-Close) (503)
  AI_CIRCUIT_BROKEN = 10010,               // 熔断保护中 (503)
  AI_SESSION_NOT_FOUND = 10011,            // 会话不存在 (404)
  AI_STREAM_BUFFER_OVERFLOW = 10012,       // 环形缓冲覆盖 / 续流落后需拉取快照 (410)
  AI_PROTOCOL_VIOLATION = 10013,           // 流式协议格式违规 / 非法前缀 / 漏块 (400)
  AI_TASK_TIMEOUT = 10014,                 // 任务推演超时 (408/504)
  AI_REQUEST_TIMEOUT = 10015,              // 请求时效超期 (408)
  AI_CONCURRENT_CONFLICT = 10016,          // 任务状态并发冲突 (409)
  AI_TASK_NOT_FOUND = 10017,               // 任务不存在或已淘汰 (404)

  // M06: 统一工具契约与服务端安全执行专有错误码
  UNAUTHORIZED = 10018,                    // 身份未认证，严禁匿名执行服务端工具 (401)
  NOT_FOUND = 10019,                       // 业务单据或资源在当前租户下不存在 (404)
  AI_TOOL_EXECUTION_FAILED = 10020,        // 服务端工具物理执行失败或 HITL 门禁阻断 (422)
  AI_TOOL_OUTPUT_VALIDATION_FAILED = 10021,// 服务端工具返回值未通过 outputSchema 校验 (500)
  AI_TOOL_NAME_CONFLICT = 10022,           // 客户端工具与服务端注册工具重名冲突 (409)

  // M07: 工具自愈与严格结构化输出专有错误码
  AI_STRUCTURED_OUTPUT_FAILED = 10023,     // 结构化对象提取或流式 Schema 校验最终失败 (422)

  // M11: 会话存储与断网续传专有错误码
  SESSION_RESUME_EXPIRED = 10024,          // 续流过期 / 任务已终结超过窗口 (410)
  TASK_ID_MISMATCH = 10025,                // 显式任务 ID 与游标任务 ID 冲突 (400)

  // M15: 安全边界防护、PII 脱敏与出网沙箱专有错误码
  AI_PROMPT_INJECTION_BLOCKED = 10026,     // 提示词越狱或注入前置拦截 (400)
  AI_POLICY_VIOLATION = 10027,             // 确定性业务安全策略硬拒绝 (403)
  AI_SSRF_BLOCKED = 10028,                 // 出网安全沙箱 SSRF / 私网地址拦截 (403)

  // M03: 模型与网关专有错误码
  MODEL_CAPABILITY_MISMATCH = 10400,       // 任务能力不匹配 (400)
  MODEL_AUTH_FAILED = 10401,               // 模型提供商鉴权失败 / API Key 失效 (401)
  RATE_LIMIT_EXCEEDED = 10429,             // 模型访问频率超限 (429)
  MODEL_SERVICE_UNAVAILABLE = 10503,       // 模型服务不可用 (503)
  MODEL_GATEWAY_TIMEOUT = 10504,           // 模型网关超时 (504)
  CONTEXT_LENGTH_EXCEEDED = 10413,         // 上下文超窗 (400)
}
