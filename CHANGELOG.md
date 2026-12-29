# Changelog

All notable changes to AIBase are documented in this file.

## [0.9.0] - 2026-12-29

### Highlights
- **AI Workflow Orchestration**: Added conversational BPMN workflow design tools, blueprint compiler, pre-flight self-healing validation (`validateBeforeHitl`), and interactive HITL preview cards with live BPMN diagram & Form preview and Studio modal.
- **HR Leave Ledger Plugin**: Added standalone `@supertoolmarket/admin-plugin-hr-leave` with BPMN sync, Web Component form replay, and AI query tool.
- **Runtime Version Fingerprinting**: Stamped `gitSha` and `buildTime` into `/api/auth/runtime-version` and the About dialog.
- **AI Agent Stack**: Upgraded Vercel AI SDK stack to v7, added dynamic per-module capability catalog with on-demand tool loading, expired HITL ticket recovery, and streamlined Codex-style chat UI with `zh`/`en`/`ja` i18n.
- **Session & Core Resilience**: Synchronized `isArchived` / `status` updates in session management; added `pg.Pool` error listeners to prevent crashes on DB restart; preserved `drizzle-orm` `0.39.x` consumer compatibility in `seedQuickExperience`.
- **Open-Source Readiness**: Aligned `pg-scheduler-nestjs` license to Apache-2.0, clarified Open Core licensing and `bpmn.io` family attributions, English-ized entry/env docs, and added `SECURITY.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, and GitHub CI/templates.

## [0.8.1] - 2026-12-25

- Stability improvements across `@supertoolmarket/admin-*` microkernel and plugins.
- Improved PostgreSQL pool lifecycle resilience and release automation.
