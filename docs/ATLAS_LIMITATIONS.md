# Atlas limitations and future backend backlog

This document records limitations that belong to Atlas Control Plane, not to the frontend. The frontend must mitigate them where possible without creating a second source of truth.

## Current limitations

### P2 — Workflow pack export omits `default_reply`

Atlas `15c4876aa4f86e109a3cc52d6a299f46791053a2` leaves a workflow's `default_reply` out of
`export_pack`. Import therefore creates the workflow with Atlas's empty default-reply value. The
flow-designer pack UI surfaces this sentence next to **Export pack** and does not try to
compensate or rewrite the bundle.

Backend follow-up:

- Include `default_reply` in the Atlas pack format in a future backwards-compatible pack-schema
  revision, with contract coverage for export/import and signature canonicalisation.

### P0 — Single-node persistence and runtime

Atlas currently uses SQLite persistence with an in-process lock and WAL connection setup in `atlas/db.py`. The HTTP server is threaded and workflow/job execution uses in-process background threads. This is suitable for a single active Atlas instance, but it is not a transparent active-active cluster.

Consequences:

- Do not run multiple Atlas writers against independent databases behind a load balancer.
- A shared network filesystem is not a substitute for a database cluster.
- There is no native read-replica/failover contract for live run state.
- Runtime ownership and recovery are local to an Atlas process.

Frontend mitigation:

- Treat Atlas as one primary origin.
- Cache reads with TanStack Query and use bounded pagination.
- Avoid polling every page aggressively.
- Use Atlas metrics for aggregates.
- Reconnect streams and refetch authoritative state after a disconnect.

Backend follow-up:

- Define a database abstraction and migrate durable state to a server database when required.
- Add distributed leases/ownership for workflow runners and callback/delivery workers.
- Separate durable event storage from ephemeral stream transport.
- Add a tested leader election or queue consumer model.

### P1 — Event streaming remains asymmetric and per-client

At Atlas `82207f7`, the only live stream remains per-**job**. It now sends `retry: 3000` and an
unsequenced `: keepalive` comment every 15 seconds, in addition to the exclusive `after=<seq>`
replay cursor and terminal `event: close`. Workflow-**run** events remain persisted JSON rather
than SSE, but now support `after`/`next_after`/`has_more` cursor pages. There is still no unified
live stream for a whole workflow graph.

**Found while implementing Phase 4 (2026-07-21):** the job stream costs Atlas one handler
thread _per connected client_ for the stream's whole lifetime, and each such thread polls
SQLite every 0.4 s (`atlas/app.py:948-977`: a `while True` over `get_job_events_after` with
`time.sleep(0.4)`). There is no shared fan-out — ten open browser tabs on one job are ten
threads running ten identical queries. The 0.4 s poll is also the stream's latency floor.

Frontend mitigation:

- Subscribe to per-job streams (per runtime-node `job_id`) for text/output.
- Refetch run detail after state-changing events; count keepalive comments as transport activity
  without rendering or advancing event sequence.
- Show a reconnecting/gap state instead of claiming complete live history.
- Bound concurrent streams per page (the run detail page holds at most 4) and close every
  stream on unmount and on terminal `close`, so abandoned tabs never pin Atlas threads. The
  same-origin proxy route propagates a browser disconnect to Atlas as an upstream abort.

Backend follow-up:

- Add a versioned unified run-event stream with sequence, replay, heartbeat, and terminal
  semantics if the per-job + cursor-history model no longer scales.
- Replace the per-client SQLite polling thread with shared fan-out/backpressure controls.

### P1 — No explicit API version namespace

The current contract uses `/api/...` routes and an OpenAPI document rather than a versioned URL namespace. A backend change can therefore break the UI if response fields or state names change silently.

Frontend mitigation:

- Centralize all calls in `atlas-api.server.ts`.
- Keep mappers at the boundary.
- Pin the Atlas commit/version tested in release notes.
- Add contract fixtures and fail closed on unsupported graph/node states.

Backend follow-up:

- Publish compatibility policy and schema version headers.
- Version breaking API changes.
- Expose the Atlas build/schema version in `/api/health` or a safe metadata endpoint.

### P1 — Multi-tenancy boundary is not a frontend concern

The current Atlas architecture describes the instance as the tenant and does not make a pooled multi-tenant database boundary the UI can enforce by itself.

Frontend mitigation:

- Do not add a fake `tenant_id` to UI-only models.
- Display the current Atlas instance identity.
- Do not claim cross-tenant isolation.

Backend follow-up:

- Decide instance-per-tenant versus pooled multi-tenancy.
- Add tenant-scoped authorization, audit, quotas, and tests before exposing shared hosting.

### P1 — Worker contract evolution

The worker contract documents outstanding needs such as a capabilities endpoint and protocol/schema version. Worker status, model catalog, event names, and cancellation semantics can evolve.

Frontend mitigation:

- Render unknown capabilities/events safely.
- Use Atlas-provided capability snapshots.
- Do not hardcode model lists or assume every worker supports every node.

Backend follow-up:

- Add a versioned capabilities contract.
- Add native job status/cancel and stream resume where supported.
- Surface worker compatibility warnings in API responses.

### P1 — Backpressure and event volume

Long-running jobs can produce large event histories. A frontend cannot solve unbounded backend retention or write pressure.

Frontend mitigation:

- Window/virtualize logs.
- Fetch history in pages.
- Throttle UI updates while preserving event sequence.
- Avoid refetching dashboard aggregates for every text event.

Backend follow-up:

- Define retention/compaction rules.
- Add event pagination by sequence.
- Add stream backpressure and per-client limits.
- Consider a dedicated event broker for high-volume deployments.

### P2 — Settings and operational configuration surface

The UI scaffold has a Settings page, but a complete safe Atlas settings API is not established for every displayed value.

Frontend mitigation:

- Keep unavailable values read-only or mark them unavailable.
- Never create a fake local settings store that implies it controls Atlas.

Backend follow-up:

- Publish safe read-only configuration metadata.
- Add authenticated, audited mutation endpoints for settings that are intended to be operator-controlled.

## Resolved in Atlas `82207f7`; adopted by flow-designer

These entries are no longer backend gaps. flow-designer adopted both on 2026-07-21 (commits
`6619542`, `ef83d08`, `701027d`, `8671e08`) and the full matrix passes against the new Atlas
target; see `RELEASE_READINESS.md`. The adoption lists below are kept as the record of what
changed.

### Auth token lifecycle

The backend P0 recorded against `595ef62` is fixed by Atlas commit `60d4190`, present in
`82207f7`:

- migration 014 adds immutable token `purpose` and nullable `expires_at`, identifies/revokes
  auditable legacy login sessions, and leaves unknown legacy integration tokens for operator
  review rather than guessing from a mutable name;
- dashboard sessions expire after 8 hours by default and are capped at five active sessions per
  user in one transaction;
- authentication rejects and soft-revokes expired tokens;
- login has a bounded pre-PBKDF2 limiter keyed by normalized username + direct peer IP and
  returns 429 with `Retry-After`;
- API token metadata exposes purpose/expiry without exposing the hash or raw token.

Atlas's hermetic gate completed GREEN at `82207f7`. The old flow-designer contract suite also
passes 136 + 3 skipped, proving backward compatibility but not adoption of the new behavior.

Frontend adoption (done in `ef83d08`, requalified in `RELEASE_READINESS.md`):

- session metadata, expiry warning, session-cap outcomes, real Retry-After countdown, and token
  lifecycle fields are adopted and validated;
- the full release matrix was rerun and a new production decision recorded.

Still operator-owned at deployment:

- align `SESSION_MAX_AGE` with Atlas's `ATLAS_SESSION_TOKEN_TTL_SECONDS`;
- retain a reverse-proxy login limit as defense in depth.

### Rejected-body connection desync

**Found during Phase 1 implementation (2026-07-20) and reproduced against Atlas `595ef62`.** This is a new finding, not carried over from Phase 0.

Atlas advertises HTTP/1.1 with keep-alive (`protocol_version = "HTTP/1.1"`, `atlas/app.py:156`) but rejects unauthorized and forbidden requests **before reading the request body** (`atlas/app.py:237-242`). The undrained body stays in the socket, so the next request reused on that connection is parsed starting at the leftover bytes. Its request line becomes something like `{}POST /api/auth/login`, and Python's `BaseHTTPRequestHandler` answers **501 "Unsupported method"** with an **HTML** body — no `{"error": ...}` envelope.

The damage lands on the _wrong_ request: the rejected POST returns a correct 401, and an unrelated later request on the pooled connection fails instead. Observed rate in a plain sequence of `POST /api/auth/logout` (401) followed by `POST /api/auth/login`: roughly two failures in five iterations under Node's default connection pooling.

Related: because `do_PATCH`/`do_HEAD` are not defined either, any `PATCH` or `HEAD` to `/api/*` also returns a 501 HTML body rather than the JSON error envelope.

Atlas commit `ffe96c5`, present in `82207f7`, tracks whether a request body was consumed and
closes the connection on every unread-body rejection/success path. It also supplies explicit
`HEAD` behavior and JSON `405`/`Allow` handling for unsupported methods. The Atlas gate mutation
locks the rejection path.

Frontend adoption (done in `6619542`):

- flow-designer's forced `Connection: close` on POST/PUT and its stale comments are removed.
- The client validates `content-type` before parsing, so a 501 HTML page is normalised to an `AtlasError` rather than crashing a JSON parse.
- Keep and reinterpret `tests/contract/auth.contract.test.ts` as proof that repeated rejected
  POSTs succeed **without** the client workaround.

## Current limitations (continued)

### P1 — No general mutation idempotency; workflow concurrency is resolved

No mutation endpoint accepts a general caller `Idempotency-Key`, `ETag`, or `If-Match`.
However Atlas `6c49aab` adds workflow-specific optimistic concurrency: PUT may carry
`expected_version`; a matching write increments `version` exactly once and a stale write gets 409. Legacy unconditional PUT remains last-writer-wins for old clients.

Frontend mitigation:

- Disable duplicate submits; treat `409` as a conflict.
- Send `expected_version` for editor saves, retain the local draft on 409, and never combine it
  with client-selected `version`.
- Do not fabricate an idempotency guarantee the backend does not provide.

Backend follow-up:

- Add caller-supplied `Idempotency-Key` for non-idempotent POSTs.
- Extend conditional-write contracts to other shared mutable resources if concurrent editing
  becomes a demonstrated problem.

### P1 — Pagination and aggregate contracts are limit-only

Most list endpoints take `?limit` only and return no total/count. Atlas `d4bec5b` makes workflow
run events the exception: `after` is an exclusive sequence cursor and the response includes
`next_after` and exact `has_more`. Aggregate counts remain at `/api/metrics` and `/api/usage`.

Frontend mitigation:

- Treat lists as a bounded most-recent window, not true pagination; do not imply "page 2" the backend cannot serve.
- Page workflow-run events forward by `next_after`, dedupe by sequence, and render a bounded
  window.
- Use `/api/metrics` and `/api/usage` for headline totals.

Backend follow-up:

- Add a consistent pagination contract (cursor or offset + total) across list endpoints.

### P1 — No time-windowed aggregate is reachable by a `read` role

Found while wiring the Phase 2 dashboard. `/api/metrics` is the only aggregate endpoint the `read` permission reaches (`atlas/app.py:1195`), and every figure in it is a lifetime `COUNT(*)`/`SUM` over the whole table (`atlas/db.py:753-786`) — there is no "last 24 hours" variant, no per-workflow success rate, and no `runs_24h` on a workflow definition. The only time-bounded aggregate is `GET /api/usage?from=&to=`, which requires `audit.read` (`atlas/app.py:1189-1190`) and is therefore unavailable to `operator` and `viewer` — the two roles most likely to be watching a dashboard.

Frontend mitigation:

- Show lifetime totals and label them as such. The scaffold's hardcoded "98.1% success · 24h" card was removed rather than re-derived, and the dashboard states that Atlas provides no 24-hour aggregate to this role.
- Never compute a headline rate from the rows a bounded list request happened to return; that is a page total presented as a fleet total.

Backend follow-up:

- Add windowed run/job aggregates (success rate, throughput, p50/p95 duration) to `/api/metrics`, reachable with `read`.
- Consider per-definition counters on `GET /api/workflows` so a workflow list can show activity without N extra requests.

### P1 — List endpoints have no state or entity filters

Confirmed: `GET /api/jobs` accepts `limit` and nothing else (`atlas/db.py:2605-2618`), and `GET /api/workflow-runs` accepts `limit` plus `workflow_definition_id` only (`atlas/db.py:1176-1185`). There is no `state`, `worker_id`, `workspace_id`, `conversation_id`, or time-range filter on either.

Consequence: any state filter is necessarily applied to the window already returned. "No failed jobs" then means "none in the newest N", which is a materially different claim.

Frontend mitigation:

- Apply state filters client-side over the fetched window and say so in the UI, so an empty table is not read as "no such rows exist".
- Push `workflow_definition_id` down to Atlas, since that one filter is real.

Backend follow-up:

- Add `state` and time-range filters to the job and run list endpoints, and a total or `has_more` so a filtered empty result is unambiguous.

### P1 — Run list rows carry the whole graph snapshot

Confirmed: `list_workflow_runs` is `SELECT *` (`atlas/db.py:1178`, `1181`), and migration 004 added `graph_snapshot`/`policy_snapshot` to the row (`atlas/db.py:504-511`). Every list row therefore carries a full copy of the workflow graph the run started on — fields the Atlas OpenAPI `WorkflowRun` schema does not even list. A 500-row window can be several megabytes of graph JSON for a table that renders none of it.

Frontend mitigation:

- Map runs server-side and drop both snapshots before the response crosses to the browser (`toRunView`). The run detail page reads the snapshot-free view too; nothing in Phase 2 needs the snapshot.

Backend follow-up:

- Select explicit columns for the list route, or gate the snapshots behind an opt-in query parameter.

### P2 — Run detail truncates approvals silently at 100

Confirmed: `GET /api/workflow-runs/{id}` calls `list_approvals(run_id=…)` positionally, so the default `limit=100` applies (`atlas/app.py:671`, `atlas/db.py:1396-1413`). A run with more than 100 approvals returns only the newest 100, with no total and no truncation flag. The embedded `nodes` and `edges` have no limit at all, so the inconsistency is easy to miss.

Frontend mitigation:

- Treat exactly 100 approvals as "may be truncated" and say so; it is the only signal available, and it is genuinely ambiguous.

Backend follow-up:

- Accept a `limit` on the run detail route, or return a total alongside the embedded list.

### P2 — By-id and list responses have different shapes for the same entity

Confirmed for two entities: `GET /api/workspaces` joins `workers.name`/`workers.status` onto each row (`atlas/db.py:2202-2212`) while `GET /api/workspaces/{id}` is a plain `SELECT *` (`atlas/db.py:2197-2200`); `GET /api/jobs` joins `worker_name`/`workspace_key` (`atlas/db.py:2605-2618`) while `GET /api/jobs/{id}` does not (`atlas/db.py:2600-2603`). The Atlas OpenAPI document models each entity with a single schema, so the asymmetry is invisible from the spec alone.

Frontend mitigation:

- Type the two shapes separately and map them separately. The job detail pane reports a null worker name rather than borrowing one from a stale list row, which would display data Atlas never sent.

Backend follow-up:

- Make the by-id routes return the same joined shape as their list counterparts, or document the difference in the OpenAPI schema.

### P1 — Artifact storage and retention

Confirmed: artifact content is stored inline in the SQLite `artifacts.content` column for text/json/markdown/summary/decision kinds; only `file_ref` artifacts point to bytes in a flat local upload directory (`atlas/db.py`; `atlas/app.py` upload path). There is no S3/object storage (stdlib-only, no dependency manifest). Retention exists only as a manual operator CLI, `atlas admin purge-artifacts --older-than-days N` — no automatic/scheduled policy, compaction, or size cap.

Frontend mitigation:

- Download through Atlas authorization; never guess storage paths.
- Do not assume unlimited history; page artifact/event lists.

Backend follow-up:

- Move large/binary artifacts to object storage; add automatic retention/compaction and size caps.

### P2 — Build/schema metadata present, readiness probe absent

Confirmed: version/schema metadata IS exposed — `GET /healthz` returns `{ ok, service, version }` and `GET /api/metrics` includes `version` and `schema_version`. But `GET /api/health` is shallow (`{ ok, service, db, workers }`, no version/schema), and `/healthz` is liveness-only (always ok while the process runs); there is no dependency-gated readiness probe.

Frontend mitigation:

- Pin and display the tested Atlas commit/version (from `/api/metrics`).
- Do not treat `/healthz` as readiness.

Backend follow-up:

- Add a dependency-gated readiness endpoint and expose build/schema/API version consistently.

### P2 — Operational observability is minimal

Confirmed: structured request logging is opt-in via `ATLAS_REQUEST_LOG` (off by default; query strings deliberately omitted so `?token=` is not logged); modules use stdlib `logging` with no configured pipeline; `/api/metrics` is a JSON counter snapshot, not Prometheus exposition; and there is no tracing (no OpenTelemetry).

Frontend mitigation:

- Do not rely on backend traces for UI diagnostics; keep client-side error/latency instrumentation self-contained and privacy-safe.

Backend follow-up:

- Add structured logging, a metrics/exposition endpoint, and request tracing/correlation IDs.

### P2 — No workflow layout persistence endpoint

Confirmed: Atlas stores the semantic graph only, and the visual-builder spec keeps layout separate (`docs/specs/workflow-visual-builder-spec-en.md` §13). There is no Atlas endpoint to persist node positions/viewport.

Frontend mitigation:

- Store layout locally (localStorage), keyed by workflow id + graph version, with an auto-layout fallback.
- Do not claim cross-device/user layout synchronization.

Backend follow-up:

- If shared layout across users/devices is required, add a layout persistence capability in Atlas, kept separate from the semantic graph JSON.

### P1 — Workflow validation reports one problem at a time, as prose

Confirmed: every rule in `validate_workflow_graph`, `validate_workflow_references`, and
`validate_workflow_policy` raises a bare `ValueError`, which the dispatcher turns into
`{"error": "<one sentence>"}` with status 400 (`atlas/app.py:250-251`). There is no error list,
no field path, and no machine-readable code — so a graph with five problems takes five round
trips to fix, and the client cannot tell which node a message is about except by reading it.

Frontend mitigation:

- Validate locally against the same rule set before saving, so the user sees every problem at
  once with each one anchored to its node, edge, or policy field.
- Parse the subject back out of Atlas's sentence (`mapAtlasValidationMessage`) for the checks
  only Atlas can do, and fall back to a graph-level message rather than guessing.

Backend follow-up:

- Return a list of `{code, message, path}` from `/validate` (and from create/update rejections)
  instead of the first exception.

### ~~P1 — A manager prompt does not substitute `{input.*}`, but the docs say it does~~ — RESOLVED in Atlas `57be15f` (requalified for Milestone C at `15c4876`)

**Confirmed at Atlas `4b837cc` by reading the executable path, not the specs; resolved by the
backend follow-up below.** `_prepare_worker_node_payload` (`atlas/workflows.py:1614-1618`)
branched on node type: a **worker** node's prompt went through `render_prompt`, which applies
`_FIELD_RE` and resolves `input`, `artifact`, `run`, `node`, and `job`. A **manager** node's did
not — it went to `_manager_prompt` (`atlas/workflows.py:2199`), which took `node["prompt"]`
verbatim, appended the `manager_decision_v1` instruction and a JSON context of
`{graph, current_node, artifacts, counters, policy}`, and never touched `_FIELD_RE`. There was no
`input` in that context at all, so `{input.x}` in a manager prompt was neither substituted nor an
error: the eight literal characters were sent to the model, and supplying a value for that path
changed nothing — while Atlas's own `docs/concepts-*.md` and
`docs/specs/workflow-visual-builder-spec-*.md` described manager substitution, so the published
contract and the implementation disagreed.

**Resolution (Atlas `57be15f`, part of the Milestone B `workflow.interface` work):**
`_manager_prompt` (now `atlas/workflows.py:2249`) renders through `render_prompt` first, exactly
like a worker's prompt, before appending the fixed `manager_decision_v1` instruction and JSON
context. A manager's `{input.x}` is now substituted and fail-closed on an unresolved path exactly
like a worker's — proven at the wire level (the actual `/agent/run` body a stub worker received)
in `tests/e2e/zz-live.spec.ts`, "a manager prompt substitutes {input.*}, proven from the wire".
The JSON context Atlas appends afterward legitimately still carries the node's stored, unrendered
`prompt` field verbatim as *data\* — that is a dump of the graph/node definition, not a second
rendering pass, and is not itself evidence against substitution.

Frontend adoption (Milestone C, requalified against Atlas `15c4876`):

- `observeWorkflowContract` (`src/lib/workflow-run-contract.ts`) now treats a worker's and a
  manager's `{input.*}` reference identically: both contribute to `inputPaths`
  (`referencedByStartNode` blocks preflight when that node is the graph's start, warns otherwise).
  The old always-advisory `managerReferences` bucket and its
  `manager_placeholder_not_substituted` diagnostic are gone — there is no longer a manager-only
  case to carry separately.
- Test Run's Observed-mode preflight blocks on a start-node manager reference the same way it
  blocks on a start-node worker reference (previously it never blocked on a manager-only
  reference, which is now the wrong behaviour and would be a false negative).
- A declared `interface` (also Milestone C) makes none of this manager-specific: `input_schema`
  governs every path regardless of which node type renders it.

An Atlas checkout **older** than `57be15f` still exhibits the original literal-placeholder
behaviour; that historical case is exercised at the unit level
(`tests/unit/workflow-run-contract.test.ts`, "manager prompts (requalified after Atlas's
manager-prompt-parity fix)") rather than against a live older Atlas, since this repository is not
permitted to check the pinned Atlas working tree out to an older commit for a test run.

### ~~P1 — Workflow run input has no schema, and a missing value fails after `202`~~ — RESOLVED in Atlas `15c4876` for a workflow that opts in

**Confirmed: `POST /api/workflow-runs` checked only that `input` is an object and that the
reserved `_meta` envelope is well-formed; `workflow_definitions` had no interface/schema column.
Resolved, conditionally, by the backend follow-up below.** A run whose start node referenced an
absent `{input.x}` was created, audited, and answered `202` regardless; it failed later, on the
background thread rendering that node's prompt. The route also had no dedupe key (two POSTs are
two runs — trigger `/fire` does have one) and no `expected_workflow_version`, so a caller could
not pin the workflow it read against.

**Resolution (Milestone B, Atlas commit `15c4876aa4f86e109a3cc52d6a299f46791053a2`):** a workflow
may now carry an optional, persisted `interface` (`schema_version: 1`: `input_schema`, optional
`sample_input`, possible `outputs`, optional `primary_output`). When present, Atlas validates
`POST /api/workflow-runs`'s business input against it before creating a run — 400 with a
field/path-aware message and no run created on failure — and accepts an optional
`expected_workflow_version`, compared against the same definition row loaded to start the run —
409 and no run created on a mismatch, checked before business-schema validation. Every
definition-backed run also snapshots the `interface` and workflow `version` it started with,
immune to a later edit or delete of the definition. **This resolution is opt-in per workflow**: a
workflow with no interface (or one in a `schema_version` a given client does not recognise)
behaves exactly as described above — the dedupe and version-pin gaps still apply to it, and the
trigger `/fire` route still accepts no version pin in either case (see the mutation endpoint map's
"Run input" section in `BACKEND_INTEGRATION.md`).

Frontend adoption (Milestone C):

- The Test Run dialog and generated integration guide switch on whether the workflow has a
  usable interface: **Declared · enforced by Atlas** (sample-prefilled, locally validated against
  the stored schema, submits `expected_workflow_version`, presents Atlas's 400/409 without
  automatic retry) or **Observed · not enforced by Atlas** (the original mitigation, unchanged in
  substance, for a workflow with none).
- A workflow-level **Application interface** panel authors the stored `interface`, with local
  diagnostics mirroring Atlas's bounded profile and a drift warning when the declared schema and
  the graph's actual prompt/output usage disagree — Atlas's own save-time check remains the
  boundary either way.
- Run detail displays the workflow-version and interface-`schema_version` a run actually started
  against, read from the run's own snapshot, never the live definition.

### P1 — Worker and workspace writes are upserts keyed on a natural key

Confirmed: there is no `PUT /api/workers/{id}` or `PUT /api/workspaces/{id}` (the only `PUT`
routes are users, tokens, workflows, and workflow-triggers). `POST /api/workers` matches
`WHERE id = ? OR base_url = ?` (`atlas/db.py:1966`) and `POST /api/workspaces` matches
`WHERE id = ? OR (worker_id = ? AND workspace_key = ?)` (`atlas/db.py:2162-2165`); both answer
`201` whether they inserted or updated. So "add a worker" at an existing `base_url` silently
edits that worker, and the response cannot be used to tell which happened.

Separately, `DELETE /api/workers/{id}` refuses a worker with job history but deletes one with
workspaces and no jobs — cascading every workspace row with it
(`workspaces.worker_id … ON DELETE CASCADE`, `atlas/db.py:211`), with no warning in the response.

Frontend mitigation:

- Detect the natural-key collision before submitting and say which worker will be edited.
- Never offer "overwrite" while editing a different row; the two-row match is ambiguous in Atlas
  and can violate the `base_url` unique constraint as a 500.
- List the workspaces a worker delete will take with it, before confirming.

Backend follow-up:

- Add explicit `PUT` routes, or distinguish created-vs-updated in the response.
- Reject or explicitly confirm a cascading worker delete.

### P2 — An unstaffed gate is visible only as a run event

Atlas G1 marks a restricted gate whose eligible set resolved to nobody with one
`approval_unstaffed` run event (and an audit row and optional webhook). The approval row itself
carries nothing that says so — its eligibility snapshot is private — and
`GET /api/workflow-runs/{id}/events` has no event-type filter.

Frontend mitigation:

- `findUnstaffedApprovalsFn` scans the run's history server-side, at most 5 pages of 1,000
  events, only while a G1 gate is pending on a parked run, and the run page says when the
  history was longer than the scan.

Backend follow-up:

- An event-type filter on run events, or a public `unstaffed` flag on pending approvals.

### P2 — A human gate has no deadline

The approver half of this item is resolved. Atlas G1 (ADR 0003) added per-gate `approvers`
(users, roles, `exclude_requester`), and since U2 (verified at Atlas `163a943`) the gate
inspector edits them. The rest still holds: `atlas/workflows.py` parks the run in
`waiting_for_human` with no deadline, and a gate waits indefinitely.

Frontend mitigation:

- Say so in the gate inspector rather than offering a timeout field that would be accepted by
  the form and dropped on save.
- Do **not** present `policy.max_minutes` as a bound on how long a gate may wait. Since D2c-1
  it excludes time parked on a pending approval, so it bounds a run's non-waiting time only —
  and since D2c-2 a workflow can carry `policy.approval_overdue_hours`, which chases the
  approver at each threshold. Neither expires the gate.

Backend follow-up:

- Add gate expiry if approvals need to be time-bounded.

### P3 — A run's requester is private, so an excluded admin learns it only from a refusal

Confirmed at Atlas `163a943`: a run's requester (the direct starter, or since ADR 0004
decision 12 the account that fired its trigger through the API) is never returned. Atlas's
`eligible=me` already leaves out a gate that excludes the caller as requester, so run detail
shows **Not an eligible approver**. For an admin it cannot tell that case from an ordinary
out-of-set one, and still offers **Admin override…**, which Atlas then refuses with
`approval_not_eligible` and audits.

Frontend mitigation:

- The refusal copy names the case ("…unless the gate excludes the run's requester and you
  started the run, directly or by firing its trigger"), and the Fire confirmation says the
  firer becomes the requester.
- Run detail shows the trigger's creator as provenance only, never as the requester.

Backend follow-up:

- Say per pending approval whether the caller may override it, without exposing who the
  requester is.

### P2 — Only a `file_ref` artifact has downloadable bytes, and its filename is not in the header

Confirmed: `GET /api/artifacts/{id}/content` rejects any artifact whose `kind` is not
`file_ref` with `400 artifact is not a file_ref` (`atlas/app.py:931-932`), and the
`Content-Disposition` it sets uses the literal ASCII filename `download` with the real name only
in the RFC 5987 `filename*` parameter (`atlas/app.py:939`). The whole file is read into memory
with a fixed `Content-Length` and no range support (`atlas/app.py:936-946`).

Frontend mitigation:

- Offer a download only for `file_ref`; render the other kinds inline from the metadata route.
- Build the `Content-Disposition` from the artifact's own `metadata.filename` when proxying.

Backend follow-up:

- Set a correct ASCII `filename`, and stream rather than buffer, if large artifacts are expected.

### P2 — A trigger's workflow cannot be changed, and its config is replaced wholesale

Confirmed: `update_workflow_trigger` persists only `name`, `type`, `config`, `enabled`,
`last_fired_at`, and `next_fire_at` (`atlas/db.py:1499-1506`), so a `workflow_definition_id` in
the body is silently ignored — but `_prepare_workflow_trigger` still validates it against the
merged row, so sending an unknown one is a 400 for a field that would not have been saved. The
`config` object is replaced, never deep-merged (`atlas/db.py:1511-1512`), and `next_fire_at` is
recomputed only when the body carries `type` or `config` (`atlas/app.py:802-806`).

Frontend mitigation:

- Do not offer to move a trigger between workflows; state that Atlas cannot.
- Send the whole config on every edit, and send `{enabled}` alone for enable/disable so a bare
  toggle does not reschedule a daily trigger.

Backend follow-up:

- Either honour `workflow_definition_id` on update or reject it explicitly.

### ~~P2 — No global artifact listing~~ — RESOLVED in Atlas `5c08ee3` (2026-07-23)

**Confirmed while wiring Phase 5 (2026-07-21); resolved by the backend follow-up below.**
Atlas `c096cb8` introduced the bounded global route; Atlas `5c08ee3` finalizes the contract as a
backward-compatible default plus a metadata-only opt-in:
`GET /api/artifacts?limit=&run_id=&job_id=&key=&kind=&include_content=false` returns a bounded,
filterable, newest-first display window whose response carries `total` (the count matching the
filters) and the effective clamped `limit`, and whose rows never contain top-level `content`.
The `/artifacts` page now renders it as a real ledger with Atlas-applied
`kind`/`run_id`/`job_id`/`key` filters, honest "latest N of TOTAL" framing, and authenticated
downloads for `file_ref` rows through the existing content proxy. Preview loads one artifact
through the by-id route on demand and limits the serialized preview to 32,000 JavaScript string
code units.

Still true and intentionally unchanged:

- The listing is a _window_, not the complete set; the run/job-scoped routes remain the
  untruncated reads and the run detail page keeps using them.
- Artifact **search** (substring/date) and **deletion** still do not exist in Atlas. Retention
  stays the operator CLI purge (`atlas admin purge-artifacts`); a per-artifact delete would be
  a separate audited backend capability, not a UI affordance to fake.

### P2 — Conversations are a fixed latest-100 window with no item routes, and session bindings are unreadable

Confirmed: `list_conversations` hardcodes `LIMIT 100 ORDER BY updated_at DESC` and takes no
parameter (`atlas/db.py:2245-2248`); the dispatcher has no conversation get-by-id, update, or
delete route (all 404, contract-tested). Rows older than the newest 100 are unreachable
through the API. Separately, the worker **session binding** a conversation exists to enable
lives in Atlas-internal tables (`session_bindings`), is written only when a worker later
reports a session (`atlas/jobs.py`), and has **no read endpoint** — so no client can show
whether a conversation currently has a binding, or which session it points at.

Frontend mitigation:

- The page states the fixed window, filters client-side over the loaded rows only (and says
  so), and offers no Edit/Delete.
- Copy is hedged to the observable contract: a conversation is a grouping record, and Atlas
  _may_ reuse an internal worker session once one exists; the UI never claims binding state
  it cannot read.

Backend follow-up:

- Add `limit`/pagination and item routes if conversations need management.
- Expose binding status (bound worker/session, last updated) on a conversation read if the
  dashboard should show session reuse.

### P2 — Both CSV exports are named `atlas-usage.csv`, and `GET /api/usage` is unbounded

Confirmed: the shared `_csv` helper hardcodes `Content-Disposition: attachment;
filename="atlas-usage.csv"` for **both** the usage and the audit export
(`atlas/app.py:1133-1141`), so an audit export saves under a usage filename. Separately,
`GET /api/usage` accepts no `limit` — the inclusive date range is the only size control, and a
wide range returns the whole ledger in one JSON/CSV response.

Frontend mitigation:

- The same-origin export routes set their own correct filenames (`atlas-audit.csv` /
  `atlas-usage.csv`) and **relay Atlas's CSV as a byte stream** — nothing is buffered
  server-side, so an unbounded export costs a pipe, not the whole file in memory.
- The usage page never issues an unbounded request implicitly: a bare visit defaults to a
  stated last-30-days window, an explicit range is respected as given, and rendering is
  capped at 200 rows with the cap stated.

Backend follow-up:

- Name the audit export correctly; add a `limit` or pagination to `/api/usage`.

### P2 — A `blocked` delivery can only arise from allowlist drift ~~(run-completion only)~~

> **Superseded for approval reminders (D2c-2, 2026-08-12).** The reasoning below still holds
> for run-completion deliveries, whose `callback_url` is fail-closed at run start. It does not
> hold for `approval_overdue` reminders: `policy.approval_webhook_url` is validated for SHAPE
> only at save time and is first checked against the allowlist when the sweep tries to send,
> so a plausible URL on a host nobody allowlisted saves green and surfaces hours later as a
> `blocked` row. That is now an ordinary first-run outcome, not evidence of drift — which is
> why the Deliveries page renders the blocked reason in full rather than behind a tooltip, and
> why the Run policy panel offers **Send a test reminder**.

Confirmed while writing the Phase 5 contract tests: `validate_run_input_envelope` fail-closes
a non-allowlisted `_meta.reply.callback_url` at run **start** (`atlas/workflows.py:94-131`),
and delivery attempts re-validate against the **current** allowlist. So with a stable
`ATLAS_OUTBOUND_ALLOWLIST`, no run that could produce a `blocked` delivery can be created; a
row becomes `blocked` only when the allowlist shrinks (or the secret key disappears) between
run creation and delivery. Also note `_META_REPLY_MODES` is exactly `{webhook, none}`.

Frontend consequence:

- The deliveries UI still offers retry on `blocked` (Atlas re-validates against the current
  allowlist, which is exactly the fix-then-retry flow), but tests prove the retry path on
  `failed` and assert the fail-closed start rejection, because a blocked row cannot be
  manufactured against a fixed-allowlist instance.

### ~~P2 — A worker stream silent for 30 s fails its job with an unreadable error~~ — error fixed in Atlas `4ffc61e` (2026-12-02); the failure itself is by design

> **Since Atlas `4ffc61e` (#69):** a job still fails when its worker sends no byte, not even a
> keepalive, for one `ATLAS_REQUEST_TIMEOUT` (default 30 s). Atlas intends that. What changed is
> the error. `iter_sse` now raises `ThClawsError` with
> `worker stream idle for <N>s: no bytes (not even a keepalive) within the request timeout`
> instead of CPython's `cannot read from timed out object`. A stalled non-stream body read now
> raises `response body read timed out`. Atlas's advice: keep the timeout above the worker's
> keepalive interval (thClaws sends one every 15 s, by Atlas's account; not checked here against
> a real thClaws worker). Under `atlas/`, only `thclaws_client.py` changed after `163a943`, and
> no `/api/*` contract moved. Reproduced on 2026-12-03 at `4ffc61e` with the stub's
> keepalive switched off: the job failed with `worker stream idle for 30s: …`.

Original finding (2026-12-02, against `163a943`, while giving the test stub a `hold`):
`iter_sse` caught a socket read timeout and continued, and its comment called that "just a tick
to re-check the deadline". In CPython it is not: once a socket read times out, every later read
raises `cannot read from timed out object`, so the job failed with that error. Reproduced with
the stub.

Frontend consequence: none in the UI; the job shows Atlas's error text as it is. The e2e stub's
`hold` writes an SSE comment every 10 s, inside the timeout, and keeps doing so.

Backend follow-up: ~~raise a clear "worker silent for N s" error instead of the CPython one~~
done in `4ffc61e`.

## Exit criteria for revisiting scale

Move the architecture discussion back to Atlas before claiming higher scale when any of these become true:

- multiple Atlas replicas are required
- workflow runs must survive host loss without instance-local recovery
- event volume causes noticeable write contention or stream lag
- shared multi-tenant hosting is required
- run/event retention exceeds practical single-file backup windows
- job scheduling needs distributed fairness or global concurrency limits

## Approval reminders: a dead-lettered level is not re-swept

`sweep_overdue_approvals` claims the threshold level with a compare-and-set BEFORE sending, so
two concurrent scheduler ticks cannot double-notify. The cost runs the other way: if the
receiver is unreachable for the whole bounded retry burst (5 attempts inside roughly a second,
plus up to `ATLAS_OUTBOUND_TIMEOUT` each), that level is consumed and the sweep will not try it
again. Nobody is told until the approval crosses the _next_ threshold — and if it was the last
one, nobody is told at all.

Re-claiming on failure would not fix it alone: the delivery id is deterministic per
(approval, level), so the next sweep's `claim_delivery` finds the existing failed row instead of
sending. A real fix has to version the delivery id or add a re-drive path, which is a larger
change than the failure justifies today.

**The recovery that exists is manual and adequate.** A dead-lettered reminder appears on
**Deliveries** as a `failed` row labelled _Approval reminder_ (filter: approval reminders),
carrying the receiver's own error, and **Retry webhook** gives it one more bounded attempt.
Treat a `failed` `dlv_apr_*` row as an operational alert rather than a log line: it is the one
signal that a human was supposed to be chased and was not.

Prevention beats recovery here — **Send a test reminder** in a workflow's Run policy panel
proves the receiver answers before any real approval depends on it.
