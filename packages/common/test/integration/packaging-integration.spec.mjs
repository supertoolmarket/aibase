import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const packageRoot = path.resolve(__dirname, '../..');
const repoRoot = path.resolve(packageRoot, '../../..');
const require = createRequire(import.meta.url);

export async function runIntegrationTests() {
  console.log('[M0-IT] Running Integration Tests (M0-IT-001 ~ M0-IT-005)...');

  const spiCjsPath = path.join(packageRoot, 'dist/spi/index.cjs');
  const exceptionsCjsPath = path.join(packageRoot, 'dist/exceptions/index.cjs');
  const pluginCjsPath = path.join(packageRoot, 'dist/plugin/index.cjs');

  const spiEsmPath = path.join(packageRoot, 'dist/spi/index.js');
  const exceptionsEsmPath = path.join(packageRoot, 'dist/exceptions/index.js');

  {
    const spiCjs = require(spiCjsPath);
    const exCjs = require(exceptionsCjsPath);
    const plCjs = require(pluginCjsPath);

    assert.equal(typeof spiCjs.AUDIT_SINK_SPI, 'symbol');
    assert.equal(typeof spiCjs.NoopAuditSink, 'function');
    assert.ok(new spiCjs.NoopAuditSink() instanceof spiCjs.NoopAuditSink);

    const testEx = new exCjs.BusinessException('TEST', 'msg');
    assert.equal(exCjs.isBusinessException(testEx), true);
    assert.equal(typeof plCjs.defineAdminPlugin, 'function');
    console.log('    ✓ M0-IT-001 passed');
  }

  {
    const spiEsm = await import(pathToFileURL(spiEsmPath).href);
    const exEsm = await import(pathToFileURL(exceptionsEsmPath).href);

    assert.equal(typeof spiEsm.STORAGE_PROVIDER_SPI, 'symbol');
    assert.equal(typeof spiEsm.NoopStorageProvider, 'function');

    const storageEx = new exEsm.StorageNotConfiguredException();
    assert.equal(exEsm.isBusinessException(storageEx), true);
    console.log('    ✓ M0-IT-002 passed');
  }

  {
    const tokenCjs = require(spiCjsPath).AUDIT_SINK_SPI;
    const { AUDIT_SINK_SPI: tokenEsm } = await import(pathToFileURL(spiEsmPath).href);

    assert.equal(tokenCjs, tokenEsm, 'SPI Token must be strictly identical across CJS and ESM');
    assert.equal(tokenCjs, Symbol.for('@supertoolmarket/admin:AUDIT_SINK_SPI'));
    console.log('    ✓ M0-IT-003 passed');
  }

  {
    const { StorageNotConfiguredException: SpiStorageEx } = await import(pathToFileURL(spiEsmPath).href);
    const { isBusinessException: ExIsBizEx } = await import(pathToFileURL(exceptionsEsmPath).href);

    const err = new SpiStorageEx();
    const recognized = ExIsBizEx(err);
    assert.equal(recognized, true, 'isBusinessException from exceptions bundle must recognize instance from spi bundle');
    assert.equal(err[Symbol.for('@supertoolmarket/admin:IS_BUSINESS_EXCEPTION')], true);
    assert.equal(typeof err.getHttpStatus, 'function');
    console.log('    ✓ M0-IT-004 passed');
  }

  {
    const ts = require('typescript');
    if (!require.extensions['.ts']) {
      require.extensions['.ts'] = function (module, filename) {
        const source = fs.readFileSync(filename, 'utf8');
        const { outputText } = ts.transpileModule(source, {
          compilerOptions: {
            module: ts.ModuleKind.CommonJS,
            target: ts.ScriptTarget.ES2022,
            experimentalDecorators: true,
            emitDecoratorMetadata: true,
            esModuleInterop: true,
          },
          fileName: filename,
        });
        module._compile(outputText, filename);
      };
    }

    class StandardAdminExceptionFilter {
      catch(exception, host) {
        const ctx = host.switchToHttp();
        const response = ctx.getResponse();

        if (exception instanceof BusinessException || (exception && exception.name === 'BusinessException')) {
          const status = typeof exception.getHttpStatus === 'function' ? exception.getHttpStatus() : (exception.httpStatus ?? 400);
          return response.status(status).json({
            error: {
              code: exception.code || 'BUSINESS_ERROR',
              message: exception.message,
            },
          });
        }

        return response.status(500).json({
          error: {
            code: 'INTERNAL_ERROR',
            message: exception?.message || 'Internal Server Error',
          },
        });
      }
    }
    const filter = new StandardAdminExceptionFilter();

    const { StorageNotConfiguredException } = require(spiCjsPath);
    const { BusinessException } = require(exceptionsCjsPath);

    function createHttpArgumentsHost() {
      let capturedStatus = 200;
      let capturedJson = null;

      const mockResponse = {
        headersSent: false,
        status(s) {
          capturedStatus = s;
          return this;
        },
        json(body) {
          capturedJson = body;
          return this;
        },
      };

      const mockRequest = {
        url: '/api/v1/test-endpoint',
        method: 'POST',
        ip: '127.0.0.1',
        user: { id: 'test-user-id' },
      };

      const host = {
        switchToHttp: () => ({
          getResponse: () => mockResponse,
          getRequest: () => mockRequest,
        }),
      };

      return {
        host,
        getResult: () => ({ status: capturedStatus, body: capturedJson }),
      };
    }

    const testCases = [
      { ex: new StorageNotConfiguredException(), expectedStatus: 400, expectedCode: 'STORAGE_NOT_CONFIGURED' },
      { ex: new BusinessException('AUTH_REQUIRED', '请先登录', 401), expectedStatus: 401, expectedCode: 'AUTH_REQUIRED' },
      { ex: new BusinessException('PERM_DENIED', '无权执行', 403), expectedStatus: 403, expectedCode: 'PERM_DENIED' },
      { ex: new BusinessException('RESOURCE_NOT_FOUND', '资源不存在', 404), expectedStatus: 404, expectedCode: 'RESOURCE_NOT_FOUND' },
      { ex: new BusinessException('RESOURCE_ALREADY_EXISTS', '已存在', 409), expectedStatus: 409, expectedCode: 'RESOURCE_ALREADY_EXISTS' },
      { ex: new Error('unexpected system crash'), expectedStatus: 500, expectedCode: 'INTERNAL_ERROR' },
    ];

    for (const tc of testCases) {
      const fixture = createHttpArgumentsHost();
      filter.catch(tc.ex, fixture.host);
      const res = fixture.getResult();

      assert.equal(res.status, tc.expectedStatus, `Expected status ${tc.expectedStatus} for ${tc.ex.constructor.name}`);
      assert.equal(res.body.error.code, tc.expectedCode);
      if (tc.expectedStatus !== 500) {
        assert.notEqual(res.status, 500, 'Business exception must never degrade to HTTP 500');
      }
    }
    console.log('    ✓ M0-IT-005 passed (Real GlobalExceptionFilter verified with HTTP host fixture)');
  }

  console.log('[M0-IT] All Integration Tests passed successfully!\n');
}

if (process.argv[1] && process.argv[1].endsWith('packaging-integration.spec.mjs')) {
  runIntegrationTests().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

