# Admin 2.0 官方与第三方业务插件目录

本目录包含所有 `@stm/admin-plugin-*` 插件子包，由根目录 `pnpm-workspace.yaml` 中的 `aibase/plugins/*` 规则自动纳入工作区统一管理。

## 本地联调端口设置（多团队并行开发隔离）

同机存在多套 Admin 2.0 工程并行开发（如主工程与 AI Agent 联调分支）时，可通过环境变量或 `.env` 文件修改前端、后端端口及会话 Cookie，避免 `8088 / 3008` 端口冲突或同域 Cookie 互相覆盖（配置模板见 [`../packages/app/.env.example`](../packages/app/.env.example)）。

### 方式一：通过 `.env` 文件配置（推荐）

在 `aibase/packages/app/.env`（或 `.env.local`，均已忽略入库）中添加如下配置：

```env
SERVER_HOST=0.0.0.0
SERVER_PORT=3018
CLIENT_DEV_HOST=0.0.0.0
CLIENT_DEV_PORT=8098

# 如需完全隔离库数据与登录态，建议同时修改库名与 Cookie 名称
DB_NAME=admin2_ai_dev
REFRESH_COOKIE_NAME=admin2_ai_refreshToken
```

配置后按常规方式启动即可：

```bash
pnpm dev:aibase
```

### 方式二：命令行临时覆盖

无需创建 `.env`，直接在启动命令前指定环境变量：

```bash
SERVER_PORT=3018 CLIENT_DEV_PORT=8098 REFRESH_COOKIE_NAME=admin2_ai_refreshToken pnpm dev:aibase
```

### 配置说明与优先级

| 变量名 | 默认值 | 说明 |
|:---|:---|:---|
| `SERVER_PORT` | `3008` | 后端 API 监听端口（兼容 `PORT`，同时控制 Vite `/api/` 代理目标端口） |
| `WEB_PORT` / `CLIENT_DEV_PORT` | `8088` | Vite 前端开发服务器端口（优先使用 `WEB_PORT`，兼容 `VITE_PORT`，启用 `strictPort`，同时自动注入后端 CORS 白名单） |
| `SERVER_HOST` / `CLIENT_DEV_HOST` | `0.0.0.0` | 前后端绑定地址；Vite 代理转发时会将 `0.0.0.0` / `localhost` 归一化为 `127.0.0.1` |
| `DB_NAME` | `admin2_dev` | 运行与安装插件 Schema 使用的 PostgreSQL 数据库名 |
| `REFRESH_COOKIE_NAME` | `admin2_refreshToken` | Refresh Token Cookie 名；同机多端口共用浏览器访问 `localhost` 时建议分别命名防串登录态 |
| `ALLOWED_ORIGINS` | — | 可选，逗号分隔的额外 CORS 允许来源 |

> 加载优先级：`Shell 命令行环境变量 > aibase/packages/app/.env.local > aibase/packages/app/.env > 默认值`。


