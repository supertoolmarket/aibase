/**
 * 工具与动作执行模式枚举
 * 对齐 [REQ-05-02] 破坏性动作物理排他剪枝规范
 */
export enum ExecutionMode {
  AUTONOMOUS = 'autonomous',       // 全自主推演执行
  HITL_CONFIRM = 'hitl_confirm',   // 需要人在回路 (HITL) 确认
  HUMAN_ONLY = 'human_only',       // 物理排他：仅限人类操作，严禁 AI 代签/执行
}

/**
 * 判定指定执行模式是否为人类排他动作
 */
export function isHumanOnlyMode(mode?: ExecutionMode): boolean {
  return mode === ExecutionMode.HUMAN_ONLY;
}

