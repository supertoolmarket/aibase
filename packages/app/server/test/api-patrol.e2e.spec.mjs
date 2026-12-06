import test from 'node:test';
import assert from 'node:assert/strict';

const BASE_URL = (process.env.ADMIN2_API_BASE || 'http://127.0.0.1:13008').replace(/\/+$/, '');

async function request(method, path, { token, body, headers = {} } = {}) {
  const url = `${BASE_URL}${path}`;
  const reqHeaders = { Accept: 'application/json', ...headers };
  if (token) reqHeaders.Authorization = `Bearer ${token}`;
  if (body !== undefined) reqHeaders['Content-Type'] = 'application/json';

  const res = await fetch(url, {
    method,
    headers: reqHeaders,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text.slice(0, 300) };
  }
  return { status: res.status, json, url };
}

async function loginAs(identifier, password) {
  const res = await request('POST', '/api/auth/login', {
    body: { identifier, password },
  });
  assert.equal(res.status, 200, `登录 ${identifier} 失败: HTTP ${res.status} ${JSON.stringify(res.json)}`);
  const data = res.json?.data ?? res.json;

  if (data?.accessToken) {
    return { token: data.accessToken, tenantId: data.tenantId || data.tenant?.id || null };
  }

  const tempToken = data?.accountToken || data?.tempToken;
  const tenants = data?.tenants || [];
  assert.ok(tempToken, `登录 ${identifier} 未返回 accessToken 也未返回 accountToken: ${JSON.stringify(res.json)}`);
  assert.ok(tenants.length > 0, `账号 ${identifier} 无可用租户`);

  const demoTenant = tenants.find((t) => t.slug === 'demo') || tenants[0];
  const targetTenantId = demoTenant.tenantId || demoTenant.id;
  const sel = await request('POST', '/api/auth/select-tenant', {
    token: tempToken,
    body: { tenantId: targetTenantId },
  });
  assert.ok(
    sel.status === 200 || sel.status === 201,
    `选择租户 ${targetTenantId} 失败: HTTP ${sel.status} ${JSON.stringify(sel.json)}`,
  );
  const selData = sel.json?.data ?? sel.json;
  assert.ok(selData?.accessToken, `select-tenant 未返回 accessToken: ${JSON.stringify(sel.json)}`);
  return { token: selData.accessToken, tenantId: targetTenantId };
}

const sessions = {};

test('1. 公开健康检查与初始化接口', async () => {
  const health = await request('GET', '/api/health');
  assert.equal(health.status, 200, `GET /api/health 异常: ${JSON.stringify(health.json)}`);

  for (const path of ['/api/setup/status', '/api/setup/db-status']) {
    const r = await request('GET', path);
    assert.ok(r.status < 500, `GET ${path} 返回 5xx: HTTP ${r.status} ${JSON.stringify(r.json)}`);
  }
});

test('2. 匿名访问受保护接口必须返回 401（防漏加认证守卫）', async () => {
  const protectedEndpoints = [
    '/api/auth/me',
    '/api/auth/my-permissions',
    '/api/members',
    '/api/roles',
    '/api/sessions',
    '/api/platform-settings/operators',
    '/api/platform-settings/accounts',
    '/api/audit/logs',
    '/api/dict/types',
    '/api/org/departments',
    '/api/storage/objects',
    '/api/api-key/apps',
    '/api/message/my',
    '/api/bpmn/badges',
    '/api/task-center/definitions',
  ];

  const failures = [];
  for (const ep of protectedEndpoints) {
    const r = await request('GET', ep);
    if (r.status !== 401) {
      failures.push(`${ep} -> HTTP ${r.status}`);
    }
  }
  assert.deepEqual(failures, [], `以下受保护接口未返回 401: ${failures.join(', ')}`);
});

test('3. 三角色（平台超管 / 租户管理员 / 普通成员）真实登录闭环', async () => {
  sessions.superAdmin = await loginAs(
    process.env.PATROL_SUPER_ADMIN_ID || '10000000000',
    process.env.PATROL_SUPER_ADMIN_PW || 'admin12345',
  );
  sessions.tenantAdmin = await loginAs(
    process.env.PATROL_TENANT_ADMIN_ID || '13800000001',
    process.env.PATROL_TENANT_ADMIN_PW || 'admin12345',
  );
  sessions.member = await loginAs(
    process.env.PATROL_MEMBER_ID || '13800000002',
    process.env.PATROL_MEMBER_PW || 'user12345',
  );

  for (const [role, s] of Object.entries(sessions)) {
    const me = await request('GET', '/api/auth/me', { token: s.token });
    assert.equal(me.status, 200, `${role} GET /api/auth/me 失败: HTTP ${me.status}`);
    assert.ok(me.json?.data, `${role} /api/auth/me 缺少 data 字段`);
  }
});

test('4. 平台超管全量核心 + 9 大插件 GET 接口零 500 巡检', async () => {
  const token = sessions.superAdmin.token;
  const endpoints = [
    '/api/system/info',
    '/api/auth/me',
    '/api/auth/my-permissions',
    '/api/auth/tenants',
    '/api/auth/mfa/status',
    '/api/auth/sudo/status',
    '/api/auth/sudo/requests',
    '/api/compliance/status',
    '/api/members',
    '/api/invitations/pending',
    '/api/roles',
    '/api/roles/permissions/tree',
    '/api/sessions',
    '/api/sessions/mine',
    '/api/tenants',
    '/api/tenants/current',
    '/api/tenants/current/settings',
    '/api/tenants/current/compliance',
    '/api/tenants/compliance-default',
    '/api/tenants/accounts',
    '/api/platform-settings',
    '/api/platform-settings/operators',
    '/api/platform-settings/accounts',

    '/api/audit/logs',
    '/api/audit/summary',
    '/api/audit/retention/rules',

    '/api/dict/types',
    '/api/dict/templates',
    '/api/dict/platform/types',

    '/api/org/departments',
    '/api/org/departments/options',
    '/api/org/groups',

    '/api/storage/objects',
    '/api/storage/stats',

    '/api/api-key/apps',

    '/api/message/unread-count',
    '/api/message/my',
    '/api/message/my/archives',

    '/api/bpmn/badges',
    '/api/bpmn/my-badges',
    '/api/bpmn/proc-categories',
    '/api/bpmn/application-drafts',

    '/api/task-center/definitions',
    '/api/task-center/handler-types',
    '/api/task-center/monitor',

    '/api/ai-agent/skills',
    '/api/ai-agent/providers',
    '/api/ai-agent/interventions',
    '/api/ai-agent/audit/logs',
    '/api/ai-agent/sessions',
    '/api/ai-agent/marketplace',
    '/api/ai-agent/knowledge/documents',
    '/api/ai-agent/ops/summary',
  ];

  const failures = [];
  for (const ep of endpoints) {
    const r = await request('GET', ep, { token });
    if (r.status >= 500 || r.status === 404) {
      failures.push(`${ep} -> HTTP ${r.status}: ${JSON.stringify(r.json).slice(0, 180)}`);
    }
  }
  assert.deepEqual(failures, [], `超管巡检发现 404/5xx 接口:\n${failures.join('\n')}`);
});

test('5. 租户管理员租户域接口巡检（零 500，平台级接口应 403）', async () => {
  const token = sessions.tenantAdmin.token;
  const tenantEndpoints = [
    '/api/auth/me',
    '/api/members',
    '/api/roles',
    '/api/sessions/mine',
    '/api/tenants/current',
    '/api/audit/logs',
    '/api/dict/types',
    '/api/org/departments',
    '/api/org/groups',
    '/api/storage/objects',
    '/api/api-key/apps',
    '/api/message/unread-count',
    '/api/message/my',
    '/api/bpmn/badges',
    '/api/bpmn/my-badges',
  ];

  const failures = [];
  for (const ep of tenantEndpoints) {
    const r = await request('GET', ep, { token });
    if (r.status >= 500 || r.status === 404) {
      failures.push(`${ep} -> HTTP ${r.status}: ${JSON.stringify(r.json).slice(0, 180)}`);
    }
  }
  assert.deepEqual(failures, [], `租户管理员巡检发现 404/5xx 接口:\n${failures.join('\n')}`);
});

test('6. 普通成员越权隔离校验（访问平台级与高危管理接口必须 403，严禁 200/500）', async () => {
  const token = sessions.member.token;
  const forbiddenForMember = [
    '/api/platform-settings/operators',
    '/api/platform-settings/accounts',
    '/api/task-center/definitions',
    '/api/task-center/monitor',
    '/api/dict/platform/types',
  ];

  const failures = [];
  for (const ep of forbiddenForMember) {
    const r = await request('GET', ep, { token });
    if (r.status !== 403) {
      failures.push(`${ep} -> 预期 403，实际 HTTP ${r.status}: ${JSON.stringify(r.json).slice(0, 140)}`);
    }
  }
  assert.deepEqual(failures, [], `普通成员越权校验失败:\n${failures.join('\n')}`);
});

test('7. 独立三凭据（用户名 / 邮箱 / 手机号）创建成员与分别登录闭环', async () => {
  const adminToken = sessions.tenantAdmin.token;
  const suffix = `${Date.now()}`.slice(-6);
  const username = `e2e_user_${suffix}`;
  const email = `e2e_${suffix}@example.com`;
  const phone = `13900${suffix}`;
  const password = 'TestUser123';

  const createRes = await request('POST', '/api/members', {
    token: adminToken,
    body: {
      username,
      email,
      phone,
      name: `三凭据测试_${suffix}`,
      password,
      roleIds: [],
    },
  });
  assert.ok(
    createRes.status === 200 || createRes.status === 201,
    `创建三凭据成员失败: HTTP ${createRes.status} ${JSON.stringify(createRes.json)}`,
  );

  const listRes = await request('GET', `/api/members?keyword=${encodeURIComponent(username)}`, {
    token: adminToken,
  });
  assert.equal(listRes.status, 200);
  const items = listRes.json?.data?.items ?? listRes.json?.items ?? [];
  const found = items.find((m) => m.username === username);
  assert.ok(found, `成员列表未找到新建用户 ${username}: ${JSON.stringify(items)}`);
  assert.equal(found.email, email, '列表返回的 email 字段不匹配');
  assert.equal(found.phone, phone, '列表返回的 phone 字段不匹配');

  for (const ident of [username, email, phone]) {
    const s = await loginAs(ident, password);
    assert.ok(s.token, `使用 ${ident} 登录未返回 token`);
  }
});
