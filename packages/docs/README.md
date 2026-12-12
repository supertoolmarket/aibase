# AIBase Documentation

Centralized open-source developer documentation for AIBase packages and plugins.

## Categories

### UI (`ui/`)
- [Customizing Login & Registration Pages](ui/customizing-auth-pages.md) — Theme token overrides, `src/auth/` convention-based discovery, headless `useLoginFlow` / `useRegisterFlow` hooks, full-page `AdminApp` component overrides, and `authPages` extension registration.
  - [Example: Custom Login Page](ui/examples/auth/LoginPage.tsx) — Split-pane enterprise login template (`zh` / `en` / `ja` i18n, MFA, forced password reset, multi-tenant selection, Google SSO slot).
  - [Example: Custom Registration Page](ui/examples/auth/RegisterPage.tsx) — Matching split-pane registration template (`zh` / `en` / `ja` i18n, `useRegisterFlow`).
