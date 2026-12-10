import { describe, it, expect } from 'vitest';
import { ExecutionMode, isHumanOnlyMode } from '../../src/enums/execution-mode';

describe('ExecutionMode Enum & Predicates (TC-CORE-EXEC-01 & 02)', () => {
  it('应包含标准 3 种执行模式定义', () => {
    expect(ExecutionMode.AUTONOMOUS).toBe('autonomous');
    expect(ExecutionMode.HITL_CONFIRM).toBe('hitl_confirm');
    expect(ExecutionMode.HUMAN_ONLY).toBe('human_only');

    const modes = Object.values(ExecutionMode);
    expect(modes).toEqual(['autonomous', 'hitl_confirm', 'human_only']);
  });

  it('isHumanOnlyMode 判定断言', () => {
    expect(isHumanOnlyMode(ExecutionMode.HUMAN_ONLY)).toBe(true);
    expect(isHumanOnlyMode(ExecutionMode.AUTONOMOUS)).toBe(false);
    expect(isHumanOnlyMode(ExecutionMode.HITL_CONFIRM)).toBe(false);
    expect(isHumanOnlyMode(undefined)).toBe(false);
  });
});

