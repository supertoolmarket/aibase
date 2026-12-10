import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { DynamicSchemaCardPayload } from '@supertoolmarket/ai-agent-core';
import { DynamicSchemaCard } from '../src/cards/DynamicSchemaCard';

describe('M32 L2 参数化动态组合卡片 DynamicSchemaCard ([REQ-01-09-L2])', () => {
  const samplePayload: DynamicSchemaCardPayload = {
    cardId: 'card_expense_01',
    surfaceId: 'surf_1',
    title: '差旅报销补充确认单',
    description: '请补全以下必填要素后提交审核',
    summaryItems: [
      { label: '申请人', value: '王小明' },
      { label: '预算余额', value: '¥12,000', highlight: true },
    ],
    table: {
      columns: [
        { key: 'item', label: '费用项' },
        { key: 'cost', label: '金额' },
      ],
      rows: [
        { item: '高铁票', cost: '¥553' },
        { item: '酒店住宿', cost: '¥820' },
      ],
    },
    chart: {
      title: '费用占比',
      items: [
        { label: '交通', value: 553, unit: '元' },
        { label: '住宿', value: 820, unit: '元' },
      ],
    },
    fields: [
      { name: 'reason', label: '出差事由', type: 'text', required: true, minLength: 2 },
      { name: 'amount', label: '报销总额', type: 'number', required: true, min: 1, max: 10000 },
      {
        name: 'dept',
        label: '归属部门',
        type: 'select',
        required: true,
        options: [
          { label: '市场部', value: 'mkt' },
          { label: '研发部', value: 'rd' },
        ],
      },
      // 模拟非法注入控件类型，必须被白名单安全忽略
      { name: 'evil', label: '恶意脚本', type: 'script' as any },
    ],
    actionName: 'submit_expense',
  };

  it('1. 正确渲染摘要、表格、柱状图与白名单表单，并安全过滤非法控件类型', () => {
    render(<DynamicSchemaCard payload={samplePayload} />);

    expect(screen.getByText('差旅报销补充确认单')).toBeTruthy();
    expect(screen.getByText('王小明')).toBeTruthy();
    expect(screen.getByText('高铁票')).toBeTruthy();
    expect(screen.getByText('费用占比')).toBeTruthy();
    expect(screen.getByTestId('dynamic-schema-ignored-notice-card_expense_01')).toBeTruthy();
    expect(screen.queryByText('恶意脚本')).toBeNull();
  });

  it('2. 留空必填项提交时在卡片内部展示校验 Alert 且不触发 onSubmit；填满合法值后回传结构化数据并置为已提交', async () => {
    const onSubmit = vi.fn();
    render(<DynamicSchemaCard payload={samplePayload} onSubmit={onSubmit} />);

    fireEvent.click(screen.getByTestId('dynamic-schema-submit-card_expense_01'));
    expect(screen.getByTestId('dynamic-schema-error-card_expense_01')).toBeTruthy();
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(/出差事由/), { target: { value: '上海客户签约拜访' } });
    fireEvent.change(screen.getByLabelText(/报销总额/), { target: { value: '1373' } });
    fireEvent.change(screen.getByLabelText(/归属部门/), { target: { value: 'mkt' } });

    fireEvent.click(screen.getByTestId('dynamic-schema-submit-card_expense_01'));

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(1);
    });
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        cardId: 'card_expense_01',
        surfaceId: 'surf_1',
        actionName: 'submit_expense',
        values: {
          reason: '上海客户签约拜访',
          amount: 1373,
          dept: 'mkt',
        },
      }),
    );
    expect(screen.getByTestId('dynamic-schema-submitted-card_expense_01')).toBeTruthy();
  });
});
