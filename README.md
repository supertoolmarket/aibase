# AIBase

**Built so you can build.**

AIBase is a modular, multi-tenant enterprise admin microkernel and plugin ecosystem built with **NestJS**, **React**, **PostgreSQL (RLS)**, **BPMN 2.0**, and **AI Agent** capabilities.

---

## Live Demo

[![AIBase Live Demo — AI Workflow Orchestration](https://media.supertoolmarket.com/hero-poster-en.png)](https://media.supertoolmarket.com/product-demo-en.mp4)

- **65s Full Product Demo (English)** — Live AI workflow orchestration (BPMN diagram & Form preview card + Studio modal) → Unified Simple Core → Live approval & ledger replay: [Watch MP4](https://media.supertoolmarket.com/product-demo-en.mp4)
- **25s Quick Loop (English)**: [Watch MP4](https://media.supertoolmarket.com/hero-loop-en.mp4)
- **Website**: [supertoolmarket.com](https://supertoolmarket.com)

---

## Documentation

Interactive searchable docs (English / 中文 / 日本語): **[supertoolmarket.com/docs](https://supertoolmarket.com/docs)**

- **[Documentation Hub](./docs/README.md)**
- **[Quickstart (5 Minutes)](./docs/getting-started/quickstart.md)** — `npx @supertoolmarket/create`, Docker Compose, source setup & first-launch wizard
- **[Single-Tenant vs. Multi-Tenant](./docs/getting-started/tenancy-modes.md)** — Comparison, setup selection & zero-loss upgrade walkthrough with screenshots
- **[Architecture Overview](./docs/getting-started/architecture.md)** — Microkernel, plugin loader & unified PostgreSQL core
- **[BPMN 2.0 Integration](./docs/bpmn/integration.md)** — NestJS, Web Components (`stm-bpmn-*`), React & Vue 3 (plus [Ad-hoc SubProcess](./docs/bpmn/ad-hoc.md))
- **[Security & PostgreSQL RLS](./docs/core/security-rls.md)** — Three-tier least-privilege roles & physical row-level isolation
- **[Licensing & Production Deployment](./docs/deployment/licensing.md)** — Open Core model, [offline JSON](./docs/deployment/offline.md) & [production hardening](./docs/deployment/production.md)
- **[FAQ & Troubleshooting](./docs/reference/faq.md)** — PostgreSQL roles, styling, custom elements, upgrades & support channels

---

## Architecture

```text
aibase/
├── packages/
│   ├── common/       # Shared DTOs, error codes, contracts & utilities
│   ├── core/         # Multi-tenant microkernel, auth, RBAC, RLS & plugin loader
│   ├── create-aibase/ # Standalone application scaffolder (@supertoolmarket/create)
│   ├── ui/           # Shared React UI shell, layout & design system components
│   ├── vite-plugin/  # Frontend plugin discovery & build integration
│   └── app/          # Reference host application (NestJS API + React SPA)
└── plugins/
    ├── ai-agent/     # AI Agent orchestration, RAG, tool calls & human-in-the-loop
    ├── api-key/      # Open API apps, scoped API keys & sliding-window rate limits
    ├── audit/        # Security & operation audit logs
    ├── bpmn/         # BPMN 2.0 workflow approval center
    ├── dict/         # System dictionaries & enum management
    ├── message/      # Notification center & message archiving
    ├── org/          # Organization, department & user management
    ├── sample/       # Minimal reference plugin template
    ├── storage/      # Object storage management
    └── system-tools/ # Diagnostics & module topology tools
```

---

## Quick Start

### Create a standalone app with npx

```bash
npx --yes @supertoolmarket/create@latest my-app -y
cd my-app
pnpm install
pnpm dev
```

Open `http://localhost:8088` to start setup. For local scaffold development and packaging, see the [scaffolder README](./packages/create-aibase/README.md).

### Option A: Docker Compose (Recommended — 1 Command)

Prerequisites: [Docker](https://docs.docker.com/get-docker/) with Compose v2.

```bash
docker compose up -d --build
```

Open `http://localhost:3008` in your browser and follow the **5-step Setup Wizard** (default Postgres credentials in `docker-compose.yml`: host `postgres`, port `5432`, database `aibase`, user `postgres`, password `aibase_pg_password` — override via environment variables for production).

### Option B: Local Development (Node.js + pnpm + PostgreSQL)

#### Prerequisites

- Node.js `>= 22`
- pnpm `>= 10`
- PostgreSQL `>= 15`

### 1. Install Dependencies

```bash
pnpm install
```

### 2. Configure Environment

```bash
cp packages/app/.env.example packages/app/.env
# Edit packages/app/.env with your PostgreSQL connection and secrets
```

### 3. Build & Start

```bash
pnpm build
pnpm start
```

- `pnpm build` compiles workspace packages, the frontend SPA (`packages/app/dist/`), and the Node.js server (`packages/app/dist-server/`).
- `pnpm start` runs the compiled server (`node dist-server/server/main.js`) in production mode on `http://localhost:3008` and serves the built frontend directly (use `pnpm dev` for local Vite + `tsx watch` development).

Open `http://localhost:3008` (or your configured port) in your browser and follow the **5-step Setup Wizard** to configure PostgreSQL, choose single-tenant or multi-tenant mode, and create your own administrator account (no demo/test accounts are created by default).

---

## Open Core & License

- **AIBase kernel, UI shell, and open-source plugins in this repository**: Licensed under the [Apache License, Version 2.0](./LICENSE) (with `libs/nestjs-module-graph` under MIT).
- **Optional BPMN runtime & visual studio packages on npm** (`@supertoolmarket/bpmn-engine`, `@supertoolmarket/bpmn-http`, `@supertoolmarket/bpmn-engine-nestjs`, `@supertoolmarket/bpmn2-ui`, `@supertoolmarket/bpmn2-wc-types`): Distributed under a separate SuperToolMarket commercial license. A free Community tier is included for evaluation and small teams (with watermark); commercial plans are available at [supertoolmarket.com](https://supertoolmarket.com).

## Project Links

- [Third-Party Licenses](./THIRD_PARTY_LICENSES.md)
- [Changelog](./CHANGELOG.md)
- [Contributing Guide](./CONTRIBUTING.md)
- [Security Policy](./SECURITY.md)
- [Code of Conduct](./CODE_OF_CONDUCT.md)
