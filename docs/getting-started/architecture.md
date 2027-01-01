# Architecture Overview

> Understand AIBase's modular microkernel, plugin architecture, and unified PostgreSQL core.

AIBase is designed around one guiding principle: **one clear, maintainable core** that both human engineers and AI coding agents can reason about quickly.

## High-Level Layers

```text
Browser / Host Apps
  ├── AIBase React Shell (@supertoolmarket/admin-ui)
  ├── Official & Custom Plugins (plugins/*)
  └── BPMN 2.0 Studio & Web Components (@supertoolmarket/bpmn2-ui)
            │
            ▼ HTTP / SSE
NestJS Runtime (@supertoolmarket/admin-core)
  ├── Auth, JWT/Refresh, RBAC, Audit & API Keys
  ├── Plugin Loader (auto-discovers backend modules + UI routes)
  ├── PostgreSQL Scheduler (@supertoolmarket/pg-scheduler)
  └── BPMN 2.0 Engine (@supertoolmarket/bpmn-engine-nestjs)
            │
            ▼ Least-privilege roles + RLS
PostgreSQL 15+ (pgvector + pgcrypto)
```

## Key Design Choices

### 1. Microkernel + Explicit Plugins
Every capability outside auth/tenancy/routing lives in a self-contained plugin (`org`, `dict`, `audit`, `api-key`, `storage`, `message`, `bpmn`, `ai-agent`, `system-tools`). Business teams build inside `plugins/` without forking core source code.

### 2. Single Database, Zero Mandatory Middleware
Queues, scheduled jobs, document storage metadata, caches, audit logs, workflow execution state, and vector embeddings (`pgvector`) all run inside **PostgreSQL** — cutting ops complexity dramatically.

### 3. Build-Once Dist Consumption
Host applications generated with `@supertoolmarket/create` consume compiled `dist/` packages from npm. Upgrades follow semantic versioning and preserve custom plugins and database data cleanly.

> [!NOTE]
> **AI-Friendly Codebase**
> Consistent API envelopes (`{ code, data, message }`), typed Drizzle schemas, and explicit plugin boundaries make AIBase fast for AI assistants to extend safely without inventing glue layers.

## Next Steps

- Learn how tenant isolation works: [Security & PostgreSQL RLS](https://supertoolmarket.com/docs/core/security-rls)
- Wire BPMN 2.0 into your stack: [BPMN 2.0 Integration](https://supertoolmarket.com/docs/bpmn/integration)

---

*Read the interactive, searchable docs at [https://supertoolmarket.com/docs/getting-started/architecture](https://supertoolmarket.com/docs/getting-started/architecture).*
