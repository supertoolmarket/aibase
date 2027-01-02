# Changelog

All notable changes to AIBase are documented in this file.

## [0.10.2] - 2027-01-02

### Fixes & Polish
- **Englishized AI Provider & Model Presets**: Switched built-in `VENDOR_PRESETS` and `PRESET_MODELS` `displayName` defaults to clean English (`DeepSeek Official`, `SiliconFlow`, `OpenAI / Compatible Proxy`, `Self-Hosted Ollama / vLLM`, etc.) while keeping localized UI labels via i18n dictionaries.
- **Public Contract & Metadata Hygiene**: Translated JSDoc/inline comments across `libs/ai-agent/core/src/contracts/` to English, updated `packages/app` example database name to `aibase`, and added English `description` fields to the demo/dashboard sub-packages.
- **Docs**: Updated `CHANGELOG.md` and `SECURITY.md` supported version range to `0.10.x`.

## [0.10.1] - 2027-01-01

### Highlights
- **BPMN Ad-hoc SubProcess & UI Fixes**: Added monitor ad-hoc controls, i18n, and real business fixtures; fixed `adHocSubProcess` assignment preview and `BpmnModelerPage` edit/deploy edge cases.
- **Docs & CI**: Synced trilingual-aligned English guides (including single/multi-tenant walkthrough), refreshed `README.md` with V4 pure-vector hero poster, fixed standalone workspace build order, and externalized `rxjs` in `@supertoolmarket/ai-agent-nestjs`.

## [0.10.0] - 2026-12-30

### Highlights
- **Security Upgrades**: Resolved Dependabot alerts across `aibase` and workspace dependencies (`zod` v4, `nodemailer`, `glob`, `minimatch`, `semver`).
- **BPMN Engine Schema Resilience**: Auto-applied missing `ADD COLUMN IF NOT EXISTS` statements inside `ensureEngineSchema`.
- **UI Cleanup**: Removed unused/redundant legacy BPMN Web Component wrappers.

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
