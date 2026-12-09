# AIBase Application

This project was scaffolded with `@supertoolmarket/create`.
All platform core packages and official plugins are managed via `package.json` — write your own business modules under `plugins/` without touching core source code.

## Quick Start (Docker)

```bash
docker compose up -d --build
```

Then open http://localhost:3008 in your browser.

## Local Development

```bash
cp .env.example .env
pnpm install
pnpm dev
```
