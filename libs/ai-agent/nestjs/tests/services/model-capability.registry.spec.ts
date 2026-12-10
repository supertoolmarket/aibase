import { describe, it, expect } from 'vitest';
import { ModelCapabilityRegistryService } from '../../src/services/model-capability-registry.service';
import { BusinessException, ErrorCode } from '@supertoolmarket/ai-agent-core';

describe('ModelCapabilityRegistryService (TC-NEST-CAP-01 ~ TC-NEST-CAP-04)', () => {
  it('TC-NEST-CAP-01: 预置矩阵 (DeepSeek-V3/R1, GPT-4o, Qwen-Max) 正确就绪', () => {
    const registry = new ModelCapabilityRegistryService();
    const models = registry.listModels();

    expect(models.length).toBeGreaterThanOrEqual(5);

    const dsChat = registry.getModel('deepseek-chat');
    expect(dsChat).toBeDefined();
    expect(dsChat?.supportsToolCalling).toBe(true);
    expect(dsChat?.supportsVision).toBe(false);
    expect(dsChat?.isReasoningModel).toBe(false);

    const dsReasoner = registry.getModel('deepseek-reasoner');
    expect(dsReasoner).toBeDefined();
    expect(dsReasoner?.isReasoningModel).toBe(true);
    expect(dsReasoner?.maxOutputTokens).toBe(8_192);

    const gpt4o = registry.getModel('gpt-4o');
    expect(gpt4o).toBeDefined();
    expect(gpt4o?.supportsVision).toBe(true);
    expect(gpt4o?.maxContextTokens).toBe(128_000);
  });

  it('TC-NEST-CAP-02: 任务能力门禁拦截 (视觉 / 工具 / 结构化输出)', () => {
    const registry = new ModelCapabilityRegistryService();

    // 场景 A: 携带图片发给不支持视觉的 deepseek-chat
    expect(() => {
      registry.validateTaskCapability('deepseek-chat', { requiresVision: true });
    }).toThrowError(BusinessException);

    try {
      registry.validateTaskCapability('deepseek-chat', { requiresVision: true });
    } catch (err: any) {
      expect(err.code).toBe(ErrorCode.MODEL_CAPABILITY_MISMATCH); // 10400
      expect(err.message).toContain('不支持图片分析');
    }

    // 场景 B: 要求工具调用，注册一个不支持工具的模型
    registry.registerModel({
      modelId: 'text-only-model',
      providerId: 'custom-prov',
      provider: 'custom',
      displayName: '纯文本模型',
      supportsVision: false,
      supportsToolCalling: false,
      supportsStructuredOutput: false,
      isReasoningModel: false,
      maxContextTokens: 16_000,
      maxOutputTokens: 2_048,
    });

    expect(() => {
      registry.validateTaskCapability('text-only-model', { requiresToolCalling: true });
    }).toThrowError(BusinessException);

    try {
      registry.validateTaskCapability('text-only-model', { requiresToolCalling: true });
    } catch (err: any) {
      expect(err.code).toBe(ErrorCode.MODEL_CAPABILITY_MISMATCH);
      expect(err.message).toContain('不支持工具调用');
    }

    // 场景 C: 要求结构化 JSON 输出
    expect(() => {
      registry.validateTaskCapability('text-only-model', { requiresStructuredOutput: true });
    }).toThrowError(BusinessException);

    try {
      registry.validateTaskCapability('text-only-model', { requiresStructuredOutput: true });
    } catch (err: any) {
      expect(err.code).toBe(ErrorCode.MODEL_CAPABILITY_MISMATCH);
      expect(err.message).toContain('不支持结构化输出');
    }
  });

  it('TC-NEST-CAP-03: 上下文超额与输出预算裁决算法', () => {
    const registry = new ModelCapabilityRegistryService();
    // gpt-4o: maxContextTokens = 128_000, maxOutputTokens = 4_096

    // 用例 1: 输入预估 Token 超出模型上下文上限
    expect(() => {
      registry.validateTaskCapability('gpt-4o', { estimatedTokens: 130_000 });
    }).toThrowError(BusinessException);

    try {
      registry.validateTaskCapability('gpt-4o', { estimatedTokens: 130_000 });
    } catch (err: any) {
      expect(err.code).toBe(ErrorCode.CONTEXT_LENGTH_EXCEEDED); // 10413
    }

    // 用例 2: 物理剩余空间耗尽 (剩余 100 < 128)
    expect(() => {
      registry.validateTaskCapability('gpt-4o', { estimatedTokens: 127_900 });
    }).toThrowError(BusinessException);

    try {
      registry.validateTaskCapability('gpt-4o', { estimatedTokens: 127_900 });
    } catch (err: any) {
      expect(err.code).toBe(ErrorCode.CONTEXT_LENGTH_EXCEEDED);
      expect(err.message).toContain('物理空间耗尽');
    }

    // 用例 3: 上下文充足时，合法小预算 (64 Tokens) 正常放行
    const resSmall = registry.validateTaskCapability('gpt-4o', {
      estimatedTokens: 2_000,
      maxOutputTokensBudget: 64,
    });
    expect(resSmall.effectiveMaxTokens).toBe(64);

    // 用例 4: 输出预算超出模型上限 (20_000 > 4_096)，自动收紧为模型最大输出
    const resOver = registry.validateTaskCapability('gpt-4o', {
      estimatedTokens: 2_000,
      maxOutputTokensBudget: 20_000,
    });
    expect(resOver.effectiveMaxTokens).toBe(4_096);
  });

  it('TC-NEST-CAP-04: 同名模型基于 providerId 无冲突精确路由', () => {
    const registry = new ModelCapabilityRegistryService();

    // 注册两个不同 providerId 的同名模型 gpt-4o
    registry.registerModel({
      modelId: 'gpt-4o',
      providerId: 'provider-azure',
      provider: 'openai',
      displayName: 'Azure 部署的 GPT-4o',
      supportsVision: true,
      supportsToolCalling: true,
      supportsStructuredOutput: true,
      isReasoningModel: false,
      maxContextTokens: 64_000,
      maxOutputTokens: 2_048,
    });

    registry.registerModel({
      modelId: 'gpt-4o',
      providerId: 'provider-direct',
      provider: 'openai',
      displayName: '官方直连 GPT-4o',
      supportsVision: true,
      supportsToolCalling: true,
      supportsStructuredOutput: true,
      isReasoningModel: false,
      maxContextTokens: 128_000,
      maxOutputTokens: 4_096,
    });

    const azureModel = registry.getModel('gpt-4o', 'provider-azure');
    expect(azureModel?.displayName).toBe('Azure 部署的 GPT-4o');
    expect(azureModel?.maxContextTokens).toBe(64_000);

    const directModel = registry.getModel('gpt-4o', 'provider-direct');
    expect(directModel?.displayName).toBe('官方直连 GPT-4o');
    expect(directModel?.maxContextTokens).toBe(128_000);
  });
});
