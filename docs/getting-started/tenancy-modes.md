# Single-Tenant vs. Multi-Tenant

> Compare single-tenant and multi-tenant modes, choose the right setup for your team, and upgrade from single-tenant to multi-tenant with zero data loss.

AIBase runs both **Single-Tenant (`singleTenant`)** and **Multi-Tenant (`multiTenant`)** deployments on the same microkernel and PostgreSQL core.

If you are building an internal system for one organization, start with **Single-Tenant** for a clean, focused workspace. When you later expand to multiple subsidiaries or SaaS customers, you can **upgrade to Multi-Tenant in one click with zero data loss** — no reinstall or migration script required.

## Core Differences at a Glance

| Dimension | Single-Tenant (`singleTenant`) | Multi-Tenant (`multiTenant`) |
| :--- | :--- | :--- |
| **Best for** | Internal enterprise systems, dedicated private deployments, fast initial rollout | SaaS products, multi-subsidiary groups, managed service platforms |
| **Menus & workspace** | Focused workspace only; hides Platform Ops menus and the tenant switcher | Unlocks the **Platform Operations** console (Tenant Management, Platform Accounts, Platform Settings) and tenant switcher |
| **Creating new tenants** | Blocked (API instructs you to upgrade in System Settings first) | Create and manage unlimited independent business tenants |
| **Admin account model** | Single organization super admin manages members and settings | Separated roles: dedicated **Platform Operator** (`platform_operator`) across tenants + per-tenant admins |
| **Data isolation** | PostgreSQL Row-Level Security (RLS) enabled | PostgreSQL RLS enforces strict physical row isolation via `app.current_tenant_id` |
| **Change direction** | One-click zero-loss upgrade to **Multi-Tenant** (no restart) | One-way; reverting to single-tenant requires manual DB & config work |

## Choosing a Mode in the Setup Wizard

On first launch, you can pick either mode in **Quick Trial (One-Step Setup)** or during **Step-by-Step Setup (Step 2: Scale & Sign-In)**:

- **Single Organization (Single-Tenant)**: A clean workspace for one company — ready immediately for approvals, org management, and AI workflows.
- **Group / Multi-Company (Multi-Tenant)**: Adds a platform console to manage multiple isolated companies from one instance.

![Single-Tenant and Multi-Tenant selection cards in the AIBase Setup Wizard](https://supertoolmarket.com/docs-assets/setup-tenancy-mode-en.png)

*Deployment Mode selection in the Setup Wizard: choose Single-Tenant or Multi-Tenant to match your rollout*

> [!TIP]
> **Not sure which one to pick?**
> Start with **Single-Tenant** to keep day-one operations simple. You can upgrade to Multi-Tenant in seconds whenever you need to onboard a second company or launch a SaaS tier.

## Upgrading from Single-Tenant to Multi-Tenant (Zero Data Loss)

The upgrade runs inside a single atomic database transaction. **No restart is needed, and 100% of your existing users, roles, departments, business records, and running BPMN workflows remain intact** as the first business tenant.

### Prerequisites

Before running the upgrade, make sure:

1. **Login method is enabled**: The identifier type you pick for the new Platform Operator (`phone`, `email`, or `username`) must already be enabled under **System Settings → Login Methods**.
2. **Unique identifier**: The identifier (for example `platform_ops@example.com`) must not already belong to any existing account.
3. **Password policy**: Use at least **8 characters** containing both **letters and digits**.

### Step-by-Step Upgrade


  
### 1. Open System Management → System Settings and configure the operator

Sign in as your single-tenant super admin, navigate to **System Management → System Settings** (`/system/settings/system`), and scroll to the **Upgrade to multi-tenant** card.

Fill in the new **Platform operator identifier**, optional **Display name**, and **Password**, then click **Create operator and upgrade** (this only opens the confirmation dialog — nothing changes yet).

![Upgrade to multi-tenant form card in AIBase System Settings](https://supertoolmarket.com/docs-assets/upgrade-multitenant-form-en.png)

*The Upgrade to multi-tenant form card (visible only in single-tenant mode)*


  
### 2. Review all 5 impacts in the confirmation dialog

A confirmation dialog lists every change before executing:

- Deployment mode switches from single-tenant to multi-tenant; your current company becomes the first business tenant;
- A new cross-tenant Platform Operator account is created;
- Your current account still signs in to the business tenant but loses platform-level menus;
- You must sign out and sign back in after upgrading;
- The operation **cannot be reverted with one click**.

Click **Confirm upgrade** to execute. The backend locks the system tenant row (`FOR UPDATE`), creates the `platform_operator` super-admin account, flips `deploymentMode` to `multiTenant`, refreshes runtime cache, and records an `upgrade_to_multitenant` audit log inside one transaction.

![Upgrade to multi-tenant confirmation dialog](https://supertoolmarket.com/docs-assets/upgrade-multitenant-confirm-en.png)

*Pre-upgrade confirmation dialog listing all 5 impacts before committing the transaction*


  
### 3. Sign out and sign in with the new Platform Operator

The change takes effect immediately with no process restart. Sign out and log back in using the newly created **Platform Operator** credentials to access **Platform Operations → Tenant Management** and create additional tenants.



> [!WARNING]
> **One-way upgrade**
> Upgrading from single-tenant to multi-tenant cannot be undone with one click. Take a PostgreSQL backup first before confirming the upgrade on a production instance.

## FAQ

### Will existing users, permissions, or active BPMN workflows be affected?

No. Your existing organization, users, roles, data, and running workflows stay completely intact as the first business tenant. The only difference is that the original tenant admin no longer sees instance-level platform menus.

### Why don't I see the "Upgrade to multi-tenant" card?

The card is only displayed when all three conditions hold:

1. The instance is running in `singleTenant` mode;
2. You are signed in as the **tenant super admin** inside the system tenant context;
3. Your account does not have a pending forced password reset.

### How do I create a second company after upgrading?

Sign in with the new Platform Operator account, open **Platform Operations → Tenant Management**, and create a new tenant with its own tenant admin. PostgreSQL RLS isolates all tenant records automatically.

## Next Steps

- **[Security & PostgreSQL RLS](https://supertoolmarket.com/docs/core/security-rls)** — Learn how least-privilege DB roles and physical row isolation protect tenant data.
- **[Architecture Overview](https://supertoolmarket.com/docs/getting-started/architecture)** — Explore the microkernel, plugin system, and single PostgreSQL core.

---

*Read the interactive, searchable docs at [https://supertoolmarket.com/docs/getting-started/tenancy-modes](https://supertoolmarket.com/docs/getting-started/tenancy-modes).*
