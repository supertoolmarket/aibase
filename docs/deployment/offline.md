# Offline / Air-Gapped Deployment

> Run SuperToolMarket BPMN 2.0 in isolated intranets with zero outbound internet access using signed offline JSON credentials.

Private networks, financial intranets, and air-gapped clusters can run commercial BPMN 2.0 licenses **without contacting `supertoolmarket.com`**.

## Setup Steps


  
### 1. Bind Your Target Domain

In the [Developer Console](https://supertoolmarket.com/console), open an offline-enabled commercial license and register your internal production domain(s).

  
### 2. Download Signed JSON Credential

Generate and download `stm-offline-license.json`, signed using **ECDSA P-256**.

  
### 3. Mount & Configure Environment

Mount the JSON file into your container or server directory and point the host runtime to it:

```env
BPMN_OFFLINE_LICENSE=./stm-offline-license.json
```

When embedding `@supertoolmarket/bpmn2-ui` standalone without AIBase's backend bridge, pass the parsed object to `configureRtmBpmn({ offlineLicense })`.



> [!TIP]
> **Zero Outbound Calls**
> In offline mode, signature and expiry verification happen completely locally. No `STM_TELEMETRY_SECRET` or outbound heartbeat traffic is required.

---

*Read the interactive, searchable docs at [https://supertoolmarket.com/docs/deployment/offline](https://supertoolmarket.com/docs/deployment/offline).*
