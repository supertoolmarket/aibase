# @stm/admin-plugin-ai-agent

Admin 2.0 AI 智能助手全栈插件（多步骤持久对话、HITL 人工审批确认、异常阻断接管、不可篡改审计、安全边界与企业知识库 RAG）。

---

## 1. 环境与向量组件准备

### 1.1 PostgreSQL 数据库要求
- **版本要求**：PostgreSQL `>= 14`（开发与生产均需开启 RLS；运行账号 `admin2_app_user` 严禁拥有 `SUPERUSER` 或 `BYPASSRLS`）。
- **核心功能零扩展兜底**：
  - 审计哈希链使用 PG 原生 `sha256()`，不依赖 `pgcrypto`；
  - 知识库子切片向量默认存储于 `admin_ai_knowledge_child_chunks.embedding_json`（`JSONB`），在未安装 `pgvector` 的标准 PostgreSQL 镜像下即可运行双路混合检索。
- **推荐安装向量组件（`pgvector`）**：
  - 当单租户知识库切片规模达到 **数万级以上** 时，建议在 PostgreSQL 服务端安装 **`pgvector`（`vector` 扩展）** 以启用 HNSW 向量索引加速：
    - Docker 部署推荐直接使用官方镜像 `pgvector/pgvector:pg17`（替代 `postgres:17-alpine`）；
    - 连接目标库后由特权账号执行：`CREATE EXTENSION IF NOT EXISTS vector;`
  - 可选中文分词扩展：若需在纯 SQL 侧执行中文词法分词，可选装 `pg_jieba` 或 `zhparser`（当前已内置应用层 2-gram + 精确编号召回兜底）。

### 1.2 Embedding 向量模型配置
DeepSeek 官方暂不提供 Embedding 接口，启用知识库**语义向量检索（`TIER_1_VECTOR`）**需在 `aibase/packages/app/.env.local`（或生产环境变量）中配置兼容 OpenAI `/v1/embeddings` 的服务：

```env
# 以硅基流动 SiliconFlow (BAAI/bge-m3, 1024 维) 为例：
AI_EMBEDDING_BASE_URL=https://api.siliconflow.cn/v1
AI_EMBEDDING_API_KEY=sk-your-siliconflow-key
AI_EMBEDDING_MODEL=BAAI/bge-m3

# 若使用本地 Ollama 私有化部署（完全免费、数据不出内网）：
# AI_EMBEDDING_BASE_URL=http://127.0.0.1:11434/v1
# AI_EMBEDDING_MODEL=bge-m3
```

---

## 2. 常用命令

```bash
# 编译插件产物
pnpm --filter @stm/admin-plugin-ai-agent build

# 启动 Admin 2.0（自动安装/校验 schema.sql）
pnpm dev:aibase
```
