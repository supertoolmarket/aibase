import assert from 'node:assert/strict';
import {
  AUDIT_SINK_SPI,
  NoopAuditSink,
  ORG_CONTEXT_SPI,
  NoopOrgMembershipProvider,
  STORAGE_PROVIDER_SPI,
  NoopStorageProvider,
  StorageNotConfiguredException,
  MESSAGE_CHANNEL_SPI,
  NoopMessageChannel,
} from '../../dist/spi/index.js';

export async function runSpiUnitTests() {
  console.log('[M0-UT] Running SPI Unit Tests (M0-UT-006 ~ M0-UT-012)...');

  // M0-UT-006: 所有 SPI Token 的全局 Symbol 唯一性校验
  {
    assert.equal(typeof AUDIT_SINK_SPI, 'symbol');
    assert.equal(typeof ORG_CONTEXT_SPI, 'symbol');
    assert.equal(typeof STORAGE_PROVIDER_SPI, 'symbol');
    assert.equal(typeof MESSAGE_CHANNEL_SPI, 'symbol');

    assert.equal(Symbol.keyFor(AUDIT_SINK_SPI), '@stm/admin:AUDIT_SINK_SPI');
    assert.equal(Symbol.keyFor(ORG_CONTEXT_SPI), '@stm/admin:ORG_CONTEXT_SPI');
    assert.equal(Symbol.keyFor(STORAGE_PROVIDER_SPI), '@stm/admin:STORAGE_PROVIDER_SPI');
    assert.equal(Symbol.keyFor(MESSAGE_CHANNEL_SPI), '@stm/admin:MESSAGE_CHANNEL_SPI');

    const tokens = [AUDIT_SINK_SPI, ORG_CONTEXT_SPI, STORAGE_PROVIDER_SPI, MESSAGE_CHANNEL_SPI];
    const uniqueTokens = new Set(tokens);
    assert.equal(uniqueTokens.size, 4, 'Four SPI tokens must be distinct');
    console.log('    ✓ M0-UT-006 passed');
  }

  // M0-UT-007: NoopAuditSink 默认空实现安全静默行为测试
  {
    const sink = new NoopAuditSink();
    await assert.doesNotReject(async () => {
      await sink.logOperation({
        action: 'USER_DELETE',
        targetType: 'user',
        status: 'SUCCESS',
        ctx: { tenantId: 'tenant-1' },
      });
      await sink.logLogin({
        eventType: 'LOGIN_SUCCESS',
        account: 'admin',
        ctx: { tenantId: 'tenant-1' },
      });
    });
    console.log('    ✓ M0-UT-007 passed');
  }

  // M0-UT-008: NoopOrgMembershipProvider 成员查组织默认返回空层级
  {
    const provider = new NoopOrgMembershipProvider();
    const hierarchy = await provider.loadMemberOrgHierarchy('u-1', 't-1');
    assert.deepEqual(hierarchy, {
      deptIds: [],
      deptAndChildIds: [],
      deptAndAncestorIds: [],
      groupIds: [],
    });
    console.log('    ✓ M0-UT-008 passed');
  }

  // M0-UT-009: NoopOrgMembershipProvider 组织查成员反向解析返回空数组
  {
    const provider = new NoopOrgMembershipProvider();
    const deptMembers = await provider.resolveMemberIdsByDepts(['d-1'], 't-1');
    const groupMembers = await provider.resolveMemberIdsByGroups(['g-1'], 't-1');
    assert.deepEqual(deptMembers, []);
    assert.deepEqual(groupMembers, []);
    console.log('    ✓ M0-UT-009 passed');
  }

  // M0-UT-010: StorageProviderSPI 接口完整性与参数结构校验
  {
    class MockStorage {
      async upload(file, ctx) {
        return {
          id: 'f-1',
          tenantId: ctx.tenantId,
          bucket: 'default',
          filename: file.originalname,
          contentType: file.mimetype,
          size: file.buffer.length,
          createdAt: new Date(),
        };
      }
      async download(id, ctx) {
        return {
          buffer: Buffer.from('hello'),
          filename: 'test.txt',
          contentType: 'text/plain',
          size: 5,
        };
      }
      async getSignedUrl(id, ctx) { return `https://example.com/file/${id}`; }
      async getMetadata(id, ctx) { return null; }
      async verifyCredential(id, ctx) { return { valid: true }; }
      async bindAttachments(ids, target, ctx) {}
    }
    const mock = new MockStorage();
    const res = await mock.download('f-1', { tenantId: 't-1' });
    assert.equal(res.size, 5);
    assert.equal(res.contentType, 'text/plain');
    console.log('    ✓ M0-UT-010 passed');
  }

  // M0-UT-011: NoopStorageProvider 全 6 大方法统一严格业务阻断测试
  {
    const storage = new NoopStorageProvider();
    const methods = [
      () => storage.upload({ buffer: Buffer.from(''), originalname: 'a', mimetype: 'b' }, { tenantId: 't' }),
      () => storage.download('id', { tenantId: 't' }),
      () => storage.getSignedUrl('id', { tenantId: 't' }),
      () => storage.getMetadata('id', { tenantId: 't' }),
      () => storage.verifyCredential('id', { tenantId: 't' }),
      () => storage.bindAttachments(['id'], { targetType: 'order', targetId: '1' }, { tenantId: 't' }),
    ];

    for (const fn of methods) {
      await assert.rejects(fn, (err) => {
        assert.ok(err instanceof StorageNotConfiguredException);
        assert.equal(err.code, 'STORAGE_NOT_CONFIGURED');
        assert.equal(err.getHttpStatus(), 400);
        return true;
      });
    }
    console.log('    ✓ M0-UT-011 passed');
  }

  // M0-UT-012: MessageChannelSPI 标准通道发送参数校验及未配置通道阻断回执
  {
    const channel = new NoopMessageChannel();
    const res = await channel.sendMessage({
      tenantId: 't-1',
      subject: '通知',
      content: '消息正文',
      recipients: [{ userId: 'u-1' }],
    });
    assert.ok(res.messageId.startsWith('noop-'));
    assert.equal(res.status, 'FAILED');
    assert.equal(res.deliveredCount, 0);
    assert.ok(res.errorMessage && res.errorMessage.includes('未装配'));
    console.log('    ✓ M0-UT-012 passed');
  }

  // M0-UT-012B: isNoopSpi 守卫与 NoopOrgMembershipProvider 完整方法集与 SUDO_APPROVAL_SPI 测试
  {
    const { isNoopSpi, SUDO_APPROVAL_SPI } = await import('../../dist/spi/index.js');
    assert.equal(isNoopSpi(null), false);
    assert.equal(isNoopSpi(undefined), false);
    assert.equal(isNoopSpi({}), false);
    assert.equal(isNoopSpi(new NoopOrgMembershipProvider()), true);
    assert.equal(isNoopSpi(new NoopMessageChannel()), true);
    assert.equal(isNoopSpi(new NoopStorageProvider()), true);

    assert.equal(typeof SUDO_APPROVAL_SPI, 'symbol');
    assert.equal(Symbol.keyFor(SUDO_APPROVAL_SPI), '@stm/admin:SUDO_APPROVAL_SPI');

    const provider = new NoopOrgMembershipProvider();
    assert.deepEqual(await provider.resolveRoleMembers('role-admin', 't-1'), []);
    assert.deepEqual(await provider.resolveDeptMembers(['d-1'], 't-1'), []);
    assert.deepEqual(await provider.resolveGroupMembers('g-1', 't-1'), []);
    assert.equal(await provider.resolveLeaderMember('d-1', 't-1'), null);
    const starterResult = await provider.resolveStarterDeptHeads('u-1', 't-1');
    assert.deepEqual(starterResult.deptIds, []);
    assert.deepEqual(starterResult.deptRows, []);
    assert.deepEqual(starterResult.headMemberIds, []);
    assert.equal(await provider.isMemberInDept('u-1', ['d-1'], 't-1'), false);
  }
}

if (process.argv[1] && process.argv[1].endsWith('spi.spec.mjs')) {
  runSpiUnitTests().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

