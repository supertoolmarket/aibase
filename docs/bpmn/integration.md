# BPMN 2.0 Integration

> Embed the pure-TypeScript BPMN 2.0 / DMN engine, Modeler, Monitor, and Approval Center via NestJS, Web Components, React, or Vue 3.

Embed a complete **BPMN 2.0 / DMN** workflow platform inside AIBase or any existing enterprise application.

## Package Suite

| Package | Role | License |
| :--- | :--- | :--- |
| `@supertoolmarket/admin-plugin-bpmn` | Official AIBase plugin wiring routes, menus, identity pickers, and WC assets | Apache-2.0 |
| `@supertoolmarket/bpmn-engine` | Pure-TypeScript BPMN 2.0 & DMN engine (PostgreSQL) | Commercial (Free Community) |
| `@supertoolmarket/bpmn-http` | Framework-agnostic HTTP router & OpenAPI contracts | Commercial (Free Community) |
| `@supertoolmarket/bpmn-engine-nestjs` | NestJS dynamic module (`BpmnEngineModule.forRoot`) | Commercial (Free Community) |
| `@supertoolmarket/bpmn2-ui` | Modeler, Monitor, DMN, Forms, Approval Center (React + Web Components) | Commercial (Free Community) |
| `@supertoolmarket/bpmn2-wc-types` | TypeScript JSX declarations for `stm-bpmn-*` tags | Commercial (Free Community) |

## Backend Setup (NestJS)

If you scaffolded with `@supertoolmarket/create`, `@supertoolmarket/admin-plugin-bpmn` is already installed — just set `STM_LICENSE_KEY`, `STM_TELEMETRY_SECRET`, and `STM_GATEWAY_URL` in `.env`.

For a standalone NestJS backend:

```ts
// pnpm add @supertoolmarket/bpmn-engine-nestjs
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

> [!CAUTION]
> **Never Expose Telemetry Secret**
> Keep `STM_TELEMETRY_SECRET` strictly on the server. Never prefix it with `VITE_` or bundle it into browser JavaScript.

## Frontend Integration


  
### Web Components

Works in React, Vue, Angular, Svelte, or plain HTML:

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

```html
<stm-bpmn-process-manage lang="en" user-id="user-123"></stm-bpmn-process-manage>
<stm-bpmn-approval-todo lang="en" user-id="user-123" handle-mode="modal"></stm-bpmn-approval-todo>
<stm-bpmn-monitor lang="en"></stm-bpmn-monitor>
```

  
### React

Import React page components directly for React 18/19 hosts:

```tsx
import '@supertoolmarket/bpmn2-ui/style.css';
import { configureRtmBpmn, BpmnModelerPage } from '@supertoolmarket/bpmn2-ui';

configureRtmBpmn({
  engineUrl: '/api',
  licenseKey: 'STM-XXXX-XXXX-XXXX',
  gateUrl: 'https://supertoolmarket.com',
});

export function WorkflowDesigner() {
  return <BpmnModelerPage lang="en" />;
}
```

  
### Vue 3

Configure Vite so Vue ignores `stm-bpmn-*` custom element warnings, and mount Vue business forms via `createVueHost`:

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



## Web Component Catalog

All tags share `engine-url`, `auth-token`, `lang="en|zh|ja"`, `dark="true|false"`, and `theme`.

| Tag | Purpose |
| :--- | :--- |
| `stm-bpmn-designer` | Visual BPMN 2.0 Modeler (draw, upload, deploy, XML source) |
| `stm-bpmn-dmn-designer` | DMN decision table editor, deploy & evaluate |
| `stm-bpmn-monitor` | Runtime instance monitor, execution tree & Ad-hoc actions |
| `stm-bpmn-history` | Historical instances, activity timelines & variables |
| `stm-bpmn-process-manage` | All-in-one process list + integrated studio |
| `stm-bpmn-integrated-studio` | Standalone process/form/permission workbench |
| `stm-bpmn-approval-todo` | Pending approval tasks inbox |
| `stm-bpmn-approval-launch` | Startable workflows directory |
| `stm-bpmn-approval-task` | Embedded task handling form (`task-id`, `inst-id`, `user-id`) |
| `stm-bpmn-approval-launch-form` | Embedded start-process form (`def-id`, `proc-def-key`, `user-id`) |
| `stm-bpmn-viewer` | Read-only diagram viewer with node highlighting (`xml`) |
| `stm-bpmn-form` | Standalone FormJS runner (`task-id`, `usage`, `schema`, `data`) |
| `stm-bpmn-ops` | Incidents, dead-letter jobs, stale locks & orphan tasks |
| `stm-bpmn-versions` | Process version catalog & instance migration plans |
| `stm-bpmn-jobs` | Background timer & async job operations |

## Auth Refresh & Identity Hooks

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
```

---

*Read the interactive, searchable docs at [https://supertoolmarket.com/docs/bpmn/integration](https://supertoolmarket.com/docs/bpmn/integration).*
