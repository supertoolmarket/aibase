# Quickstart Guide

Get a production-grade **AIBase** instance running in under 5 minutes.

## Prerequisites

- **Node.js** `>= 22`
- **pnpm** `>= 10`
- **PostgreSQL** `>= 15` (use `pgvector/pgvector:pg17` if you plan to enable RAG knowledge bases)

For Option B (Docker Compose), only **Docker** with Compose v2 is required.

---

## Option 1: Create a Standalone App (Recommended)

Scaffold a clean host application that consumes AIBase packages and official plugins from npm — keeping your repository focused solely on your own business plugins under `plugins/`:

```bash
npx --yes @supertoolmarket/create@latest my-app -y
cd my-app
pnpm install
pnpm dev
```

- **Dev server**: Open `http://localhost:8088` (Vite SPA + NestJS API).
- **Production mode**: Run `pnpm build && pnpm start`, then open `http://localhost:3008`.

See [packages/create-aibase/README.md](../packages/create-aibase/README.md) for CLI flags (`--force`, `--yes`).

---

## Option 2: Docker Compose (1 Command)

Clone the repository and launch both PostgreSQL (`pgvector/pgvector:pg17`) and AIBase:

```bash
git clone https://github.com/supertoolmarket/aibase.git
cd aibase
docker compose up -d --build
```

Open `http://localhost:3008` in your browser.

Default database credentials in `docker-compose.yml`:

| Setting | Default Value |
| :--- | :--- |
| Host | `postgres` (inside Compose network; exposed on host port `5433`) |
| Port | `5432` |
| Database | `aibase` |
| User | `postgres` |
| Password | `aibase_pg_password` |

> **Security note**: Override `POSTGRES_PASSWORD`, `JWT_SECRET`, and `AI_PROVIDER_MASTER_KEY` via environment variables before exposing any deployment beyond localhost.

---

## Option 3: Run from Source (Monorepo)

If you want to inspect or contribute to AIBase packages and plugins directly:

```bash
git clone https://github.com/supertoolmarket/aibase.git
cd aibase
pnpm install
cp packages/app/.env.example packages/app/.env
# Edit packages/app/.env with your PostgreSQL credentials
pnpm build
pnpm start
```

- `pnpm build` compiles all workspace packages, the frontend SPA (`packages/app/dist/`), and the server (`packages/app/dist-server/`).
- `pnpm start` runs the compiled server in production mode on `http://localhost:3008` and serves the built SPA directly.
- Use `pnpm dev` during local development for Vite HMR and `tsx watch`.

---

## Complete the 5-Step Setup Wizard

On first launch, AIBase opens an interactive **5-step Setup Wizard** (no demo accounts or hardcoded passwords are seeded by default):

1. **PostgreSQL Connection**: Provide your admin DB credentials (`DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`). Optionally supply separate credentials for the least-privilege runtime roles (`admin2_app_user` and `admin2_scheduler_worker`). If left blank, the wizard reuses the admin password while still enabling role separation.
2. **Database Initialization**: Applies the idempotent schema DDL, enables `pgvector` (when available), and configures PostgreSQL Row-Level Security (RLS) policies.
3. **Tenancy Mode**: Choose **Single-Tenant** (dedicated internal system) or **Multi-Tenant** (SaaS / platform operations with tenant switching).
4. **Administrator Account**: Create your initial platform/tenant admin email and password.
5. **Optional AI Configuration**: Configure an OpenAI-compatible LLM provider (`DEEPSEEK_API_KEY`, `DEEPSEEK_BASE_URL`, `AI_DEFAULT_MODEL`) and embedding endpoint (`AI_EMBEDDING_BASE_URL`, `AI_EMBEDDING_API_KEY`, `AI_EMBEDDING_MODEL`). You can also configure or rotate these later inside Admin Settings.

---

## Verify Your Installation

Check the API health and exact runtime version fingerprint:

```bash
curl http://localhost:3008/api/health
curl http://localhost:3008/api/auth/runtime-version
```

`/api/auth/runtime-version` returns `{ version, gitSha, buildTime }` so you can verify frontend/backend alignment at any time (also shown under **About AIBase** in the bottom-left sidebar).

## Next Steps

- Embed workflows & approvals: **[BPMN 2.0 Integration](./bpmn-integration.md)**
- Configure Community/Commercial licenses & harden production: **[Licensing & Deployment](./licensing-deployment.md)**
- Hit a snag? Check **[FAQ & Troubleshooting](./faq.md)**
