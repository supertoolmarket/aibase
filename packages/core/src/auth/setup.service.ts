import { validateLoginIdentifier } from '@supertoolmarket/admin-common';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AUDIT_SINK_SPI,
  BusinessException,
  settingsToOverrides,
  type AuditSinkSPI,
} from '@supertoolmarket/admin-common';
import { KERNEL_DRIZZLE } from '../database/kernel-tokens.js';
import { TenantContextService } from '../database/tenant-context.service.js';
import * as schema from '../database/schema.js';
import {
  PluginSchemaInstaller,
  type PluginSchemaDefinition,
} from '../database/plugin-schema-installer.js';
import { CoreSchemaUpgrader } from '../database/core-schema-upgrader.js';
import { generateId, ID_PREFIXES } from '../common/utils/id.js';
import { hashPassword } from '../common/utils/password.js';
import { ComplianceService, parseTierFromEnv } from './compliance.service.js';
import { setDeploymentModeCache, type DeploymentMode } from './deployment.config.js';
import { KernelSpiRegistry } from './kernel-spi.registry.js';
import {
  DEFAULT_MEMBER_PERMS,
  runPluginSampleSeeders,
  seedBizTenantSampleDataset,
  seedQuickExperience,
} from './unified-seed.js';
import {
  defaultLoginMethods,
  isRelationMissingError,
  patchPlatformSettings,
  readPlatformSettings,
  SYSTEM_TENANT_SLUG,
  type LoginMethods,
} from './platform-settings.util.js';
import type { DbConfigDto, QuickSetupDto, SetupDto } from './dto/setup.dto.js';

const {
  accounts,
  identities,
  tenants,
  memberships,
  roles,
  roleAssignments,
  rolePermissions,
} = schema;

export const SETUP_PLUGIN_SCHEMAS = Symbol.for('@supertoolmarket/admin:SETUP_PLUGIN_SCHEMAS');

@Injectable()
export class SetupService {
  private readonly logger = new Logger(SetupService.name);

  constructor(
    @Inject(KERNEL_DRIZZLE) private readonly db: NodePgDatabase<typeof schema>,
    private readonly compliance: ComplianceService,
    @Optional() @Inject(AUDIT_SINK_SPI) private readonly auditSink?: AuditSinkSPI,
    @Optional() @Inject(SETUP_PLUGIN_SCHEMAS) private readonly pluginSchemas?: PluginSchemaDefinition[],
    @Optional() private readonly spiRegistry?: KernelSpiRegistry,
    @Optional() private readonly tenantContext?: TenantContextService,
  ) {}

  private throwDbUnavailable(err: unknown): never {
    const detail = err instanceof Error ? err.message : String(err ?? 'Unknown database error');
    this.logger.warn(`Database unavailable during setup status check: ${detail}`);
    throw new BusinessException(
      'DB_UNAVAILABLE',
      '暂时无法连接数据库服务，请检查网络或数据库运行状态后重试',
      {
        httpStatus: 503,
        i18nKey: 'errors:error.db_unavailable',
      },
    );
  }

  async isCompleted(): Promise<boolean> {
    if (!this.db) return false;
    try {
      if ((await readPlatformSettings(this.db)).setupCompleted) {
        return true;
      }
    } catch (err) {
      if (isRelationMissingError(err)) {
        return false;
      }
      this.throwDbUnavailable(err);
    }
    // Allow pre-seeded dev environments to bypass the first-run wizard when at least one account exists
    if (process.env.ADMIN_SKIP_SETUP === 'true') {
      try {
        const rows = await this.db
          .select({ id: accounts.id })
          .from(accounts)
          .limit(1);
        return Array.isArray(rows) && rows.length > 0;
      } catch (err) {
        if (isRelationMissingError(err)) {
          return false;
        }
        this.throwDbUnavailable(err);
      }
    }
    return false;
  }

  async getDbStatus() {
    const setupCompleted = await this.isCompleted();
    if (setupCompleted) {
      return {
        ok: true,
        setupCompleted: true,
      };
    }

    const connStr = this.resolveConnectionString();
    let parsedInfo: { host?: string; port?: string; database?: string; username?: string; hasSavedCredentials?: boolean; appUser?: string; schedulerUser?: string } = {};
    try {
      if (connStr) {
        const u = new URL(connStr);
        parsedInfo = {
          host: u.hostname,
          port: u.port || '5432',
          database: u.pathname.replace(/^\//, ''),
          username: u.username,
          hasSavedCredentials: Boolean(u.password),
          appUser: process.env.DB_APP_USER,
          schedulerUser: process.env.DB_SCHEDULER_USER,
        };
      }
    } catch {
      /* ignore */
    }

    let connected = false;
    let tablesCreated = false;
    let tableCount = 0;

    try {
      if (this.db) {
        const res = await this.db.execute(sql`SELECT 1 as alive`);
        connected = Boolean(res?.rows?.length);

        const countRes = await this.db.execute(sql`
          SELECT count(*)::int as count
          FROM information_schema.tables
          WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
        `);
        tableCount = (countRes.rows?.[0] as { count?: number })?.count ?? 0;

        const tableRes = await this.db.execute(sql`
          SELECT EXISTS (
            SELECT FROM information_schema.tables
            WHERE table_schema = 'public' AND table_name = 'admin_tenants'
          ) as exists
        `);
        tablesCreated = !!(tableRes.rows?.[0] as { exists?: boolean })?.exists;
      } else if (connStr) {
        const probeClient = new pg.Client({ connectionString: connStr, connectionTimeoutMillis: 3000 });
        try {
          await probeClient.connect();
          connected = true;
          const countRes = await probeClient.query(`
            SELECT count(*)::int as count
            FROM information_schema.tables
            WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
          `);
          tableCount = countRes.rows?.[0]?.count ?? 0;
          const tableRes = await probeClient.query(`
            SELECT EXISTS (
              SELECT FROM information_schema.tables
              WHERE table_schema = 'public' AND table_name = 'admin_tenants'
            ) as exists
          `);
          tablesCreated = !!tableRes.rows?.[0]?.exists;
        } finally {
          try { await probeClient.end(); } catch {}
        }
      }
    } catch (err) {
      this.logger.warn(`检测数据库状态异常：${(err as Error).message}`);
    }

    return {
      ok: true,
      connected,
      tablesCreated,
      runtimeReady: Boolean(this.db),
      tableCount,
      setupCompleted: false,
      info: parsedInfo,
    };
  }

  async testDbConnection(dto?: DbConfigDto) {
    if (await this.isCompleted()) {
      throw new BusinessException('FORBIDDEN', '系统已完成初始化，禁止重复执行安装向导', 403);
    }
    const connStr = this.resolveConnectionString(dto);
    if (!connStr) {
      throw new BusinessException('BAD_REQUEST', '未提供数据库连接参数', 400);
    }

    const client = new pg.Client({ connectionString: connStr, connectionTimeoutMillis: 5000 });
    try {
      await client.connect();
      const tenantTable = await client.query(`
        SELECT EXISTS (
          SELECT FROM information_schema.tables
          WHERE table_schema = 'public' AND table_name = 'admin_tenants'
        ) as exists
      `);
      const hasAdminTables = !!tenantTable.rows?.[0]?.exists;
      const countRes = await client.query(`
        SELECT count(*)::int as count
        FROM information_schema.tables
        WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
      `);
      const tableCount = countRes.rows?.[0]?.count ?? 0;
      await client.end();
      return {
        ok: true,
        databaseExists: true,
        tableCount,
        hasTables: hasAdminTables,
        databaseCreated: false,
        message: hasAdminTables
          ? `连接成功，目标数据库已存在 ${tableCount} 张数据表（含系统表结构）`
          : '连接成功，目标数据库为空库（可直接初始化）',
      };
    } catch (err: any) {
      try { await client.end(); } catch {}
      if (err?.code === '3D000') {
        const parsed = new URL(connStr);
        const targetDb = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
        const maintUrl = new URL(connStr);
        maintUrl.pathname = '/postgres';
        const maintClient = new pg.Client({
          connectionString: maintUrl.toString(),
          connectionTimeoutMillis: 5000,
        });
        try {
          await maintClient.connect();
          await maintClient.query('SELECT 1');
          await maintClient.end();
          return {
            ok: true,
            databaseExists: false,
            tableCount: 0,
            hasTables: false,
            databaseCreated: false,
            message: dto?.createDatabaseIfMissing
              ? `已连上数据库服务，但没有找到名为「${targetDb}」的数据库。请检查库名是否拼错；如确实需要新建该库，请点击「初始化数据库」自动创建。`
              : `已连上数据库服务，但没有找到名为「${targetDb}」的数据库。请检查库名是否拼错，或勾选自动创建后重试。`,
          };
        } catch (maintErr: any) {
          try { await maintClient.end(); } catch {}
          throw new BusinessException('BAD_REQUEST', this.formatDbConnectError(maintErr || err), 400);
        }
      }
      throw new BusinessException('BAD_REQUEST', this.formatDbConnectError(err), 400);
    }
  }

  private formatDbConnectError(err: any): string {
    const msg = String(err?.message || '未知错误');
    const isAuthErr =
      err?.code === '28P01' ||
      err?.code === '28000' ||
      msg.includes('client password must be a string') ||
      msg.includes('password authentication failed');
    if (isAuthErr) {
      return '数据库账号或密码不正确，请核对后再试。';
    }
    const isConnErr =
      err?.code === 'ECONNREFUSED' ||
      err?.code === 'ENOTFOUND' ||
      err?.code === 'ETIMEDOUT' ||
      err?.code === 'EHOSTUNREACH';
    if (isConnErr) {
      return '无法连上数据库服务，请确认数据库已启动，并检查服务器地址和端口是否正确。';
    }
    return `数据库连接未通过：${msg}`;
  }

  async initDbTables(dto?: DbConfigDto) {
    if (await this.isCompleted()) {
      throw new BusinessException('FORBIDDEN', '系统已完成初始化，禁止重复执行安装向导', 403);
    }
    const connStr = this.resolveConnectionString(dto);
    if (!connStr) {
      throw new BusinessException('BAD_REQUEST', '未提供数据库连接参数', 400);
    }

    // The setup-only fallback may activate a new target in place. Once the
    // complete Nest API has opened DB pools, switching their target requires
    // a fresh startup; never persist a different target while using old pools.
    if (this.db) {
      const active = this.resolveConnectionString();
      if (active) {
        const a = new URL(active);
        const b = new URL(connStr);
        if (a.hostname !== b.hostname || (a.port || '5432') !== (b.port || '5432') ||
            a.pathname !== b.pathname || a.username !== b.username) {
          throw new BusinessException('BAD_REQUEST', '当前服务已连接另一个数据库，请修改启动配置后重试，禁止跨库初始化。', 400);
        }
      }
    }

    const shouldCreateDb = dto?.createDatabaseIfMissing !== false;
    const ensured = await this.ensureDatabaseReady(connStr, shouldCreateDb);
    const pool = new pg.Pool({ connectionString: connStr, connectionTimeoutMillis: 10000 });
    pool.on('error', (err) => {
      console.error('[SetupService] Idle setup pool client error:', err?.message || err);
    });
    try {
      const checkRes = await pool.query(`
        SELECT EXISTS (
          SELECT FROM information_schema.tables
          WHERE table_schema = 'public' AND table_name = 'admin_tenants'
        ) as exists
      `);
      const adminTablesExist = !!checkRes.rows?.[0]?.exists;

      if (adminTablesExist && !dto?.confirmOverwrite) {
        const countRes = await pool.query(`
          SELECT count(*)::int as count
          FROM information_schema.tables
          WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
        `);
        const tableCount = countRes.rows?.[0]?.count ?? 0;
        return {
          ok: false,
          alreadyExists: true,
          needConfirm: true,
          tableCount,
          message: `目标数据库已存在 ${tableCount} 张数据表。为防止误清空正式环境数据，请在确认后重试。`,
        };
      }

      let schemaSql = this.loadCoreSchemaSql();
      const adminPassword = decodeURIComponent(new URL(connStr).password || '');
      const roleCredentials = this.resolveRestrictedRoleCredentials(dto, adminPassword);
      if (roleCredentials.appUser !== 'admin2_app_user') {
        schemaSql = schemaSql.replaceAll(/\badmin2_app_user\b/g, roleCredentials.appUser);
      }
      if (roleCredentials.schedulerUser !== 'admin2_scheduler_worker') {
        schemaSql = schemaSql.replaceAll(/\badmin2_scheduler_worker\b/g, roleCredentials.schedulerUser);
      }

      if (adminTablesExist) {
        this.logger.warn('⚠️ 用户显式确认覆盖已有系统表结构，正在重建…');
        const tableNames = this.extractAdminTableNames(schemaSql);
        for (const name of tableNames) {
          await pool.query(`DROP TABLE IF EXISTS "${name}" CASCADE`);
        }
      }

      await pool.query(schemaSql);
      this.logger.log('✅ 执行内核 schema.sql 成功');

      await this.applyRestrictedRoleCredentials(pool, roleCredentials);
      await CoreSchemaUpgrader.recordBaselineForFreshInstall(pool, {
        runtimeRole: roleCredentials.appUser,
        schedulerRole: roleCredentials.schedulerUser,
      });

      if (Array.isArray(this.pluginSchemas) && this.pluginSchemas.length > 0) {
        const adminOwnerUser =
          decodeURIComponent(new URL(connStr).username || '') ||
          process.env.DB_ADMIN_USER ||
          process.env.DB_OWNER_USER ||
          process.env.DB_USER ||
          'postgres';
        for (const def of this.pluginSchemas) {
          await PluginSchemaInstaller.installPluginSchema(pool, def, {
            ownerRole: adminOwnerUser,
            runtimeRole: roleCredentials.appUser,
            schedulerRole: roleCredentials.schedulerUser,
          });
        }
      }

      const targetDb = drizzle(pool, { schema });
      await this.ensureSystemTenant(targetDb);

      const envResult =
        dto?.writeEnvFile === false
          ? { envWritten: false, envPath: undefined, envContent: this.formatEnvPreview(connStr, roleCredentials) }
          : this.persistEnvConfig(connStr, roleCredentials);

      return {
        ok: true,
        databaseCreated: ensured.created,
        envWritten: envResult.envWritten,
        envPath: envResult.envPath,
        envContent: envResult.envContent,
        message: ensured.created
          ? '已自动创建数据库并完成表结构初始化！'
          : '数据库表结构初始化成功！',
      };
    } catch (err) {
      this.logger.error(`初始化数据表失败: ${(err as Error).message}`);
      throw new BusinessException('BAD_REQUEST', `数据表初始化失败: ${(err as Error).message}`, 400);
    } finally {
      try { await pool.end(); } catch {}
    }
  }

  async run(dto: SetupDto) {
    if (await this.isCompleted()) {
      throw new BusinessException('FORBIDDEN', '系统已完成初始化，禁止重复执行安装向导', 403);
    }

    if (dto.mode !== 'singleTenant' && dto.mode !== 'multiTenant') {
      throw new BusinessException('BAD_REQUEST', '部署模式不正确（仅支持 singleTenant / multiTenant）', 400);
    }

    const mode: DeploymentMode = dto.mode;
    const identifier = dto.admin?.identifier?.trim() || '';
    const password = dto.admin?.password ?? '';
    const displayName =
      dto.admin?.displayName?.trim() || (mode === 'singleTenant' ? '管理员' : '平台运营');

    if (!identifier) {
      throw new BusinessException('BAD_REQUEST', '请填写初始管理员登录标识（手机号或邮箱）', 400);
    }
    if (password.length < 8 || !/^(?=.*[A-Za-z])(?=.*\d).+$/.test(password)) {
      throw new BusinessException('BAD_REQUEST', '管理员密码至少 8 位且需同时包含字母和数字', 400);
    }

    const loginMethods: LoginMethods = { ...defaultLoginMethods, ...dto.loginMethods };
    if (!loginMethods.phone && !loginMethods.email && !loginMethods.username) {
      loginMethods.phone = true;
    }

    const { type, value } = this.parseAndValidateIdentifier(identifier, loginMethods, '初始管理员');

    const hasInitialTenant = !!(
      dto.initialTenant?.tenantName?.trim() && dto.initialTenant?.admin?.identifier?.trim()
    );
    let tName = '';
    let tType: 'phone' | 'email' | 'username' = 'phone';
    let tValue = '';
    let tPassword = '';
    let tDisplayName = '';

    if (mode === 'multiTenant' && hasInitialTenant) {
      tName = dto.initialTenant!.tenantName.trim();
      const tIdentifier = dto.initialTenant!.admin.identifier.trim();
      tPassword = dto.initialTenant!.admin.password || password;
      tDisplayName = dto.initialTenant!.admin.displayName?.trim() || '企业管理员';

      if (tPassword.length < 8 || !/^(?=.*[A-Za-z])(?=.*\d).+$/.test(tPassword)) {
        throw new BusinessException('BAD_REQUEST', '业务租户管理员密码至少 8 位且需同时包含字母和数字', 400);
      }

      const parsedTenantAdmin = this.parseAndValidateIdentifier(tIdentifier, loginMethods, '业务租户管理员');
      tType = parsedTenantAdmin.type;
      tValue = parsedTenantAdmin.value;
    }

    const [dup] = await this.db
      .select({ id: identities.id })
      .from(identities)
      .where(and(eq(identities.type, type), eq(identities.value, value)))
      .limit(1);
    if (dup) {
      throw new BusinessException('CONFLICT', '该登录标识已被占用', 409);
    }

    if (hasInitialTenant && tValue !== value) {
      const [tDup] = await this.db
        .select({ id: identities.id })
        .from(identities)
        .where(and(eq(identities.type, tType), eq(identities.value, tValue)))
        .limit(1);
      if (tDup) {
        throw new BusinessException('CONFLICT', `业务租户管理员账号 ${tValue} 已被占用`, 409);
      }
    }

    const tier = parseTierFromEnv(dto.complianceTier);
    const overrides = dto.complianceSettings
      ? settingsToOverrides(tier, dto.complianceSettings)
      : undefined;

    const result = await this.db.transaction(async (tx) => {
      const superT = await this.ensureSystemTenant(tx);
      const accountId = await this.createAccount(tx, displayName, password, mode === 'multiTenant');
      await this.createIdentity(tx, accountId, type, value);

      let createdTenantInfo:
        | { tenantName: string; identifier: string; displayName?: string }
        | undefined;
      let bizTenantId: string | undefined;

      if (mode === 'multiTenant') {
        const opRoleId = await this.ensureRole(tx, superT.id, 'platform_operator', '平台运营', {
          isSuperAdmin: true,
          dataScope: 'all',
          i18n_name: {
            zh_cn: '平台运营',
            en_us: 'Platform Operator',
            ja_jp: 'プラットフォーム運用',
          },
        });
        const memberId = await this.createMembership(tx, accountId, superT.id, displayName, {
          zh_cn: '平台运营',
          en_us: 'Platform Ops',
          ja_jp: 'プラットフォーム運用',
        });
        await this.assignRole(tx, superT.id, opRoleId, memberId);

        if (hasInitialTenant) {
          let tAccountId = accountId;
          if (tValue !== value) {
            tAccountId = await this.createAccount(tx, tDisplayName, tPassword, false);
            await this.createIdentity(tx, tAccountId, tType, tValue);
          }

          const bizSlug = dto.initialTenant!.slug?.trim() || 'default';
          const bizId = await this.ensureBizTenant(tx, bizSlug, tName);
          bizTenantId = bizId;

          const adminRoleId = await this.ensureRole(tx, bizId, 'admin', '管理员', {
            isSuperAdmin: true,
            dataScope: 'all',
            i18n_name: { zh_cn: '管理员', en_us: 'Admin', ja_jp: '管理者' },
          });
          const memberRoleId = await this.ensureRole(tx, bizId, 'member', '普通成员', {
            isSuperAdmin: false,
            dataScope: 'self',
            i18n_name: { zh_cn: '普通成员', en_us: 'Member', ja_jp: 'メンバー' },
          });
          for (const perm of DEFAULT_MEMBER_PERMS) {
            await this.grantPermission(tx, bizId, memberRoleId, perm);
          }

          const tMemberId = await this.createMembership(tx, tAccountId, bizId, tDisplayName, {
            zh_cn: tDisplayName,
            en_us: tDisplayName,
            ja_jp: tDisplayName,
          });
          await this.assignRole(tx, bizId, adminRoleId, tMemberId);

          createdTenantInfo = {
            tenantName: tName,
            identifier: tValue,
            displayName: tDisplayName,
          };
        }
      } else {
        const orgName = dto.orgName?.trim() || '我的企业';
        const bizId = await this.ensureBizTenant(tx, 'default', orgName);
        bizTenantId = bizId;

        const adminRoleId = await this.ensureRole(tx, bizId, 'admin', '管理员', {
          isSuperAdmin: true,
          dataScope: 'all',
          i18n_name: { zh_cn: '管理员', en_us: 'Admin', ja_jp: '管理者' },
        });
        const memberRoleId = await this.ensureRole(tx, bizId, 'member', '普通成员', {
          isSuperAdmin: false,
          dataScope: 'self',
          i18n_name: { zh_cn: '普通成员', en_us: 'Member', ja_jp: 'メンバー' },
        });
        for (const perm of DEFAULT_MEMBER_PERMS) {
          await this.grantPermission(tx, bizId, memberRoleId, perm);
        }

        const memberId = await this.createMembership(tx, accountId, bizId, displayName, {
          zh_cn: displayName,
          en_us: displayName,
          ja_jp: displayName,
        });
        await this.assignRole(tx, bizId, adminRoleId, memberId);

        createdTenantInfo = {
          tenantName: orgName,
          identifier: value,
          displayName,
        };
      }

      await patchPlatformSettings(tx, {
        loginMethods,
        deploymentMode: mode,
        setupCompleted: true,
      });

      return { accountId, systemTenantId: superT.id, bizTenantId, createdTenantInfo };
    });

    setDeploymentModeCache(mode);

    try {
      if (mode === 'multiTenant') {
        await this.compliance.setPlatformConfig(tier, overrides);
      }
      if (result.bizTenantId) {
        await this.compliance.setTenantConfig(result.bizTenantId, tier, overrides);
      }
    } catch (err) {
      this.logger.warn(`合规配置写入失败（回退部署级默认）：${(err as Error).message}`);
    }

    if (this.auditSink) {
      try {
        await this.auditSink.logOperation({
          action: 'SETUP_COMPLETED',
          targetType: 'platform',
          targetId: result.accountId,
          status: 'SUCCESS',
          details: { mode, adminIdentifier: value, complianceTier: tier, loginMethods },
          ctx: {
            tenantId: result.systemTenantId,
            actorId: result.accountId,
            actorAccount: result.accountId,
          },
        });
      } catch {}
    }

    let sampleDataMeta:
      | { seededPluginItems: string[]; seederWarnings: string[] }
      | undefined;

    if (dto.loadSampleData) {
      try {
        const targetTenantId =
          result.bizTenantId ||
          (await this.db.transaction((tx) => this.ensureBizTenant(tx, 'demo', '博云霁演示租户')));
        const [tenantRow] = await this.db
          .select({ slug: tenants.slug, name: tenants.name })
          .from(tenants)
          .where(eq(tenants.id, targetTenantId))
          .limit(1);

        const dataset = await this.db.transaction((tx) =>
          seedBizTenantSampleDataset(tx, {
            tenantId: targetTenantId,
            tenantSlug: tenantRow?.slug || 'default',
            tenantName: tenantRow?.name || dto.orgName?.trim() || '我的企业',
            password,
            preset: 'primary',
            updatePasswordIfExists: false,
          }),
        );

        sampleDataMeta = await runPluginSampleSeeders(this.spiRegistry?.getSampleSeeders(), {
          mode,
          db: this.db,
          tenantContext: this.tenantContext,
          tenants: [
            {
              id: dataset.tenantId,
              slug: dataset.tenantSlug,
              name: dataset.tenantName,
              isPrimaryDemo: true,
              departments: dataset.departments,
              users: dataset.users,
              memberRoleId: dataset.memberRoleId,
              adminRoleId: dataset.adminRoleId,
            },
          ],
        });
      } catch (err) {
        this.logger.warn(`加载样例数据失败（已忽略，不影响主初始化）：${(err as Error).message}`);
      }
    }

    this.logger.log(`✅ 首次安装完成：mode=${mode}, admin=${value}`);
    return {
      ok: true,
      mode,
      adminIdentifier: value,
      sampleDataLoaded: !!dto.loadSampleData,
      seededPluginItems: sampleDataMeta?.seededPluginItems,
      seederWarnings: sampleDataMeta?.seederWarnings,
      platformAdmin: mode === 'multiTenant' ? { identifier: value, displayName } : undefined,
      tenantAdmin: result.createdTenantInfo,
    };
  }

  async runQuick(dto: QuickSetupDto) {
    if (await this.isCompleted()) {
      throw new BusinessException('FORBIDDEN', '系统已完成初始化，禁止重复执行安装向导', 403);
    }
    return this.runQuickSeedIdempotent(dto);
  }

  async runQuickSeedIdempotent(dto: QuickSetupDto) {
    if (dto.mode !== 'singleTenant' && dto.mode !== 'multiTenant') {
      throw new BusinessException('BAD_REQUEST', '部署模式不正确（仅支持 singleTenant / multiTenant）', 400);
    }

    const password = dto.password ?? '';
    if (password.length < 8 || !/^(?=.*[A-Za-z])(?=.*\d).+$/.test(password)) {
      throw new BusinessException('BAD_REQUEST', '体验初始密码至少 8 位且需同时包含字母和数字', 400);
    }

    const result = await seedQuickExperience(this.db, {
      mode: dto.mode,
      password,
      complianceTier: dto.complianceTier,
      complianceService: this.compliance,
      sampleSeeders: this.spiRegistry?.getSampleSeeders(),
      auditSink: this.auditSink,
      tenantContext: this.tenantContext,
      updatePasswordIfExists: true,
    });

    this.logger.log(
      `✅ 快速体验初始化完成：mode=${result.mode}, tenants=${result.tenants.map((t) => t.slug).join(',')}, pluginItems=${result.seededPluginItems.join(',')}`,
    );
    return result;
  }

  private parseAndValidateIdentifier(
    raw: string,
    allowed: LoginMethods,
    roleLabel: string,
  ): { type: 'phone' | 'email' | 'username'; value: string } {
    const parsed = validateLoginIdentifier(raw, allowed);
    if (!parsed.ok) throw new BusinessException('BAD_REQUEST', roleLabel + '：' + parsed.message, 400);
    return { type: parsed.type, value: parsed.value };
  }

  private resolveConnectionString(dto?: DbConfigDto): string | null {
    if (dto?.connectionString) return dto.connectionString;
    if (dto?.host) {
      return this.buildConnectionString(dto);
    }
    // The running server resolves its target from structured DB_* settings.
    // Do not let a URL inherited from another instance override DB_NAME.
    if (process.env.DB_NAME && (process.env.DB_ADMIN_USER || process.env.DB_OWNER_USER || process.env.DB_USER)) {
      return this.buildConnectionString({
        host: process.env.DB_HOST || '127.0.0.1',
        port: process.env.DB_PORT || '5432',
        database: process.env.DB_NAME || '',
        username: process.env.DB_ADMIN_USER || process.env.DB_OWNER_USER || process.env.DB_USER || '',
        password: process.env.DB_ADMIN_PASSWORD || process.env.DB_OWNER_PASSWORD || process.env.DB_PASSWORD || '',
      });
    }
    return process.env.DATABASE_URL || null;
  }

  private buildConnectionString(dto?: DbConfigDto): string | null {
    if (!dto?.host) return null;
    const user = (dto.username || process.env.DB_USER || process.env.DB_ADMIN_USER || '').trim();
    const db = (dto.database || process.env.DB_NAME || '').trim();
    if (!user || !db) return null;
    const envUser = (process.env.DB_ADMIN_USER || process.env.DB_OWNER_USER || process.env.DB_USER || '').trim();
    const sameServer = dto.host.trim() === (process.env.DB_HOST || '127.0.0.1') &&
      String(dto.port || '5432').trim() === String(process.env.DB_PORT || '5432');
    const fallbackPwd =
      sameServer && user && user === envUser
        ? (process.env.DB_ADMIN_PASSWORD || process.env.DB_OWNER_PASSWORD || process.env.DB_PASSWORD || '')
        : '';
    const rawPwd = dto.password !== undefined && dto.password !== '' ? dto.password : fallbackPwd;
    const pwd = rawPwd ? `:${encodeURIComponent(rawPwd)}` : '';
    const host = dto.host.trim();
    const port = String(dto.port || '5432').trim();
    return `postgresql://${encodeURIComponent(user)}${pwd}@${host}:${port}/${encodeURIComponent(db)}`;
  }

  private async ensureDatabaseReady(
    connStr: string,
    createIfMissing: boolean,
  ): Promise<{ created: boolean }> {
    const testClient = new pg.Client({ connectionString: connStr, connectionTimeoutMillis: 5000 });
    try {
      await testClient.connect();
      await testClient.end();
      return { created: false };
    } catch (err: any) {
      try { await testClient.end(); } catch {}
      // 3D000: invalid_catalog_name (database does not exist)
      if (err?.code !== '3D000') {
        throw new BusinessException('BAD_REQUEST', this.formatDbConnectError(err), 400);
      }
      const parsed = new URL(connStr);
      const targetDb = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
      const username = decodeURIComponent(parsed.username || 'postgres');
      if (!createIfMissing) {
        throw new BusinessException(
          'BAD_REQUEST',
          `目标数据库 "${targetDb}" 不存在。可勾选「自动创建数据库」后重试，或手动创建该数据库。`,
          400,
        );
      }
      if (!/^[a-zA-Z0-9_]+$/.test(targetDb)) {
        throw new BusinessException(
          'BAD_REQUEST',
          `数据库名 "${targetDb}" 包含非法字符（仅支持字母、数字和下划线）`,
          400,
        );
      }

      const maintUrl = new URL(connStr);
      maintUrl.pathname = '/postgres';
      const maintClient = new pg.Client({
        connectionString: maintUrl.toString(),
        connectionTimeoutMillis: 5000,
      });
      try {
        await maintClient.connect();
        await maintClient.query(`CREATE DATABASE "${targetDb}"`);
        await maintClient.end();
        this.logger.log(`✅ 已自动创建目标数据库: ${targetDb}`);
        return { created: true };
      } catch (createErr: any) {
        try { await maintClient.end(); } catch {}
        const isPermDenied =
          createErr?.code === '42501' || /permission denied/i.test(createErr?.message || '');
        if (isPermDenied) {
          throw new BusinessException(
            'FORBIDDEN',
            `当前数据库用户 "${username}" 没有创建数据库 "${targetDb}" 的权限。请手动创建该数据库后重试，或更换具备 CREATEDB / 超级管理员权限的账号（如 postgres / superme）。`,
            403,
          );
        }
        throw new BusinessException(
          'BAD_REQUEST',
          `自动创建数据库 "${targetDb}" 失败（${createErr?.message}）。请手动建库或换用有权限的数据库用户。`,
          400,
        );
      }
    }
  }

  private resolveRestrictedRoleCredentials(
    dto: DbConfigDto | undefined,
    adminPassword: string,
  ): {
    appUser: string;
    appPassword: string;
    schedulerUser: string;
    schedulerPassword: string;
  } {
    const validateRoleIdent = (role: string): string => {
      if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(role)) {
        throw new Error(`非法的数据库角色名: ${role}`);
      }
      return role;
    };

    const appUser = validateRoleIdent((dto?.appUser || process.env.DB_APP_USER || 'admin2_app_user').trim());
    const schedulerUser = validateRoleIdent(
      (dto?.schedulerUser || process.env.DB_SCHEDULER_USER || 'admin2_scheduler_worker').trim(),
    );
    if (appUser === schedulerUser) {
      throw new Error(`日常业务受限账号 (${appUser}) 与后台调度账号 (${schedulerUser}) 不能相同`);
    }

    const appPassword = (dto?.appPassword ?? '').trim() || adminPassword;
    const schedulerPassword = (dto?.schedulerPassword ?? '').trim() || adminPassword;
    if (!appPassword || !schedulerPassword) {
      throw new Error('请填写超管数据库密码（或分别填写受限业务/调度账号密码）；系统严禁使用硬编码默认密码');
    }

    return { appUser, appPassword, schedulerUser, schedulerPassword };
  }

  private async applyRestrictedRoleCredentials(
    pool: pg.Pool,
    creds: { appUser: string; appPassword: string; schedulerUser: string; schedulerPassword: string },
  ): Promise<void> {
    const escapeSqlLiteral = (v: string) => v.replaceAll("'", "''");
    for (const [role, password] of [
      [creds.appUser, creds.appPassword],
      [creds.schedulerUser, creds.schedulerPassword],
    ] as const) {
      await pool.query(`
        DO $$ BEGIN
          IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${escapeSqlLiteral(role)}') THEN
            CREATE ROLE "${role}" WITH LOGIN PASSWORD '${escapeSqlLiteral(password)}' NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
          ELSE
            ALTER ROLE "${role}" WITH LOGIN PASSWORD '${escapeSqlLiteral(password)}' NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
          END IF;
        END $$;
      `);
    }
  }

  private formatEnvPreview(
    connStr: string,
    roleCreds?: { appUser: string; appPassword: string; schedulerUser: string; schedulerPassword: string },
  ): string {
    const u = new URL(connStr);
    const dbName = decodeURIComponent(u.pathname.replace(/^\//, ''));
    const host = u.hostname;
    const port = u.port || '5432';
    const user = decodeURIComponent(u.username || 'postgres');
    const password = decodeURIComponent(u.password || '');
    const lines = [
      `DB_HOST=${host}`,
      `DB_PORT=${port}`,
      `DB_NAME=${dbName}`,
      `DB_ADMIN_USER=${user}`,
      `DB_ADMIN_PASSWORD=${password}`,
      `DATABASE_URL=${connStr}`,
    ];
    if (roleCreds) {
      lines.push(
        `DB_APP_USER=${roleCreds.appUser}`,
        `DB_APP_PASSWORD=${roleCreds.appPassword}`,
        `DB_SCHEDULER_USER=${roleCreds.schedulerUser}`,
        `DB_SCHEDULER_PASSWORD=${roleCreds.schedulerPassword}`,
      );
    }
    return lines.join('\n');
  }

  private persistEnvConfig(
    connStr: string,
    roleCreds?: { appUser: string; appPassword: string; schedulerUser: string; schedulerPassword: string },
  ): {
    envWritten: boolean;
    envPath?: string;
    envContent: string;
  } {
    const envPath = process.env.ADMIN_ENV_FILE_PATH || path.resolve(process.cwd(), '.env');
    const u = new URL(connStr);
    const updates: Record<string, string> = {
      DB_HOST: u.hostname,
      DB_PORT: u.port || '5432',
      DB_NAME: decodeURIComponent(u.pathname.replace(/^\//, '')),
      DB_ADMIN_USER: decodeURIComponent(u.username || 'postgres'),
      DB_ADMIN_PASSWORD: decodeURIComponent(u.password || ''),
      DATABASE_URL: connStr,
      ...(roleCreds
        ? {
            DB_APP_USER: roleCreds.appUser,
            DB_APP_PASSWORD: roleCreds.appPassword,
            DB_SCHEDULER_USER: roleCreds.schedulerUser,
            DB_SCHEDULER_PASSWORD: roleCreds.schedulerPassword,
          }
        : {}),
    };

    try {
      const existing = existsSync(envPath) ? readFileSync(envPath, 'utf8') : '';
      const lines = existing ? existing.split(/\r?\n/) : [];
      const seen = new Set<string>();
      const activeKeys = new Set<string>();
      const nextLines = lines.map((line) => {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) return line;
        const eqIdx = trimmed.indexOf('=');
        if (eqIdx <= 0) return line;
        const k = trimmed.slice(0, eqIdx).trim();
        activeKeys.add(k);
        if (Object.prototype.hasOwnProperty.call(updates, k)) {
          seen.add(k);
          return `${k}=${updates[k]}`;
        }
        return line;
      });
      for (const [k, v] of Object.entries(updates)) {
        if (!seen.has(k)) nextLines.push(`${k}=${v}`);
      }
      if (!activeKeys.has('JWT_SECRET')) {
        const jwtSecret = process.env.JWT_SECRET?.trim() || randomBytes(24).toString('hex');
        nextLines.push(`JWT_SECRET=${jwtSecret}`);
        process.env.JWT_SECRET = jwtSecret;
      }
      if (!activeKeys.has('AI_PROVIDER_MASTER_KEY')) {
        const aiMasterKey = process.env.AI_PROVIDER_MASTER_KEY?.trim() || randomBytes(24).toString('hex');
        nextLines.push(`AI_PROVIDER_MASTER_KEY=${aiMasterKey}`);
        process.env.AI_PROVIDER_MASTER_KEY = aiMasterKey;
      }
      const finalText = nextLines.filter((l, i, arr) => i < arr.length - 1 || l !== '').join('\n') + '\n';
      writeFileSync(envPath, finalText, 'utf8');
      for (const [k, v] of Object.entries(updates)) {
        process.env[k] = v;
      }
      this.logger.log(`✅ 已自动生成/更新数据库配置: ${envPath}`);
      return { envWritten: true, envPath, envContent: this.formatEnvPreview(connStr, roleCreds) };
    } catch (err) {
      this.logger.warn(`写入 .env 失败（回退为页面手动复制）: ${(err as Error).message}`);
      return { envWritten: false, envPath, envContent: this.formatEnvPreview(connStr, roleCreds) };
    }
  }

  private loadCoreSchemaSql(): string {
    const currentDir = path.dirname(fileURLToPath(import.meta.url));
    const candidates = [
      path.resolve(currentDir, '../database/schema.sql'),
      path.resolve(currentDir, '../../database/schema.sql'),
    ];
    for (const candidate of candidates) {
      if (existsSync(candidate)) {
        return readFileSync(candidate, 'utf-8');
      }
    }
    throw new Error(`Core schema.sql not found. Checked: ${candidates.join(', ')}`);
  }

  private extractAdminTableNames(content: string): string[] {
    const names = new Set<string>();
    for (const m of content.matchAll(/CREATE\s+(?:UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?"([^"]+)"/gi)) {
      names.add(m[1]);
    }
    return [...names];
  }

  private async ensureSystemTenant(db: NodePgDatabase<typeof schema>) {
    const [ex] = await db
      .select()
      .from(tenants)
      .where(eq(tenants.slug, SYSTEM_TENANT_SLUG))
      .limit(1);
    if (ex) return ex;
    const [t] = await db
      .insert(tenants)
      .values({
        id: generateId(ID_PREFIXES.tenant),
        name: '平台',
        slug: SYSTEM_TENANT_SLUG,
        isSystem: true,
        region: 'cn',
      })
      .returning();
    return t;
  }

  private async ensureBizTenant(
    db: NodePgDatabase<typeof schema>,
    slug: string,
    name: string,
  ): Promise<string> {
    const [ex] = await db.select().from(tenants).where(eq(tenants.slug, slug)).limit(1);
    if (ex) return ex.id;
    const [t] = await db
      .insert(tenants)
      .values({
        id: generateId(ID_PREFIXES.tenant),
        slug,
        name,
        isSystem: false,
        region: 'cn',
      })
      .returning();
    return t.id;
  }

  private async createAccount(
    db: NodePgDatabase<typeof schema>,
    displayName: string,
    password: string,
    isPlatformOperator: boolean,
  ): Promise<string> {
    const id = generateId(ID_PREFIXES.account);
    await db.insert(accounts).values({
      id,
      displayName,
      passwordHash: await hashPassword(password),
      isPlatformOperator,
      status: 'active',
    });
    return id;
  }

  private async createIdentity(
    db: NodePgDatabase<typeof schema>,
    accountId: string,
    type: string,
    value: string,
  ): Promise<void> {
    const id = generateId(ID_PREFIXES.identity);
    await db.insert(identities).values({
      id,
      accountId,
      type,
      value,
      isVerified: true,
      isPrimary: true,
    });
    await db.update(accounts).set({ primaryIdentityId: id }).where(eq(accounts.id, accountId));
  }

  private async createMembership(
    db: NodePgDatabase<typeof schema>,
    accountId: string,
    tenantId: string,
    name: string,
    i18n_name: Record<string, string>,
  ): Promise<string> {
    const [ex] = await db
      .select()
      .from(memberships)
      .where(and(eq(memberships.accountId, accountId), eq(memberships.tenantId, tenantId)))
      .limit(1);
    if (ex) return ex.id;
    const id = generateId(ID_PREFIXES.membership);
    await db.insert(memberships).values({
      id,
      accountId,
      tenantId,
      name,
      nickname: name,
      i18n_name,
      status: 'active',
    });
    return id;
  }

  private async ensureRole(
    db: NodePgDatabase<typeof schema>,
    tenantId: string,
    code: string,
    name: string,
    opts: { isSuperAdmin: boolean; dataScope: string; i18n_name: Record<string, string> },
  ): Promise<string> {
    const [ex] = await db
      .select()
      .from(roles)
      .where(and(eq(roles.tenantId, tenantId), eq(roles.code, code)))
      .limit(1);
    if (ex) return ex.id;
    const id = generateId(ID_PREFIXES.role);
    await db.insert(roles).values({
      id,
      tenantId,
      code,
      name,
      i18n_name: opts.i18n_name,
      isSuperAdmin: opts.isSuperAdmin,
      isSystem: true,
      dataScope: opts.dataScope,
    });
    return id;
  }

  private async assignRole(
    db: NodePgDatabase<typeof schema>,
    tenantId: string,
    roleId: string,
    memberId: string,
  ): Promise<void> {
    await db
      .insert(roleAssignments)
      .values({
        id: generateId(ID_PREFIXES.roleAssignment),
        tenantId,
        roleId,
        memberId,
      })
      .onConflictDoNothing();
  }

  private async grantPermission(
    db: NodePgDatabase<typeof schema>,
    tenantId: string,
    roleId: string,
    permission: string,
  ): Promise<void> {
    await db
      .insert(rolePermissions)
      .values({
        id: generateId(ID_PREFIXES.rolePermission),
        tenantId,
        roleId,
        permission,
      })
      .onConflictDoNothing();
  }
}
