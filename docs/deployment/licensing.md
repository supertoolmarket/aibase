# Licensing & MAU Telemetry

> Understand the Open Core boundary, free Community tier, commercial plans, and non-blocking 7-day rolling MAU telemetry.

## Open Core Boundary

| Layer | License | Commercial Use |
| :--- | :--- | :--- |
| **AIBase kernel, UI shell & official plugins** | Apache-2.0 (`libs/nestjs-module-graph`: MIT) | Free for commercial and self-hosted deployments |
| **BPMN engine & visual studio packages** (`@supertoolmarket/bpmn-*`) | SuperToolMarket Commercial License | Free Community (`Free2`) tier included; paid tiers remove watermark & expand quotas |

## Community (`Free2`) vs. Commercial Plans

- **Community (`Free2`)**: Free permanently for evaluation, learning, and small teams. Displays a subtle watermark in BPMN studio and viewer components.
- **Commercial Plans**: Remove the watermark, expand allowed domains and monthly active user (MAU) capacity, unlock offline air-gapped JSON credentials (on eligible tiers), and include priority email/ticket support.
- **Non-blocking MAU Overage**: Exceeding your monthly MAU quota **never blocks live approvals or workflow execution**. Soft warning alerts are sent at threshold checkpoints so teams can plan upgrades cleanly.

> [!NOTE]
> **Refund Policy**
> Because the permanent free Community edition allows full technical evaluation prior to purchase, issued commercial license keys are non-refundable (except verified duplicate charges or unrecoverable system non-delivery). See [Terms & Refund Policy](https://supertoolmarket.com/legal/terms#refund).

## Online Verification Environment Variables

Add these **server-side** variables to your host `.env`:

```env
STM_LICENSE_KEY=STM-XXXX-XXXX-XXXX
STM_TELEMETRY_SECRET=lltc_xxxxxxxxxxxxxxxxxxxxxxxx
STM_GATEWAY_URL=https://supertoolmarket.com
```

Manage keys, rotate secrets, and bind domains inside the [Developer Console](https://supertoolmarket.com/console).

- Telemetry requests are signed server-side using **HMAC-SHA256**.
- Active users are aggregated on a **7-day rolling window** / monthly period snapshot — no user passwords or business form payloads are collected.

---

*Read the interactive, searchable docs at [https://supertoolmarket.com/docs/deployment/licensing](https://supertoolmarket.com/docs/deployment/licensing).*
