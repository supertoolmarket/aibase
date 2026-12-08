# AIBase Plugins Directory

This directory contains all `@supertoolmarket/admin-plugin-*` packages, managed automatically by `pnpm-workspace.yaml` (`plugins/*`).

## Local Multi-Instance Port Configuration

When running multiple AIBase instances on the same machine, customize frontend/backend ports and session cookies via `.env` or environment variables (see [`../packages/app/.env.example`](../packages/app/.env.example)).

### Option 1: `.env` File (Recommended)

Add the following to `packages/app/.env` (or `.env.local`, both ignored by Git):

```env
SERVER_HOST=0.0.0.0
SERVER_PORT=3018
CLIENT_DEV_HOST=0.0.0.0
CLIENT_DEV_PORT=8098

# Isolate database and session cookie if needed
DB_NAME=admin2_ai_dev
REFRESH_COOKIE_NAME=admin2_ai_refreshToken
```

Then start normally:

```bash
pnpm dev
```

### Option 2: CLI Environment Overrides

```bash
SERVER_PORT=3018 CLIENT_DEV_PORT=8098 REFRESH_COOKIE_NAME=admin2_ai_refreshToken pnpm dev
```

### Configuration Reference

| Variable | Default | Description |
|:---|:---|:---|
| `SERVER_PORT` | `3008` | Backend API listening port (compatible with `PORT`, also sets Vite `/api/` proxy target) |
| `WEB_PORT` / `CLIENT_DEV_PORT` | `8088` | Vite dev server port (`WEB_PORT` takes precedence, `strictPort: true`, auto-added to CORS allowlist) |
| `SERVER_HOST` / `CLIENT_DEV_HOST` | `0.0.0.0` | Bind address for backend/frontend; Vite proxy normalizes `0.0.0.0` / `localhost` to `127.0.0.1` |
| `DB_NAME` | `admin2_dev` | Target PostgreSQL database name for runtime and plugin schemas |
| `REFRESH_COOKIE_NAME` | `admin2_refreshToken` | Refresh token cookie name to isolate sessions across ports |
| `ALLOWED_ORIGINS` | — | Optional comma-separated additional CORS origins |

> Precedence: `CLI env vars > packages/app/.env.local > packages/app/.env > defaults`.
