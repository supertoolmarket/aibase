# BPMN 2.0 Integration Guide

Embed a pure-TypeScript **BPMN 2.0 / DMN** workflow engine, visual Modeler, runtime Monitor, Form runner, and Approval Center inside **AIBase**, **NestJS**, **React**, **Vue 3**, or any framework via Web Components.

## Package Overview

| Package | Role | License |
| :--- | :--- | :--- |
| `@supertoolmarket/admin-plugin-bpmn` | Official AIBase plugin wiring routes, menus, identity pickers, and `/api/bpmn/wc/*` static assets | Apache-2.0 |
| `@supertoolmarket/bpmn-engine` | Pure-TypeScript BPMN 2.0 & DMN execution engine (PostgreSQL) | Commercial (Free Community tier) |
| `@supertoolmarket/bpmn-http` | Framework-agnostic HTTP router & OpenAPI contracts | Commercial (Free Community tier) |
| `@supertoolmarket/bpmn-engine-nestjs` | NestJS dynamic module (`BpmnEngineModule.forRoot`) | Commercial (Free Community tier) |
| `@supertoolmarket/bpmn2-ui` | Modeler, Monitor, DMN, Forms, Approval Center (React + Web Components) | Commercial (Free Community tier) |
| `@supertoolmarket/bpmn2-wc-types` | TypeScript JSX declarations for `stm-bpmn-*` custom elements | Commercial (Free Community tier) |

See [Licensing & Deployment](./licensing-deployment.md) for Community vs. commercial license details.

---

## Backend Setup (NestJS)

If you use AIBase (`@supertoolmarket/create`), `@supertoolmarket/admin-plugin-bpmn` is already integrated — just add your license env vars (`STM_LICENSE_KEY`, `STM_TELEMETRY_SECRET`, `STM_GATEWAY_URL`) to `.env`.

To embed the engine into a standalone NestJS app:

```bash
pnpm add @supertoolmarket/bpmn-engine-nestjs
```

```ts
import { Module } from '@nestjs/common';
import { BpmnEngineModule } from '@supertoolmarket/bpmn-engine-nestjs';

@Module({
  imports: [
    BpmnEngineModule.forRoot({
      db: {
        host: process.env.DB_HOST || '127.0.0.1',
        port: Number(process.env.DB_PORT || 5432),
        user: process.env.DB_USER || 'postgres',
        password: process.env.DB_PASSWORD || '',
        database: process.env.DB_NAME || 'aibase',
      },
      telemetry: {
        licenseKey: process.env.STM_LICENSE_KEY!,
        telemetrySecret: process.env.STM_TELEMETRY_SECRET!,
        gatewayUrl: process.env.STM_GATEWAY_URL || 'https://supertoolmarket.com',
      },
    }),
  ],
})
export class AppModule {}
```

> **Security**: Keep `STM_TELEMETRY_SECRET` strictly on the server. Never expose it in browser bundles or `VITE_*` variables.

---

## Option A: Web Components (`stm-bpmn-*`)

Web Components work in **any** frontend (React, Vue, Angular, Svelte, or plain HTML). Register all custom elements once at app startup:

```bash
pnpm add @supertoolmarket/bpmn2-ui
# Optional TypeScript declarations for JSX/TSX
pnpm add -D @supertoolmarket/bpmn2-wc-types
```

```ts
import '@supertoolmarket/bpmn2-ui/style.css';
import { configureRtmBpmn, defineRtmBpmnComponents } from '@supertoolmarket/bpmn2-ui';

configureRtmBpmn({
  engineUrl: '/api',
  licenseKey: 'STM-XXXX-XXXX-XXXX',
  gateUrl: 'https://supertoolmarket.com',
});

defineRtmBpmnComponents({
  engineUrl: '/api',
  authToken: '<jwt-token>',
});
```

Then mount any tag in HTML or templates:

```html
<stm-bpmn-process-manage lang="en" user-id="user-123"></stm-bpmn-process-manage>
<stm-bpmn-approval-todo lang="en" user-id="user-123" handle-mode="modal"></stm-bpmn-approval-todo>
<stm-bpmn-monitor lang="en"></stm-bpmn-monitor>
```

### Common Shared Attributes

All `stm-bpmn-*` elements support:

| Attribute | Values / Notes |
| :--- | :--- |
| `engine-url` | Backend BPMN API base URL (e.g. `/api`) |
| `auth-token` | Bearer token attached to engine requests |
| `lang` | `'en' \| 'zh' \| 'ja'` |
| `dark` | `'true' \| 'false'` |
| `theme` | Optional theme token override |

### Custom Element Catalog

| Tag | Purpose |
| :--- | :--- |
| `stm-bpmn-designer` | BPMN 2.0 visual Modeler (draw, upload, deploy, start, XML source) |
| `stm-bpmn-dmn-designer` | DMN decision table designer, deploy & evaluate |
| `stm-bpmn-monitor` | Runtime instance monitor, execution tree, Ad-hoc controls |
| `stm-bpmn-history` | Historical instances, activity timelines, and variables |
| `stm-bpmn-process-manage` | All-in-one process list + integrated approval studio |
| `stm-bpmn-integrated-studio` | Standalone process/form/permission orchestration workbench |
| `stm-bpmn-approval-todo` | Pending approval tasks inbox |
| `stm-bpmn-approval-launch` | Startable workflows directory |
| `stm-bpmn-approval-task` | Embedded task handling form (`task-id`, `inst-id`, `user-id`) |
| `stm-bpmn-approval-launch-form` | Embedded start-process form (`def-id`, `proc-def-key`, `user-id`) |
| `stm-bpmn-viewer` | Read-only BPMN diagram viewer with node highlighting (`xml`) |
| `stm-bpmn-form` | Standalone FormJS runner (`task-id`, `usage`, `schema`, `data`) |
| `stm-bpmn-ops` | Incidents, dead-letter jobs, stale locks & orphan tasks center |
| `stm-bpmn-versions` | Process version catalog & instance migration plans |
| `stm-bpmn-jobs` | Background timer & async job operations |

---

## Option B: Direct React Integration

For React 18/19 applications, import page components directly without the Custom Element wrapper:

```tsx
import '@supertoolmarket/bpmn2-ui/style.css';
import {
  configureRtmBpmn,
  BpmnModelerPage,
  MonitorPage,
  ApprovalTodoPage,
} from '@supertoolmarket/bpmn2-ui';

configureRtmBpmn({
  engineUrl: '/api',
  licenseKey: 'STM-XXXX-XXXX-XXXX',
  gateUrl: 'https://supertoolmarket.com',
  // For air-gapped deployments:
  // offlineLicense: offlineLicenseJson,
});

export function WorkflowDesigner() {
  return <BpmnModelerPage lang="en" />;
}
```

---

## Option C: Vue 3 Integration

Tell Vite/Vue compiler to treat `stm-bpmn-*` tags as native custom elements:

```ts
// vite.config.ts
import vue from '@vitejs/plugin-vue';

export default {
  plugins: [
    vue({
      template: {
        compilerOptions: {
          isCustomElement: (tag) => tag.startsWith('stm-bpmn-'),
        },
      },
    }),
  ],
};
```

You can also mount Vue-authored business forms inside approval tasks using `createVueHost` and `registerHostForm`:

```ts
import { createVueHost, registerHostForm } from '@supertoolmarket/bpmn2-ui';
import MyPurchaseForm from './MyPurchaseForm.vue';

registerHostForm(
  'purchase-order',
  createVueHost({
    component: MyPurchaseForm,
  }),
);
```

---

## Ad-hoc SubProcess & Dynamic Collaboration

For case-management workflows where knowledge workers decide which optional steps to trigger at runtime (e.g., insurance claim investigation, enterprise bid review, security incident triage), AIBase supports standard BPMN 2.0 **`adHocSubProcess`**:

- **Ordering**: `Parallel` (multiple activities can be enabled concurrently) or `Sequential` (one active inner activity at a time).
- **Completion Condition**: Expression evaluated automatically when inner tasks complete (e.g. `${fraudDetected == true || reviewDone == true}`).
- **Cancel Remaining Instances**: Controls whether finishing the Ad-hoc subprocess terminates still-active sibling activities (`true`) or waits until they finish (`false`).
- **Runtime Monitor Controls**: On any active `adHocSubProcess` execution branch in `MonitorPage` / `<stm-bpmn-monitor>`, operators see an **Ad-hoc** badge with **Enable Activity** and **Complete SubProcess** actions.
- **Assignee Preview**: `assignment-preview` explicitly reports active Ad-hoc states (`Ad-hoc Active`) rather than treating the branch as completed.

---

## Auth Refresh & Identity Hooks

Connect the BPMN UI to your host app's token refresh logic and user/department pickers:

```ts
import {
  configureEngineAuthRefresh,
  setEngineAuthToken,
  registerIdentityProvider,
  registerApproverPicker,
} from '@supertoolmarket/bpmn2-ui';

configureEngineAuthRefresh(async () => {
  const newToken = await refreshYourAppToken();
  setEngineAuthToken(newToken);
  return newToken;
});

registerIdentityProvider({
  // Resolve user/role/dept display names and directory search
});

registerApproverPicker((request) => {
  // Open your host app's user/role picker dialog
});
```

Refer to the TypeScript definitions shipped in `@supertoolmarket/bpmn2-ui` for the exact method signatures.
