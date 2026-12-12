# Customizing AIBase Login & Registration Pages

`@supertoolmarket/admin-ui` ships with built-in `LoginPage` and `RegisterPage` components for zero-config deployments, while allowing enterprise consumers to customize styling or replace the entire authentication pages without forking AIBase.

## Level 1: Theme Token Overrides (Zero Code)

Override the Tailwind v4 `@theme` CSS variables in your host stylesheet (such as `--color-primary`, `--color-background`, `--color-card`, `--radius`) to adapt colors, dark mode, and border radius while keeping the built-in auth layout.

## Level 2: Full-Page Custom Style with Headless Hooks (Recommended)

Use `useLoginFlow` and `useRegisterFlow` to retain AIBase's authentication state machine (credentials, i18n error resolution, MFA, forced password reset, multi-tenant selection, invitations, and credential upgrade handling) while rendering 100% custom markup and styles.

### Convention-Based Discovery (Zero `App.tsx` Changes)

Create `src/auth/LoginPage.tsx` (and optionally `src/auth/RegisterPage.tsx`) with a default export (or named `LoginPage` / `RegisterPage` export). `@supertoolmarket/admin-vite-plugin` automatically discovers them and registers them into `virtual:admin-extensions` — no changes to `src/App.tsx` or `admin.config.ts` are required.

```tsx
// src/auth/LoginPage.tsx
import React from 'react';
import {
  CredentialUpgradeDialog,
  useAuthStore,
  useLoginFlow,
  type LoginPageProps,
} from '@supertoolmarket/admin-ui';

export default function LoginPage({ onSuccess }: LoginPageProps) {
  const flow = useLoginFlow({ onSuccess });

  return (
    <div className="min-h-screen grid lg:grid-cols-2 bg-slate-950 text-white">
      <section className="hidden lg:flex flex-col justify-between p-12 bg-gradient-to-br from-indigo-600 to-slate-900">
        <h1 className="text-3xl font-bold">Acme Enterprise Portal</h1>
        <p className="text-sm text-indigo-100/80">Powered by AIBase</p>
      </section>

      <main className="flex items-center justify-center p-8">
        <form onSubmit={flow.submitLogin} className="w-full max-w-sm space-y-4">
          {flow.errorMessage && (
            <div role="alert" className="rounded-md bg-red-500/15 p-3 text-xs text-red-300">
              {flow.errorMessage}
            </div>
          )}
          <input
            value={flow.identifier}
            onChange={(e) => flow.setIdentifier(e.target.value)}
            placeholder={flow.identifierPlaceholder}
            className="w-full rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-sm"
          />
          <input
            type="password"
            value={flow.password}
            onChange={(e) => flow.setPassword(e.target.value)}
            className="w-full rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-sm"
          />
          <button
            type="submit"
            disabled={flow.loading}
            className="w-full rounded-lg bg-indigo-500 py-2 text-sm font-medium hover:bg-indigo-400"
          >
            {flow.loading ? 'Signing in...' : 'Sign In'}
          </button>
        </form>
      </main>

      {/* Handle MFA / password reset / tenant selection / credential upgrade via flow.* */}
      <CredentialUpgradeDialog
        open={flow.upgradeRequired}
        tenantId={flow.upgradeTargetTenantId}
        onCancel={() => useAuthStore.getState().cancelCredentialUpgrade()}
        onSuccess={async () => {
          if (flow.upgradeTargetTenantId) {
            await flow.onCredentialUpgraded(flow.upgradeTargetTenantId);
          }
        }}
      />
    </div>
  );
}
```

### Explicit `App.tsx` Prop Override (Optional)

If you prefer explicit wiring instead of the `src/auth/` convention, pass `LoginComponent` / `RegisterComponent` directly to `<AdminApp />`:

```tsx
export default function App() {
  return <AdminApp LoginComponent={CustomEnterpriseLogin} />;
}
```

## Level 3: Plugin / Extension Registration

Plugins or host extension configs can also provide `authPages: { LoginComponent, RegisterComponent }` inside `AdminDashboardExtensionConfig`. Precedence order: `<AdminApp />` props > `src/auth/{LoginPage,RegisterPage}.tsx` convention > plugin `authPages` > built-in pages.

## Reference Templates

Ready-to-use full-page templates (supporting `zh` / `en` / `ja` language switching, MFA, forced password reset, multi-tenant selection, and a social SSO slot) are available in `examples/auth/`:

- [LoginPage.tsx](examples/auth/LoginPage.tsx) — Copy to `src/auth/LoginPage.tsx` in your consumer app.
- [RegisterPage.tsx](examples/auth/RegisterPage.tsx) — Copy to `src/auth/RegisterPage.tsx` in your consumer app.
