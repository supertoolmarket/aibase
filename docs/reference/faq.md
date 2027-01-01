# FAQ & Troubleshooting

> Quick solutions for PostgreSQL roles, styling, Vue custom elements, Ad-hoc flows, licensing, and support.

## Installation & PostgreSQL

### Which PostgreSQL version is required?
PostgreSQL **15+**. Use `pgvector/pgvector:pg17` if you want RAG knowledge bases out of the box.

### Why do I get `permission denied for table ...` after restoring a dump?
AIBase runs runtime queries as **`admin2_app_user`** (`NOSUPERUSER NOBYPASSRLS`). Re-apply table and sequence grants after a manual restore (see [Security & PostgreSQL RLS](https://supertoolmarket.com/docs/core/security-rls)).

### When does `ADMIN_SKIP_SETUP=true` bypass the Setup Wizard?
Only when the database is reachable **and** `admin_accounts` contains at least one account row. Otherwise the wizard still opens safely.

## BPMN 2.0 & Frontend

### Modeler or Approval Center renders unstyled.
Import the stylesheet once at your app entry point:

```ts
import '@supertoolmarket/bpmn2-ui/style.css';
```

### Vue warns `Failed to resolve component: stm-bpmn-*`.
Add `compilerOptions.isCustomElement: (tag) => tag.startsWith('stm-bpmn-')` in `vite.config.ts`.

### Why didn't an Ad-hoc SubProcess finish after one inner task?
It remains active until either its `completionCondition` evaluates to `true` or an operator clicks **Complete SubProcess** in Monitor. If `cancelRemainingInstances` is `false`, active sibling tasks must also finish.

## Licensing & Support

### Does MAU overage stop live approvals?
**No.** Commercial licenses never block active workflows on MAU overage; you only receive threshold notifications.

### Turnstile reports domain mismatch on staging.
Add your staging domain to `TURNSTILE_ALLOWED_HOSTNAMES`. Cloudflare's official always-pass test secret returns hostname `example.com`, so include `example.com` in staging only (never production).

### Where should I report bugs or request help?
- **Open-source bugs & feature requests**: [GitHub Issues](https://github.com/supertoolmarket/aibase/issues)
- **Commercial licensing, billing & private inquiries**: [Developer Console Support](https://supertoolmarket.com/console/support)

---

*Read the interactive, searchable docs at [https://supertoolmarket.com/docs/reference/faq](https://supertoolmarket.com/docs/reference/faq).*
