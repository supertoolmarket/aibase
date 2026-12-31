# Licensing & Production Deployment

## Open Core Licensing Model

| Component | License | Commercial Use |
| :--- | :--- | :--- |
| **AIBase kernel, UI shell & official plugins** (`aibase/*`) | Apache-2.0 (`libs/nestjs-module-graph`: MIT) | Free for commercial and self-hosted use |
| **BPMN runtime & visual studio packages** (`@supertoolmarket/bpmn-*`) | SuperToolMarket Commercial License | Free Community tier included; paid tiers for commercial production |

### Free Community (`Free2`) vs. Commercial Plans

- **Community (`Free2`)**: Free forever for evaluation, learning, and small internal teams. Displays a subtle watermark in BPMN studio/viewer components.
- **Commercial Plans**: Remove the watermark, expand allowed domains and monthly active user (MAU) capacity, unlock offline air-gapped JSON credentials (on eligible tiers), and include priority email/ticket support.
- **Non-blocking MAU Overage**: For commercial customers, exceeding the monthly MAU quota **never blocks live approvals or workflow execution**. The platform sends soft warning notifications (80%/100%) so you can plan upgrades without disrupting operations.
- **Digital Goods & Refund Policy**: Commercial plans are available at [supertoolmarket.com](https://supertoolmarket.com). Because the permanent free Community edition allows full evaluation prior to purchase, issued commercial license keys are non-refundable (except verified duplicate charges or unrecoverable system non-delivery). See [Terms & Refund Policy](https://supertoolmarket.com/legal/terms#refund).

---

## Online License Verification & 7-Day MAU Telemetry

Configure these **server-side** environment variables in your host application's `.env`:

```env
STM_LICENSE_KEY=STM-XXXX-XXXX-XXXX
STM_TELEMETRY_SECRET=lltc_xxxxxxxxxxxxxxxxxxxxxxxx
STM_GATEWAY_URL=https://supertoolmarket.com
```

- Obtain or rotate credentials from **Developer Console → App Details** at [supertoolmarket.com/console](https://supertoolmarket.com/console).
- **Never expose `STM_TELEMETRY_SECRET` to browsers** or prefix it with `VITE_`. All telemetry payloads are signed server-side using HMAC-SHA256.
- Active users are measured on a rolling **7-day active window** / monthly period snapshot, without collecting user passwords or business payload contents.

---

## Air-Gapped / Offline Deployment

For private networks or air-gapped environments with no outbound internet access to `supertoolmarket.com`:

1. Purchase an eligible offline-enabled plan and bind your target domain(s) in the Developer Console.
2. Download the **ECDSA P-256 signed offline JSON credential** (`stm-offline-license.json`).
3. Mount the file into your deployment and configure:

```env
BPMN_OFFLINE_LICENSE=./stm-offline-license.json
```

When using the frontend React/Web Component API directly without the AIBase host bridge, pass the parsed JSON object to `configureRtmBpmn({ offlineLicense })`. No outbound heartbeat requests are required in offline mode.

---

## Production Hardening Checklist

### 1. PostgreSQL Three-Tier Least-Privilege Roles

AIBase separates database responsibilities to enforce tenant isolation via PostgreSQL Row-Level Security (RLS):

| Role | Default Name | Permissions | Purpose |
| :--- | :--- | :--- | :--- |
| Admin | `postgres` (`DB_ADMIN_USER`) | DDL / migrations | Setup Wizard, schema upgrades, RLS policy creation (never used for app queries) |
| App | `admin2_app_user` (`DB_APP_USER`) | `NOSUPERUSER NOBYPASSRLS` | All runtime API reads/writes; enforces RLS tenant isolation |
| Scheduler | `admin2_scheduler_worker` (`DB_SCHEDULER_USER`) | `SECURITY DEFINER` helpers | Background cleanup and scheduled job dispatch |

Always verify after adding new custom tables or restoring a dump that `admin2_app_user` has `SELECT`, `INSERT`, `UPDATE`, and `DELETE` grants on your application tables.

### 2. Required Secrets & Proxy Settings

```env
NODE_ENV=production
JWT_SECRET=<random-at-least-32-chars>
AI_PROVIDER_MASTER_KEY=<random-at-least-32-chars>
ALLOWED_ORIGINS=https://your-domain.com
TRUST_PROXY=1
```

- Behind Nginx, Cloudflare, or a load balancer, set **`TRUST_PROXY=1`** (Express 5 rejects string `'true'`).
- Set `ADMIN_SKIP_SETUP=true` **only** when restoring an already-initialized database (AIBase still verifies that `admin_accounts` contains at least one row before bypassing the wizard).

### 3. Backups & Recovery Verification

Schedule daily compressed backups and periodically test restoring into an isolated temporary database:

```bash
# Backup
pg_dump --no-owner --no-privileges aibase | gzip -c > aibase-$(date +%F).sql.gz
gzip -t aibase-$(date +%F).sql.gz

# Test restore into a fresh staging DB
createdb aibase_restore_test
psql -d aibase_restore_test -c 'CREATE EXTENSION IF NOT EXISTS vector; CREATE EXTENSION IF NOT EXISTS pgcrypto;'
gzip -dc aibase-YYYY-MM-DD.sql.gz | psql -v ON_ERROR_STOP=1 -d aibase_restore_test
```

### 4. Reverse Proxy (Nginx) Notes

- Serve the built SPA static assets with `try_files $uri $uri/ /index.html;` (for sub-paths like `/admin/`, set `VITE_BASE_URL=/admin/` during build).
- If Nginx listens on a non-standard internal port behind a tunnel/proxy (e.g., `14080`), set `absolute_redirect off;` and `port_in_redirect off;` so trailing-slash redirects stay relative and never leak internal ports.
- Disable proxy buffering (`proxy_buffering off;`) on SSE/streaming endpoints (AI chat and notifications).
