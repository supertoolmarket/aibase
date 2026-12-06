# @stm/admin-app

Admin 2.0 极简薄宿主服务入口。

## 默认启动方式

在仓库根目录安装依赖后，首次启动前需编译宿主的工作区依赖（包含 AIBase 插件、BPMN2、AI Agent 等实际依赖；无 build 脚本的包由 pnpm 跳过）：

```bash
pnpm --filter "@stm/admin-app^..." run build
pnpm dev:aibase
```

默认占用端口与数据库：
- **前端 (Web)**：`http://localhost:8088`
- **后端 (API)**：`http://localhost:3008/api`
- **数据库**：`admin2_dev`
- **Cookie**：`admin2_refreshToken`

## 本地多实例 / 自定义端口设置（同机并行联调）

当同一台机器（如多个 WSL 发行版或并行工作区）需要同时启动多个 Admin 2.0 实例时，可在 `aibase/packages/app/.env.local` 中覆盖本地端口（`.env.local` 已被 `.gitignore` 忽略，不会污染 Git 仓库）：

```dotenv
# 示例：为当前本地工作区分配独立端口，避免与默认的 8088/3008 冲突
WEB_PORT=8188
PORT=3108
REFRESH_COOKIE_NAME=admin2_local_refreshToken
# 如需同时隔离数据库，可取消下一行注释
# DB_NAME=admin2_dev_local
```

或通过命令行临时指定环境变量启动：

```bash
WEB_PORT=8188 PORT=3108 pnpm dev:aibase
```

### 支持的环境变量

| 变量名 | 默认值 | 说明 |
|:---|:---|:---|
| `WEB_PORT`（或 `CLIENT_DEV_PORT`、`VITE_PORT`） | `8088` | Vite 开发服务器监听端口（`strictPort: true`） |
| `SERVER_PORT`（或 `PORT`） | `3008` | NestJS 后端 API 监听端口，Vite `/api` 代理目标同步跟随 |
| `DB_NAME` | `admin2_dev` | PostgreSQL 目标数据库名称 |
| `REFRESH_COOKIE_NAME` | `admin2_refreshToken`（非 8088 时默认 `admin2_refreshToken_<WEB_PORT>`） | 刷新令牌 Cookie 名称，防止同域名不同端口实例互相覆盖登录态 |
| `ALLOWED_ORIGINS` | 自动包含当前 `WEB_PORT`、`8088` 与 `5173` | CORS 允许的浏览器 Origin 白名单（逗号分隔） |
