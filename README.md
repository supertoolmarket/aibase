# AIBase

**Built so you can build.** ｜ **为你筑底，助你成事。**

AIBase is a modular, multi-tenant enterprise admin microkernel and plugin ecosystem built with **NestJS**, **React**, **PostgreSQL (RLS)**, **BPMN 2.0**, and **AI Agent** capabilities.

---

## Architecture

```text
aibase/
├── packages/
│   ├── common/       # Shared DTOs, error codes, contracts & utilities
│   ├── core/         # Multi-tenant microkernel, auth, RBAC, RLS & plugin loader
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

### Prerequisites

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
pnpm dev
```

---

## License

Licensed under the [Apache License, Version 2.0](./LICENSE).
