# Production Deployment

> Harden AIBase for production with secrets, Nginx rules, PostgreSQL backups, and runtime version checks.

## Required Production Environment Variables

```env
NODE_ENV=production
JWT_SECRET=<at-least-32-random-characters>
AI_PROVIDER_MASTER_KEY=<at-least-32-random-characters>
ALLOWED_ORIGINS=https://your-domain.com
TRUST_PROXY=1
```

> [!WARNING]
> **Express 5 Trust Proxy**
> Always use numeric `TRUST_PROXY=1` behind Nginx or Cloudflare. Express 5 rejects string `'true'`.

## Nginx Reverse Proxy Checklist

- Serve built SPA files with `try_files $uri $uri/ /index.html;` (for sub-paths like `/admin/`, build with `VITE_BASE_URL=/admin/`).
- If Nginx listens on an internal port behind a tunnel (e.g., `14080`), prevent leaking the port on trailing-slash redirects:

```nginx
absolute_redirect off;
port_in_redirect off;
```

- Disable buffering on SSE streaming routes (AI chat and notifications):

```nginx
proxy_buffering off;
proxy_read_timeout 300s;
```

## Automated Backups & Restore Drills

Take daily compressed PostgreSQL dumps and regularly verify restoring into an isolated database:

```bash
# Backup + integrity check
pg_dump --no-owner --no-privileges aibase | gzip -c > aibase-$(date +%F).sql.gz
gzip -t aibase-$(date +%F).sql.gz

# Isolated restore test
createdb aibase_restore_test
psql -d aibase_restore_test -c 'CREATE EXTENSION IF NOT EXISTS vector; CREATE EXTENSION IF NOT EXISTS pgcrypto;'
gzip -dc aibase-YYYY-MM-DD.sql.gz | psql -v ON_ERROR_STOP=1 -d aibase_restore_test
```

## Release Verification Fingerprint

After every deployment, confirm frontend and backend match:

```bash
curl -sf https://your-domain.com/api/auth/runtime-version
```

---

*Read the interactive, searchable docs at [https://supertoolmarket.com/docs/deployment/production](https://supertoolmarket.com/docs/deployment/production).*
