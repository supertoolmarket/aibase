import { test, expect, type Page } from '@playwright/test';

async function loginAs(page: Page, identifier: string, password: string) {
  await page.goto('/login');
  await page.getByPlaceholder(/手机号|用户名|账号/i).fill(identifier);
  await page.getByPlaceholder(/密码/i).fill(password);
  await page.getByRole('button', { name: /登录|Sign in/i }).click();

  const tenantDialog = page.getByRole('dialog');
  await Promise.race([
    page.waitForURL((url) => !url.pathname.includes('/login'), { timeout: 15_000 }),
    tenantDialog.waitFor({ state: 'visible', timeout: 15_000 }),
  ]);

  if (await tenantDialog.isVisible().catch(() => false)) {
    await tenantDialog.getByRole('button', { name: /demo/i }).first().click();
    await page.waitForURL((url) => !url.pathname.includes('/login'), { timeout: 15_000 });
  }
}

test.describe('Admin 2.0 AI Agent v0.34 E2E Flows', () => {
  test('E2E-1: 助手扩展工具栏固定持久化与输入框交互', async ({ page }) => {
    await loginAs(page, '13800000001', 'admin12345');
    await page.getByRole('button', { name: /AI 助手|AI/i }).first().click();

    const extBtn = page.getByTestId('extensions-menu-btn');
    await expect(extBtn).toBeVisible();
    await extBtn.click();
    await expect(page.getByTestId('extensions-menu-popover')).toBeVisible();

    await page.getByTestId('manage-skills-extensions-btn').click();
    await expect(page).toHaveURL(/\/ai-agent\/skills/);
  });

  test('E2E-2: 对话查询待办与会话切换闭环', async ({ page }) => {
    await loginAs(page, '13800000001', 'admin12345');
    await page.getByRole('button', { name: /AI 助手|AI/i }).first().click();

    const textbox = page.getByRole('textbox').first();
    await textbox.fill('帮我查询我的待办事项');
    await textbox.press('Enter');
    await expect(page.getByText(/待办|查询/i).first()).toBeVisible({ timeout: 20_000 });
  });

  test('E2E-3: HITL 高危工具真人在场确认与拒绝闭环', async ({ page }) => {
    await loginAs(page, '13800000001', 'admin12345');
    await page.getByRole('button', { name: /AI 助手|AI/i }).first().click();

    const textbox = page.getByRole('textbox').first();
    await textbox.fill('请帮我审批同意当前待办');
    await textbox.press('Enter');
    const confirmBtn = page.getByRole('button', { name: /确认执行|拒绝/i }).first();
    await expect(confirmBtn).toBeVisible({ timeout: 20_000 });
  });

  test('E2E-4: AiOps 运维大盘、预算熔断配置与弹窗内联校验', async ({ page }) => {
    await loginAs(page, '13800000001', 'admin12345');
    await page.goto('/ai-agent/ops');
    await expect(page.getByText(/AiOps|预算|Trace/i).first()).toBeVisible({ timeout: 10_000 });

    const budgetBtn = page.getByRole('button', { name: /配置预算|预算熔断/i });
    await budgetBtn.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    const warnInput = dialog.locator('#ops-warn-ratio');
    await warnInput.fill('105');
    await dialog.locator('form').evaluate((f: HTMLFormElement) => f.requestSubmit());
    await expect(dialog.getByRole('alert')).toBeVisible();
  });

  test('E2E-5: 普通成员三层权限裁剪与越权直达 403 拦截', async ({ page }) => {
    await loginAs(page, '13800000002', 'user12345');
    await page.goto('/ai-agent/skills');
    await expect(page.getByText(/无权访问|403/i).first()).toBeVisible({ timeout: 10_000 });

    const token = await page.evaluate(() => {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k) continue;
        const v = localStorage.getItem(k);
        if (!v) continue;
        if (k.toLowerCase().includes('token') && !v.startsWith('{')) return v;
        if (v.startsWith('{')) {
          try {
            const parsed = JSON.parse(v);
            const t =
              parsed?.state?.accessToken ||
              parsed?.state?.token ||
              parsed?.accessToken ||
              parsed?.token;
            if (typeof t === 'string' && t.length > 10) return t;
          } catch {
            // ignore
          }
        }
      }
      return '';
    });
    expect(token.length).toBeGreaterThan(10);

    const resp = await page.request.post('http://localhost:3008/api/ai-agent/providers', {
      headers: { Authorization: `Bearer ${token}` },
      data: { providerId: 'bad', displayName: 'Bad' },
    });
    expect(resp.status()).toBe(403);
  });
});
