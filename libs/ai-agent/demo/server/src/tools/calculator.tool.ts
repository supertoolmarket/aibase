import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import {
  defineServerTool,
  type ServerToolManifest,
} from '@supertoolmarket/ai-agent-core';

export const CalculatorInputSchema = z.object({
  expression: z
    .string()
    .min(1)
    .describe('待计算的四则运算表达式，支持 +, -, *, /, %, 括号，例如 "(12 + 8) * 3"'),
});

export const CalculatorOutputSchema = z.object({
  expression: z.string().describe('原始计算表达式'),
  result: z.number().describe('计算结果数值'),
});

export type CalculatorInput = z.infer<typeof CalculatorInputSchema>;
export type CalculatorOutput = z.infer<typeof CalculatorOutputSchema>;

/**
 * 递归下降安全算术解析器（零外部依赖，彻底杜绝 eval / new Function 代码注入）
 */
export function evaluateMathExpression(expr: string): number {
  const sanitized = expr.replace(/\s+/g, '');
  if (!sanitized) {
    throw new Error('表达式不能为空');
  }
  if (!/^[-+*/%().0-9]+$/.test(sanitized)) {
    throw new Error('表达式包含非法字符，仅允许数字与基础算术运算符 (+, -, *, /, %, ())');
  }

  let index = 0;

  function parsePrimary(): number {
    if (sanitized[index] === '(') {
      index++; // 跳过 '('
      const val = parseExpression();
      if (sanitized[index] !== ')') {
        throw new Error('括号不匹配');
      }
      index++; // 跳过 ')'
      return val;
    }
    // 处理一元正负号
    if (sanitized[index] === '-') {
      index++;
      return -parsePrimary();
    }
    if (sanitized[index] === '+') {
      index++;
      return parsePrimary();
    }
    const start = index;
    while (index < sanitized.length && /[0-9.]/.test(sanitized[index])) {
      index++;
    }
    if (start === index) {
      throw new Error(`意外字符: ${sanitized[index] ?? 'EOF'}`);
    }
    const num = Number(sanitized.slice(start, index));
    if (Number.isNaN(num)) {
      throw new Error(`非法数字: ${sanitized.slice(start, index)}`);
    }
    return num;
  }

  function parseTerm(): number {
    let left = parsePrimary();
    while (index < sanitized.length) {
      const op = sanitized[index];
      if (op === '*' || op === '/' || op === '%') {
        index++;
        const right = parsePrimary();
        if (op === '*') left *= right;
        else if (op === '/') {
          if (right === 0) throw new Error('除数不能为 0');
          left /= right;
        } else if (op === '%') {
          if (right === 0) throw new Error('模数不能为 0');
          left %= right;
        }
      } else {
        break;
      }
    }
    return left;
  }

  function parseExpression(): number {
    let left = parseTerm();
    while (index < sanitized.length) {
      const op = sanitized[index];
      if (op === '+' || op === '-') {
        index++;
        const right = parseTerm();
        if (op === '+') left += right;
        else left -= right;
      } else {
        break;
      }
    }
    return left;
  }

  const result = parseExpression();
  if (index < sanitized.length) {
    throw new Error(`未解析的尾部字符: ${sanitized.slice(index)}`);
  }
  return result;
}

/**
 * 官方标准第三方参考工具：安全数学计算器 (CalculatorToolProvider)
 * 特点：
 * 1. 零中台依赖，零数据库连接，100% 独立可运行；
 * 2. 严格 Zod 入参与出参契约；
 * 3. 采用 defineServerTool 声明标准 ServerToolManifest。
 */
@Injectable()
export class CalculatorToolProvider {
  getManifest(): ServerToolManifest<CalculatorInput, CalculatorOutput> {
    return defineServerTool<CalculatorInput, CalculatorOutput>({
      name: 'calculator',
      label: '安全数学计算器',
      description: '执行标准四则运算表达式求值，支持加减乘除、取模与嵌套括号',
      parameters: CalculatorInputSchema,
      outputSchema: CalculatorOutputSchema,
      execute: async (args) => {
        const result = evaluateMathExpression(args.expression);
        return {
          expression: args.expression,
          result,
        };
      },
    });
  }
}
