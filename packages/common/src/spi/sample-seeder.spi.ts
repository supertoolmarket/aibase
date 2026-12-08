export const PLUGIN_SAMPLE_SEEDER_SPI = Symbol.for('@supertoolmarket/admin:PLUGIN_SAMPLE_SEEDER_SPI');

export interface SampleSeedTenantUsers {
  adminMemberId: string;
  memberMemberId: string;
  financeMemberId: string;
}

export interface SampleSeedTenantInfo {
  id: string;
  slug: string;
  name: string;
  isPrimaryDemo: boolean;
  departments: Record<string, string>;
  users: SampleSeedTenantUsers;
  memberRoleId: string;
  adminRoleId: string;
}

export interface PluginSampleSeedContext {
  mode: 'singleTenant' | 'multiTenant';
  tenants: SampleSeedTenantInfo[];
  /**
   * Executes a callback inside an authenticated, RLS-bound PostgreSQL client for the target tenant
   * when running under setup/CLI system context without an interactive HTTP user session.
   */
  runInTenantSystemClient?: <T>(tenantId: string, fn: (client: unknown) => Promise<T>) => Promise<T>;
  /**
   * Idempotently grants plugin-defined permissions to a seeded role.
   */
  grantRolePermissions?: (tenantId: string, roleId: string, permissions: string[]) => Promise<void>;
}

export interface PluginSampleSeedResult {
  seededItems?: string[];
}

export interface PluginSampleSeederSPI {
  readonly key: string;
  seedSampleData(ctx: PluginSampleSeedContext): Promise<PluginSampleSeedResult | void>;
}
