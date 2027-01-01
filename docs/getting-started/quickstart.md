# Quickstart

> Run AIBase locally in under 5 minutes using npx, Docker Compose, or the source monorepo.

Get a working **AIBase** instance running with PostgreSQL, RBAC, plugin management, and optional AI capabilities in minutes.

## Prerequisites

- **Node.js** `>= 22`
- **pnpm** `>= 10`
- **PostgreSQL** `>= 15` (use `pgvector/pgvector:pg17` if you plan to enable RAG knowledge bases)

For Docker Compose, only **Docker** with Compose v2 is required.

## Choose Your Setup Method


  
### npx (Recommended)

Scaffold a clean host application that consumes AIBase packages from npm, keeping your repository focused solely on your own business plugins under `plugins/`:

```bash
npx --yes @supertoolmarket/create@latest my-app -y
cd my-app
pnpm install
pnpm dev
```

Open `http://localhost:8088` in development, or run `pnpm build && pnpm start` to serve production output on `http://localhost:3008`.

  
### Docker Compose

Spin up both PostgreSQL (`pgvector/pgvector:pg17`) and AIBase in one command:

```bash
git clone https://github.com/supertoolmarket/aibase.git
cd aibase
docker compose up -d --build
```

Open `http://localhost:3008`. Default Compose Postgres credentials are host `postgres` (host port `5433`), db `aibase`, user `postgres`, password `aibase_pg_password`.

  
### From Source

Clone the monorepo to inspect or contribute to AIBase packages and plugins directly:

```bash
git clone https://github.com/supertoolmarket/aibase.git
cd aibase
pnpm install
cp packages/app/.env.example packages/app/.env
pnpm build
pnpm start
```

Use `pnpm dev` during active development for Vite HMR and `tsx watch`.



> [!WARNING]
> **Production Passwords**
> Always override `POSTGRES_PASSWORD`, `JWT_SECRET`, and `AI_PROVIDER_MASTER_KEY` before exposing any deployment beyond localhost.

## Complete the First-Launch Setup Wizard

No default weak accounts are pre-seeded. On first boot, AIBase opens an interactive Setup Wizard with two paths:

- **Quick Trial (One-Step Setup)**: Pick **Single-Tenant** or **Multi-Tenant** and set one shared demo password (8+ characters with letters & digits). AIBase initializes PostgreSQL and loads a sample org tree, 3 demo roles (Manager Lixiao, Staff Xiaowang, Finance Zhaomin), and 2 real approval workflows (Expense Reimbursement & Leave Request).
- **Step-by-Step Setup (For Production)**: Configure every setting across 5 guided steps without loading demo data:


  
### 1. 1. Database

Enter your database admin credentials (`DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`). Optionally set dedicated passwords for the least-privilege runtime role (`admin2_app_user`) and scheduler role (`admin2_scheduler_worker`).

  
### 2. 2. Scale & Sign-In

Choose **Single-Tenant Standalone** or **Multi-Tenant SaaS**, and enable your allowed login methods (Phone / Email / Username). See [Single-Tenant vs. Multi-Tenant](https://supertoolmarket.com/docs/getting-started/tenancy-modes) for a full comparison.

  
### 3. 3. Security

Pick the initial compliance security tier (`Basic` / `Standard` / `Strict`).

  
### 4. 4. Admin Account

Create your initial super admin identifier and strong password (at least 8 characters with letters and digits).

  
### 5. 5. Company

Set your organization name. In Multi-Tenant mode, you can also optionally create the first business tenant right away.



## Verify Your Deployment

```bash
curl http://localhost:3008/api/health
curl http://localhost:3008/api/auth/runtime-version
```

`/api/auth/runtime-version` returns `{ version, gitSha, buildTime }` so you can confirm frontend/backend version alignment (also visible under **About AIBase** in the sidebar).

## Next Steps

- **[Single-Tenant vs. Multi-Tenant](https://supertoolmarket.com/docs/getting-started/tenancy-modes)** — Compare deployment modes and see how to upgrade with zero data loss.
- **[Architecture Overview](https://supertoolmarket.com/docs/getting-started/architecture)** — How the microkernel, plugins, and PostgreSQL core fit together.
- **[Embed BPMN 2.0](https://supertoolmarket.com/docs/bpmn/integration)** — Add workflow modeling, approvals, and Ad-hoc collaboration.

---

*Read the interactive, searchable docs at [https://supertoolmarket.com/docs/getting-started/quickstart](https://supertoolmarket.com/docs/getting-started/quickstart).*
