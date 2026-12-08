# Third-Party Licenses

AIBase is licensed under the [Apache License 2.0](./LICENSE).

This project builds upon open-source libraries distributed under permissive licenses (primarily MIT, Apache-2.0, BSD-2-Clause, BSD-3-Clause, and ISC). Key direct runtime and build dependencies include:

| Category | Packages | License |
|:---|:---|:---|
| Backend Framework | `@nestjs/common`, `@nestjs/core`, `@nestjs/config`, `@nestjs/schedule`, `@nestjs/swagger` | MIT |
| Frontend & UI | `react`, `react-dom`, `lucide-react`, `tailwindcss`, `radix-ui` / shadcn components | MIT |
| Database & Validation | `pg`, `zod` | MIT |
| Internationalization | `i18next`, `react-i18next` | MIT |
| Build & Tooling | `vite`, `typescript`, `esbuild`, `tsx` | MIT / Apache-2.0 |
| BPMN / Visualization | `bpmn-js` (if bundled via `@supertoolmarket/bpmn-*` plugins) | bpmn.io License |

To inspect the full transitive dependency license report in your local environment after `pnpm install`:

```bash
pnpm licenses list
```
