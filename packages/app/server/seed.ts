import 'reflect-metadata';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { eq, and } from 'drizzle-orm';
import {
  schema,
  hashPassword,
  generateId,
  ID_PREFIXES,
  assertM13DbConfig,
} from '@stm/admin-core';

export async function runSeed(customPool?: pg.Pool, customDb?: any) {
  let pool = customPool;
  if (!pool) {
    const dbUser = process.env.DB_ADMIN_USER || process.env.DB_USER;
    const dbPassword = process.env.DB_ADMIN_PASSWORD || process.env.DB_PASSWORD;
    if (!dbUser || !dbPassword) {
      throw new Error('[Seed] 缺少必须的数据库凭据 (DB_ADMIN_USER/DB_ADMIN_PASSWORD 或 DB_USER/DB_PASSWORD)');
    }
    const validatedDb = assertM13DbConfig({
      host: process.env.DB_HOST,
      port: process.env.DB_PORT,
      database: process.env.DB_NAME,
      user: dbUser,
      purpose: 'admin',
    });
    pool = new pg.Pool({
      host: validatedDb.host,
      port: validatedDb.port,
      user: validatedDb.user,
      password: dbPassword,
      database: validatedDb.database,
    });
  }

  const db = customDb || drizzle(pool, { schema });
  console.log('--- 开始 Admin 2.0 基础数据种子注入 (admin2_dev) ---');

  const demoSlug = 'demo';
  let [tenant] = await db
    .select()
    .from(schema.tenants)
    .where(eq(schema.tenants.slug, demoSlug))
    .limit(1);

  if (!tenant) {
    [tenant] = await db
      .insert(schema.tenants)
      .values({
        id: generateId(ID_PREFIXES.tenant),
        name: '博云霁演示租户',
        i18n_name: {
          zh_cn: '博云霁演示租户',
          en_us: 'Boyunji Demo Tenant',
          ja_jp: '博雲霽デモテナント',
        },
        slug: demoSlug,
        region: 'cn',
        isSystem: false,
        status: 'active',
      })
      .returning();
    console.log(`[+] 创建默认企业租户: ${tenant.name} (${tenant.id})`);
  } else {
    console.log(`[*] 默认租户已存在: ${tenant.name} (${tenant.id})`);
  }

  const superPhone = '10000000000';
  const superPwdHash = await hashPassword('admin12345');

  let [superIdent] = await db
    .select()
    .from(schema.identities)
    .where(eq(schema.identities.value, superPhone))
    .limit(1);

  let superAccount: typeof schema.accounts.$inferSelect | undefined;
  if (!superIdent) {
    [superAccount] = await db
      .insert(schema.accounts)
      .values({
        id: generateId(ID_PREFIXES.account),
        displayName: '平台运营',
        passwordHash: superPwdHash,
        isPlatformOperator: true,
        status: 'active',
      })
      .returning();
    if (!superAccount) throw new Error('创建平台超管账号失败');

    [superIdent] = await db
      .insert(schema.identities)
      .values({
        id: generateId(ID_PREFIXES.identity),
        accountId: superAccount.id,
        type: 'phone',
        value: superPhone,
        isVerified: true,
        isPrimary: true,
      })
      .returning();

    await db
      .update(schema.accounts)
      .set({ primaryIdentityId: superIdent.id })
      .where(eq(schema.accounts.id, superAccount.id));

    await db.insert(schema.memberships).values({
      id: generateId(ID_PREFIXES.membership),
      accountId: superAccount.id,
      tenantId: tenant.id,
      username: 'admin',
      name: '平台运营',
      nickname: '超管',
      status: 'active',
    });

    console.log(`[+] 创建平台超管账号: ${superPhone} / admin12345 (${superAccount.id})`);
  } else {
    console.log(`[*] 平台超管账号已存在: ${superPhone}`);
  }

  const superAccountId = superAccount?.id || superIdent.accountId;
  const [existingAdminUser] = await db
    .select()
    .from(schema.identities)
    .where(and(eq(schema.identities.type, 'username'), eq(schema.identities.value, 'admin')))
    .limit(1);

  if (!existingAdminUser) {
    await db.insert(schema.identities).values({
      id: generateId(ID_PREFIXES.identity),
      accountId: superAccountId,
      type: 'username',
      value: 'admin',
      isVerified: true,
      isPrimary: false,
    });
    console.log('[+] 补建平台超管用户名身份: admin');
  } else if (existingAdminUser.accountId !== superAccountId) {
    throw new Error(`用户名 'admin' 已被其他账号绑定: ${existingAdminUser.accountId}`);
  }

  const managerPhone = '13800000001';
  let [mgrIdent] = await db
    .select()
    .from(schema.identities)
    .where(eq(schema.identities.value, managerPhone))
    .limit(1);

  let mgrAccount: typeof schema.accounts.$inferSelect | undefined;
  if (!mgrIdent) {
    [mgrAccount] = await db
      .insert(schema.accounts)
      .values({
        id: generateId(ID_PREFIXES.account),
        displayName: '李肖',
        passwordHash: superPwdHash,
        isPlatformOperator: false,
        status: 'active',
      })
      .returning();
    if (!mgrAccount) throw new Error('创建租户管理员账号失败');

    [mgrIdent] = await db
      .insert(schema.identities)
      .values({
        id: generateId(ID_PREFIXES.identity),
        accountId: mgrAccount.id,
        type: 'phone',
        value: managerPhone,
        isVerified: true,
        isPrimary: true,
      })
      .returning();

    await db
      .update(schema.accounts)
      .set({ primaryIdentityId: mgrIdent.id })
      .where(eq(schema.accounts.id, mgrAccount.id));

    console.log(`[+] 创建租户管理员账号: ${managerPhone} / admin12345 (${mgrAccount.id})`);
  } else {
    console.log(`[*] 租户管理员账号已存在: ${managerPhone}`);
  }

  const mgrAccountId = mgrAccount?.id || mgrIdent.accountId;
  const [existingMgrUser] = await db
    .select()
    .from(schema.identities)
    .where(and(eq(schema.identities.type, 'username'), eq(schema.identities.value, 'lixiao')))
    .limit(1);

  if (!existingMgrUser) {
    await db.insert(schema.identities).values({
      id: generateId(ID_PREFIXES.identity),
      accountId: mgrAccountId,
      type: 'username',
      value: 'lixiao',
      isVerified: true,
      isPrimary: false,
    });
    console.log('[+] 补建租户管理员用户名身份: lixiao');
  } else if (existingMgrUser.accountId !== mgrAccountId) {
    throw new Error(`用户名 'lixiao' 已被其他账号绑定: ${existingMgrUser.accountId}`);
  }

  let [mgrMember] = await db
    .select()
    .from(schema.memberships)
    .where(and(eq(schema.memberships.tenantId, tenant.id), eq(schema.memberships.accountId, mgrAccountId)))
    .limit(1);

  if (!mgrMember) {
    const [existingUserMember] = await db
      .select()
      .from(schema.memberships)
      .where(and(eq(schema.memberships.tenantId, tenant.id), eq(schema.memberships.username, 'lixiao')))
      .limit(1);
    if (existingUserMember) {
      throw new Error(
        `演示租户内用户名 'lixiao' 已被其他成员占用: ${existingUserMember.id} (账号: ${existingUserMember.accountId})`,
      );
    }

    [mgrMember] = await db
      .insert(schema.memberships)
      .values({
        id: generateId(ID_PREFIXES.membership),
        accountId: mgrAccountId,
        tenantId: tenant.id,
        username: 'lixiao',
        name: '李肖',
        nickname: '租户管理员',
        status: 'active',
      })
      .returning();
    console.log(`[+] 补建演示租户管理员成员: lixiao (${mgrMember.id})`);
  } else if (mgrMember.username !== 'lixiao') {
    throw new Error(`李肖账号 (${mgrAccountId}) 在演示租户下的用户名不符: ${mgrMember.username}`);
  }

  let [adminRole] = await db
    .select()
    .from(schema.roles)
    .where(and(eq(schema.roles.tenantId, tenant.id), eq(schema.roles.code, 'admin')))
    .limit(1);

  if (!adminRole) {
    [adminRole] = await db
      .insert(schema.roles)
      .values({
        id: generateId(ID_PREFIXES.role),
        tenantId: tenant.id,
        code: 'admin',
        name: '超级管理员',
        description: '系统内置超级管理员，拥有当前租户最高权限',
        isSuperAdmin: true,
        isSystem: true,
        status: 'active',
      })
      .returning();

    await db.insert(schema.rolePermissions).values({
      id: generateId(ID_PREFIXES.rolePermission),
      tenantId: tenant.id,
      roleId: adminRole.id,
      permission: '*',
    });
    console.log(`[+] 初始化租户内置超级管理员角色: admin (*)`);
  } else {
    if (!adminRole.isSystem) {
      throw new Error(`演示租户存在同名非系统内置角色 'admin'，安全中止初始化`);
    }
    if (!adminRole.isSuperAdmin || adminRole.status !== 'active') {
      await db
        .update(schema.roles)
        .set({ isSuperAdmin: true, status: 'active' })
        .where(eq(schema.roles.id, adminRole.id));
      console.log(`[+] 修复演示租户超级管理员角色属性: isSuperAdmin=true, status=active`);
    }
    const [existingWildcard] = await db
      .select()
      .from(schema.rolePermissions)
      .where(and(eq(schema.rolePermissions.roleId, adminRole.id), eq(schema.rolePermissions.permission, '*')))
      .limit(1);

    if (!existingWildcard) {
      await db.insert(schema.rolePermissions).values({
        id: generateId(ID_PREFIXES.rolePermission),
        tenantId: tenant.id,
        roleId: adminRole.id,
        permission: '*',
      });
      console.log(`[+] 补齐演示租户超级管理员通配符权限: *`);
    }
  }

  const [existingAssignment] = await db
    .select()
    .from(schema.roleAssignments)
    .where(
      and(
        eq(schema.roleAssignments.tenantId, tenant.id),
        eq(schema.roleAssignments.memberId, mgrMember.id),
        eq(schema.roleAssignments.roleId, adminRole.id),
      ),
    )
    .limit(1);

  if (!existingAssignment) {
    await db.insert(schema.roleAssignments).values({
      id: generateId(ID_PREFIXES.roleAssignment),
      tenantId: tenant.id,
      memberId: mgrMember.id,
      roleId: adminRole.id,
    });
    console.log(`[+] 为租户管理员李肖赋予超级管理员角色 (${mgrMember.id} -> ${adminRole.id})`);
  }

  let [superMember] = await db
    .select()
    .from(schema.memberships)
    .where(and(eq(schema.memberships.tenantId, tenant.id), eq(schema.memberships.accountId, superAccountId)))
    .limit(1);

  if (!superMember) {
    [superMember] = await db
      .insert(schema.memberships)
      .values({
        id: generateId(ID_PREFIXES.membership),
        accountId: superAccountId,
        tenantId: tenant.id,
        username: 'admin',
        name: '平台运营',
        nickname: '超管',
        status: 'active',
      })
      .returning();
    console.log(`[+] 补建演示租户超管成员: admin (${superMember.id})`);
  }

  const [existingSuperAssignment] = await db
    .select()
    .from(schema.roleAssignments)
    .where(
      and(
        eq(schema.roleAssignments.tenantId, tenant.id),
        eq(schema.roleAssignments.memberId, superMember.id),
        eq(schema.roleAssignments.roleId, adminRole.id),
      ),
    )
    .limit(1);

  if (!existingSuperAssignment) {
    await db.insert(schema.roleAssignments).values({
      id: generateId(ID_PREFIXES.roleAssignment),
      tenantId: tenant.id,
      memberId: superMember.id,
      roleId: adminRole.id,
    });
    console.log(`[+] 为平台超管成员赋予演示租户超级管理员角色 (${superMember.id} -> ${adminRole.id})`);
  }

  const memberPhone = '13800000002';
  const memberPwdHash = await hashPassword('user12345');

  let [memberIdent] = await db
    .select()
    .from(schema.identities)
    .where(eq(schema.identities.value, memberPhone))
    .limit(1);

  let memberAccount: typeof schema.accounts.$inferSelect | undefined;
  if (!memberIdent) {
    [memberAccount] = await db
      .insert(schema.accounts)
      .values({
        id: generateId(ID_PREFIXES.account),
        displayName: '小王',
        passwordHash: memberPwdHash,
        isPlatformOperator: false,
        status: 'active',
      })
      .returning();
    if (!memberAccount) throw new Error('创建普通成员账号失败');

    [memberIdent] = await db
      .insert(schema.identities)
      .values({
        id: generateId(ID_PREFIXES.identity),
        accountId: memberAccount.id,
        type: 'phone',
        value: memberPhone,
        isVerified: true,
        isPrimary: true,
      })
      .returning();

    await db
      .update(schema.accounts)
      .set({ primaryIdentityId: memberIdent.id })
      .where(eq(schema.accounts.id, memberAccount.id));

    console.log(`[+] 创建普通成员账号: ${memberPhone} / user12345 (${memberAccount.id})`);
  } else {
    console.log(`[*] 普通成员账号已存在: ${memberPhone}`);
  }

  const memberAccountId = memberAccount?.id || memberIdent.accountId;
  const [existingMemberUser] = await db
    .select()
    .from(schema.identities)
    .where(and(eq(schema.identities.type, 'username'), eq(schema.identities.value, 'xiaowang')))
    .limit(1);

  if (!existingMemberUser) {
    await db.insert(schema.identities).values({
      id: generateId(ID_PREFIXES.identity),
      accountId: memberAccountId,
      type: 'username',
      value: 'xiaowang',
      isVerified: true,
      isPrimary: false,
    });
    console.log('[+] 补建普通成员用户名身份: xiaowang');
  }

  let [wangMember] = await db
    .select()
    .from(schema.memberships)
    .where(and(eq(schema.memberships.tenantId, tenant.id), eq(schema.memberships.accountId, memberAccountId)))
    .limit(1);

  if (!wangMember) {
    [wangMember] = await db
      .insert(schema.memberships)
      .values({
        id: generateId(ID_PREFIXES.membership),
        accountId: memberAccountId,
        tenantId: tenant.id,
        username: 'xiaowang',
        name: '小王',
        nickname: '普通员工',
        status: 'active',
      })
      .returning();
    console.log(`[+] 补建演示租户普通员工成员: xiaowang (${wangMember.id})`);
  }

  const acmeSlug = 'acme';
  let [tenantB] = await db
    .select()
    .from(schema.tenants)
    .where(eq(schema.tenants.slug, acmeSlug))
    .limit(1);

  if (!tenantB) {
    [tenantB] = await db
      .insert(schema.tenants)
      .values({
        id: generateId(ID_PREFIXES.tenant),
        name: '博云霁创新租户',
        i18n_name: {
          zh_cn: '博云霁创新租户',
          en_us: 'Boyunji Innovation Tenant',
          ja_jp: '博雲霽イノベーションテナント',
        },
        slug: acmeSlug,
        region: 'cn',
        isSystem: false,
        status: 'active',
      })
      .returning();
    console.log(`[+] 创建对照企业租户 B: ${tenantB.name} (${tenantB.id})`);
  } else {
    console.log(`[*] 对照企业租户 B 已存在: ${tenantB.name} (${tenantB.id})`);
  }

  const managerBPhone = '13800000003';
  let [mgrBIdent] = await db
    .select()
    .from(schema.identities)
    .where(eq(schema.identities.value, managerBPhone))
    .limit(1);

  let mgrBAccount: typeof schema.accounts.$inferSelect | undefined;
  if (!mgrBIdent) {
    [mgrBAccount] = await db
      .insert(schema.accounts)
      .values({
        id: generateId(ID_PREFIXES.account),
        displayName: '张华',
        passwordHash: superPwdHash,
        isPlatformOperator: false,
        status: 'active',
      })
      .returning();
    if (!mgrBAccount) throw new Error('创建租户 B 管理员账号失败');

    [mgrBIdent] = await db
      .insert(schema.identities)
      .values({
        id: generateId(ID_PREFIXES.identity),
        accountId: mgrBAccount.id,
        type: 'phone',
        value: managerBPhone,
        isVerified: true,
        isPrimary: true,
      })
      .returning();

    await db
      .update(schema.accounts)
      .set({ primaryIdentityId: mgrBIdent.id })
      .where(eq(schema.accounts.id, mgrBAccount.id));

    console.log(`[+] 创建租户 B 管理员账号: ${managerBPhone} / admin12345 (${mgrBAccount.id})`);
  }

  const mgrBAccountId = mgrBAccount?.id || mgrBIdent.accountId;
  const [existingMgrBUser] = await db
    .select()
    .from(schema.identities)
    .where(and(eq(schema.identities.type, 'username'), eq(schema.identities.value, 'zhanghua')))
    .limit(1);

  if (!existingMgrBUser) {
    await db.insert(schema.identities).values({
      id: generateId(ID_PREFIXES.identity),
      accountId: mgrBAccountId,
      type: 'username',
      value: 'zhanghua',
      isVerified: true,
      isPrimary: false,
    });
    console.log('[+] 补建租户 B 管理员用户名身份: zhanghua');
  }

  let [bMember] = await db
    .select()
    .from(schema.memberships)
    .where(and(eq(schema.memberships.tenantId, tenantB.id), eq(schema.memberships.accountId, mgrBAccountId)))
    .limit(1);

  if (!bMember) {
    [bMember] = await db
      .insert(schema.memberships)
      .values({
        id: generateId(ID_PREFIXES.membership),
        accountId: mgrBAccountId,
        tenantId: tenantB.id,
        username: 'zhanghua',
        name: '张华',
        nickname: '租户B管理员',
        status: 'active',
      })
      .returning();
    console.log(`[+] 补建租户 B 管理员成员: zhanghua (${bMember.id})`);
  }

  let [adminRoleB] = await db
    .select()
    .from(schema.roles)
    .where(and(eq(schema.roles.tenantId, tenantB.id), eq(schema.roles.code, 'admin')))
    .limit(1);

  if (!adminRoleB) {
    [adminRoleB] = await db
      .insert(schema.roles)
      .values({
        id: generateId(ID_PREFIXES.role),
        tenantId: tenantB.id,
        code: 'admin',
        name: '超级管理员',
        description: '系统内置超级管理员，拥有当前租户最高权限',
        isSuperAdmin: true,
        isSystem: true,
        status: 'active',
      })
      .returning();

    await db.insert(schema.rolePermissions).values({
      id: generateId(ID_PREFIXES.rolePermission),
      tenantId: tenantB.id,
      roleId: adminRoleB.id,
      permission: '*',
    });
  }

  const [existingAssignmentB] = await db
    .select()
    .from(schema.roleAssignments)
    .where(
      and(
        eq(schema.roleAssignments.tenantId, tenantB.id),
        eq(schema.roleAssignments.memberId, bMember.id),
        eq(schema.roleAssignments.roleId, adminRoleB.id),
      ),
    )
    .limit(1);

  if (!existingAssignmentB) {
    await db.insert(schema.roleAssignments).values({
      id: generateId(ID_PREFIXES.roleAssignment),
      tenantId: tenantB.id,
      memberId: bMember.id,
      roleId: adminRoleB.id,
    });
    console.log(`[+] 为租户 B 管理员赋予超级管理员角色`);
  }

  const seedEmails = [
    { accountId: superAccountId, email: 'admin@platform.local', label: '平台超管' },
    { accountId: mgrAccountId, email: 'lixiao@demo.local', label: '租户管理员' },
    { accountId: memberAccountId, email: 'xiaowang@demo.local', label: '普通成员' },
    { accountId: mgrBAccountId, email: 'zhanghua@demo.local', label: '租户 B 管理员' },
  ];
  for (const item of seedEmails) {
    const [existingEmail] = await db
      .select()
      .from(schema.identities)
      .where(eq(schema.identities.value, item.email))
      .limit(1);
    if (!existingEmail) {
      await db.insert(schema.identities).values({
        id: generateId(ID_PREFIXES.identity),
        accountId: item.accountId,
        type: 'email',
        value: item.email,
        isVerified: true,
        isPrimary: false,
      });
      console.log(`[+] 补建${item.label}邮箱身份: ${item.email}`);
    }
  }

  // Ensure a dedicated system tenant ('platform') exists alongside business demo tenants
  let [platformTenant] = await db
    .select()
    .from(schema.tenants)
    .where(eq(schema.tenants.slug, 'platform'))
    .limit(1);

  if (!platformTenant) {
    [platformTenant] = await db
      .insert(schema.tenants)
      .values({
        id: generateId(ID_PREFIXES.tenant),
        name: '平台',
        i18n_name: {
          zh_cn: '平台',
          en_us: 'Platform',
          ja_jp: 'プラットフォーム',
        },
        slug: 'platform',
        region: 'cn',
        isSystem: true,
        status: 'active',
      })
      .returning();
    console.log(`[+] Created system platform tenant: ${platformTenant.name} (${platformTenant.id})`);
  }

  if (tenant.isSystem) {
    await db
      .update(schema.tenants)
      .set({ isSystem: false })
      .where(eq(schema.tenants.id, tenant.id));
  }

  let [opRole] = await db
    .select()
    .from(schema.roles)
    .where(and(eq(schema.roles.tenantId, platformTenant.id), eq(schema.roles.code, 'platform_operator')))
    .limit(1);

  if (!opRole) {
    [opRole] = await db
      .insert(schema.roles)
      .values({
        id: generateId(ID_PREFIXES.role),
        tenantId: platformTenant.id,
        code: 'platform_operator',
        name: '平台运营',
        i18n_name: {
          zh_cn: '平台运营',
          en_us: 'Platform Operator',
          ja_jp: 'プラットフォーム運用',
        },
        description: 'System built-in platform operator role with full access',
        isSuperAdmin: true,
        isSystem: true,
        dataScope: 'all',
        status: 'active',
      })
      .returning();

    await db.insert(schema.rolePermissions).values({
      id: generateId(ID_PREFIXES.rolePermission),
      tenantId: platformTenant.id,
      roleId: opRole.id,
      permission: '*',
    });
  }

  let [platformMember] = await db
    .select()
    .from(schema.memberships)
    .where(
      and(
        eq(schema.memberships.tenantId, platformTenant.id),
        eq(schema.memberships.accountId, superAccountId),
      ),
    )
    .limit(1);

  if (!platformMember) {
    [platformMember] = await db
      .insert(schema.memberships)
      .values({
        id: generateId(ID_PREFIXES.membership),
        accountId: superAccountId,
        tenantId: platformTenant.id,
        username: 'admin',
        name: '平台运营',
        nickname: '超管',
        status: 'active',
      })
      .returning();
  }

  const [existingPlatformAssign] = await db
    .select()
    .from(schema.roleAssignments)
    .where(
      and(
        eq(schema.roleAssignments.tenantId, platformTenant.id),
        eq(schema.roleAssignments.memberId, platformMember.id),
        eq(schema.roleAssignments.roleId, opRole.id),
      ),
    )
    .limit(1);

  if (!existingPlatformAssign) {
    await db.insert(schema.roleAssignments).values({
      id: generateId(ID_PREFIXES.roleAssignment),
      tenantId: platformTenant.id,
      memberId: platformMember.id,
      roleId: opRole.id,
    });
  }

  console.log('--- 种子数据注入完成！ ---');
  if (!customPool) {
    await pool.end();
  }
}

export function checkAndRunSeedCli(entryArg = process.argv[1], runFn = runSeed) {
  if (entryArg && (entryArg.endsWith('server/seed.ts') || entryArg.endsWith('server/seed.js') || entryArg === fileURLToPath(import.meta.url))) {
    return runFn().catch((err) => {
      console.error('Seed error:', err);
      process.exit(1);
    });
  }
  return null;
}

checkAndRunSeedCli();
