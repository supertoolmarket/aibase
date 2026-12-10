// ─────────────────────────────────────────────────────────────────────────────
// storage/pg/schema-sql.ts — pg-scheduler 权威建表 DDL（内联 TS 常量，唯一权威）
//
// 以 TS 常量而非 .sql 文件承载，使包可被 CJS 宿主（bpmn 引擎）打包消费，
// 无需 fs / import.meta。全部 IF NOT EXISTS 幂等；含全量 COMMENT。
// ─────────────────────────────────────────────────────────────────────────────
export const SCHEMA_SQL = `
-- 活动 job（可被取件执行）；timer/退避合并进本表（due_time 表达定时，NULL=立即）
CREATE TABLE IF NOT EXISTS pgsch_job (
  id                    text PRIMARY KEY,
  status                text NOT NULL DEFAULT 'READY',
  handler_type          text NOT NULL,
  handler_cfg           jsonb,
  retries               int  NOT NULL DEFAULT 3,
  priority              int  NOT NULL DEFAULT 0,
  exclusive_key         text,
  is_timer              boolean NOT NULL DEFAULT false,
  due_time              timestamptz,
  repeat                text,
  end_date              timestamptz,
  suspended             boolean NOT NULL DEFAULT false,
  lock_owner            text,
  lock_token            text,
  lock_until            timestamptz,
  locked_at             timestamptz,
  heartbeat_at          timestamptz,
  cancel_requested      boolean NOT NULL DEFAULT false,
  cancel_reason         text,
  category              text,
  app_module            text,
  tenant_id             text,
  dedupe_key            text,
  waiting_reason        text,
  scheduled_time        timestamptz,
  revision              int NOT NULL DEFAULT 1,
  created_at            timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE pgsch_job ADD COLUMN IF NOT EXISTS priority              int NOT NULL DEFAULT 0;
ALTER TABLE pgsch_job ADD COLUMN IF NOT EXISTS exclusive_key         text;
ALTER TABLE pgsch_job ADD COLUMN IF NOT EXISTS is_timer              boolean NOT NULL DEFAULT false;
ALTER TABLE pgsch_job ADD COLUMN IF NOT EXISTS lock_token            text;
ALTER TABLE pgsch_job ADD COLUMN IF NOT EXISTS locked_at             timestamptz;
ALTER TABLE pgsch_job ADD COLUMN IF NOT EXISTS heartbeat_at          timestamptz;
ALTER TABLE pgsch_job ADD COLUMN IF NOT EXISTS due_time              timestamptz;
ALTER TABLE pgsch_job ADD COLUMN IF NOT EXISTS repeat                text;
ALTER TABLE pgsch_job ADD COLUMN IF NOT EXISTS end_date              timestamptz;
ALTER TABLE pgsch_job ADD COLUMN IF NOT EXISTS suspended             boolean NOT NULL DEFAULT false;
ALTER TABLE pgsch_job ADD COLUMN IF NOT EXISTS app_module            text;
ALTER TABLE pgsch_job ADD COLUMN IF NOT EXISTS waiting_reason        text;
ALTER TABLE pgsch_job ADD COLUMN IF NOT EXISTS scheduled_time        timestamptz;
ALTER TABLE pgsch_job ADD COLUMN IF NOT EXISTS revision              int NOT NULL DEFAULT 1;
-- 取件复合索引：status + suspended + is_timer + due_time 直接满足「READY 未挂起且可执行」谓词
CREATE INDEX IF NOT EXISTS idx_pgsch_job_acquire  ON pgsch_job (status, suspended, is_timer, due_time, priority, created_at);
CREATE INDEX IF NOT EXISTS idx_pgsch_job_due       ON pgsch_job (due_time) WHERE due_time IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_pgsch_job_dedupe    ON pgsch_job (dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_pgsch_job_exclusive ON pgsch_job (exclusive_key) WHERE exclusive_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_pgsch_job_priority  ON pgsch_job (priority, created_at);

COMMENT ON TABLE  pgsch_job                      IS 'pg-scheduler 作业表：READY 待取、LOCKED 执行中；timer/退避合并进本表，due_time 表达定时（NULL=立即）';
COMMENT ON COLUMN pgsch_job.id                   IS '作业唯一标识';
COMMENT ON COLUMN pgsch_job.status               IS '状态：READY 可取件 / LOCKED 已被某实例取走执行中';
COMMENT ON COLUMN pgsch_job.handler_type         IS 'handler 类型键，执行时按此分发到 IJobHandler';
COMMENT ON COLUMN pgsch_job.handler_cfg          IS 'handler 配置载荷（jsonb）';
COMMENT ON COLUMN pgsch_job.retries              IS '剩余重试次数，耗尽进死信';
COMMENT ON COLUMN pgsch_job.priority             IS '取件优先级（越小越先）；引擎边界=0 / ESP=1 / 其他=2';
COMMENT ON COLUMN pgsch_job.exclusive_key        IS '互斥串行键：同 key 同时只一个 LOCKED（宿主串行语义，键值由宿主自定）';
COMMENT ON COLUMN pgsch_job.is_timer            IS '定时标记：true=timer（due_time 非空，到期可取）；false=立即 job（due_time 恒 NULL）';
COMMENT ON COLUMN pgsch_job.due_time             IS '到期时间（is_timer=true 时有效）；到期后取件执行（timer/退避）';
COMMENT ON COLUMN pgsch_job.repeat               IS 'ISO 8601 重复表达式（R/PT10S、R3/PT1S…）；NULL 为一次性';
COMMENT ON COLUMN pgsch_job.end_date             IS '重复截止时间；下次触发晚于此则停止';
COMMENT ON COLUMN pgsch_job.suspended            IS '软挂起标记：true 时取件/晋升跳过（宿主挂起流程定义/实例翻译成挂起 job）';
COMMENT ON COLUMN pgsch_job.lock_owner           IS '持锁节点标识（node_id），用于对账（R17）';
COMMENT ON COLUMN pgsch_job.lock_token           IS '本次取锁生成的版本号 token；心跳按它判归属，同节点二次取锁也不可误续租';
COMMENT ON COLUMN pgsch_job.lock_until           IS '锁有效期至；超时且未取消由 resetExpired 释放';
COMMENT ON COLUMN pgsch_job.locked_at            IS '本次取锁时刻（UI 算已运行时长 elapsed）';
COMMENT ON COLUMN pgsch_job.heartbeat_at         IS '最近心跳时刻（UI 疑似僵死检测，R12）';
COMMENT ON COLUMN pgsch_job.cancel_requested     IS '取消标记：true 时取件跳过、堵死复活路（R13）';
COMMENT ON COLUMN pgsch_job.cancel_reason        IS '取消原因';
COMMENT ON COLUMN pgsch_job.category             IS '作业分类，配合 enabled_job_categories 过滤（R11）';
COMMENT ON COLUMN pgsch_job.app_module           IS '所属应用模块（宿主接入时声明：引擎=bpmn，admin 平台任务=admin）；与 category/priority 配合用于同域区分';
COMMENT ON COLUMN pgsch_job.tenant_id            IS '租户 id';
COMMENT ON COLUMN pgsch_job.dedupe_key           IS '任务级互斥键（R9），配合 mutex 去重';
COMMENT ON COLUMN pgsch_job.waiting_reason        IS '等待原因分类：SCHEDULE（正常定时等待）/ RETRY_BACKOFF（失败退避等待重试）/ NULL（就绪或执行中）';
COMMENT ON COLUMN pgsch_job.scheduled_time        IS '本轮原计划触发时间（定时器创建时锚定，提前执行与失败退避不覆盖，周期重排更新为下一原计划点）';
COMMENT ON COLUMN pgsch_job.revision              IS '作业业务版本号（状态变更/计划调整/重试预算变化原子递增，CAS 并发防护）';
COMMENT ON COLUMN pgsch_job.created_at           IS '创建时间';

-- 终态存储（失败耗尽 + 取消，C6，v0.43 增强调度恢复属性与失败详情）
CREATE TABLE IF NOT EXISTS pgsch_deadletter_job (
  id                    text PRIMARY KEY,
  handler_type          text NOT NULL,
  handler_cfg           jsonb,
  terminal_reason       text NOT NULL,
  cancel_reason         text,
  error_msg             text,
  retries               int,
  category              text,
  app_module            text,
  tenant_id             text,
  dedupe_key            text,
  priority              int NOT NULL DEFAULT 0,
  exclusive_key         text,
  repeat                text,
  end_date              timestamptz,
  suspended             boolean NOT NULL DEFAULT false,
  is_exclusive          boolean NOT NULL DEFAULT false,
  original_created_at   timestamptz,
  initial_retries       int NOT NULL DEFAULT 3,
  error_code            text,
  error_stack           text,
  error_signature       text,
  error_details         jsonb,
  created_at            timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE pgsch_deadletter_job ADD COLUMN IF NOT EXISTS app_module          text;
ALTER TABLE pgsch_deadletter_job ADD COLUMN IF NOT EXISTS priority            int NOT NULL DEFAULT 0;
ALTER TABLE pgsch_deadletter_job ADD COLUMN IF NOT EXISTS exclusive_key       text;
ALTER TABLE pgsch_deadletter_job ADD COLUMN IF NOT EXISTS repeat              text;
ALTER TABLE pgsch_deadletter_job ADD COLUMN IF NOT EXISTS end_date            timestamptz;
ALTER TABLE pgsch_deadletter_job ADD COLUMN IF NOT EXISTS suspended           boolean NOT NULL DEFAULT false;
ALTER TABLE pgsch_deadletter_job ADD COLUMN IF NOT EXISTS is_exclusive        boolean NOT NULL DEFAULT false;
ALTER TABLE pgsch_deadletter_job ADD COLUMN IF NOT EXISTS original_created_at timestamptz;
ALTER TABLE pgsch_deadletter_job ADD COLUMN IF NOT EXISTS initial_retries     int NOT NULL DEFAULT 3;
ALTER TABLE pgsch_deadletter_job ADD COLUMN IF NOT EXISTS error_code          text;
ALTER TABLE pgsch_deadletter_job ADD COLUMN IF NOT EXISTS error_stack         text;
ALTER TABLE pgsch_deadletter_job ADD COLUMN IF NOT EXISTS terminal_reason     text NOT NULL DEFAULT 'RETRY_EXHAUSTED';
ALTER TABLE pgsch_deadletter_job ADD COLUMN IF NOT EXISTS cancel_reason       text;
ALTER TABLE pgsch_deadletter_job ADD COLUMN IF NOT EXISTS error_msg           text;
ALTER TABLE pgsch_deadletter_job ADD COLUMN IF NOT EXISTS error_signature     text;
ALTER TABLE pgsch_deadletter_job ADD COLUMN IF NOT EXISTS error_details       jsonb;
ALTER TABLE pgsch_deadletter_job ADD COLUMN IF NOT EXISTS created_at         timestamptz NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS idx_pgsch_dl_signature  ON pgsch_deadletter_job (tenant_id, error_signature);
CREATE INDEX IF NOT EXISTS idx_pgsch_dl_created    ON pgsch_deadletter_job (created_at);
CREATE INDEX IF NOT EXISTS idx_pgsch_dl_app_reason ON pgsch_deadletter_job (app_module, terminal_reason);

COMMENT ON TABLE  pgsch_deadletter_job                     IS 'pg-scheduler 终态作业表：重试耗尽或被取消（对应引擎 bpm_ru_deadletter_job，保留完整调度语义）';
COMMENT ON COLUMN pgsch_deadletter_job.id                  IS '作业标识';
COMMENT ON COLUMN pgsch_deadletter_job.handler_type        IS 'handler 类型键';
COMMENT ON COLUMN pgsch_deadletter_job.handler_cfg         IS 'handler 配置载荷（jsonb）';
COMMENT ON COLUMN pgsch_deadletter_job.terminal_reason     IS '终态原因：RETRY_EXHAUSTED（重试耗尽）/ CANCELLED（被取消）';
COMMENT ON COLUMN pgsch_deadletter_job.cancel_reason       IS '取消原因（terminal_reason=CANCELLED 时）';
COMMENT ON COLUMN pgsch_deadletter_job.error_msg           IS '最后一次失败的异常摘要信息';
COMMENT ON COLUMN pgsch_deadletter_job.retries             IS '进入终态时的剩余重试数';
COMMENT ON COLUMN pgsch_deadletter_job.category            IS '作业分类';
COMMENT ON COLUMN pgsch_deadletter_job.app_module          IS '所属应用模块（同 pgsch_job.app_module）';
COMMENT ON COLUMN pgsch_deadletter_job.tenant_id           IS '租户 id';
COMMENT ON COLUMN pgsch_deadletter_job.dedupe_key          IS '任务级互斥键';
COMMENT ON COLUMN pgsch_deadletter_job.priority            IS '原取件优先级（重入时恢复）';
COMMENT ON COLUMN pgsch_deadletter_job.exclusive_key       IS '原互斥串行键（重入时恢复）';
COMMENT ON COLUMN pgsch_deadletter_job.repeat              IS '原 ISO 8601 重复表达式（重入时恢复）';
COMMENT ON COLUMN pgsch_deadletter_job.end_date            IS '原重复截止时间（重入时恢复）';
COMMENT ON COLUMN pgsch_deadletter_job.suspended           IS '原软挂起标记（重入时恢复）';
COMMENT ON COLUMN pgsch_deadletter_job.is_exclusive        IS '原宿主独占语义标记（重入时恢复）';
COMMENT ON COLUMN pgsch_deadletter_job.original_created_at IS '首次入队时刻（非进入死信时刻）';
COMMENT ON COLUMN pgsch_deadletter_job.initial_retries     IS '初始重试预算总额';
COMMENT ON COLUMN pgsch_deadletter_job.error_code          IS '结构化错误码（如有）';
COMMENT ON COLUMN pgsch_deadletter_job.error_stack         IS '异常调用栈跟踪（脱敏文本）';
COMMENT ON COLUMN pgsch_deadletter_job.error_signature     IS '归一化错误签名（handler+errorClass+normalizedMsg，用于排查聚合）';
COMMENT ON COLUMN pgsch_deadletter_job.error_details       IS '宿主提供的结构化诊断上下文元数据（jsonb）';
COMMENT ON COLUMN pgsch_deadletter_job.created_at          IS '进入终态时间';

-- 状态迁移轨迹（最小轨迹表，R16/D9）
CREATE TABLE IF NOT EXISTS pgsch_state_history (
  id          bigserial PRIMARY KEY,
  job_id      text NOT NULL,
  from_status text,
  to_status   text NOT NULL,
  reason      text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_pgsch_state_history_job ON pgsch_state_history (job_id, id);

COMMENT ON TABLE  pgsch_state_history             IS 'pg-scheduler 作业状态迁移轨迹（排障/审计，R16）';
COMMENT ON COLUMN pgsch_state_history.id          IS '自增主键（同时用于时间顺序）';
COMMENT ON COLUMN pgsch_state_history.job_id      IS '作业标识';
COMMENT ON COLUMN pgsch_state_history.from_status IS '迁移前状态';
COMMENT ON COLUMN pgsch_state_history.to_status   IS '迁移后状态';
COMMENT ON COLUMN pgsch_state_history.reason      IS '迁移原因/备注';
COMMENT ON COLUMN pgsch_state_history.created_at  IS '迁移发生时间';

-- 节点注册/心跳/对账（R17）
CREATE TABLE IF NOT EXISTS pgsch_node (
  node_id      text PRIMARY KEY,
  pid          int,
  host         text,
  heartbeat_at timestamptz NOT NULL DEFAULT now(),
  config       jsonb,
  created_at   timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE pgsch_node ADD COLUMN IF NOT EXISTS config jsonb;

COMMENT ON TABLE  pgsch_node              IS 'pg-scheduler 调度节点注册表：实例标识 + 心跳，用于对账（R17）';
COMMENT ON COLUMN pgsch_node.node_id      IS '节点唯一标识（= 取件 lock_owner）';
COMMENT ON COLUMN pgsch_node.pid          IS '进程 pid';
COMMENT ON COLUMN pgsch_node.host         IS '主机名';
COMMENT ON COLUMN pgsch_node.heartbeat_at IS '最近心跳时间';
COMMENT ON COLUMN pgsch_node.config       IS '调度节点有效运行参数快照（batchSize/pollIntervalMs/lockTimeoutMs等）';
COMMENT ON COLUMN pgsch_node.created_at   IS '节点首次注册时间';

-- 跨实例一致的配置开关（R11）
CREATE TABLE IF NOT EXISTS pgsch_config (
  key        text PRIMARY KEY,
  value      jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE  pgsch_config            IS 'pg-scheduler 跨实例配置表（如 enabled_job_categories，落 DB 不落进程内存，R11）';
COMMENT ON COLUMN pgsch_config.key        IS '配置键';
COMMENT ON COLUMN pgsch_config.value      IS '配置值（jsonb）';
COMMENT ON COLUMN pgsch_config.updated_at IS '更新时间';

-- 任务定义表（v0.04）：装配层声明的周期任务清单，运行参数（频率/启停）在线可调，不发版
CREATE TABLE IF NOT EXISTS pgsch_task_def (
  code           text PRIMARY KEY,
  cron_or_repeat text NOT NULL,
  enabled        boolean NOT NULL DEFAULT true,
  remark         text,
  category       text,
  app_module     text,
  priority       int NOT NULL DEFAULT 0,
  handler_type   text NOT NULL,
  handler_cfg    jsonb,
  source         text NOT NULL DEFAULT 'decorator',
  default_cron   text,
  last_run_at    timestamptz,
  last_result    text,
  last_error     text,
  last_duration_ms int,
  next_run_at    timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE pgsch_task_def ADD COLUMN IF NOT EXISTS source           text NOT NULL DEFAULT 'decorator';
ALTER TABLE pgsch_task_def ADD COLUMN IF NOT EXISTS app_module       text;
ALTER TABLE pgsch_task_def ADD COLUMN IF NOT EXISTS default_cron     text;
ALTER TABLE pgsch_task_def ADD COLUMN IF NOT EXISTS last_duration_ms int;
ALTER TABLE pgsch_task_def ADD COLUMN IF NOT EXISTS created_at       timestamptz NOT NULL DEFAULT now();
CREATE INDEX IF NOT EXISTS idx_pgsch_task_def_category ON pgsch_task_def (category);

COMMENT ON TABLE  pgsch_task_def                IS 'pg-scheduler 任务定义表（v0.04）：装配层声明的周期任务清单，频率/启停在线可调，装饰器默认值仅首次 seed，之后以本表为准';
COMMENT ON COLUMN pgsch_task_def.code            IS '任务唯一标识（装配层装饰器/编程 API 声明的 code），主键';
COMMENT ON COLUMN pgsch_task_def.cron_or_repeat  IS '执行频率：cron 表达式或 ISO 8601 重复（R/PT5M 等），在线可改';
COMMENT ON COLUMN pgsch_task_def.enabled         IS '启停开关：false 时不调度（对应挂起/停止）';
COMMENT ON COLUMN pgsch_task_def.remark          IS '备注（任务中心页面展示）';
COMMENT ON COLUMN pgsch_task_def.category        IS '分类命名空间（如 platform-maintenance），与取件 category 过滤一致';
COMMENT ON COLUMN pgsch_task_def.app_module      IS '所属应用模块（宿主接入时声明：引擎=bpmn，admin 平台任务=admin）';
COMMENT ON COLUMN pgsch_task_def.priority        IS '取件优先级（越小越先），与其它调度域任务互不影响';
COMMENT ON COLUMN pgsch_task_def.handler_type    IS 'handler 类型键：调度到该任务执行逻辑';
COMMENT ON COLUMN pgsch_task_def.handler_cfg     IS 'handler 配置载荷（jsonb），调度器原样透传';
COMMENT ON COLUMN pgsch_task_def.source          IS '任务来源：decorator（装饰器声明）/ bpmn（流程定义产生，只读）/ manual（手动录入）';
COMMENT ON COLUMN pgsch_task_def.default_cron    IS '装饰器声明的默认频率（供「恢复默认」用）';
COMMENT ON COLUMN pgsch_task_def.last_run_at     IS '上次执行时间';
COMMENT ON COLUMN pgsch_task_def.last_result     IS '上次执行结果：success / failed';
COMMENT ON COLUMN pgsch_task_def.last_error      IS '上次执行失败的错误摘要';
COMMENT ON COLUMN pgsch_task_def.last_duration_ms IS '上次执行耗时（毫秒）';
COMMENT ON COLUMN pgsch_task_def.next_run_at     IS '下次预计执行时间';
COMMENT ON COLUMN pgsch_task_def.created_at      IS '定义创建时间';
COMMENT ON COLUMN pgsch_task_def.updated_at      IS '定义最后更新时间';

-- schema 版本门控
CREATE TABLE IF NOT EXISTS pgsch_schema (
  version int NOT NULL
);
COMMENT ON TABLE  pgsch_schema         IS 'pg-scheduler schema 版本号';
COMMENT ON COLUMN pgsch_schema.version IS '已安装 schema 版本';

-- v2 合并：timer 表并入 pgsch_job（due_time），移除独立 timer 表
DROP TABLE IF EXISTS pgsch_timer_job;

-- v3 数据边界彻底分割：业务列（流程定义/实例/执行 id）移出 pg-scheduler，由宿主自表维护映射。
-- 旧库升级：先删旧索引（否则 DROP COLUMN 因依赖失败），再删列。
DROP INDEX IF EXISTS idx_pgsch_job_procdef;
DROP INDEX IF EXISTS idx_pgsch_job_procinst;
DROP INDEX IF EXISTS idx_pgsch_job_exec;
DROP INDEX IF EXISTS idx_pgsch_dl_procdef;
DROP INDEX IF EXISTS idx_pgsch_dl_procinst;
ALTER TABLE pgsch_job DROP COLUMN IF EXISTS process_definition_id;
ALTER TABLE pgsch_job DROP COLUMN IF EXISTS process_instance_id;
ALTER TABLE pgsch_job DROP COLUMN IF EXISTS execution_id;
ALTER TABLE pgsch_deadletter_job DROP COLUMN IF EXISTS process_definition_id;
ALTER TABLE pgsch_deadletter_job DROP COLUMN IF EXISTS process_instance_id;
ALTER TABLE pgsch_deadletter_job DROP COLUMN IF EXISTS execution_id;
`;

// ─────────────────────────────────────────────────────────────────────────────
// 表名前缀（Quartz 风格：独立制品同库共存多个调度域）
// ─────────────────────────────────────────────────────────────────────────────

/** 默认表前缀。 */
export const DEFAULT_TABLE_PREFIX = 'pgsch_';

/** PostgreSQL 标识符最大字节长度（NAMEDATALEN - 1 = 63 字节）。 */
export const PG_MAX_IDENTIFIER_LENGTH = 63;

/** SCHEMA_SQL 中替换 pgsch_ 后最长的衍生对象名称前缀增量（idx_${prefix}state_history_job 增量为 22）。 */
const MAX_IDENTIFIER_EXTRA_CHARS = 22;

/**
 * 表名前缀校验：只允许小写安全标识符字符，并校验衍生表名/索引名不超出 PostgreSQL 63 字节限制。
 * 建议以 `_` 结尾（如 'pgsch_'、'admin_sch_'、'bpmn_sch_'）。
 */
export function assertTablePrefix(prefix: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(prefix)) {
    throw new Error(
      `[pg-scheduler] 非法表前缀: ${JSON.stringify(prefix)}（仅允许小写字母、数字和下划线，且首字符不能为数字）`,
    );
  }
  if (prefix.length + MAX_IDENTIFIER_EXTRA_CHARS > PG_MAX_IDENTIFIER_LENGTH) {
    throw new Error(
      `[pg-scheduler] 表前缀过长: ${JSON.stringify(prefix)}（前缀长度 ${prefix.length} 超限，生成的标识符如 idx_${prefix}state_history_job 超出 PostgreSQL ${PG_MAX_IDENTIFIER_LENGTH} 字节限制）`,
    );
  }
  return prefix;
}

/** 默认 NOTIFY 频道随表前缀派生：<prefix>job（默认前缀 = 'pgsch_job'）。 */
export function defaultJobNotifyChannel(prefix: string): string {
  return `${assertTablePrefix(prefix)}job`;
}

/**
 * 生成指定前缀的建表 DDL。
 * 实现 = 把默认模板中的 `pgsch_` 文本全局替换为前缀（表名/索引名/迁移语句全覆盖）；
 * ⚠️ 因此模板中的 COMMENT 文本**不得出现 `pgsch_` 字样**（当前全部 COMMENT 用 'pg-scheduler' 连字符写法，无冲突）。
 * 默认前缀时输出与 {@link SCHEMA_SQL} 逐字一致。
 */
export function schemaSql(prefix: string): string {
  return SCHEMA_SQL.replaceAll('pgsch_', assertTablePrefix(prefix));
}

