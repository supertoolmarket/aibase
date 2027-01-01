# Security & PostgreSQL RLS

> Enforce physical multi-tenant isolation with AIBase's three-tier PostgreSQL least-privilege roles and Row-Level Security.

Rather than relying purely on `WHERE tenant_id = ?` in application code, AIBase enforces tenant boundaries inside **PostgreSQL** using **Row-Level Security (RLS)** and three separate database roles.

## Three-Tier Database Roles

| Role | Default Env / Name | Privileges | Purpose |
| :--- | :--- | :--- | :--- |
| **Admin** | `DB_ADMIN_USER` (`postgres`) | DDL, migrations, RLS policies | Setup Wizard and schema upgrades only — never used for runtime API queries |
| **App** | `DB_APP_USER` (`admin2_app_user`) | `NOSUPERUSER NOBYPASSRLS` | All runtime API reads and writes; physically enforces RLS tenant policies |
| **Scheduler** | `DB_SCHEDULER_USER` (`admin2_scheduler_worker`) | `SECURITY DEFINER` helpers | Background cleanup and scheduled job dispatch |

> [!WARNING]
> **After Restoring a Database Dump**
> Always verify that `admin2_app_user` retains `SELECT`, `INSERT`, `UPDATE`, and `DELETE` grants on all application tables after a manual `pg_restore` or custom migration.

## Single-Tenant vs. Multi-Tenant Mode

During Step 3 of the Setup Wizard you select your operating mode:

- **Single-Tenant**: Dedicated internal enterprise portal; tenant switcher is hidden and instance operators manage users, roles, menus, and settings in one workspace.
- **Multi-Tenant**: Full SaaS / platform operations console with isolated tenants, tenant-scoped RBAC, and separate RLS contexts per request.

## Grant Verification SQL

If you create new business tables outside AIBase's plugin schema bootstrap, apply grants immediately:

```sql
GRANT USAGE, CREATE ON SCHEMA public TO admin2_app_user, admin2_scheduler_worker;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO admin2_app_user;
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO admin2_app_user;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO admin2_app_user;
```

## Runtime Secret Hygiene

- Keep `JWT_SECRET` and `AI_PROVIDER_MASTER_KEY` at least 32 random characters.
- Model provider API keys stored in the database are encrypted with **AES-256-GCM** using `AI_PROVIDER_MASTER_KEY`.
- Set `TRUST_PROXY=1` when deployed behind Nginx, Cloudflare, or a load balancer so IP rate-limiting and secure cookies work accurately.

---

*Read the interactive, searchable docs at [https://supertoolmarket.com/docs/core/security-rls](https://supertoolmarket.com/docs/core/security-rls).*
