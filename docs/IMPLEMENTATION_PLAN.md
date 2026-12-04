# Atlas Control Plane Web UI completion plan

Status: every phase below is implemented and gated (Phase 7, the Atlas `82207f7` adoption, the
global artifacts page, status enforcement, AI authoring D3/D4, approval reminders D2b/D2c);
production release remains blocked only on the operator deployment inputs listed in
`RELEASE_READINESS.md` and `runbooks/release.md` (last updated 2026-10-31)

Date: 2026-07-20

## Objective

Turn the current Lovable scaffold into a production-usable operator UI by replacing mock data and browser simulations with the existing Atlas Control Plane API.

## Architecture constraints

- No Postgres, Drizzle, PocketBase, or frontend-owned domain persistence.
- No duplicate executor, scheduler, worker client, or auth/RBAC system.
- Atlas remains responsible for all durable state and execution.
- `flow-designer` may contain typed transport/server functions for auth, SSR, API forwarding, response mapping, and SSE, but not domain persistence or execution logic.
- Keep Atlas limitations documented and visible; do not claim horizontal scalability that Atlas does not currently provide.

## Phase 0 — Contract and preparation (current)

### Deliverables

- `docs/ARCHITECTURE.md`
- `docs/BACKEND_INTEGRATION.md` (incl. workflow node compatibility matrix + job SSE contract)
- `docs/CONFIGURATION.md`
- `docs/ATLAS_LIMITATIONS.md`
- `docs/FRONTEND_ENGINEERING.md`
- `docs/TESTING_AND_QA.md`
- `docs/CHECKLIST.md`
- ADR-0001 and runbooks
- Updated `CLAUDE.md`

### Gate (explicit user confirmation)

Before any Phase 1 code, the user must confirm: the Atlas private origin and frontend public origin; the httpOnly cookie/session strategy and key rotation (`CONFIGURATION.md`); the role mapping (`admin`/`operator`/`viewer`/`auditor`); the verified SSE `after=<seq>` contract; and the workflow node compatibility matrix. Every subsequent phase also ends with an explicit user-confirmation gate — do not start a phase until the prior gate is confirmed.

## Phase 1 — Typed Atlas transport and authentication

### Work

- **Security prerequisite:** install `createCsrfMiddleware()` in `src/start.ts` `requestMiddleware` before adding any auth or mutation server function. Because this repo defines its own `start.ts`, TanStack Start does not auto-install CSRF; add it explicitly and set the `origin` option to the frontend public origin if it differs from the request origin. Reference: the [TanStack Start server-functions guide](https://tanstack.com/start/latest/docs/framework/react/guide/server-functions).
- Add `src/lib/atlas-types.ts` for API-facing types.
- Add `src/lib/atlas-mappers.ts` for UI view models and graph serialization.
- Add `src/lib/atlas-api.server.ts` for authenticated Atlas requests, timeouts, error normalization, and response parsing.
- Add `src/lib/auth.server.ts` and `src/lib/auth.functions.ts` for login/logout/current identity.
- Add query key/factory modules without introducing domain state.
- Add `/auth` and authenticated route layout.
- Establish secure session behavior with TanStack Start's session primitive (`useSession`, sealed via `SESSION_SECRET`; httpOnly; flow-designer-owned — Atlas issues no cookie). Verify the API for the installed `@tanstack/react-start` version before coding; never put Atlas tokens in `localStorage`.
- Make each private server function validate the session and call typed, fixed Atlas operations; Atlas enforces authorization (no second RBAC in the frontend). `beforeLoad` is UI-only.

### Exit criteria

- `createCsrfMiddleware()` is installed and covers mutation server functions.
- Login/logout/current identity work against a real Atlas instance.
- Unauthenticated and forbidden states are explicit.
- No client module imports `*.server.ts` (importing `*.functions.ts` is fine); no dynamic import of server functions.
- No Atlas/worker credentials are present in browser bundles or URLs.
- **Gate:** user confirms Phase 2 start.

## Phase 2 — Read-only data migration

### Work

Replace mock reads in this order:

1. Dashboard, Fleet, Workspaces
2. Workflows list and workflow detail
3. Runs list and run detail
4. Jobs
5. Mark Conversations, Artifacts, Deliveries, Usage, Audit, Users, and Settings explicitly
   unavailable until their Phase 5 integrations land.
6. Defer trigger CRUD to Phase 3, which owns its mutation contract and dedicated UI.

Use TanStack Query for caching, pagination, stale state, retry policy, and invalidation. Remove workers/jobs/workflows/runs from the Zustand domain store. Keep only UI-local state if required.

### Route requirements

- Add loaders only where they improve SSR/initial render.
- Every loader route must have `errorComponent` and `notFoundComponent`.
- Dynamic IDs must have a real Atlas not-found state, not an in-memory lookup.

### Exit criteria

- Reloading the page preserves data from Atlas.
- Two browser tabs see the same saved state.
- No route reads a mock array or mock Zustand domain collection.
- **Gate:** user confirms Phase 3 start.

## Phase 3 — Mutations and workflow editor

### Work

- **Entry requirement:** land round-trip graph fixtures (serialize → Atlas → parse back) for each of the four native node kinds before wiring save/run (see the compatibility matrix in `BACKEND_INTEGRATION.md`).
- Fleet add/edit/poll actions call Atlas.
- Workflow create/update/delete calls Atlas.
- Replace the legacy mock scaffold with the `human_gate` graph model. Keep “Human decision” only as
  its display label and do not retain an `approval` API alias. No data migration is required:
  Phase 2 deleted the mock store before any persisted legacy value could reach Atlas.
- Canvas palette exposes **only** the four Atlas-native node types (`worker`, `manager`, `join`, `human_gate`). Conditions are edited in the **edge inspector**; fan-out is **multiple outgoing edges**; loops are **guarded back-edges**; triggers are managed in a **separate trigger panel**, never in `graph.nodes`. Do not introduce `condition`/`loop`/`fanout`/`trigger` pseudo-nodes or round-trip machinery to convert them. The scaffold's ninth kind, `decision`, also goes: it is a `human_gate` that declares `choices`, not a kind of its own.
- Validate before save/enable/run.
- Implement trigger enable/disable with Atlas trigger/workflow APIs.
- Implement job cancel, run pause/resume/cancel, approval decisions, delivery retry, artifact download.
- Add conflict handling and query invalidation for every mutation (Atlas has no ETag/If-Match; guard against lost updates client-side).

### Important editor rules

- React Flow `position`, viewport, selection, and panel state are UI state.
- Only the four native node types (`worker`, `manager`, `join`, `human_gate`) and Atlas-supported semantic fields are sent to Atlas; any unknown node/condition type **fails closed** in the UI (not sent to Atlas).
- Always emit `join.mode`/`quorum`, `manager.schema`, and an edge `condition`.
- **Layout ownership:** Atlas receives semantic JSON only and has no layout persistence endpoint (`workflow-visual-builder-spec-en.md` §13). Store node positions/viewport **locally** (localStorage), keyed by workflow id + graph version, with an auto-layout fallback when no local layout exists. Local layout does **not** sync across devices/users.
- Do not treat array order as execution order.
- Do not simulate execution with timers.

### Exit criteria

- Round-trip fixtures pass for each of the four native node kinds. — **met** (`tests/fixtures/workflow-graphs.ts`, asserted in unit tests and against a real Atlas).
- A workflow saved in one session opens correctly after a full reload. — **met** (browser test; semantics come back from Atlas, layout from `localStorage`).
- Atlas validation errors appear at the relevant node/edge/form field. — **met**; note that Atlas returns one sentence with no field path, so the subject is parsed back out of it (`mapAtlasValidationMessage`) and anything unrecognised stays a graph-level message rather than being attached to a guess.
- Run starts through `POST /api/workflow-runs` and returns a real run ID. — **met** (browser test asserts an Atlas `wfr_…` id in the URL).
- **Gate:** user confirms Phase 4 start.

## Phase 4 — Live execution and event UX

### Work

- Add a typed SSE stream adapter for Atlas job events, consumed through the same-origin authenticated transport (server attaches `Authorization`; no bearer in the browser/query string).
- Resume with `after=<last confirmed seq>`; treat `event: close` as the terminal marker and EOF-without-close as a disconnect; reconnect with bounded backoff and account for the absence of a heartbeat.
- Dedupe events by SSE `id`/payload `seq`.
- Keep the live log bounded and virtualized/incremental.
- Combine per-job SSE (per runtime-node `job_id`) with run refetch; run events are persisted JSON history, not a live stream.
- Highlight canvas nodes from runtime node state, not timer state.
- Surface stream disconnect, stale data, terminal state, and retry controls.

### Exit criteria

- Refreshing a running job does not lose persisted events. — **met** (browser test reloads mid-run; persisted run events and Atlas runtime state survive, the stream reattaches by replay).
- Duplicate/reordered events do not duplicate log lines or regress state. — **met** (stream unit tests; contract tests resume a live stream mid-run against real Atlas with no duplicates).
- A terminated stream still leaves a correct historical run view. — **met** (terminal `close` stops all reconnects; the persisted events section and runtime tables remain the record, asserted after completion and after a further reload).
- **Gate:** user confirms Phase 5 start.

## Phase 5 — Domain pages and operational UX

### Work

- Replace all static arrays in Artifacts, Deliveries, Conversations, Usage, Audit, and Users.
  Trigger CRUD was completed in Phase 3.
- Add pagination, filters, empty states, loading states, and permission-aware actions.
- Use Atlas metrics for dashboard aggregates rather than counting only the current page.
- Add downloads and exports through Atlas endpoints.
- Keep Settings read-only until Atlas exposes safe settings APIs.

### Exit criteria

- Every listed page has a real API source or is explicitly marked as an unavailable Atlas capability. — **met** (2026-07-23): conversations/deliveries/audit/usage/users read Atlas; artifacts reads the global metadata-only listing opt-in finalized in Atlas `5c08ee3`; settings explicitly states the missing settings API and shows only real `/api/metrics` values.
- No UI claims a setting/action exists when Atlas has no endpoint for it. — **met**: no conversation edit/delete, no invite flow, no billing/quota, no settings mutations; evidence in `CHECKLIST.md`.
- **Gate:** user confirms Phase 6 start.

## Phase 6 — Security, resilience, and visual cleanup

### Work

- Fix hardcoded color classes and use design tokens.
- Remove credentials and sensitive payloads from logs/errors.
- Add request cancellation on route changes.
- Add bounded retries only for safe reads/streams.
- Add 401/403/404/409/429/5xx handling.
- Add keyboard and focus behavior for editor, dialogs, filters, and approval actions.
- Add audit-friendly confirmation for destructive actions.

### Exit criteria

- Security and accessibility checklist passes. — **met** (2026-07-21): see the Phase 6 section
  of `CHECKLIST.md` for the per-item evidence and the full command/exit-code table.
- Browser bundle contains no Atlas service token or worker token. — **met**: reproducible scan
  (`scripts/scan-client-bundle.mjs`) with a positive control, clean at this commit.
- All destructive actions have correct permission and confirmation behavior. — **met**: audit
  and fixes recorded in `CHECKLIST.md`; the optimistic-close dialogs were corrected, job
  cancellation gained its promised UI, and React Flow's confirmation-bypassing delete key was
  disabled.
- **Gate:** user confirms Phase 7 start.

## Phase 7 — Verification and release

### Work

- Run typecheck/build/lint and contract tests. — **met**; full results in `RELEASE_READINESS.md`.
- Test against a real local Atlas instance and at least one remote-like origin. — **met**; the
  remote-like suite uses a built Node server behind HTTPS and a separate private Atlas origin.
- Test reload, two tabs, expired auth, slow worker, worker offline, stream disconnect, duplicate event, and Atlas restart. — **met**; scenario-to-test matrix recorded in `RELEASE_READINESS.md`.
- Document deployment topology: frontend replicas are allowed; Atlas remains the single primary until backend scaling work lands. — **met** in the release runbook.

### Release gate

- All phase checklists checked.
- No generated file edited by hand.
- No unreviewed contract assumptions.
- **Production blocker:** the Atlas auth-token lifecycle (expiring login tokens, orphan `"dashboard login"` token cleanup, login rate limiting — see `ATLAS_LIMITATIONS.md`) is fixed in Atlas or explicitly risk-accepted for this release.
- No published history rewrite.
- User confirms release/commit step.

Phase 7 decision (2026-07-21): verification work completed against Atlas `595ef62`, where the
token-lifecycle blocker was still open. Atlas later closed that backend P0 in `82207f7`, but the
frontend has not adopted/requalified its additive contracts. Exact production origins and
secret-store selection also remain operator inputs. The current candidate remains suitable for
local/controlled demo use, not production shipment.

## Atlas `82207f7` adoption pass — Completed; production blocked

Authoritative execution plan: `ATLAS_82207F7_ADOPTION_PLAN.md`. This pass adopts:

- workflow-root `default_reply` with inheritance/override/allowlist/delivery coverage;
- expiring/capped session metadata, login Retry-After UX, and token lifecycle metadata;
- Atlas-atomic `expected_version` saves with local draft and layout preservation;
- workflow-run event cursor pages;
- SSE reconnect hints/keepalive activity;
- removal of the obsolete forced-close mutation transport workaround.

The pass is deliberately not a new backend or workflow executor. Atlas remains read-only for the
frontend task and remains the source of truth. All adoption slices and the full release matrix now
pass against `82207f7`; production remains blocked by the exact deployment and operational inputs
listed in `RELEASE_READINESS.md`.

## Global artifacts page — adopts Atlas `5c08ee3` (2026-07-23)

Atlas `c096cb8` added the first bounded, filterable `GET /api/artifacts` route. Atlas
`5c08ee3` finalizes the follow-up as a backward-compatible default plus metadata-only opt-in:
`GET /api/artifacts` keeps legacy `content`, while Flow calls `include_content=false` so Atlas
uses the upstream metadata SELECT. This slice replaces the `/artifacts` placeholder with the
real ledger through the standard layers:

- `atlasListArtifacts` (typed operation) → `listArtifactsFn` (RPC, `kind` validated at the
  trust boundary against `ARTIFACT_KINDS`) → `toArtifactListingView` → `artifactsQuery`
  (every Atlas filter in the query key).
- `artifacts.tsx`: Atlas-applied `kind`/`run_id`/`job_id`/`key` filters and limit chips in the
  URL, explicit loading/error/forbidden/empty states, run links for run-owned rows, and the same
  authenticated `file_ref` download fetch as run detail (refusals render in the page).
- `ArtifactView` is metadata-only, so global and run list caches cannot retain inline content.
  Opening Preview mounts a separate by-id query whose server view model is bounded to 32,000
  JavaScript string code units; this also gives standalone-job artifacts a real content action.
- The phase 5 contract test that proved `GET /api/artifacts` was a 404 now proves the new
  contract instead: windowed envelope with `total`/`limit`, viewer-readable, Atlas-applied
  filters, 400 on an unknown `kind`, 401 anonymous.
- Docs updated: `BACKEND_INTEGRATION.md` (endpoint + page), `ATLAS_LIMITATIONS.md` (listing
  limitation resolved; search/deletion still absent by design).
- **Gate:** user verifies `/artifacts` against a running Atlas >= `5c08ee3`; pre-route Atlas
  answers 404, while an Atlas that ignores the metadata opt-in and still carries `content` is a
  protocol error.

## Approval reminders and AI draft error UX (2026-08-12) — adopts Atlas PR #59

Atlas gained an approval SLA sweep and a test probe; this client gained the UI for
both, plus the ledger changes that make a reminder's fate visible.

- Run policy panel: an **Approval reminders** section writing
  `policy.approval_webhook_url` and `policy.approval_overdue_hours`, with the hours
  read back as an escalation ladder (the position in the list is the level Atlas
  sends, which nothing about `72, 168` says on its own), URL-shape validation at
  save, and **Send a test reminder** over
  `POST /api/workflows/{id}/test-approval-webhook`.
- Deliveries: an Event column and event filter chips derived from `payload.event`,
  and a `blocked` row's reason rendered in the document rather than in a tooltip.
- Run detail: a pending approval shows `overdue_level` as "Overdue reminder sent" /
  "Escalated to level N".
- Editor: `workflowAdvisories`, a non-blocking suggestion channel kept separate from
  validation. First rule — a worker that only re-reads an artifact to pick its own
  branch, where a `join` routes for free.
- AI draft errors: plain-language headline, Atlas's verbatim text behind a
  disclosure, covered by `tests/e2e/zz-ai-draft-error.spec.ts`.

Gate: `lint`, `format:check`, `typecheck`, `test`, `test:contract`, `scan:bundle`,
`build`, full Playwright suite. See `docs/CHECKLIST.md` for the acceptance list.

## Governance proof U0 — atlas-control-web retirement record (2026-12-01) — Completed, gate confirmed

Stage U0 of the Atlas governance-proof plan (`docs/plans/governance-proof-plan.md` §5 row U0 and
§9 in the Atlas repository). Docs only; no code, route or Atlas contract change.

Plan:

- Read the retired console read-only (`_archive/atlas-control-web`: `src/app.tsx`,
  `src/lib/api.ts`, `ARCHITECTURE.md`, `git log -2`) and list every capability it had.
- Compare each against flow-designer's routes and code as present, absent (plan §9
  disposition) or present-but-different.
- Check the four behaviors from its last local commit `4f39635` against flow-designer's code
  and tests. File real gaps in `ATLAS_LIMITATIONS.md` when they are Atlas's, otherwise as
  flow-designer follow-ups.
- Link the record from `PRODUCT.md` and `docs/README.md` without changing `PRODUCT.md`'s
  out-of-scope list (that is the owner's U5 decision).

Close-out:

- `docs/ATLAS_CONTROL_WEB_RETIREMENT.md` records the retirement facts, 31 capability rows and
  the `4f39635` checks. Role-gated reads, error surfacing and JSON input validation are present;
  draft-vs-active is present except the trigger-fire notice. Four flow-designer follow-ups
  (F1–F4) are filed in the record; none is an Atlas limitation, so `ATLAS_LIMITATIONS.md` is
  unchanged. None is scheduled.
- `BACKEND_INTEGRATION.md` records the contract run against Atlas `5cdb931`, which
  landed on Atlas `main` as `a57ebe0` (#64) with an identical `atlas/` tree. G1 adoption stays with U1 and U2; U2 also
  needs G4.
- Ticked later in the Atlas repository by its own agent (#67, `fee06b9`): plan §5 row U0, the
  plan §9 row for `4f39635`, one `PROGRESS.md` row and one `CHANGELOG.md` entry.
- Doc drift found: `docs/README.md` said run file uploads and pack import/export were
  API-only; corrected here because this change links the record from that file. Not fixed
  here: the troubleshooting row in both web user guides (`web-user-guide-en.md:689`,
  `web-user-guide-th.md:671`) still says attaching a file to a run is API-only.
- **Gate:** confirmed by the owner on 2026-12-01. U1 may start; U2 still needs G4.

## Governance proof U1 — approver inbox (2026-12-01) — Completed, gate confirmed

Stage U1 of the Atlas governance-proof plan (§5 row U1, ADR 0003), verified against Atlas
`5cdb931` (on Atlas `main` as `a57ebe0`). Plan and decisions: `APPROVER_INBOX_PLAN.md`.

- `approver` joins `ATLAS_ROLES` and the role labels; navigation offers **Approvals** to admin,
  operator and approver (`src/lib/nav-access.ts`, UX only).
- `/approvals` lists `eligible=me` pending gates as phone-first cards with confirmed decisions
  and Atlas's receipt afterwards. An Atlas before G1 ignores the filter, and the page says
  every pending approval is listed.
- Run detail shows decision receipts and the trigger receipt and marks unstaffed gates from
  `approval_unstaffed` events. It asks `eligible=me` for the run's gates, so a gate the user
  may not decide shows why instead of buttons, and an admin gets the reasoned override there. Decision controls moved to
  `components/atlas/approval-actions.tsx` and `run-actions.tsx` so both pages share them.
- Not in U1: the gate inspector's `approvers` editor, Fleet `gate_required` and unguarded-node
  errors (U2, which also needs G4).
- Ticked later in the Atlas repository by its own agent (#67, `fee06b9`): plan §5 row U1, one
  `PROGRESS.md` row and one `CHANGELOG.md` entry.
- **Gate:** confirmed by the owner on 2026-12-01. U2 still needs Atlas G4.

## Governance proof U2 — adopt G1 + G4 (2026-12-02) — Completed, gate confirmed

Stage U2 of the Atlas governance-proof plan (§5 row U2, ADR 0003, ADR 0004), verified against
Atlas `163a943` (main; G1 and G4 merged, ADR 0004 decisions 12 and 13). Branch
`feat/u2-adopt-g1-g4`, from `main` at `f4102ab` (U1 is merged). Contract details:
`BACKEND_INTEGRATION.md`, "Gate-required workers (U2, Atlas G4 `163a943`)".

- The gate inspector edits `approvers` (roles, users one per line, exclude the requester) in
  place of the old "no approver" notice; the no-timeout note stays.
- Users already offered `approver` since U1; U2 adds its e2e.
- Fleet shows `gate_required` and lets an admin set or clear it behind a confirmation.
- `403 worker_gate_required` is a new error kind, `gate_required`, so no surface calls it a
  role problem. `400 workflow_worker_gate_required` and `400 invalid_gate_approvers` keep kind
  `validation` with a code and copy per `reason`, anchored to the node in the editor, and AI
  help shows that copy instead of "simplify your description".
- Run detail explains `worker_gate_required` and `worker_gate_required_recovery_replay` on a
  node, for the exact code only. Job detail is left as it was: Atlas's raw code shows there.
- Decision 12: the Fire confirmation says the firer becomes the run's requester; the trigger
  creator stays provenance. No contract fixture assumed `system:trigger` for an API fire.
- Saves keep stale workflows demotable. Unchanged graph and policy are omitted from the PUT, a
  status-only demotion is Atlas's status-only PUT, and the editor compares gate
  selectors by meaning, so a reverted edit is not a change.
- Atlas checkout: `../atlas-control-plane-g4`, a `git archive` export of `163a943` read through
  the frozen `atlas-control-plane-g1` worktree. The parallel run kept `atlas-control-plane`
  untouched.
- Ticked later in the Atlas repository by its own agent (#68, `a0d741a`): plan §5 row U2, one
  `PROGRESS.md` row and one `CHANGELOG.md` entry.
- Not covered by a test at the time: the recovery-replay code reached for real (it needs a
  paused failure; its copy is unit-tested). Closed later; see "Test-gap close-out" below.
- **Gate:** confirmed by the owner on 2026-12-02. The clean-editor lost-update bug found in
  review (older than U2) was fixed afterwards on `fix/editor-stale-expected-version`, with the
  owner's go-ahead: a clean editor no longer adopts a newer server version it is not showing.

## Retirement follow-ups and the editor lost-update fix (2026-12-02) — Completed, gate confirmed

The owner approved the U0 follow-ups and the fix of the lost-update bug found in U2's review.
Verified against Atlas `163a943`.

- `fix/editor-stale-expected-version` (from `main` `653b27c`): a clean editor no longer adopts a
  newer server version it is not showing, so a save from a stale canvas gets Atlas's 409
  instead of silently overwriting another tab's save.
- `feat/u0-followups` (from that branch):
  - F1: a fire says "Run started" with a link, or "No run started" with the reason, read from
    Atlas's fire result.
  - F2: job detail streams a running job, shows its handoff and callback deadline, and links
    its artifacts.
  - F4: a trigger's **History** lists its latest 50 events.
  - The guides' troubleshooting rows no longer call run file upload API-only.
- F3: after the owner chose "alongside", `/workflows` offers Atlas's built-in templates next to
  the client examples (`feat/u0-f3-atlas-templates`).
- Seen in review (older than this work) and fixed afterwards on `fix/trigger-dialog-focus`:
  the trigger create, edit, fire and delete dialogs all dropped keyboard focus to `<body>` on
  close. Each opener is now captured and focused again from Radix's `onCloseAutoFocus`, and
  when the opener has left the page (a deleted row) focus goes to "New trigger". Seen and left
  as found at the time, then fixed on `fix/a11y-focus-fallback-and-fire-reason` at the owner's
  request: the run-action confirmations (`run-actions.tsx`), the delete fallbacks on Users,
  Fleet and Workspaces, and the disabled Fire and run-action buttons' `title=` reasons.
- **Gate:** confirmed by the owner on 2026-12-02 (F1, F2, F4, the lost update). F3 followed
  separately; see its checklist section.

## Test-gap close-out: recovery replay and the live-spec flake (2026-12-02) — Completed, gate confirmed

Open item 4 of the governance-proof handover. Branch `test/live-hold-and-recovery-replay`, from
`main` `a36d4d8`, verified against Atlas `163a943`. Test and fixture changes only; no product
code changed.

- `worker_gate_required_recovery_replay` is now reached for real. A contract case approves a
  guarded step on a gate-required stub worker, pauses the run while the step's job is held, lets
  the job fail on the paused run, and resumes. Atlas keeps the visit's first attempt, refuses the
  second before dispatch, and writes the code on the node; run detail's copy for it is checked
  there too.
- The thClaws stub gains `hold`: the stream stays open until the test calls `release()`, with an
  SSE comment every 10 s so Atlas does not time it out. `holding()` says when a request has
  really reached the hold.
- `zz-live` and `zz-jobs-live` stop racing the stub. Every case that must see a running job holds
  it and releases only once the stub holds the request; `zz-live` also releases after each test.
  Before, a fixed 6–12 s stream could finish before a slow page saw it running.
- The quiet-stream case stalls 20 s instead of 25 s, to stay clear of Atlas's 30 s limit.
- e2e on macOS starts `caffeinate -i -s` for the length of the run, so an idle Mac no longer
  sleeps mid-run. Closing the lid still does.
- Found on the way, recorded in `ATLAS_LIMITATIONS.md` (P2): Atlas fails a worker stream that is
  silent for 30 s, because CPython will not read a socket again after a read timeout.
- Not changed, reported to the owner: the quiet-stream case's `not.toHaveText(/stale/)` passes
  on its first look, so it never proved the keepalive. Making it real would expose a possible
  up-to-0.4 s "stale" flicker: Atlas checks its 15 s heartbeat every 0.4 s, and the client's
  stale threshold is also 15 s. Not observed in one 29 s probe. Fixed afterwards on
  `fix/stream-stale-threshold` at the owner's request, where a real check did observe it.
- **Gate:** confirmed by the owner on 2026-12-02.

## Stream stale threshold (2026-12-02) — Completed, gate confirmed

The owner asked for a 30 s stale threshold (two Atlas heartbeats, below the 45 s reconnect).
Branch `fix/stream-stale-threshold`, from `main` `79733a9`, verified against Atlas `163a943`.

- `IDLE_STALE_MS` goes from 15 s to 30 s. Atlas checks its 15 s heartbeat on a 0.4 s loop, so
  keepalives land just over 15 s apart; at exactly 15 s the pill flashed "stale" on a healthy
  quiet stream, and because the pill is `role="status"` a screen reader would announce it.
- The quiet-stream e2e is now a real check. It holds the job for 35 s, records every text the
  pill shows with a `MutationObserver`, and asserts none was "stale". With the old 15 s
  threshold it failed 2 of 2 runs, so the flash was real, not theoretical.
- The stream unit test now feeds keepalives 15.4 s apart and expects no stale and no reconnect.
- Docs: `BACKEND_INTEGRATION.md` states both thresholds and corrects the keepalive wording (it
  is sent about every 15 s, events or not). The dated `RELEASE_READINESS.md` and the Phase 4
  checklist row about a 25 s "stale" browser test gain a note instead of being rewritten.
- **Gate:** confirmed by the owner on 2026-12-02.

## Governance proof U5 — minimal "send a test job" (2026-12-02) — Cut by the owner

U5 would have let a `jobs.run` holder send one ad-hoc job. On 2026-12-02 the owner cut it.
`PRODUCT.md` keeps ad-hoc job composition out of scope, and flow-designer still sends no ad-hoc
job (so Atlas G4's `403 worker_gate_required` on `POST /api/jobs` stays unreachable from here).
No code changed.

## Atlas `4ffc61e` update (2026-12-03) — Completed, gate confirmed

Atlas `main` moved to `4ffc61e`: #68 (`a0d741a`, E2 harness and the U2 record) and #69 (the
`iter_sse` idle-error fix flow-designer reported). Docs only on branch
`docs/atlas-4ffc61e-update`; Atlas read from `../atlas-control-plane-4ffc61e`, a `git archive`
export through the frozen `-g1` worktree.

- `ATLAS_LIMITATIONS.md`: the silent-stream entry is struck through. Atlas fixed the error text;
  a job still fails after one request timeout of silence, by design.
- The open "tick in the Atlas repository" items for U0, U1 and U2 are closed. Atlas recorded
  them in #67 and #68; the plan §5 rows, the §9 row, `PROGRESS.md` and `CHANGELOG.md` were
  checked at `4ffc61e`.
- `test:contract` against `4ffc61e`: 202 passed, 3 skipped. No code changed, so the rest of the
  gate was not re-run.
- U3 still waits for Atlas's `scripts/demo_stack.py` and `scripts/check_demo_stack.py`.
- **Gate:** confirmed by the owner on 2026-12-03.

## Governance proof U3 — demo stack runbook (2026-12-03) — Completed, gate confirmed

Atlas landed `scripts/demo_stack.py` and `scripts/check_demo_stack.py` at `c36e9c5` (#70). This
is the flow-designer half: `docs/runbooks/demo-stack.md`, on branch
`docs/u3-demo-stack-runbook`. Atlas was read from `../atlas-control-plane-c36e9c5`, a `git
archive` export through the frozen `-g1` worktree.

- The runbook was written after running the real script on port 8787, with `bun run dev`
  against it, and walking every step in the browser. Checked:
  - choose (approve) and choose (reject for revision)
  - a plain Reject, which fails the run
  - a second run from **Run live test**
  - the manual trigger's `failed` event
  - port in use, and `--port 0`
  - Ctrl+C cleanup, and sign-in after a restart
  - not run: pointing flow-designer at a `--port 0` stack, and `bun run dev --host 127.0.0.1`
- `check_demo_stack.py` calls `git status` on the Atlas root, so it cannot run from an archive
  export. It is Atlas's own check.
- Doc fixes found on the way:
  - `.env.example` and the EN/TH guides said local dev opens `http://localhost:3000`.
    `bun run dev` serves on 8080 unless that port is taken.
  - `.env.example` and `CONFIGURATION.md` said `PUBLIC_ORIGIN` drives absolute redirects; it
    does not. In a browser the CSRF check uses `Sec-Fetch-Site`, and `PUBLIC_ORIGIN` is the
    fallback origin and sets the cookie's `Secure` flag.
  - `BACKEND_INTEGRATION.md`'s role list now names `approver`.
- Seen and documented, not changed: the pack's gate names no `approvers`, so the account that
  started a run can decide it, and the manual trigger cannot start a run because Fire sends no
  input.
- **Gate:** confirmed by the owner on 2026-12-03.

## Trigger Fire sends the run input (2026-12-03) — Completed, gate confirmed

Found while writing the U3 runbook: the triggers page's Fire dialog always sent `payload: {}`.
Atlas starts a fired run with the payload as its input, so a workflow whose interface requires a
field (the demo pack's "Citizen complaint intake", for one) could never be fired from
flow-designer. The U3 report called this a pack limitation; it was this client's bug. Branch
`fix/trigger-fire-input`, verified against Atlas `c36e9c5`.

- The Fire dialog has a **Run input JSON** field. It starts from the workflow's v1
  `interface.sample_input` (read with `editableWorkflowQuery`, seeded once after that read
  settles), or `{}` with the reason when there is none or it cannot be read.
- The input must be a JSON object and, when the page can read a v1 `input_schema`, pass the same
  local check Run live test uses. Atlas stays the authority.
- A workflow that is not Active gets a warning, tied to the Fire button with
  `aria-describedby`. It does not block the fire.
- A ref latch makes one confirmation one fire. The dialog scrolls inside short viewports.
- The dialog copy no longer claims Atlas has no idempotency key (it accepts `dedupe_key`; this
  page sends none). The Draft refusal copy names the control by its label, "Run live test".
- The unused `workflowQuery` and `getWorkflowFn` were removed; `workflowQuery` shared the
  editor's `workflowDetail` cache key with a different shape.
- Docs: the EN/TH guides, `BACKEND_INTEGRATION.md` (new "Trigger fire input" section) and the
  demo runbook, where firing the manual trigger is now step 5 instead of a "does not work" item.
- **Gate:** confirmed by the owner on 2026-12-03.

## Demo gate separation of duties (2026-12-03) — Completed, gate confirmed

Atlas `659174f` (#72) answered two U3 asks. Its demo stack now sets the stored copy of the demo
gate's `approvers` to `{"roles": ["approver"], "exclude_requester": true}` (the bundled pack is
unchanged), and `check_demo_stack.py` runs from a `git archive` export. Atlas told us our
runbook still described the old gate. Docs only, on branch `docs/demo-gate-approvers`; Atlas was
read from `../atlas-control-plane-659174f`.

- The runbook now needs Atlas `659174f` or later. `demo-approver` is the only eligible
  approver; the account that started a run, or fired the trigger that started it, never decides
  that run's gate, admin included. `demo-admin` can override, with an audited reason, only a run
  someone else started.
- Checked in Atlas's source and on its demo stack. Two rules were read in source but not
  clicked: an admin override succeeding on someone else's run, and a fire's requester.
- Atlas found no text of its own calling the manual trigger a pack limitation, so the earlier
  retraction ask needs nothing from Atlas.
- Seen on the demo, already known as `ATLAS_LIMITATIONS.md` P3: on a run an admin started,
  flow-designer still offers **Admin override…**, because Atlas never returns a run's requester.
  The dialog warns that Atlas refuses a requester's override, and shows "Not allowed" when it
  does.
- **Gate:** confirmed by the owner on 2026-12-04.
