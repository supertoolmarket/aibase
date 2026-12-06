import assert from 'node:assert/strict';
import {
  BusinessException,
  StorageNotConfiguredException,
  isBusinessException,
  IS_BUSINESS_EXCEPTION,
} from '../../dist/exceptions/index.js';

export async function runExceptionsUnitTests() {
  console.log('[M0-UT] Running Exceptions Unit Tests (M0-UT-013 ~ M0-UT-017)...');

  // M0-UT-013: BusinessException 基础构造与属性保持
  {
    const ex = new BusinessException(
      'ORDER_EXPIRED',
      '订单已过期',
      400,
      '订单号: 123',
      { field: ['error'] },
    );
    assert.equal(ex.name, 'BusinessException');
    assert.equal(ex.message, '订单已过期');
    assert.equal(ex.code, 'ORDER_EXPIRED');
    assert.equal(ex.httpStatus, 400);
    assert.equal(ex.details, '订单号: 123');
    assert.deepEqual(ex.fieldErrors, { field: ['error'] });
    assert.equal(ex.isBusinessException, true);
    assert.equal(ex[IS_BUSINESS_EXCEPTION], true);
    console.log('    ✓ M0-UT-013 passed');
  }

  // M0-UT-014: BusinessException 缺省状态码时自动查表推导验证
  {
    const tests = [
      { code: 'AUTH_REQUIRED', expected: 401 },
      { code: 'AUTH_TOKEN_INVALID', expected: 401 },
      { code: 'PERM_DENIED', expected: 403 },
      { code: 'PERM_RLS_DENIED', expected: 403 },
      { code: 'RESOURCE_NOT_FOUND', expected: 404 },
      { code: 'USER_NOT_FOUND', expected: 404 },
      { code: 'RESOURCE_ALREADY_EXISTS', expected: 409 },
      { code: 'CONFLICT', expected: 409 },
      { code: 'VALIDATION_ERROR', expected: 422 },
      { code: 'RATE_LIMITED', expected: 429 },
      { code: 'CUSTOM_BIZ_CODE', expected: 400 }, // 未知兜底 400
    ];

    for (const { code, expected } of tests) {
      const ex = new BusinessException(code, 'some message');
      assert.equal(ex.getHttpStatus(), expected, `Error code ${code} should map to ${expected}`);
    }
    console.log('    ✓ M0-UT-014 passed');
  }

  // M0-UT-015: BusinessException 显式 httpStatus 优先级高于自动推导
  {
    const ex = new BusinessException('AUTH_REQUIRED', '认证失败但指定403', 403);
    assert.equal(ex.getHttpStatus(), 403, 'Explicit httpStatus must take precedence over mapping table');
    console.log('    ✓ M0-UT-015 passed');
  }

  // M0-UT-016: StorageNotConfiguredException 继承关系与固定属性测试
  {
    const ex = new StorageNotConfiguredException();
    assert.ok(ex instanceof BusinessException);
    assert.ok(ex instanceof Error);
    assert.equal(ex.code, 'STORAGE_NOT_CONFIGURED');
    assert.equal(ex.getHttpStatus(), 400);
    assert.ok(ex.message.includes('未启用对象存储插件'));
    console.log('    ✓ M0-UT-016 passed');
  }

  // M0-UT-017: isBusinessException 守卫函数多维兼容性与反例收紧测试
  {
    // 正例 1: 真实 BusinessException
    assert.equal(isBusinessException(new BusinessException('BIZ_ERR', 'msg')), true);
    // 正例 2: 派生 StorageNotConfiguredException
    assert.equal(isBusinessException(new StorageNotConfiguredException()), true);
    // 正例 3: 跨 Bundle 鸭子类型对象
    assert.equal(
      isBusinessException({
        [IS_BUSINESS_EXCEPTION]: true,
        code: 'BIZ_CODE',
        getHttpStatus: () => 400,
      }),
      true,
    );

    // 负例 4: 仅有标记，缺失 code 与 getHttpStatus
    assert.equal(isBusinessException({ [IS_BUSINESS_EXCEPTION]: true }), false);
    // 负例 5: 缺失 getHttpStatus 函数
    assert.equal(isBusinessException({ isBusinessException: true, code: 'ERR' }), false);
    // 负例 6: code 非字符串
    assert.equal(
      isBusinessException({
        [IS_BUSINESS_EXCEPTION]: true,
        code: 123,
        getHttpStatus: () => 400,
      }),
      false,
    );
    // 负例 7: 原生 Error
    assert.equal(isBusinessException(new Error('crash')), false);
    // 负例 8: 各类非法/空值
    assert.equal(isBusinessException(null), false);
    assert.equal(isBusinessException(undefined), false);
    assert.equal(isBusinessException('error'), false);
    assert.equal(isBusinessException(500), false);
    assert.equal(isBusinessException({}), false);

    // BusinessException options object overload
    const optEx1 = new BusinessException('OPT_ERR', 'msg', {
      httpStatus: 422,
      subCode: 'SUB_01',
      i18nKey: 'i18n.err',
      i18nParams: { p: 1 },
      details: 'custom details',
      fieldErrors: { fieldA: ['invalid'] },
      extra: { foo: 'bar' },
    });
    assert.equal(optEx1.httpStatus, 422);
    assert.equal(optEx1.subCode, 'SUB_01');
    assert.equal(optEx1.i18nKey, 'i18n.err');
    assert.deepEqual(optEx1.i18nParams, { p: 1 });
    assert.equal(optEx1.details, 'custom details');
    assert.deepEqual(optEx1.fieldErrors, { fieldA: ['invalid'] });
    assert.deepEqual(optEx1.extra, { foo: 'bar' });

    // BusinessException options object fallback details/fieldErrors
    const optEx2 = new BusinessException(
      'OPT_ERR2',
      'msg2',
      { httpStatus: 400 },
      'fallback details',
      { fieldB: ['errB'] },
    );
    assert.equal(optEx2.details, 'fallback details');
    assert.deepEqual(optEx2.fieldErrors, { fieldB: ['errB'] });

    // StorageNotConfiguredException custom message
    const customStorageEx = new StorageNotConfiguredException('自定义未配置信息');
    assert.equal(customStorageEx.message, '自定义未配置信息');

    console.log('    ✓ M0-UT-017 passed');
  }
}

if (process.argv[1] && process.argv[1].endsWith('exceptions.spec.mjs')) {
  runExceptionsUnitTests().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

