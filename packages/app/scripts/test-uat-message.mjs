#!/usr/bin/env node
/**
 * M3-05 消息通知中心插件 · 用户端到端 UAT 自动化验证辅助脚本
 * 零第三方依赖 (纯 Node.js 原生 fetch / crypto 实现，无 jq 依赖)
 */

const BASE_URL = process.env.API_URL || 'http://localhost:3008/api';

async function postJson(url, body, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  return res.json();
}

async function getJson(url, token) {
  const headers = {};
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(url, { headers });
  return res.json();
}

async function loginAndSelectTenant(identifier, password) {
  const loginRes = await postJson(`${BASE_URL}/auth/login`, { identifier, password });
  if (loginRes.code !== 200 || !loginRes.data?.accountToken) {
    throw new Error(`登录失败: ${loginRes.message || JSON.stringify(loginRes)}`);
  }
  const { accountToken, tenants, account } = loginRes.data;
  const tenantId = tenants?.[0]?.tenantId;
  if (!tenantId) {
    throw new Error('未检索到可用租户');
  }

  const selectRes = await postJson(
    `${BASE_URL}/auth/select-tenant`,
    { tenantId },
    accountToken,
  );
  if (selectRes.code !== 200 || !selectRes.data?.accessToken) {
    throw new Error(`选择租户失败: ${selectRes.message || JSON.stringify(selectRes)}`);
  }

  return {
    account,
    tenantId,
    membershipId: selectRes.data.currentMemberId,
    accessToken: selectRes.data.accessToken,
  };
}

async function runUatSuite() {
  console.log('================================================================================');
  console.log('=== [M3-05 消息通知中心插件] 端到端 (UAT) API 级自动化校验 ===');
  console.log('================================================================================\n');

  // 1. 登录租户 A 管理员 (李肖)
  process.stdout.write('[1/6] 登录管理员账号 (13800000001)... ');
  const adminA = await loginAndSelectTenant('13800000001', 'admin12345');
  console.log(`✓ 成功 (账号: ${adminA.account.displayName}, 租户: ${adminA.tenantId})`);

  // 2. 查询初始未读消息数
  process.stdout.write('[2/6] 查询当前未读计数... ');
  const unreadBefore = await getJson(`${BASE_URL}/message/unread-count`, adminA.accessToken);
  const countBefore = unreadBefore.data?.count ?? 0;
  console.log(`✓ 成功 (当前未读数: ${countBefore})`);

  // 3. 发布全员广播公告
  process.stdout.write('[3/6] 发送全租户广播公告消息... ');
  const publishTitle = `系统维护测试通知 [${Date.now()}]`;
  const pubRes = await postJson(
    `${BASE_URL}/message/publish`,
    {
      category: 'announcement',
      type: 'maintenance_notice',
      title: publishTitle,
      content: '本通知由 M3-05 UAT 自动化验证套件生成，用于端到端验证消息投递与广播展开。',
      targetType: 'all',
      priority: 'high',
    },
    adminA.accessToken,
  );

  if (pubRes.code !== 200 || !pubRes.data?.messageId) {
    throw new Error(`广播发布失败: ${pubRes.message || JSON.stringify(pubRes)}`);
  }
  const msgId = pubRes.data.messageId;
  const rcptCount = pubRes.data.recipientCount;
  console.log(`✓ 成功 (MessageId: ${msgId}, 投递成员数: ${rcptCount})`);

  // 4. 校验未读计数递增与个人消息列表
  process.stdout.write('[4/6] 校验个人未读数递增与消息列表首行... ');
  const unreadAfter = await getJson(`${BASE_URL}/message/unread-count`, adminA.accessToken);
  const countAfter = unreadAfter.data?.count ?? 0;
  if (countAfter !== countBefore + 1) {
    throw new Error(`未读计数未如期递增: 期望 ${countBefore + 1}, 实际 ${countAfter}`);
  }

  const listRes = await getJson(`${BASE_URL}/message/my?page=1&pageSize=5`, adminA.accessToken);
  const latestItem = listRes.data?.items?.[0];
  if (!latestItem || latestItem.id !== msgId) {
    throw new Error(`消息列表最新项未匹配刚刚发送的消息: ${JSON.stringify(latestItem)}`);
  }
  console.log(`✓ 成功 (最新消息: "${latestItem.title}", 未读数: ${countAfter})`);

  // 5. 标为已读单条消息与未读数回落
  process.stdout.write('[5/6] 执行单条消息标为已读... ');
  const readRes = await postJson(
    `${BASE_URL}/message/my/${msgId}/read`,
    {},
    adminA.accessToken,
  );
  if (readRes.code !== 200) {
    throw new Error(`标记已读失败: ${readRes.message}`);
  }
  const unreadFinal = await getJson(`${BASE_URL}/message/unread-count`, adminA.accessToken);
  if (unreadFinal.data?.count !== countBefore) {
    throw new Error(`已读扣减未生效: 期望 ${countBefore}, 实际 ${unreadFinal.data?.count}`);
  }
  console.log(`✓ 成功 (未读数成功扣减回 ${unreadFinal.data?.count})`);

  // 6. 验证全员一键标为已读与归档接口透明访问
  process.stdout.write('[6/6] 校验全部标读与历史归档查询接口... ');
  const readAllRes = await postJson(`${BASE_URL}/message/my/read-all`, {}, adminA.accessToken);
  if (readAllRes.code !== 200) {
    throw new Error(`全部标读失败: ${readAllRes.message}`);
  }
  const archRes = await getJson(`${BASE_URL}/message/my/archives?page=1&pageSize=5`, adminA.accessToken);
  if (archRes.code !== 200) {
    throw new Error(`查询归档历史失败: ${archRes.message}`);
  }
  console.log(`✓ 成功 (标读响应正常, 归档记录数: ${archRes.data?.total || 0})`);

  console.log('\n================================================================================');
  console.log('🎉 [M3-05 消息通知中心插件] 全部 6 项 API 端到端核心流转验证 100% 成功！');
  console.log('🌐 请打开浏览器访问 http://localhost:8088 继续进行界面交互验证。');
  console.log('================================================================================\n');
}

runUatSuite().catch((err) => {
  console.error('\n❌ UAT 自动化测试出现异常:', err);
  process.exit(1);
});
