# @supertoolmarket/admin-plugin-ai-agent

Full-stack AI Agent plugin for AIBase (multi-step persistent conversations, human-in-the-loop approval confirmation, exception takeover, tamper-evident audit, security boundaries, and enterprise RAG knowledge base).

---

## 1. Environment & Vector Store Setup

### 1.1 PostgreSQL Requirements
- **Version**: PostgreSQL `>= 14` (RLS must be enabled in both dev and prod; runtime role `admin2_app_user` must NOT have `SUPERUSER` or `BYPASSRLS`).
- **Zero-Extension Fallback**:
  - Audit hash chains use native PostgreSQL `sha256()` (no `pgcrypto` required).
  - Knowledge base child chunk embeddings default to `admin_ai_knowledge_child_chunks.embedding_json` (`JSONB`), enabling hybrid retrieval on standard PostgreSQL images without `pgvector`.
- **Recommended Vector Extension (`pgvector`)**:
  - For tenants with tens of thousands of knowledge chunks or more, install **`pgvector` (`vector` extension)** for HNSW vector index acceleration:
    - For Docker, use `pgvector/pgvector:pg17` instead of `postgres:17-alpine`.
    - Run as a privileged user on the target DB: `CREATE EXTENSION IF NOT EXISTS vector;`
  - Optional tokenization extensions: `pg_jieba` or `zhparser` may be installed for SQL-side CJK tokenization (built-in 2-gram + exact ID recall fallback is included).

### 1.2 Embedding Model Configuration
To enable semantic vector retrieval (`TIER_1_VECTOR`), configure an OpenAI-compatible `/v1/embeddings` provider in `packages/app/.env.local` (or production env):

```env
# Example: SiliconFlow (BAAI/bge-m3, 1024 dimensions)
AI_EMBEDDING_BASE_URL=https://api.siliconflow.cn/v1
AI_EMBEDDING_API_KEY=sk-your-siliconflow-key
AI_EMBEDDING_MODEL=BAAI/bge-m3

# Example: Local Ollama deployment
# AI_EMBEDDING_BASE_URL=http://127.0.0.1:11434/v1
# AI_EMBEDDING_MODEL=bge-m3
```

---

## 2. Common Commands

```bash
# Build plugin
pnpm --filter @supertoolmarket/admin-plugin-ai-agent build

# Start AIBase (auto-installs/verifies schema.sql)
pnpm dev
```
