# FAQ & Troubleshooting

## Installation & PostgreSQL

### Which PostgreSQL version and extensions are required?
PostgreSQL **15 or newer** is required. If you use AI RAG knowledge bases, install the **`pgvector`** extension (our Docker Compose stack uses `pgvector/pgvector:pg17` out of the box). `pgcrypto` is also recommended for UUID and cryptographic helpers.

### Why do I see `permission denied for table ...` after restoring a DB dump or adding a table?
AIBase runs runtime queries under the restricted role **`admin2_app_user`** (`NOSUPERUSER NOBYPASSRLS`) to enforce Row-Level Security (RLS). After a manual restore or custom migration, grant permissions explicitly:

```sql
GRANT USAGE, CREATE ON SCHEMA public TO admin2_app_user, admin2_scheduler_worker;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO admin2_app_user;
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO admin2_app_user;
```

### Port `3008` or `8088` is already in use. How do I change it?
Copy `packages/app/.env.example` to `packages/app/.env` and set `SERVER_PORT` (default `3008`) and `CLIENT_DEV_PORT` (default `8088`). Vite uses `strictPort` so port conflicts fail fast rather than silently shifting to another port.

### When does `ADMIN_SKIP_SETUP=true` bypass the Setup Wizard?
Only when the database is reachable **and** the `admin_accounts` table already contains at least one account row. If the DB is unreachable, tables are missing, or no accounts exist, the wizard still opens safely.

---

## BPMN 2.0 & Frontend Integration

### The Modeler or Approval Center renders unstyled or broken layout.
Ensure you imported the stylesheet once at your app entry point:

```ts
import '@supertoolmarket/bpmn2-ui/style.css';
```

### Vue prints `Failed to resolve component: stm-bpmn-*`.
Add a custom-element matcher in `vite.config.ts`:

```ts
vue({
  template: {
    compilerOptions: {
      isCustomElement: (tag) => tag.startsWith('stm-bpmn-'),
    },
  },
})
```

### Requests fail with `401` after the access token expires.
Wire `configureEngineAuthRefresh` so the BPMN UI silently refreshes your host app's session token and calls `setEngineAuthToken(newToken)` before retrying.

### Why didn't an Ad-hoc SubProcess finish when I completed one inner task?
By BPMN 2.0 semantics, an `adHocSubProcess` stays active until either:
1. Its **`completionCondition`** evaluates to `true`, **or**
2. An operator clicks **Complete SubProcess** on the active execution branch in Monitor (`stm-bpmn-monitor`).

Also note **`cancelRemainingInstances`**: when `true`, completing the subprocess cancels any remaining active inner tasks; when `false`, the subprocess waits until those remaining active sibling tasks finish.

### Behind a reverse proxy, `/admin` redirects to an internal port like `:14080` and hangs.
Set both of these in your Nginx `server` block:

```nginx
absolute_redirect off;
port_in_redirect off;
```

---

## Licensing & Telemetry

### Why is there a watermark inside the BPMN Modeler / Viewer?
The free **Community (`Free2`)** tier displays a subtle watermark. Upgrading to a commercial plan and configuring `STM_LICENSE_KEY` + `STM_TELEMETRY_SECRET` (or `BPMN_OFFLINE_LICENSE` for air-gapped environments) removes the watermark automatically.

### Does exceeding my monthly MAU quota stop users from approving tasks?
**No.** Commercial licenses never block live workflow execution or approvals on MAU overage. You will only receive threshold warning notifications so you can review usage and upgrade when convenient.

### My browser says Turnstile / domain mismatch in staging.
Verify that your deployed domain is listed in `TURNSTILE_ALLOWED_HOSTNAMES` (comma-separated). When using Cloudflare's official always-pass test secret key in staging, `siteverify` returns hostname `example.com`, so include `example.com` in staging's allowlist (never in production).

### Do offline deployments require outbound internet access?
No. Provide your signed JSON credential via `BPMN_OFFLINE_LICENSE=./stm-offline-license.json` (or `offlineLicense` in `configureRtmBpmn`). Signature verification happens locally using ECDSA P-256.

---

## Upgrading & Getting Support

### How do I confirm the frontend and backend versions match?
Open **About AIBase** in the bottom-left sidebar or call `GET /api/auth/runtime-version`. Compare `{ version, gitSha, buildTime }` against the release notes at [supertoolmarket.com/changelog](https://supertoolmarket.com/changelog) or [GitHub Releases](https://github.com/supertoolmarket/aibase/releases).

### Where should I report bugs or ask questions?
- **Public bugs & open-source discussions**: Open an issue at [github.com/supertoolmarket/aibase/issues](https://github.com/supertoolmarket/aibase/issues) (include your `/api/auth/runtime-version` output and reproduction steps).
- **Commercial licensing, billing, or private deployments**: Submit a ticket via [supertoolmarket.com/console/support](https://supertoolmarket.com/console/support) or use the **Support & Contact** modal on the homepage footer.
