# Contributing to AIBase

Thank you for considering contributing to AIBase!

## Prerequisites

- Node.js `>= 22`
- pnpm `>= 10` (`10.34.4` pinned via `packageManager`)
- PostgreSQL `>= 15` (with `pgvector` optional for RAG features)

## Local Setup

```bash
pnpm install
cp packages/app/.env.example packages/app/.env
# Edit packages/app/.env with your local PostgreSQL connection
pnpm build
pnpm test:unit
```

## Development Conventions

1. **Language**: Please write source code, comments, commit messages, PR descriptions, and documentation in **English** so the repository remains accessible to international contributors. (User-facing i18n strings live under `locales/{en,zh,ja}`.)
2. **Commits**: Follow [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `refactor:`, `docs:`, `test:`, `chore:`).
3. **Database changes**:
   - Kernel schema SSOT: `packages/core/database/schema.sql` (with idempotent migrations under `packages/core/database/migrations/`).
   - Plugin DDL must be idempotent (`IF NOT EXISTS`) and respect PostgreSQL RLS tenant isolation.
4. **Security**: Never commit `.env` files, API keys, private keys, or default database passwords.

## Pull Request Checklist

- [ ] Code compiles cleanly with `pnpm build`
- [ ] Relevant unit tests pass (`pnpm test:unit` or package-specific test script)
- [ ] Public docs / `.env.example` / i18n files updated if behavior or configuration changed
- [ ] No secrets or personal/internal credentials included
- [ ] Commit history follows Conventional Commits
