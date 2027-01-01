# Ad-hoc SubProcess

> Model dynamic case-management workflows where specialists trigger optional activities at runtime.

Standard BPMN flows enforce fixed paths. When real-world teams need discretion — insurance claim investigations, enterprise bid reviews, audit exceptions, or security incident response — use standard BPMN 2.0 **`adHocSubProcess`**.

## Key Properties in Modeler

Select an Ad-hoc SubProcess on the canvas to configure:

| Property | Values | Behavior |
| :--- | :--- | :--- |
| **Ordering** | `Parallel` / `Sequential` | `Parallel` allows multiple optional tasks to run simultaneously; `Sequential` enforces one active inner activity at a time |
| **Completion Condition** | Expression (e.g. `${fraudDetected == true}`) | Automatically evaluated when an inner task completes; if `true`, the subprocess exits |
| **Cancel Remaining Instances** | `true` / `false` | When `true`, exiting terminates still-active sibling activities; when `false`, the subprocess waits for active siblings to finish |

## Real-World Case Patterns

1. **Insurance Claim Investigation**: Trigger optional field survey, anti-fraud check, or medical specialist review only when risk signals appear.
2. **Enterprise Bid Review**: Sales lead dynamically invokes legal counsel, finance margin review, or solution architect sign-off before seal & submission.
3. **Internal Audit Exception**: Auditors selectively launch supplementary evidence collection or department interviews on demand.
4. **Incident Triage**: On-call engineers enable containment, customer comms, or post-mortem tasks in parallel with boundary timer escalation.

## Runtime Monitor Controls

In `MonitorPage` / `<stm-bpmn-monitor>`, every active `adHocSubProcess` execution row displays an **Ad-hoc** badge with two dedicated actions:

- **Enable Activity**: Launch any defined inner activity inside the active subprocess (supporting multiple concurrent instances in Parallel mode).
- **Complete SubProcess**: Manually finalize the subprocess when discretion work is done (honoring `cancelRemainingInstances`).

> [!TIP]
> **Assignee Preview Awareness**
> The approval `assignment-preview` engine understands Ad-hoc containers — completing an inner task without meeting `completionCondition` clearly reports **Ad-hoc Active** rather than misleadingly showing process completion.

---

*Read the interactive, searchable docs at [https://supertoolmarket.com/docs/bpmn/ad-hoc](https://supertoolmarket.com/docs/bpmn/ad-hoc).*
