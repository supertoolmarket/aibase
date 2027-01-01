# AIBase

**Built so you can build.**

[![CI](https://github.com/supertoolmarket/aibase/actions/workflows/ci.yml/badge.svg)](https://github.com/supertoolmarket/aibase/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@supertoolmarket/create?label=%40supertoolmarket%2Fcreate&color=0f766e)](https://www.npmjs.com/package/@supertoolmarket/create)
[![License](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](./LICENSE)
[![Docs](https://img.shields.io/badge/Docs-supertoolmarket.com-111827)](https://supertoolmarket.com/docs)

AIBase is a modular, multi-tenant enterprise admin microkernel and plugin ecosystem built with **NestJS**, **React 19**, **PostgreSQL (RLS)**, **BPMN 2.0**, and **AI Agent** capabilities.

[Website](https://supertoolmarket.com) · [Documentation](https://supertoolmarket.com/docs) · [5-Minute Quickstart](./docs/getting-started/quickstart.md) · [Changelog](https://supertoolmarket.com/changelog) · [Issues](https://github.com/supertoolmarket/aibase/issues)

---

## Live Demo

[![AIBase Live Demo — AI Workflow Orchestration](./docs/assets/hero-poster-en.png)](https://media.supertoolmarket.com/hero-loop-en.mp4?v=v4)

**32s AI Workflow Orchestration Demo** — Chat with the right-side AI Agent → live BPMN 2.0 & FormJS preview → one-click deploy → hot upgrade to V2 parallel legal review & approval close-out.

- **Watch HD MP4**: [English](https://media.supertoolmarket.com/hero-loop-en.mp4?v=v4) · [中文](https://media.supertoolmarket.com/hero-loop-zh.mp4?v=v4) · [日本語](https://media.supertoolmarket.com/hero-loop-ja.mp4?v=v4)
- **Interactive Preview**: [supertoolmarket.com](https://supertoolmarket.com)

---

## What You Get Out of the Box

| Layer | Capabilities |
| :--- | :--- |
| **Microkernel** | NestJS + React 19 shell, RBAC, plugin auto-discovery, audit logs, scoped API keys & sliding-window rate limits |
| **Data & Security** | PostgreSQL 15+ (`pgvector`), three-tier least-privilege roles & physical Row-Level Security (RLS) |
| **Flexible Tenancy** | Start in **Single-Tenant** or **Multi-Tenant** mode, with one-click, zero-data-loss upgrade from Single to Multi-Tenant ([walkthrough](./docs/getting-started/tenancy-modes.md)) |
| **Workflow & AI Agent** | Pure-TypeScript BPMN 2.0, DMN decision tables, FormJS runner, Ad-hoc SubProcess, plus AI Agent tool calling, RAG knowledge bases & human-in-the-loop previews |

---

## Quick Start

### Option 1: npx (Recommended)

Scaffold a standalone host application consuming AIBase packages from npm:

```bash
npx --yes @supertoolmarket/create@latest my-app -y
cd my-app
pnpm install
pnpm dev
```

Open `http://localhost:8088` in development, or run `pnpm build && pnpm start` to serve production output on `http://localhost:3008`. See the [scaffolder README](./packages/create-aibase/README.md) for options.

### Option 2: Docker Compose

Prerequisites: [Docker](https://docs.docker.com/get-docker/) with Compose v2.

```bash
git clone https://github.com/supertoolmarket/aibase.git
cd aibase
docker compose up -d --build
```

Open `http://localhost:3008`. Default Compose Postgres credentials: host `postgres` (host port `5433`), database `aibase`, user `postgres`, password `aibase_pg_password` — override via environment variables for production.

### Option 3: From Source

Prerequisites: **Node.js `>= 22`**, **pnpm `>= 10`**, **PostgreSQL `>= 15`** (`pgvector/pgvector:pg17` recommended for RAG).

```bash
git clone https://github.com/supertoolmarket/aibase.git
cd aibase
pnpm install
cp packages/app/.env.example packages/app/.env
# Edit packages/app/.env with your PostgreSQL connection and secrets
pnpm build
pnpm start
```

- `pnpm build` compiles workspace packages, the frontend SPA (`packages/app/dist/`), and the Node.js server (`packages/app/dist-server/`).
- `pnpm start` runs the compiled server on `http://localhost:3008` (use `pnpm dev` for Vite HMR + `tsx watch`).

On first launch, follow the **5-step Setup Wizard** (or choose Quick Trial) to configure PostgreSQL, select Single-Tenant or Multi-Tenant mode, and create your own administrator account. No demo/test accounts are created by default.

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

## Repository Architecture

```text
aibase/
├── packages/
│   ├── common/         # Shared DTOs, error codes, contracts & utilities
│   ├── core/           # Multi-tenant microkernel, auth, RBAC, RLS & plugin loader
│   ├── create-aibase/  # Standalone application scaffolder (@supertoolmarket/create)
│   ├── ui/             # Shared React UI shell, layout & design system components
│   ├── vite-plugin/    # Frontend plugin discovery & build integration
│   └── app/            # Reference host application (NestJS API + React SPA)
├── plugins/
│   ├── ai-agent/       # AI Agent orchestration, RAG, tool calls & human-in-the-loop
│   ├── api-key/        # Open API apps, scoped API keys & sliding-window rate limits
│   ├── audit/          # Security & operation audit logs
│   ├── bpmn/           # BPMN 2.0 workflow approval center
│   ├── dict/           # System dictionaries & enum management
│   ├── message/        # Notification center & message archiving
│   ├── org/            # Organization, department & user management
│   ├── sample/         # Minimal reference plugin template
│   ├── storage/        # Object storage management
│   └── system-tools/   # Diagnostics & module topology tools
└── libs/
    ├── ai-agent/            # AI Agent core, NestJS, React & UI packages
    ├── nestjs-module-graph/ # NestJS module topology visualizer (MIT)
    ├── pg-scheduler/        # PostgreSQL lightweight distributed job scheduler
    └── pg-scheduler-nestjs/ # NestJS integration for pg-scheduler
```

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
