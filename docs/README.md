# Flow Designer documentation

This project is the web UI for the existing Atlas Control Plane. It is not a second control plane.

## User guide

- [Web User Guide — English](guides/web-user-guide-en.md)
- [คู่มือใช้งานผ่านเว็บ — ภาษาไทย](guides/web-user-guide-th.md)

The two guides above are for operators: navigation, fleet, jobs, the workflow
editor, test runs, runs and approvals, triggers, deliveries, the artifact
ledger, usage, and audit — including what is deliberately out of scope today
(ad-hoc job composition remains API-only; see
[Atlas's own Web User Guide](https://github.com/kaebmoo/atlas-control-plane/blob/main/docs/guides/web-user-guide-en.md)
for the minimal embedded ops console that ships with Atlas itself).

## Application integration guide

For developers building an application **on top of** a workflow rather than
operating one. Covers the boundary between your application's backend, Atlas,
and thClaws, the five Atlas calls involved, and the two contract modes a
generated integration guide can be in: **Declared · enforced by Atlas** (a
workflow with a stored, Atlas-validated `interface`) and **Observed · not
enforced by Atlas** (the advisory fallback, inferred from prompt text, for a
workflow with none).

- [Calling a workflow from your own application — English](guides/application-integration-en.md)
- [เรียกใช้ workflow จากแอปพลิเคชันของคุณเอง — ภาษาไทย](guides/application-integration-th.md)

Everything below this section is engineering documentation.

## Read first

1. [Architecture](ARCHITECTURE.md)
2. [Backend integration contract](BACKEND_INTEGRATION.md)
3. [Implementation plan](IMPLEMENTATION_PLAN.md)
4. [Master checklist](CHECKLIST.md)

## Design and operating documents

- [Product context](../PRODUCT.md) — durable product truth: audiences, purpose, constraints, accessibility bar
- [Design system](../DESIGN.md) — the "Air Traffic Obsidian" visual system (tokens, typography, components, do's/don'ts) extracted from the code
- [Changelog](../CHANGELOG.md)
- [Frontend engineering rules](FRONTEND_ENGINEERING.md)
- [Configuration decisions for Phase 1](CONFIGURATION.md)
- [Testing and QA strategy](TESTING_AND_QA.md)
- [Phase 7 release readiness](RELEASE_READINESS.md)
- [Phase 7 release notes](RELEASE_NOTES_PHASE_7.md)
- [Atlas 82207f7 adoption plan](ATLAS_82207F7_ADOPTION_PLAN.md)
- [Atlas 82207f7 coding prompt](ATLAS_82207F7_CODING_PROMPT.md)
- [Workflow Test and Application Interface Contract plan](WORKFLOW_TEST_INTEGRATION_CONTRACT_PLAN.md)
- [Claude Code prompt pack for the workflow interface work](WORKFLOW_TEST_INTEGRATION_CONTRACT_CLAUDE_PROMPTS.md)
- [Test plan for the workflow interface work](WORKFLOW_TEST_INTEGRATION_CONTRACT_TEST_PLAN.md)
- [Atlas limitations and backend backlog](ATLAS_LIMITATIONS.md)
- [Approver inbox plan (governance-proof U1)](APPROVER_INBOX_PLAN.md) — the `/approvals` route, gate-approver receipts and the admin override
- [atlas-control-web retirement and parity record](ATLAS_CONTROL_WEB_RETIREMENT.md) — the retired console, capability by capability, against this UI
- [ADR-0001: Atlas is the source of truth](adr/0001-atlas-is-source-of-truth.md)

## Runbooks

- [Local development](runbooks/local-development.md)
- [Demo stack](runbooks/demo-stack.md): point the GUI at Atlas's one-command demo
- [Release and deployment](runbooks/release.md)

## Scope boundary

The frontend owns presentation, navigation, query caching, form state, optimistic UI where safe, and transport adapters. Atlas owns persistence, authentication, authorization, worker credentials, routing, workflow execution, event history, artifacts, triggers, deliveries, audit, and usage.

The phase plan is intentionally sequential. Do not start a later phase until the preceding gate is reviewed and confirmed.
