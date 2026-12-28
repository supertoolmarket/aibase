# @supertoolmarket/admin-plugin-hr-leave

Standalone HR Leave Ledger plugin for AIBase demonstrating business module + BPMN workflow + AI Agent integration.

## Features

- Dedicated `hr_leave_records` PostgreSQL table with tenant RLS and full `COMMENT ON` metadata.
- Automatic projection from committed BPMN workflow lifecycle events (`EngineEventBus` `COMMITTED` phase).
- Ledger UI (`/hr/leave-ledger`) with KPI cards, filters, and slide-over document replay via `<stm-bpmn-form>` and `<stm-bpmn-viewer>` Web Components.
- AI tool contribution (`hr_leave_ledger_query`) with locale-aware responses (`zh`, `en`, `ja`) and permission scoping.
- Authentic sample data seeder backed by real `leave_multi_form_demo` workflow instances.
