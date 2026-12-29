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
| BPMN / DMN / Forms | `bpmn-js`, `@bpmn-io/form-js`, `dmn-js` (when bundled via `@supertoolmarket/bpmn-*` packages) | bpmn.io License (requires preserving visible `bpmn.io` logo/attribution) |
| Image Processing | `@img/sharp-libvips-*` (optional transitive native dependency) | LGPL-3.0-or-later (dynamically linked) |

## Open Core & Commercial Modules

- **Open-source packages in this repository**: Licensed under [Apache License 2.0](./LICENSE) (except `libs/nestjs-module-graph/*`, which is licensed under MIT).
- **Optional commercial BPMN packages published on npm** (`@supertoolmarket/bpmn-engine`, `@supertoolmarket/bpmn-http`, `@supertoolmarket/bpmn-engine-nestjs`, `@supertoolmarket/bpmn2-ui`, `@supertoolmarket/bpmn2-wc-types`): Distributed under a separate SuperToolMarket commercial license (the Community edition is free to use with watermark; commercial licensing details are available at [supertoolmarket.com](https://supertoolmarket.com)).

To inspect the full transitive dependency license report in your local environment after `pnpm install`:

```bash
pnpm licenses list
```
