# @supertoolmarket/admin-app

Minimal reference host application for AIBase (Admin 2.0).

## Default Startup

After installing dependencies at the repository root, build workspace dependencies before the first launch:

```bash
pnpm --filter "@supertoolmarket/admin-app^..." run build
pnpm dev
```

Default ports and database:
- **Frontend (Web)**: `http://localhost:8088`
- **Backend (API)**: `http://localhost:3008/api`
- **Database**: `aibase`
- **Cookie**: `admin2_refreshToken`

## Multi-Instance / Custom Port Configuration

When running multiple AIBase instances on the same machine, override local ports in `packages/app/.env.local` (ignored by `.gitignore`):

```dotenv
WEB_PORT=8188
PORT=3108
REFRESH_COOKIE_NAME=admin2_local_refreshToken
# Uncomment to isolate the database as well:
# DB_NAME=aibase_local
```

Or pass environment variables directly via CLI:

```bash
WEB_PORT=8188 PORT=3108 pnpm dev
```

### Supported Environment Variables

| Variable | Default | Description |
|:---|:---|:---|
| `WEB_PORT` (or `CLIENT_DEV_PORT`, `VITE_PORT`) | `8088` | Vite dev server listening port (`strictPort: true`) |
| `SERVER_PORT` (or `PORT`) | `3008` | NestJS API server listening port (Vite `/api` proxy follows this) |
| `DB_NAME` | `aibase` (override via `DB_NAME` env var) | Target PostgreSQL database name |
| `REFRESH_COOKIE_NAME` | `admin2_refreshToken` (or `admin2_refreshToken_<WEB_PORT>` when non-8088) | Refresh token cookie name to prevent session collisions across ports |
| `ALLOWED_ORIGINS` | Auto-includes `WEB_PORT`, `8088`, and `5173` | Comma-separated CORS origin allowlist |

## Same-domain subpath deployment

Set `VITE_BASE_URL=/admin/` (or a nested mount such as `/platform/admin/`) before running `pnpm build`. The AIBase Vite plugin emits the browser route base and deployment metadata from Vite's resolved base. Keep the configured public mount when forwarding static frontend requests; the API retains its independent `/api/` prefix. A static gateway must serve the built assets and fall back to the app's own index for deep routes under that mount only. Application and plugin routes remain logical paths (e.g. `/system/roles`), never prefixed with the deployment path. Rebuild when changing the base. Separate same-origin instances still require independent auth/storage configuration; this option only changes the frontend mount.
