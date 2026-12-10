import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import { AiMarkdownViewer } from '../../src/components/AiMarkdownViewer';

describe('AiMarkdownViewer Component (UT-UI-08, UT-UI-09, REQ-01-12)', () => {
  it('标准 GFM 富文本排版渲染：标题、列表、引用与复杂表格', () => {
    const markdown = `
# 流程概览

这是一段描述文字。

> 这是重要提示引用

- 步骤一：创建表单
- 步骤二：配置审批人

| 字段名 | 类型 | 说明 |
| :--- | :--- | :--- |
| id | string | 唯一标识 |
| status | number | 运行状态 |
`;

    const { container } = render(<AiMarkdownViewer content={markdown} />);

    // 标题
    expect(screen.getByText('流程概览')).toBeDefined();
    expect(container.querySelector('h1')).toBeDefined();

    // 引用
    expect(screen.getByText('这是重要提示引用')).toBeDefined();
    expect(container.querySelector('blockquote')).toBeDefined();

    // 列表项
    expect(screen.getByText('步骤一：创建表单')).toBeDefined();
    expect(screen.getByText('步骤二：配置审批人')).toBeDefined();
    expect(container.querySelector('ul')).toBeDefined();

    // GFM 复杂表格
    expect(container.querySelector('table')).toBeDefined();
    expect(container.querySelector('thead')).toBeDefined();
    expect(container.querySelector('tbody')).toBeDefined();
    expect(screen.getByText('字段名')).toBeDefined();
    expect(screen.getByText('唯一标识')).toBeDefined();
  });

  it('代码块独立提取为 CodeBlock 组件渲染', () => {
    const markdown = `
请参考以下 SQL 查询语句：

\`\`\`sql
SELECT * FROM bpm_task WHERE assignee = 'lixiao';
\`\`\`
`;

    const { container } = render(<AiMarkdownViewer content={markdown} />);

    expect(screen.getByText('sql')).toBeDefined();
    expect(container.querySelector('code')?.textContent).toContain("SELECT * FROM bpm_task WHERE assignee = 'lixiao';");
    expect(screen.getByRole('button', { name: /复制/i })).toBeDefined();
  });

  it('打字机流式容错：未闭合的 ``` 代码围栏在流式吐字中自动容错闭合，零白屏崩溃 (UT-UI-09)', () => {
    // 模拟流式吐字中途的截断片段
    const unfinishedStream = `
正在为您编写执行逻辑：

\`\`\`typescript
interface TaskRecord {
  taskId: string;
  count: number;
`;

    // isStreaming=true 开启流式容错
    const { container } = render(
      <AiMarkdownViewer content={unfinishedStream} isStreaming={true} />,
    );

    expect(screen.getByText('正在为您编写执行逻辑：')).toBeDefined();
    expect(screen.getByText('typescript')).toBeDefined();
    expect(container.querySelector('code')?.textContent).toContain('interface TaskRecord {');
    expect(container.querySelector('code')?.textContent).toContain('taskId: string;');
  });

  it('内容为空时优雅渲染空容器', () => {
    const { container } = render(<AiMarkdownViewer content="" />);
    expect(container.querySelector('[data-testid="ai-markdown-viewer"]')).toBeDefined();
  });
});
