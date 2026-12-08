import './setup-env.mjs';
import 'reflect-metadata';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { BusinessException } from '@supertoolmarket/admin-common';
import { apiClient, useAuthStore } from '@supertoolmarket/admin-ui';
import {
  HARD_CAP,
  IS_INTERNAL_STORAGE_POOL,
  PgStorageAdapter,
  S3StorageAdapter,
  STORAGE_ADAPTER,
  STORAGE_BUCKETS,
  STORAGE_DATABASE_POOL,
  STORAGE_SCHEMA_SQL,
  StorageController,
  StorageManagePage,
  StorageModule,
  StoragePickerModal,
  StorageService,
  decodeUploadFilename,
  getMaxSizeBytes,
  getStorageDriver,
  isValidBucket,
  storageBackendPlugin,
  storageDashboardExtension,
  storageFrontendPlugin,
} from '../dist/index.js';

console.log('>>> [START] admin-plugin-storage Exhaustive 100% Coverage Suite');

// Helper to render React components in happy-dom
function render(element) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(element);
  });
  return {
    container,
    root,
    unmount: () => {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

function setInputValue(element, value) {
  if (!element) return;
  const proto = element instanceof window.HTMLTextAreaElement 
    ? window.HTMLTextAreaElement.prototype 
    : window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) {
    setter.call(element, value);
  } else {
    element.value = value;
  }
  element.dispatchEvent(new Event('input', { bubbles: true }));
  element.dispatchEvent(new Event('change', { bubbles: true }));
}

// ==============================================================================
// SUITE 1: Constants, Utilities, Schemas & Plugins Declarations
// ==============================================================================
console.log('>>> [SUITE 1] Constants, Utilities & Schemas');

{
  // isValidBucket
  assert.equal(isValidBucket('logo'), true);
  assert.equal(isValidBucket('avatar'), true);
  assert.equal(isValidBucket('attachment'), true);
  assert.equal(isValidBucket('export'), true);
  assert.equal(isValidBucket('unknown_bucket'), false);

  // getStorageDriver
  const origDriver = process.env['STORAGE_DRIVER'];
  try {
    process.env['STORAGE_DRIVER'] = 's3';
    assert.equal(getStorageDriver(), 's3');
    process.env['STORAGE_DRIVER'] = 'pg';
    assert.equal(getStorageDriver(), 'pg');
    delete process.env['STORAGE_DRIVER'];
    assert.equal(getStorageDriver(), 'pg');
  } finally {
    if (origDriver !== undefined) process.env['STORAGE_DRIVER'] = origDriver;
    else delete process.env['STORAGE_DRIVER'];
  }

  // getMaxSizeBytes
  const origMaxSize = process.env['STORAGE_MAX_SIZE_MB'];
  try {
    delete process.env['STORAGE_MAX_SIZE_MB'];
    assert.equal(getMaxSizeBytes(), 20 * 1024 * 1024);

    process.env['STORAGE_MAX_SIZE_MB'] = '50';
    assert.equal(getMaxSizeBytes(), 50 * 1024 * 1024);

    process.env['STORAGE_MAX_SIZE_MB'] = '0';
    assert.equal(getMaxSizeBytes(), 20 * 1024 * 1024);

    process.env['STORAGE_MAX_SIZE_MB'] = '-5';
    assert.equal(getMaxSizeBytes(), 20 * 1024 * 1024);

    process.env['STORAGE_MAX_SIZE_MB'] = 'invalid_str';
    assert.equal(getMaxSizeBytes(), 20 * 1024 * 1024);
  } finally {
    if (origMaxSize !== undefined) process.env['STORAGE_MAX_SIZE_MB'] = origMaxSize;
    else delete process.env['STORAGE_MAX_SIZE_MB'];
  }

  assert.equal(HARD_CAP, 50 * 1024 * 1024);

  // Schema SQL & DDL verification
  assert.ok(STORAGE_SCHEMA_SQL.includes('CREATE TABLE IF NOT EXISTS admin_storage_objects'));
  assert.ok(STORAGE_SCHEMA_SQL.includes('CREATE TABLE IF NOT EXISTS admin_storage_attachments'));
  assert.ok(STORAGE_SCHEMA_SQL.includes('uq_storage_tenant_id'));
  assert.ok(STORAGE_SCHEMA_SQL.includes('uq_storage_att_object'));

  // Frontend Plugin & Extension
  assert.equal(storageFrontendPlugin.name, 'storage');
  assert.equal(storageFrontendPlugin.kind, 'fullstack');
  assert.equal(storageDashboardExtension.routes.length, 2);
  assert.equal(storageDashboardExtension.menus.length, 1);
  assert.equal(storageDashboardExtension.navItems.length, 1);
  assert.equal(storageDashboardExtension.components.length, 1);
  assert.equal(storageBackendPlugin.name, 'storage');

  console.log('  ✓ SUITE 1: 常量、工具函数、Schema 与扩展导出断言通过');
}

// ==============================================================================
// SUITE 2: PgStorageAdapter & S3StorageAdapter
// ==============================================================================
console.log('>>> [SUITE 2] PgStorageAdapter & S3StorageAdapter');

{
  // PgStorageAdapter
  const pgAdapter = new PgStorageAdapter();
  assert.equal(pgAdapter.driver, 'pg');

  const buf = Buffer.from('hello pg storage');
  const saveRes = await pgAdapter.save({
    id: 'obj_1',
    tenantId: 't1',
    bucket: 'attachment',
    objectKey: 'file.txt',
    contentType: 'text/plain',
    buffer: buf,
  });
  assert.equal(saveRes.data, buf);

  const loaded = await pgAdapter.load({
    id: 'obj_1',
    tenantId: 't1',
    bucket: 'attachment',
    objectKey: 'file.txt',
    contentType: 'text/plain',
    data: buf,
  });
  assert.equal(loaded, buf);

  // load throws if ref.data is null/undefined
  await assert.rejects(
    async () => {
      await pgAdapter.load({
        id: 'obj_1',
        tenantId: 't1',
        bucket: 'attachment',
        objectKey: 'file.txt',
        contentType: 'text/plain',
        data: null,
      });
    },
    (err) => err instanceof BusinessException && err.httpStatus === 404,
  );

  await pgAdapter.remove();
  const presignUrl = await pgAdapter.presign();
  assert.equal(presignUrl, null);

  // S3StorageAdapter
  // 1. Constructor throws if missing credentials
  const origEnv = { ...process.env };
  delete process.env['S3_BUCKET'];
  delete process.env['S3_ACCESS_KEY_ID'];
  delete process.env['S3_SECRET_ACCESS_KEY'];

  assert.throws(() => new S3StorageAdapter(), /STORAGE_DRIVER=s3 但缺少/);
  assert.throws(() => new S3StorageAdapter({ bucket: 'b' }), /STORAGE_DRIVER=s3 但缺少/);
  assert.throws(() => new S3StorageAdapter({ bucket: 'b', accessKeyId: 'k' }), /STORAGE_DRIVER=s3 但缺少/);

  // 2. Successful constructor with explicit config and env fallbacks
  process.env['S3_FORCE_PATH_STYLE'] = 'false';
  delete process.env['S3_ENDPOINT'];
  delete process.env['S3_REGION'];

  const s3AdapterDefault = new S3StorageAdapter({
    bucket: 'my-bucket',
    accessKeyId: 'key',
    secretAccessKey: 'secret',
  });
  assert.equal(s3AdapterDefault.driver, 's3');

  // Custom endpoint, region, forcePathStyle = true
  const s3AdapterCustom = new S3StorageAdapter({
    bucket: 'custom-bucket',
    accessKeyId: 'key',
    secretAccessKey: 'secret',
    endpoint: 'http://localhost:9000',
    region: 'ap-east-1',
    forcePathStyle: true,
  });
  assert.equal(s3AdapterCustom.driver, 's3');

  // Mock s3Adapter send method for save, load, remove, presign
  let sentCommand = null;
  s3AdapterCustom.client.send = async (cmd) => {
    sentCommand = cmd;
    if (cmd.constructor.name === 'GetObjectCommand') {
      return {
        Body: {
          transformToByteArray: async () => new Uint8Array(Buffer.from('s3 payload')),
        },
      };
    }
    return {};
  };

  // Test save with and without contentType
  await s3AdapterCustom.save({
    id: 'obj_s3_1',
    tenantId: 't1',
    bucket: 'attachment',
    objectKey: 'file.txt',
    contentType: 'text/plain',
    buffer: Buffer.from('s3 file'),
  });
  assert.equal(sentCommand.input.Bucket, 'custom-bucket');
  assert.equal(sentCommand.input.Key, 't1/attachment/file.txt');
  assert.equal(sentCommand.input.ContentType, 'text/plain');

  await s3AdapterCustom.save({
    id: 'obj_s3_2',
    tenantId: 't1',
    bucket: 'logo',
    objectKey: 'logo.png',
    contentType: null,
    buffer: Buffer.from('logo png'),
  });
  assert.equal(sentCommand.input.ContentType, undefined);

  // Test load success
  const s3Loaded = await s3AdapterCustom.load({
    id: 'obj_s3_1',
    tenantId: 't1',
    bucket: 'attachment',
    objectKey: 'file.txt',
    contentType: 'text/plain',
  });
  assert.equal(s3Loaded.toString(), 's3 payload');

  // Test load with missing Body or transformToByteArray -> 404
  s3AdapterCustom.client.send = async () => ({ Body: null });
  await assert.rejects(
    async () => {
      await s3AdapterCustom.load({
        id: 'obj_s3_1',
        tenantId: 't1',
        bucket: 'attachment',
        objectKey: 'file.txt',
        contentType: 'text/plain',
      });
    },
    (err) => err instanceof BusinessException && err.httpStatus === 404,
  );

  // Test remove
  await s3AdapterCustom.remove({
    id: 'obj_s3_1',
    tenantId: 't1',
    bucket: 'attachment',
    objectKey: 'file.txt',
    contentType: 'text/plain',
  });
  assert.equal(sentCommand.input.Key, 't1/attachment/file.txt');

  // Test presign 'get' and 'put'
  const urlGet = await s3AdapterCustom.presign({
    id: 'obj_s3_1',
    tenantId: 't1',
    bucket: 'attachment',
    objectKey: 'file.txt',
    contentType: 'text/plain',
  });
  assert.ok(typeof urlGet === 'string');

  const urlPut = await s3AdapterCustom.presign(
    {
      id: 'obj_s3_1',
      tenantId: 't1',
      bucket: 'attachment',
      objectKey: 'file.txt',
      contentType: null,
    },
    'put',
    1800,
  );
  assert.ok(typeof urlPut === 'string');

  // Restore env
  process.env = origEnv;

  console.log('  ✓ SUITE 2: PgStorageAdapter 与 S3StorageAdapter 双适配器全分支断言通过');
}

// ==============================================================================
// SUITE 3: StorageModule Dynamic Registration & Lifecycle Hooks
// ==============================================================================
console.log('>>> [SUITE 3] StorageModule Registration & Lifecycle');

{
  const mockStorageService = {};
  let endCalled = false;
  let endThrow = false;
  const mockPool = {
    end: async () => {
      endCalled = true;
      if (endThrow) throw new Error('Pool end error');
    },
  };

  let registeredSpi = null;
  let unregisteredSpi = null;
  const mockSpiRegistry = {
    registerStorageProvider: (provider) => {
      registeredSpi = provider;
    },
    unregisterStorageProvider: (provider) => {
      unregisteredSpi = provider;
    },
  };

  let registeredPlugin = null;
  let unregisteredPlugin = null;
  const mockExtensionService = {
    registerPlugin: (plugin) => {
      registeredPlugin = plugin;
    },
    unregisterPlugin: (name) => {
      unregisteredPlugin = name;
    },
  };

  // Module instance with all dependencies
  const mod = new StorageModule(
    mockStorageService,
    mockPool,
    true, // isInternalPool
    mockSpiRegistry,
    mockExtensionService,
  );

  mod.onModuleInit();
  assert.equal(registeredSpi, mockStorageService);
  assert.equal(registeredPlugin.name, 'storage');

  await mod.onModuleDestroy();
  assert.equal(unregisteredSpi, mockStorageService);
  assert.equal(unregisteredPlugin, 'storage');
  assert.equal(endCalled, true);

  // onApplicationShutdown calls cleanupResources
  endCalled = false;
  await mod.onApplicationShutdown();
  assert.equal(endCalled, true);

  // cleanupResources error suppression
  endThrow = true;
  await mod.onApplicationShutdown(); // does not throw

  // Module with no optional services
  const bareMod = new StorageModule(mockStorageService);
  bareMod.onModuleInit(); // does not throw
  await bareMod.onModuleDestroy(); // does not throw
  await bareMod.onApplicationShutdown(); // does not throw

  // StorageModule.register variants
  process.env['S3_BUCKET'] = 'test-bucket';
  process.env['S3_ACCESS_KEY_ID'] = 'test-key';
  process.env['S3_SECRET_ACCESS_KEY'] = 'test-secret';

  const dyn1 = StorageModule.register({ pool: mockPool, driver: 's3' });
  assert.ok(dyn1.providers.some((p) => p.provide === STORAGE_DATABASE_POOL && p.useValue === mockPool));
  assert.ok(dyn1.providers.some((p) => p.provide === IS_INTERNAL_STORAGE_POOL && p.useValue === false));
  assert.ok(dyn1.providers.some((p) => p.provide === STORAGE_ADAPTER));

  // Instantiate adapter from dyn1 provider factory
  const s3AdapterFactory = dyn1.providers.find((p) => p.provide === STORAGE_ADAPTER)?.useFactory;
  const s3Inst = s3AdapterFactory();
  assert.equal(s3Inst.driver, 's3');

  const dyn2 = StorageModule.register({ driver: 'pg' });
  const poolFactory = dyn2.providers.find((p) => p.provide === STORAGE_DATABASE_POOL)?.useFactory;
  const poolInst = poolFactory();
  assert.ok(poolInst);
  await poolInst.end().catch(() => {});

  const pgAdapterFactory = dyn2.providers.find((p) => p.provide === STORAGE_ADAPTER)?.useFactory;
  const pgInst = pgAdapterFactory();
  assert.equal(pgInst.driver, 'pg');

  // Test StorageModule.register default fallback driver
  const origEnvDriver = process.env['STORAGE_DRIVER'];
  try {
    process.env['STORAGE_DRIVER'] = 's3';
    const dyn3 = StorageModule.register({});
    const dyn3AdapterFactory = dyn3.providers.find((p) => p.provide === STORAGE_ADAPTER)?.useFactory;
    assert.equal(dyn3AdapterFactory().driver, 's3');

    process.env['STORAGE_DRIVER'] = 'pg';
    const dyn4 = StorageModule.register({});
    const dyn4AdapterFactory = dyn4.providers.find((p) => p.provide === STORAGE_ADAPTER)?.useFactory;
    assert.equal(dyn4AdapterFactory().driver, 'pg');
  } finally {
    if (origEnvDriver) process.env['STORAGE_DRIVER'] = origEnvDriver;
    else delete process.env['STORAGE_DRIVER'];
  }

  // Default arguments to register
  const dynDefault = StorageModule.register();
  assert.ok(dynDefault.module === StorageModule);

  // Static @Module providers (lines 38-56 of storage.module.ts)
  const staticProviders = Reflect.getMetadata('providers', StorageModule);
  assert.ok(staticProviders);

  const staticPoolFactory = staticProviders.find((p) => p.provide === STORAGE_DATABASE_POOL)?.useFactory;
  assert.ok(staticPoolFactory);
  const staticPool1 = staticPoolFactory();
  await staticPool1.end().catch(() => {});

  // With custom DB env vars
  process.env.DB_HOST = '127.0.0.1';
  process.env.DB_PORT = '5433';
  process.env.DB_APP_USER = 'custom_user';
  process.env.DB_APP_PASSWORD = 'custom_pw';
  process.env.DB_NAME = 'custom_db';
  const staticPool2 = staticPoolFactory();
  await staticPool2.end().catch(() => {});

  // In register() without pool with custom env vars
  const poolFactoryCustom = dynDefault.providers.find((p) => p.provide === STORAGE_DATABASE_POOL)?.useFactory;
  const dynPool2 = poolFactoryCustom();
  await dynPool2.end().catch(() => {});

  delete process.env.DB_HOST;
  delete process.env.DB_PORT;
  delete process.env.DB_APP_USER;
  delete process.env.DB_APP_PASSWORD;
  delete process.env.DB_NAME;

  const staticAdapterFactory = staticProviders.find((p) => p.provide === STORAGE_ADAPTER)?.useFactory;
  assert.ok(staticAdapterFactory);
  process.env['STORAGE_DRIVER'] = 's3';
  assert.equal(staticAdapterFactory().driver, 's3');
  process.env['STORAGE_DRIVER'] = 'pg';
  assert.equal(staticAdapterFactory().driver, 'pg');

  console.log('  ✓ SUITE 3: StorageModule 动态注册与生命周期钩子断言通过');
}

// ==============================================================================
// SUITE 4: decodeUploadFilename & StorageController
// ==============================================================================
console.log('>>> [SUITE 4] decodeUploadFilename & StorageController');

{
  // decodeUploadFilename
  assert.equal(decodeUploadFilename(''), '');
  assert.equal(decodeUploadFilename(null), null);
  assert.equal(decodeUploadFilename('ascii_file.pdf'), 'ascii_file.pdf');
  // CP1252 character \u20ac (euro sign)
  assert.equal(decodeUploadFilename('\u20ac.txt'), '€.txt');
  // Latin-1 characters
  assert.equal(decodeUploadFilename('00ç©ºç™½.docx'), '00空白.docx');
  // Character > 0xff not in CP1252 table returns original
  assert.equal(decodeUploadFilename('中文字符.docx'), '中文字符.docx');

  // StorageController
  const mockSvc = {
    put: async (tenantId, input) => ({ id: 'obj_mock_1', ...input, tenantId }),
    fetch: async (tenantId, id) => {
      if (id === 'not_found') throw new BusinessException('NOT_FOUND', '存储对象不存在', 404);
      if (id === 'image_id') {
        return {
          buffer: Buffer.from('fake image'),
          contentType: 'image/png',
          filename: 'avatar.png',
          size: 10,
        };
      }
      return {
        buffer: Buffer.from('fake doc'),
        contentType: 'application/pdf',
        filename: 'contract.pdf',
        size: 8,
      };
    },
    presignedUrl: async (tenantId, id, op) => ({ url: `https://s3.local/${id}?op=${op}` }),
    list: async (tenantId, q) => ({ items: [], total: 0, page: q.page, pageSize: q.pageSize }),
    stats: async (tenantId) => ({ totalBytes: 100, totalCount: 2, buckets: [] }),
    remove: async (tenantId, id) => {},
    cleanupExpired: async (tenantId) => ({ deletedCount: 3 }),
  };

  let loggedAudit = null;
  let auditThrows = false;
  const mockAuditSink = {
    logOperation: async (evt) => {
      loggedAudit = evt;
      if (auditThrows) throw new Error('Audit sink failure');
    },
  };

  let complianceLimit = 30;
  let complianceThrows = false;
  const mockCompliance = {
    getStorageDownloadRateLimit: async () => {
      if (complianceThrows) throw new Error('Compliance service down');
      return complianceLimit;
    },
  };

  const ctrl = new StorageController(mockSvc, mockAuditSink, mockCompliance);

  // 1. upload validation
  await assert.rejects(
    async () => {
      await ctrl.upload({ tenantId: 't1' }, undefined, { bucket: 'attachment' });
    },
    (err) => err instanceof BusinessException && err.httpStatus === 400,
  );

  const mockFile = {
    buffer: Buffer.from('test content'),
    mimetype: 'text/plain',
    originalname: 'test.txt',
    size: 12,
  };

  // Upload as superadmin targeting requested tenant
  const superUser = { isSuperAdmin: true, tenantId: 't_admin', membershipId: 'mem_1' };
  const uploadRes1 = await ctrl.upload(superUser, mockFile, { bucket: 'attachment', tenantId: 't_target' });
  assert.equal(uploadRes1.tenantId, 't_target');

  // Upload as normal user
  const normalUser = { isSuperAdmin: false, tenantId: 't_user', membershipId: 'mem_2' };
  const uploadRes2 = await ctrl.upload(normalUser, mockFile, { bucket: 'attachment', tenantId: 't_ignored' });
  assert.equal(uploadRes2.tenantId, 't_user');

  // 2. download endpoint
  // Missing tenantId
  await assert.rejects(
    async () => {
      await ctrl.download({ tenantId: '' }, 'obj_1');
    },
    (err) => err instanceof BusinessException && err.httpStatus === 400,
  );

  // Successful download - image (disposition inline)
  let sentHeaders = {};
  let sentBody = null;
  const mockResImage = {
    setHeader: (k, v) => {
      sentHeaders[k] = v;
    },
    send: (b) => {
      sentBody = b;
    },
  };

  await ctrl.download(normalUser, 'image_id', undefined, mockResImage);
  assert.equal(sentHeaders['Content-Type'], 'image/png');
  assert.ok(sentHeaders['Content-Disposition'].includes('inline'));
  assert.equal(loggedAudit.status, 'SUCCESS');

  // Successful download - non-image (disposition attachment)
  const mockResDoc = {
    setHeader: (k, v) => {
      sentHeaders[k] = v;
    },
    send: (b) => {
      sentBody = b;
    },
  };
  await ctrl.download(normalUser, 'doc_id', undefined, mockResDoc);
  assert.equal(sentHeaders['Content-Type'], 'application/pdf');
  assert.ok(sentHeaders['Content-Disposition'].includes('attachment'));

  // Download error -> calls failed audit
  await assert.rejects(
    async () => {
      await ctrl.download(normalUser, 'not_found', undefined, mockResDoc);
    },
    (err) => err instanceof BusinessException && err.httpStatus === 404,
  );
  assert.equal(loggedAudit.status, 'FAILURE');

  // Download rate limit
  ctrl.cachedRateLimit = null;
  complianceLimit = 1;
  // Next download should exceed limit of 1
  await assert.rejects(
    async () => {
      await ctrl.download(normalUser, 'image_id', undefined, mockResImage);
    },
    (err) => err instanceof BusinessException && err.httpStatus === 429,
  );
  assert.equal(loggedAudit.details.result, 'rejected');

  // AuditSink error suppression
  auditThrows = true;
  await assert.rejects(
    async () => {
      await ctrl.download(normalUser, 'image_id', undefined, mockResImage);
    },
    (err) => err instanceof BusinessException && err.httpStatus === 429,
  );
  auditThrows = false;

  // Rate limit <= 0 early return
  complianceLimit = 0;
  ctrl.cachedRateLimit = null; // bust cache
  await ctrl.download(normalUser, 'image_id', undefined, mockResImage); // succeeds without checking

  // Compliance error fallback to 30
  complianceThrows = true;
  ctrl.cachedRateLimit = null;
  const fallbackLimit = await ctrl.resolveDownloadRateLimit();
  assert.equal(fallbackLimit, 30);
  complianceThrows = false;

  // Controller without optional auditSink & compliance
  const bareCtrl = new StorageController(mockSvc);
  await bareCtrl.download(normalUser, 'image_id', undefined, mockResImage);

  // 3. presign endpoint
  const presignGet = await ctrl.presign(normalUser, 'obj_1', 'get');
  assert.equal(presignGet.url, 'https://s3.local/obj_1?op=get');

  const presignPut = await ctrl.presign(normalUser, 'obj_1', 'put');
  assert.equal(presignPut.url, 'https://s3.local/obj_1?op=put');

  // 4. list endpoint with query params and defaults
  const listRes1 = await ctrl.list(normalUser, { bucket: 'attachment', search: 'report', page: '2', pageSize: '10' });
  assert.equal(listRes1.page, 2);
  assert.equal(listRes1.pageSize, 10);

  const listRes2 = await ctrl.list(normalUser, {});
  assert.equal(listRes2.page, 1);
  assert.equal(listRes2.pageSize, 20);

  // 5. stats, remove, cleanup
  const statsRes = await ctrl.stats(normalUser);
  assert.equal(statsRes.totalBytes, 100);

  const removeRes = await ctrl.remove(normalUser, 'obj_1');
  assert.equal(removeRes.success, true);

  const cleanupRes = await ctrl.cleanup(normalUser);
  assert.equal(cleanupRes.deletedCount, 3);

  console.log('  ✓ SUITE 4: StorageController 路由端点与下载频控审计断言通过');
}

// ==============================================================================
// SUITE 5: StorageService Business & SPI Methods
// ==============================================================================
console.log('>>> [SUITE 5] StorageService Exhaustive Branches');

{
  let currentQueries = [];
  const mockClient = {
    query: async (sql, params) => {
      currentQueries.push({ sql, params });

      // Put existing key check
      if (sql.includes('SELECT 1 FROM admin_storage_objects WHERE tenant_id = $1 AND object_key = $2')) {
        if (params[1].includes('conflict_key')) {
          return { rowCount: 1, rows: [{ '?column?': 1 }] };
        }
        return { rowCount: 0, rows: [] };
      }

      // Insert object
      if (sql.includes('INSERT INTO admin_storage_objects')) {
        if (params[1] === 't_db_fail') {
          throw new Error('Database insert failed');
        }
        return {
          rowCount: 1,
          rows: [
            {
              id: params[0],
              tenant_id: params[1],
              bucket: params[2],
              object_key: params[3],
              content_type: params[4],
              size: params[5],
              sha256: params[6],
              meta: params[7],
              expires_at: params[9],
              created_at: new Date('2026-01-01'),
              updated_at: new Date('2026-01-01'),
              creator: params[10],
            },
          ],
        };
      }

      // Fetch query
      if (sql.includes('SELECT id, tenant_id, bucket, object_key, content_type, size, sha256, meta, data, expires_at')) {
        const id = params[1];
        if (id === 'obj_expired') {
          return {
            rowCount: 1,
            rows: [
              {
                id: 'obj_expired',
                tenant_id: params[0],
                bucket: 'attachment',
                object_key: 'exp.txt',
                content_type: 'text/plain',
                size: 5,
                sha256: 'abc',
                meta: '{"originalname": "exp.txt"}',
                data: null,
                expires_at: new Date(Date.now() - 10000), // expired
              },
            ],
          };
        }
        if (id === 'obj_slash') {
          return {
            rowCount: 1,
            rows: [
              {
                id: 'obj_slash',
                tenant_id: params[0],
                bucket: 'attachment',
                object_key: 'attachment/',
                content_type: 'text/plain',
                size: 5,
                sha256: 'abc',
                meta: {},
                data: Buffer.from('slash content'),
                expires_at: null,
                creator: 'user_1',
              },
            ],
          };
        }
        if (id === 'obj_valid') {
          return {
            rowCount: 1,
            rows: [
              {
                id: 'obj_valid',
                tenant_id: params[0],
                bucket: 'attachment',
                object_key: 'attachment/202611/file.txt',
                content_type: 'text/plain',
                size: 5,
                sha256: 'abc',
                meta: null, // tests null meta fallback
                data: Buffer.from('content'),
                expires_at: null,
                creator: 'user_1',
              },
            ],
          };
        }
        return { rowCount: 0, rows: [] };
      }

      // PresignedUrl & getMetadata select
      if (sql.includes('SELECT id, tenant_id, bucket, object_key, content_type') && !sql.includes('m.nickname')) {
        if (params[1] === 'obj_valid') {
          return {
            rowCount: 1,
            rows: [
              {
                id: 'obj_valid',
                tenant_id: params[0],
                bucket: 'attachment',
                object_key: 'f.txt',
                content_type: 'text/plain',
                size: 5,
                sha256: 'abc',
                meta: '{"originalname": "f.txt", "purpose": "contract"}',
                expires_at: null,
                created_at: new Date('2026-01-01'),
                updated_at: new Date('2026-01-01'),
                creator: 'user_1',
              },
            ],
          };
        }
        if (params[1] === 'obj_expired') {
          return {
            rowCount: 1,
            rows: [
              {
                id: 'obj_expired',
                tenant_id: params[0],
                bucket: 'attachment',
                object_key: 'exp.txt',
                content_type: 'text/plain',
                size: 5,
                sha256: 'abc',
                meta: { expiresAt: new Date(Date.now() - 5000).toISOString() },
                expires_at: new Date(Date.now() - 5000),
                created_at: new Date('2026-01-01'),
                updated_at: new Date('2026-01-01'),
                creator: 'user_1',
              },
            ],
          };
        }
        if (params[1] === 'obj_bound_other') {
          return {
            rowCount: 1,
            rows: [
              {
                id: 'obj_bound_other',
                tenant_id: params[0],
                bucket: 'attachment',
                object_key: 'f.txt',
                content_type: 'text/plain',
                size: 5,
                sha256: 'abc',
                meta: {},
                expires_at: null,
                created_at: new Date('2026-01-01'),
                updated_at: new Date('2026-01-01'),
                creator: 'user_1',
              },
            ],
          };
        }
        if (params[1] === 'obj_null_creator') {
          return {
            rowCount: 1,
            rows: [
              {
                id: 'obj_null_creator',
                tenant_id: params[0],
                bucket: 'attachment',
                object_key: 'attachment/f.txt',
                content_type: 'text/plain',
                size: 5,
                sha256: 'abc',
                meta: null,
                expires_at: null,
                created_at: new Date('2026-01-01'),
                updated_at: new Date('2026-01-01'),
                creator: null,
              },
            ],
          };
        }
        if (params[1] === 'obj_slash') {
          return {
            rowCount: 1,
            rows: [
              {
                id: 'obj_slash',
                tenant_id: params[0],
                bucket: 'attachment',
                object_key: 'attachment/',
                content_type: 'text/plain',
                size: 5,
                sha256: 'abc',
                meta: null,
                expires_at: null,
                created_at: new Date('2026-01-01'),
                updated_at: new Date('2026-01-01'),
                creator: null,
              },
            ],
          };
        }
        return { rowCount: 0, rows: [] };
      }

      // List queries
      if (sql.includes('SELECT count(*)::int as total')) {
        if (params.includes('%empty%')) {
          return { rowCount: 1, rows: [{ total: 0 }] };
        }
        return { rowCount: 1, rows: [{ total: 1 }] };
      }
      if (sql.includes('SELECT o.id, o.tenant_id, o.bucket, o.object_key')) {
        return {
          rowCount: 1,
          rows: [
            {
              id: 'obj_1',
              tenant_id: params[0],
              bucket: 'attachment',
              object_key: 'f1.txt',
              content_type: 'text/plain',
              size: '1024',
              sha256: 'hash1',
              meta: '{"originalname": "f1.txt"}',
              expires_at: new Date('2026-12-31'),
              created_at: new Date('2026-01-01'),
              updated_at: new Date('2026-01-01'),
              creator: 'mem_1',
              creator_name: 'SuperAdmin',
              creator_username: 'admin',
            },
          ],
        };
      }

      // Stats
      if (sql.includes('SELECT bucket, count(*)::int as count')) {
        return {
          rowCount: 2,
          rows: [
            { bucket: 'attachment', count: 5, bytes: 5000 },
            { bucket: 'avatar', count: 2, bytes: 2000 },
          ],
        };
      }

      // Remove select
      if (sql.includes('SELECT id, tenant_id, bucket, object_key FROM admin_storage_objects WHERE tenant_id = $1 AND id = $2;')) {
        if (params[1] === 'obj_valid') {
          return { rowCount: 1, rows: [{ id: 'obj_valid', tenant_id: params[0], bucket: 'attachment', object_key: 'f.txt' }] };
        }
        return { rowCount: 0, rows: [] };
      }

      // Cleanup expired select
      if (sql.includes('expires_at IS NOT NULL AND expires_at < clock_timestamp()')) {
        if (sql.includes('DELETE')) {
          return { rowCount: params[0] === 't_zero_del' ? 0 : 2 };
        }
        return {
          rowCount: 2,
          rows: [
            { id: 'exp_1', tenant_id: params[0], bucket: 'export', object_key: 'exp1.csv' },
            { id: 'exp_2', tenant_id: params[0], bucket: 'export', object_key: 'exp2.csv' },
          ],
        };
      }

      // Attachments select
      if (sql.includes('FROM admin_storage_attachments WHERE tenant_id = $1 AND object_id = $2')) {
        if (params[1] === 'obj_bound_other') {
          return { rowCount: 1, rows: [{ target_type: 'order', target_id: 'ord_123' }] };
        }
        if (params[1] === 'obj_bound_same') {
          return { rowCount: 1, rows: [{ target_type: 'invoice', target_id: 'inv_456' }] };
        }
        return { rowCount: 0, rows: [] };
      }

      // bindAttachments object lock select
      if (sql.includes('FROM admin_storage_objects') && sql.includes('FOR UPDATE')) {
        if (params[1] === 'obj_missing') return { rowCount: 0, rows: [] };
        if (params[1] === 'obj_expired') return { rowCount: 1, rows: [{ id: 'obj_expired', tenant_id: params[0], expires_at: new Date(Date.now() - 1000) }] };
        return { rowCount: 1, rows: [{ id: params[1], tenant_id: params[0], expires_at: new Date('2026-12-31') }] };
      }

      // bindAttachments attachment lock select
      if (sql.includes('FROM admin_storage_attachments') && sql.includes('FOR UPDATE')) {
        if (params[1] === 'obj_bound_other') return { rowCount: 1, rows: [{ target_type: 'order', target_id: 'ord_123' }] };
        if (params[1] === 'obj_bound_same') return { rowCount: 1, rows: [{ target_type: 'invoice', target_id: 'inv_456' }] };
        return { rowCount: 0, rows: [] };
      }

      return { rowCount: 0, rows: [] };
    },
  };

  const mockTenantContext = {
    withPluginSecurityContext: async (tenantId, fn) => {
      return fn(mockClient);
    },
  };

  let adapterRemovedRef = null;
  const mockAdapter = {
    driver: 'pg',
    save: async (input) => {
      if (input.buffer.toString() === 'adapter_fail') {
        throw new Error('Adapter save failed');
      }
      return { data: input.buffer };
    },
    load: async (ref) => Buffer.from('loaded data'),
    remove: async (ref) => {
      adapterRemovedRef = ref;
      if (ref.id === 'exp_2') throw new Error('Physical delete failed');
    },
    presign: async (ref, op, exp) => `https://signed.url/${ref.id}`,
  };

  // Constructor throws if tenantContextService is missing
  assert.throws(() => new StorageService(null, mockAdapter, null), /缺少必需的 TenantContextService 依赖/);

  const svc = new StorageService(null, mockAdapter, mockTenantContext);
  assert.equal(svc.driver, 'pg');

  // Test put validation
  await assert.rejects(
    async () => {
      await svc.put('', { bucket: 'attachment', buffer: Buffer.from('x') });
    },
    (err) => err instanceof BusinessException && err.httpStatus === 400,
  );

  await assert.rejects(
    async () => {
      await svc.put('t1', { bucket: 'invalid_bucket', buffer: Buffer.from('x') });
    },
    (err) => err instanceof BusinessException && err.httpStatus === 400,
  );

  // Payload too large (> max)
  const hugeBuf = Buffer.alloc(21 * 1024 * 1024);
  await assert.rejects(
    async () => {
      await svc.put('t1', { bucket: 'attachment', buffer: hugeBuf });
    },
    (err) => err instanceof BusinessException && err.httpStatus === 413,
  );

  // Test HARD_CAP: set max size to 100MB, then send 51MB buffer
  process.env['STORAGE_MAX_SIZE_MB'] = '100';
  const overHardCapBuf = Buffer.alloc(51 * 1024 * 1024);
  await assert.rejects(
    async () => {
      await svc.put('t1', { bucket: 'attachment', buffer: overHardCapBuf });
    },
    (err) => err instanceof BusinessException && err.httpStatus === 413 && err.message.includes('50MB'),
  );
  delete process.env['STORAGE_MAX_SIZE_MB'];

  // Key conflict -> 409
  await assert.rejects(
    async () => {
      await svc.put('t1', {
        bucket: 'attachment',
        buffer: Buffer.from('content'),
        objectKey: 'conflict_key',
      });
    },
    (err) => err instanceof BusinessException && err.httpStatus === 409,
  );

  // Adapter save error
  await assert.rejects(
    async () => {
      await svc.put('t1', {
        bucket: 'attachment',
        buffer: Buffer.from('adapter_fail'),
      });
    },
    /Adapter save failed/,
  );

  // DB insert error triggers adapter.remove compensation
  await assert.rejects(
    async () => {
      await svc.put('t_db_fail', {
        bucket: 'attachment',
        buffer: Buffer.from('db fail content'),
      });
    },
    /Database insert failed/,
  );
  assert.ok(adapterRemovedRef);

  // DB insert error when adapter.remove throws (covers catch block)
  mockAdapter.remove = async () => { throw new Error('Remove fail'); };
  await assert.rejects(
    async () => {
      await svc.put('t_db_fail', {
        bucket: 'attachment',
        buffer: Buffer.from('db fail content 2'),
      });
    },
    /Database insert failed/,
  );
  mockAdapter.remove = async (ref) => { adapterRemovedRef = ref; };

  // Successful put
  const putRes = await svc.put('t1', {
    bucket: 'attachment',
    buffer: Buffer.from('hello storage'),
    filename: 'test.txt',
    contentType: 'text/plain',
    actor: 'user_1',
    expiresAt: '2026-12-31T00:00:00.000Z',
    meta: { category: 'docs' },
  });
  assert.equal(putRes.bucket, 'attachment');
  assert.equal(putRes.contentType, 'text/plain');

  // Successful put with txClient passed
  const putResTx = await svc.put(
    't1',
    {
      bucket: 'logo',
      buffer: Buffer.from('logo content'),
      filename: 'logo.png',
    },
    mockClient,
  );
  assert.equal(putResTx.bucket, 'logo');

  // Test fetch
  await assert.rejects(
    async () => {
      await svc.fetch('t1', 'obj_non_exist');
    },
    (err) => err instanceof BusinessException && err.httpStatus === 404,
  );

  await assert.rejects(
    async () => {
      await svc.fetch('t1', 'obj_expired');
    },
    (err) => err instanceof BusinessException && err.httpStatus === 404,
  );

  const fetchRes = await svc.fetch('t1', 'obj_valid');
  assert.equal(fetchRes.filename, 'file.txt');
  assert.equal(fetchRes.buffer.toString(), 'loaded data');

  // Test fetch with trailing slash (fallback to 'download')
  const fetchResSlash = await svc.fetch('t1', 'obj_slash');
  assert.equal(fetchResSlash.filename, 'download');

  // Test presignedUrl
  await assert.rejects(
    async () => {
      await svc.presignedUrl('t1', 'obj_non_exist');
    },
    (err) => err instanceof BusinessException && err.httpStatus === 404,
  );

  const presignRes = await svc.presignedUrl('t1', 'obj_valid');
  assert.equal(presignRes.url, 'https://signed.url/obj_valid');

  // Test list with filters
  const listRes = await svc.list('t1', {
    bucket: 'attachment',
    search: 'f1',
    page: 1,
    pageSize: 10,
  });
  assert.equal(listRes.total, 1);
  assert.equal(listRes.items.length, 1);

  // List with empty search and invalid bucket (ignored)
  const listRes2 = await svc.list('t1', {
    bucket: 'invalid_bucket',
    page: 0,
    pageSize: 200,
  });
  assert.equal(listRes2.page, 1);
  assert.equal(listRes2.pageSize, 100);

  // List with empty search matching 0 items and default pageSize (undefined)
  const listResEmpty = await svc.list('t1', { search: 'empty' });
  assert.equal(listResEmpty.total, 0);
  assert.equal(listResEmpty.pageSize, 20);

  // Test stats
  const statsRes = await svc.stats('t1');
  assert.equal(statsRes.totalBytes, 7000);
  assert.equal(statsRes.totalCount, 7);

  // Test remove
  await svc.remove('t1', 'obj_non_exist'); // no-op
  await svc.remove('t1', 'obj_valid'); // deletes

  // Test cleanupExpired (handles physical delete failure gracefully and rowCount = 0)
  mockAdapter.remove = async (ref) => {
    if (ref.id === 'exp_2') throw new Error('Physical delete failed');
  };
  const cleanupRes = await svc.cleanupExpired('t1');
  assert.equal(cleanupRes.deletedCount, 2);

  // Test cleanupExpired with rowCount 0
  const cleanupZero = await svc.cleanupExpired('t_zero_del');
  assert.equal(cleanupZero.deletedCount, 0);

  // ============================================================================
  // Test SPI Methods
  // ============================================================================
  // upload with full options
  const spiUploadRes = await svc.upload(
    {
      buffer: Buffer.from('spi file'),
      originalname: 'upload.txt',
      mimetype: 'text/plain',
    },
    {
      tenantId: 't1',
      bucket: 'attachment',
      userId: 'user_spi',
      meta: { custom: 'data' },
    },
  );
  assert.equal(spiUploadRes.tenantId, 't1');
  assert.equal(spiUploadRes.filename, 'upload.txt');

  // upload with minimal options (bucket, userId, originalname omitted)
  const spiUploadMin = await svc.upload(
    {
      buffer: Buffer.from('min data'),
      originalname: '',
      mimetype: 'text/plain',
    },
    {
      tenantId: 't1',
    },
  );
  assert.equal(spiUploadMin.bucket, 'attachment');
  assert.equal(spiUploadMin.creator, undefined);
  assert.equal(spiUploadMin.filename, 'file');

  // download
  const spiDownRes = await svc.download('obj_valid', { tenantId: 't1' });
  assert.equal(spiDownRes.filename, 'file.txt');

  // getSignedUrl
  const signedUrl1 = await svc.getSignedUrl('obj_valid', { tenantId: 't1' });
  assert.equal(signedUrl1, 'https://signed.url/obj_valid');

  // getSignedUrl fallback when presign returns null
  mockAdapter.presign = async () => null;
  const signedUrlFallback = await svc.getSignedUrl('obj_valid', { tenantId: 't1' });
  assert.ok(signedUrlFallback.includes('/download?tenantId=t1'));
  mockAdapter.presign = async (ref) => `https://signed.url/${ref.id}`;

  // getMetadata
  const metaNotFound = await svc.getMetadata('obj_non_exist', { tenantId: 't1' });
  assert.equal(metaNotFound, null);

  const metaFound = await svc.getMetadata('obj_valid', { tenantId: 't1' });
  assert.equal(metaFound.id, 'obj_valid');

  const metaNullCreator = await svc.getMetadata('obj_null_creator', { tenantId: 't1' });
  assert.ok(metaNullCreator);
  assert.equal(metaNullCreator.creator, undefined);
  assert.equal(metaNullCreator.meta.expiresAt, null);
  assert.equal(metaNullCreator.filename, 'f.txt');

  // verifyCredential
  // 1. Not found
  const v1 = await svc.verifyCredential('obj_non_exist', { tenantId: 't1' });
  assert.equal(v1.valid, false);

  // 2. Expired
  const v2 = await svc.verifyCredential('obj_expired', { tenantId: 't1' });
  assert.equal(v2.valid, false);

  // 3. User mismatch (creator is 'user_1', requesting as 'user_other')
  const v3 = await svc.verifyCredential('obj_valid', { tenantId: 't1', userId: 'user_other' });
  assert.equal(v3.valid, false);
  assert.ok(v3.reason.includes('上传者与当前操作人不匹配'));

  // 4. Purpose mismatch (meta.purpose is 'contract', requesting 'invoice')
  const v4 = await svc.verifyCredential('obj_valid', { tenantId: 't1', purpose: 'invoice' });
  assert.equal(v4.valid, false);
  assert.ok(v4.reason.includes('附件用途不匹配'));

  // 5. Already bound to other entity
  const v5 = await svc.verifyCredential('obj_bound_other', { tenantId: 't1' });
  assert.equal(v5.valid, false);
  assert.ok(v5.reason.includes('已被绑定至业务实体'));

  // 6. Already bound to same entity (idempotent pass)
  const v6 = await svc.verifyCredential('obj_bound_other', { tenantId: 't1', targetType: 'order', targetId: 'ord_123' });
  assert.equal(v6.valid, true);

  // 7. Valid credential
  const v7 = await svc.verifyCredential('obj_valid', { tenantId: 't1', userId: 'user_1', purpose: 'contract' });
  assert.equal(v7.valid, true);

  // bindAttachments
  // Empty ids
  await svc.bindAttachments([], { targetType: 'invoice', targetId: 'inv_1' }, { tenantId: 't1' });

  // Missing object
  await assert.rejects(
    async () => {
      await svc.bindAttachments(['obj_missing'], { targetType: 'invoice', targetId: 'inv_1' }, { tenantId: 't1' });
    },
    (err) => err instanceof BusinessException && err.httpStatus === 404,
  );

  // Expired object
  await assert.rejects(
    async () => {
      await svc.bindAttachments(['obj_expired'], { targetType: 'invoice', targetId: 'inv_1' }, { tenantId: 't1' });
    },
    (err) => err instanceof BusinessException && err.httpStatus === 400,
  );

  // Conflict with other target
  await assert.rejects(
    async () => {
      await svc.bindAttachments(['obj_bound_other'], { targetType: 'invoice', targetId: 'inv_1' }, { tenantId: 't1' });
    },
    (err) => err instanceof BusinessException && err.httpStatus === 409,
  );

  // Same target idempotent pass
  await svc.bindAttachments(['obj_bound_same'], { targetType: 'invoice', targetId: 'inv_456' }, { tenantId: 't1' });

  // Normal bind
  await svc.bindAttachments(['obj_valid'], { targetType: 'invoice', targetId: 'inv_456', purpose: 'bill' }, { tenantId: 't1' });

  console.log('  ✓ SUITE 5: StorageService 核心业务与 SPI 全契约断言通过');
}

// ==============================================================================
// SUITE 6: Client UI <StoragePickerModal />
// ==============================================================================
console.log('>>> [SUITE 6] Client UI <StoragePickerModal />');

{
  const sampleItems = [
    {
      id: 'obj_pic_1',
      tenantId: 't1',
      bucket: 'attachment',
      objectKey: 'attachment/202611/img.png',
      contentType: 'image/png',
      size: 2048,
      sha256: 'sha1',
      meta: { originalname: 'avatar.png' },
      createdAt: new Date('2026-01-01').toISOString(),
    },
    {
      id: 'obj_pic_2',
      tenantId: 't1',
      bucket: 'attachment',
      objectKey: 'attachment/202611/doc.pdf',
      contentType: 'application/pdf',
      size: 1048576, // 1MB
      sha256: 'sha2',
      meta: { originalname: 'doc.pdf' },
      createdAt: new Date('2026-01-02').toISOString(),
    },
    {
      id: 'obj_pic_3',
      tenantId: 't1',
      bucket: 'attachment',
      objectKey: 'plain_doc.txt',
      contentType: 'text/plain',
      size: 100,
      sha256: 'sha3',
      meta: null,
      createdAt: new Date('2026-01-03').toISOString(),
    },
    {
      id: 'obj_pic_4',
      tenantId: 't1',
      bucket: 'attachment',
      objectKey: 'folder/',
      contentType: 'text/plain',
      size: 10,
      sha256: 'sha4',
      meta: null,
      createdAt: new Date('2026-01-04').toISOString(),
    },
  ];

  const origGet = apiClient.get;
  const origPost = apiClient.post;

  try {
    apiClient.get = async (url) => {
      if (url.includes('/storage/objects')) {
        return { items: sampleItems, total: 4 };
      }
      return {};
    };

    // Test closed modal (covers if (!open) return)
    const closedPicker = render(
      React.createElement(StoragePickerModal, {
        open: false,
        onOpenChange: () => {},
        onSelect: () => {},
      }),
    );
    closedPicker.unmount();

    // Test default bucket prop
    const defaultPicker = render(
      React.createElement(StoragePickerModal, {
        open: true,
        onOpenChange: () => {},
        onSelect: () => {},
      }),
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    defaultPicker.unmount();

    // Test allowedTypes exact match (application/pdf)
    const pdfPicker = render(
      React.createElement(StoragePickerModal, {
        open: true,
        onOpenChange: () => {},
        onSelect: () => {},
        allowedTypes: ['application/pdf'],
      }),
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    assert.ok(document.body.textContent.includes('doc.pdf'));
    pdfPicker.unmount();

    let selectedFiles = null;
    let modalOpen = true;

    // 1. Single Select Mode
    const view1 = render(
      React.createElement(StoragePickerModal, {
        open: modalOpen,
        onOpenChange: (open) => {
          modalOpen = open;
        },
        onSelect: (files) => {
          selectedFiles = files;
        },
        bucket: 'attachment',
        multiple: false,
      }),
    );

    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    assert.ok(document.body.textContent.includes('avatar.png'));
    assert.ok(document.body.textContent.includes('doc.pdf'));

    // Click confirm with no selection -> shows error
    const confirmBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent.includes('确定选择'));
    assert.ok(confirmBtn);
    act(() => {
      confirmBtn.click();
    });
    assert.ok(document.body.textContent.includes('请选择至少一个文件'));

    // Dismiss error via close button on ModalAlert
    const closeAlert = document.querySelector('button[aria-label="关闭提示"]');
    if (closeAlert) {
      act(() => {
        closeAlert.click();
      });
    }

    // Toggle select item 1
    const fileCard1 = document.body.querySelector('[title="avatar.png"]')?.closest('div[class*="cursor-pointer"]');
    assert.ok(fileCard1);
    act(() => {
      fileCard1.click();
    });

    // Confirm selection
    act(() => {
      confirmBtn.click();
    });
    assert.equal(selectedFiles.length, 1);
    assert.equal(selectedFiles[0].id, 'obj_pic_1');
    assert.equal(modalOpen, false);

    view1.unmount();

    // 2. Multiple Select Mode & maxCount Limit & allowedTypes filter
    let multiSelected = [];
    modalOpen = true;
    const view2 = render(
      React.createElement(StoragePickerModal, {
        open: modalOpen,
        onOpenChange: (open) => {
          modalOpen = open;
        },
        onSelect: (files) => {
          multiSelected = files;
        },
        bucket: 'attachment',
        multiple: true,
        maxCount: 1,
        allowedTypes: ['image/*'],
      }),
    );

    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    // doc.pdf is filtered out by allowedTypes: ['image/*']
    assert.ok(document.body.textContent.includes('avatar.png'));
    assert.ok(!document.body.textContent.includes('doc.pdf'));

    // Select first item
    const fileCardImage = document.body.querySelector('[title="avatar.png"]')?.closest('div[class*="cursor-pointer"]');
    act(() => {
      fileCardImage.click();
    });

    // Try selecting again exceeding maxCount of 1
    // Unmount and re-render with items to test maxCount
    view2.unmount();

    const view3 = render(
      React.createElement(StoragePickerModal, {
        open: true,
        onOpenChange: () => {},
        onSelect: () => {},
        bucket: 'attachment',
        multiple: true,
        maxCount: 1,
      }),
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    const cards = Array.from(document.body.querySelectorAll('div[class*="cursor-pointer"]'));
    if (cards.length >= 2) {
      act(() => {
        cards[0].click(); // select 1
      });
      act(() => {
        cards[1].click(); // exceeds maxCount of 1
      });
      assert.ok(document.body.textContent.includes('最多只能选择 1 个文件'));

      // Deselect
      act(() => {
        cards[0].click();
      });
    }

    // Test Search input and onKeyDown Enter
    const searchInput = document.body.querySelector('input[placeholder*="搜索文件名"]');
    if (searchInput) {
      act(() => {
        setInputValue(searchInput, 'avatar');
        searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 20));
      });
    }

    view3.unmount();

    // 3. Upload Tab in StoragePickerModal
    let uploadedFileResult = null;
    apiClient.post = async (url, formData) => {
      return {
        data: sampleItems[0],
      };
    };

    const view4 = render(
      React.createElement(StoragePickerModal, {
        open: true,
        onOpenChange: () => {},
        onSelect: (files) => {
          uploadedFileResult = files;
        },
        bucket: 'attachment',
      }),
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    // Switch to upload tab
    const uploadTabBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent.includes('直接上传新文件'));
    assert.ok(uploadTabBtn);
    act(() => {
      uploadTabBtn.click();
    });

    // Switch back to list tab
    const listTabBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent.includes('从已上传文件中选择'));
    assert.ok(listTabBtn);
    act(() => {
      listTabBtn.click();
    });

    // Click search button
    const searchBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent.includes('搜索'));
    if (searchBtn) {
      act(() => {
        searchBtn.click();
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 20));
      });
    }

    // Switch back to upload tab
    act(() => {
      uploadTabBtn.click();
    });

    // Click browse file button
    const browseBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent.includes('浏览文件'));
    if (browseBtn) {
      act(() => {
        browseBtn.click();
      });
    }

    // Submit with no file selected
    const uploadSubmitBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent.includes('上传并选择'));
    assert.ok(uploadSubmitBtn);
    act(() => {
      uploadSubmitBtn.click();
    });
    assert.ok(document.body.textContent.includes('请选择要上传的文件'));

    // Simulate empty file input change (falsy e.target.files)
    const fileInput = document.getElementById('picker-file-input');
    assert.ok(fileInput);

    Object.defineProperty(fileInput, 'files', {
      value: [],
      configurable: true,
    });
    act(() => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
    });

    // Simulate valid file input change
    const fakeFile = new window.File(['dummy text'], 'my_contract.pdf', { type: 'application/pdf' });
    Object.defineProperty(fileInput, 'files', {
      value: [fakeFile],
      configurable: true,
    });
    act(() => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
    });

    assert.ok(document.body.textContent.includes('my_contract.pdf'));

    // Click upload and select (returns sampleItems[0] directly, without .data)
    apiClient.post = async () => sampleItems[0];
    act(() => {
      uploadSubmitBtn.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    assert.ok(uploadedFileResult);
    assert.equal(uploadedFileResult[0].id, 'obj_pic_1');

    // Test upload error
    apiClient.post = async () => {
      throw new Error('Upload rejected by server');
    };
    act(() => {
      uploadSubmitBtn.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    assert.ok(document.body.textContent.includes('Upload rejected by server'));

    // Close modal via cancel button
    const cancelBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent.includes('取消'));
    act(() => {
      cancelBtn.click();
    });

    view4.unmount();

    // Test apiClient.get error in fetchItems
    apiClient.get = async () => {
      throw new Error('Picker fetch failed');
    };
    const errPicker = render(
      React.createElement(StoragePickerModal, {
        open: true,
        onOpenChange: () => {},
        onSelect: () => {},
      }),
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    assert.ok(document.body.textContent.includes('Picker fetch failed'));
    errPicker.unmount();
  } finally {
    apiClient.get = origGet;
    apiClient.post = origPost;
  }

  console.log('  ✓ SUITE 6: <StoragePickerModal /> 列表选择与直接上传全链路断言通过');
}

// ==============================================================================
// SUITE 7: Client UI <StorageManagePage />
// ==============================================================================
console.log('>>> [SUITE 7] Client UI <StorageManagePage />');

{
  useAuthStore.setState({
    permissions: ['storage:object:view', 'storage:object:manage'],
  });

  const sampleObjects = [
    {
      id: 'obj_page_1',
      tenantId: 't1',
      bucket: 'attachment',
      objectKey: 'attachment/202611/photo.png',
      contentType: 'image/png',
      size: 512,
      sha256: 'hash1',
      meta: { originalname: 'photo.png' },
      createdAt: new Date('2026-01-01').toISOString(),
    },
    {
      id: 'obj_page_2',
      tenantId: 't1',
      bucket: 'export',
      objectKey: 'export/202611/data.csv',
      contentType: 'text/csv',
      size: 2048,
      sha256: 'hash2',
      meta: {}, // empty originalname
      createdAt: new Date('2026-01-02').toISOString(),
    },
    {
      id: 'obj_page_3',
      tenantId: 't1',
      bucket: 'attachment',
      objectKey: 'attachment/202611/large.zip',
      contentType: 'application/zip',
      size: 5 * 1024 * 1024, // 5MB -> formatBytes 'MB'
      sha256: 'hash3',
      meta: { originalname: 'large.zip' },
      createdAt: new Date('2026-01-03').toISOString(),
    },
  ];

  const sampleStats = {
    totalBytes: 5245360,
    totalCount: 3,
    buckets: [
      { bucket: 'attachment', count: 2, bytes: 5243312 },
      { bucket: 'export', count: 1, bytes: 2048 },
    ],
  };

  const origGet = apiClient.get;
  const origPost = apiClient.post;
  const origDelete = apiClient.delete;

  // Mock global confirm & alert
  let confirmResult = true;
  globalThis.confirm = () => confirmResult;
  window.confirm = globalThis.confirm;

  let alertMessage = null;
  globalThis.alert = (msg) => {
    alertMessage = msg;
  };
  window.alert = globalThis.alert;

  // Mock URL.createObjectURL and revokeObjectURL
  globalThis.URL.createObjectURL = () => 'blob:http://localhost/fake-blob';
  globalThis.URL.revokeObjectURL = () => {};

  try {
    apiClient.get = async (url, opts) => {
      if (url === '/storage/stats') {
        return sampleStats;
      }
      if (url.includes('/storage/objects') && !url.includes('/download')) {
        return { items: sampleObjects, total: 100 };
      }
      if (url.includes('/download')) {
        return new window.Blob(['fake download content'], { type: 'text/plain' });
      }
      return {};
    };

    apiClient.post = async (url) => {
      if (url === '/storage/objects') {
        return { data: sampleObjects[0] };
      }
      if (url === '/storage/cleanup') {
        return { deletedCount: 5 };
      }
      return {};
    };

    let deletedUrl = null;
    apiClient.delete = async (url) => {
      deletedUrl = url;
      return { success: true };
    };

    const view = render(React.createElement(StorageManagePage, null));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    // Verify stats cards rendered
    assert.ok(view.container.textContent.includes('总存储量'));
    assert.ok(view.container.textContent.includes('photo.png'));
    assert.ok(view.container.textContent.includes('data.csv'));
    assert.ok(view.container.textContent.includes('MB'));

    // Test bucket filter change
    const bucketSelect = view.container.querySelector('select');
    if (bucketSelect) {
      act(() => {
        bucketSelect.value = 'attachment';
        bucketSelect.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 20));
      });
    }

    // Test search input onKeyDown Enter and query button
    const searchInput = view.container.querySelector('input[placeholder*="按对象键"]');
    if (searchInput) {
      act(() => {
        setInputValue(searchInput, 'photo');
        searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 20));
      });
      const queryBtn = Array.from(view.container.querySelectorAll('button')).find((b) => b.textContent.includes('查询'));
      if (queryBtn) {
        act(() => {
          queryBtn.click();
        });
        await act(async () => {
          await new Promise((r) => setTimeout(r, 20));
        });
      }
    }

    // Test pagination Next button
    const nextBtn = Array.from(view.container.querySelectorAll('button')).find((b) => b.textContent.includes('下一页'));
    if (nextBtn) {
      act(() => {
        nextBtn.click();
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 20));
      });
    }

    // Test Preview Image Modal
    const previewBtn = view.container.querySelector('button[title="预览"]');
    assert.ok(previewBtn);
    act(() => {
      previewBtn.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 60));
    });
    assert.ok(document.body.textContent.includes('photo.png'));

    // Close preview modal via Close X button (triggers Dialog onOpenChange(false) and revokes blob URL)
    const previewCloseX = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent === 'Close');
    if (previewCloseX) {
      act(() => {
        previewCloseX.click();
      });
    }

    // Reopen preview modal with download rejection to cover .catch
    apiClient.get = async (url) => {
      if (url.includes('/download')) throw new Error('Preview download failed');
      if (url === '/storage/stats') return sampleStats;
      return { items: sampleObjects, total: 100 };
    };
    act(() => {
      previewBtn.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    const previewCloseBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent.includes('关闭'));
    if (previewCloseBtn) {
      act(() => {
        previewCloseBtn.click();
      });
    }

    // Reopen preview modal returning non-blob data so extractBlob returns null
    apiClient.get = async (url) => {
      if (url.includes('/download')) return { data: null };
      if (url === '/storage/stats') return sampleStats;
      return { items: sampleObjects, total: 100 };
    };
    act(() => {
      previewBtn.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    if (previewCloseBtn) {
      act(() => {
        previewCloseBtn.click();
      });
    }

    // Restore apiClient.get returning object with .data Blob
    apiClient.get = async (url) => {
      if (url === '/storage/stats') return sampleStats;
      if (url.includes('/storage/objects') && !url.includes('/download')) return { items: sampleObjects, total: 100 };
      if (url.includes('/download')) return { data: new window.Blob(['fake download content'], { type: 'text/plain' }) };
      return {};
    };

    // Test Download button on row 1 (photo.png)
    const downloadBtns = Array.from(view.container.querySelectorAll('button[title="下载文件"]'));
    assert.ok(downloadBtns.length > 0);
    act(() => {
      downloadBtns[0].click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 1100));
    });

    // Test Download on row 2 (data.csv with empty originalname -> fallback to 'file')
    if (downloadBtns[1]) {
      act(() => {
        downloadBtns[1].click();
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 20));
      });
    }

    // Test Download error when extractBlob returns null
    apiClient.get = async (url) => {
      if (url.includes('/download')) return { data: null };
      if (url === '/storage/stats') return sampleStats;
      return { items: sampleObjects, total: 100 };
    };
    act(() => {
      downloadBtns[0].click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    assert.ok(view.container.textContent.includes('下载数据为空'));

    // Test Download network failure
    apiClient.get = async (url) => {
      if (url.includes('/download')) throw new Error('Download network failure');
      if (url === '/storage/stats') return sampleStats;
      return { items: sampleObjects, total: 100 };
    };
    act(() => {
      downloadBtns[0].click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    assert.ok(view.container.textContent.includes('Download network failure'));

    // Dismiss page error alert
    const pageAlertClose = view.container.querySelector('button[aria-label="关闭提示"]');
    if (pageAlertClose) {
      act(() => {
        pageAlertClose.click();
      });
    }

    // Test page error on fetchItems
    apiClient.get = async (url) => {
      if (url.includes('/storage/objects')) throw new Error('Page load failed');
      return sampleStats;
    };
    const queryBtn = Array.from(view.container.querySelectorAll('button')).find((b) => b.textContent.includes('查询'));
    if (queryBtn) {
      act(() => {
        queryBtn.click();
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 20));
      });
      assert.ok(view.container.textContent.includes('Page load failed'));
    }

    // Restore apiClient.get
    apiClient.get = async (url) => {
      if (url === '/storage/stats') return sampleStats;
      if (url.includes('/storage/objects') && !url.includes('/download')) return { items: sampleObjects, total: 100 };
      if (url.includes('/download')) return new window.Blob(['fake download content'], { type: 'text/plain' });
      return {};
    };

    // Test Delete File: cancelled confirm
    confirmResult = false;
    const deleteBtns = Array.from(view.container.querySelectorAll('button[title="删除"]'));
    assert.ok(deleteBtns.length > 0);
    act(() => {
      deleteBtns[0].click();
    });
    assert.equal(deletedUrl, null);

    // Test Delete File: accepted confirm
    confirmResult = true;
    act(() => {
      deleteBtns[0].click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    assert.equal(deletedUrl, '/storage/objects/obj_page_1');

    // Test Delete File: error
    apiClient.delete = async () => {
      throw new Error('Delete rejected');
    };
    act(() => {
      deleteBtns[0].click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    assert.ok(view.container.textContent.includes('Delete rejected'));

    // Test Cleanup Expired: cancelled confirm
    confirmResult = false;
    const cleanupBtn = Array.from(view.container.querySelectorAll('button')).find((b) => b.textContent.includes('清理过期对象'));
    assert.ok(cleanupBtn);
    act(() => {
      cleanupBtn.click();
    });

    // Test Cleanup Expired: accepted confirm
    confirmResult = true;
    act(() => {
      cleanupBtn.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    assert.ok(alertMessage.includes('成功清理 5 个过期存储对象'));

    // Test Cleanup Expired: error
    apiClient.post = async (url) => {
      if (url === '/storage/cleanup') throw new Error('Cleanup exploded');
      return {};
    };
    act(() => {
      cleanupBtn.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    assert.ok(view.container.textContent.includes('Cleanup exploded'));

    // Test Upload Modal Flow
    const uploadModalBtn = Array.from(view.container.querySelectorAll('button')).find((b) => b.textContent.includes('上传文件'));
    assert.ok(uploadModalBtn);
    act(() => {
      uploadModalBtn.click();
    });

    // Submit with no file selected
    const confirmUploadBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent.includes('确认上传'));
    assert.ok(confirmUploadBtn);
    act(() => {
      confirmUploadBtn.click();
    });
    assert.ok(document.body.textContent.includes('请选择要上传的文件'));

    // Close upload alert
    const uploadAlertCloses = Array.from(document.querySelectorAll('button[aria-label="关闭提示"]'));
    uploadAlertCloses.forEach((btn) => {
      act(() => {
        btn.click();
      });
    });

    // Select bucket in upload modal
    const bucketSelectModal = document.querySelector('.space-y-3 select');
    if (bucketSelectModal) {
      act(() => {
        bucketSelectModal.value = 'avatar';
        bucketSelectModal.dispatchEvent(new Event('change', { bubbles: true }));
      });
    }

    // Trigger file change with empty files
    const uploadInput = document.querySelector('input[type="file"]');
    assert.ok(uploadInput);
    Object.defineProperty(uploadInput, 'files', {
      value: [],
      configurable: true,
    });
    act(() => {
      uploadInput.dispatchEvent(new Event('change', { bubbles: true }));
    });

    // Select valid file in upload modal
    const mockFileObj = new window.File(['file buffer'], 'upload_test.png', { type: 'image/png' });
    Object.defineProperty(uploadInput, 'files', {
      value: [mockFileObj],
      configurable: true,
    });
    act(() => {
      uploadInput.dispatchEvent(new Event('change', { bubbles: true }));
    });
    assert.ok(document.body.textContent.includes('upload_test.png'));

    // Submit upload success
    apiClient.post = async () => ({ data: sampleObjects[0] });
    act(() => {
      confirmUploadBtn.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    // Reopen upload modal and test upload failure
    act(() => {
      uploadModalBtn.click();
    });
    const uploadInput2 = document.querySelector('input[type="file"]');
    Object.defineProperty(uploadInput2, 'files', {
      value: [mockFileObj],
      configurable: true,
    });
    act(() => {
      uploadInput2.dispatchEvent(new Event('change', { bubbles: true }));
    });

    apiClient.post = async () => {
      throw new Error('Upload server down');
    };
    const confirmUploadBtn2 = Array.from(document.querySelectorAll('button')).find((b) => b.textContent.includes('确认上传'));
    act(() => {
      confirmUploadBtn2.click();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    assert.ok(document.body.textContent.includes('Upload server down'));

    // Cancel upload modal
    const cancelUploadBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent.includes('取消'));
    act(() => {
      cancelUploadBtn.click();
    });

    // Test permission: canManage = false hides cleanup & delete buttons
    useAuthStore.setState({
      permissions: ['storage:object:view'],
    });
    const viewNoManage = render(React.createElement(StorageManagePage, null));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    assert.equal(viewNoManage.container.querySelector('button[title="删除"]'), null);
    assert.equal(
      Array.from(viewNoManage.container.querySelectorAll('button')).some((b) => b.textContent.includes('清理过期对象')),
      false,
    );
    viewNoManage.unmount();

    view.unmount();
  } finally {
    apiClient.get = origGet;
    apiClient.post = origPost;
    apiClient.delete = origDelete;
  }

  console.log('  ✓ SUITE 7: <StorageManagePage /> 管理页面完整交互与极端分支断言通过');
}

console.log('================================================================================');
console.log('=== 🏆 恭喜！admin-plugin-storage 深度全量单元测试套件全部验证通过 (100% GREEN)！ ===');
console.log('================================================================================');
