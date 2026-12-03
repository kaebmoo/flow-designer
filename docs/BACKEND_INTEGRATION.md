# Atlas backend integration contract

Status: full release matrix requalified on 2026-10-31 against Atlas `375ac85` (`main`); production
release still requires deployment/operator inputs recorded in `docs/RELEASE_READINESS.md`.

U0 check (2026-12-01): verified against Atlas 5cdb931, which landed on Atlas main as a57ebe0 (#64)
whose `atlas/` tree is identical (only `scripts/check_gate_approvers.py` differs).
`bun run test:contract` passed 182 with 3 skipped, run with `ATLAS_REPO_PATH` set to a
frozen worktree of that commit. That check covered the contracts flow-designer already used.
U1 then adopted the `approver` role, `eligible=me`, decision receipts, the trigger receipt and
the admin override (see "Gate approvers and the approver inbox" below). Editing gate
`approvers` stays with U2.

U2 check (2026-12-02): verified against Atlas 163a943 (main; G1 and G4 merged, ADR 0004 with
owner decisions 12 and 13). Before any U2 change, `bun run test:contract` passed 188 with 3
skipped, run with `ATLAS_REPO_PATH` set to a `git archive` snapshot of that commit, so no
existing contract test assumed that firing a trigger stamps `system:trigger`. U2 adopts G4
below ("Gate-required workers (U2, Atlas G4 `163a943`)").

Atlas `4ffc61e` check (2026-12-03): `main` after #68 (E2 harness) and #69 (the `iter_sse` idle
error). Under `atlas/` only `thclaws_client.py` changed after `163a943`, and `openapi.yaml` is
unchanged. `bun run test:contract` passed 202 with 3 skipped against a `git archive` snapshot
of that commit. The new idle error is in `ATLAS_LIMITATIONS.md`.

Date inspected: 2026-10-31

Atlas checkout: `/Users/seal/Documents/GitHub/atlas-control-plane`

Current Atlas checkout inspected: commit `375ac85` (main; includes PR #54 jobs run filtering, PR #55
workflow status enforcement, PR #56 falsy-status rejection, PR #57 AI draft authoring, PR #59
approval reminders and AI draft hardening, PR #60 doc corrections, and the `notify/` sidecar).
Against `bc49652` the API surface gained one route (`POST /api/workflows/{id}/test-approval-webhook`)
and the `approval_webhook_url` / `approval_overdue_hours` policy keys; see `RELEASE_READINESS.md`
for the function-level diff. The existing flow-designer implementation is certified against the additive
contracts used by this frontend; the historical `82207f7` and `595ef62` matrices remain
compatibility evidence only. The logical adoption commits are recorded in
`docs/RELEASE_READINESS.md`.

Primary backend references:

- `README.md`
- `docs/specs/openapi.yaml`
- `docs/specs/workflow-visual-builder-spec-en.md`
- `docs/specs/thclaws-worker-contract.md`
- `docs/architecture.md`
- `atlas/app.py`
- `atlas/db.py`
- `atlas/jobs.py`
- `atlas/workflows.py`

## Current frontend baseline

_Reconciled after the Phase 3 audit (2026-07-20). The original Phase 0 description of this
section is preserved in git history at `c3d57b1`._

Read paths that now come from Atlas:

- `src/lib/atlas-api.server.ts` holds the typed, fixed Atlas operations; `src/lib/atlas-reads.functions.ts` is the `createServerFn` RPC boundary; `src/lib/atlas-mappers.ts` maps every response into a view model server-side.
- `dashboard.tsx`, `fleet.tsx`, `workspaces.tsx`, `workflows.index.tsx`, `workflows.$id.tsx`, `runs.index.tsx`, `runs.$id.tsx`, and `jobs.tsx` read Atlas through TanStack Query. None reads a mock collection.
- `/workflows/$id` and `/runs/$id` resolve through a route loader (SSR + a real Atlas 404); both define `errorComponent` and `notFoundComponent`.
- `src/routes/_app.tsx` is the authenticated layout and verifies the live Atlas identity on every navigation.

Mutation paths added at the end of Phase 3 (2026-07-20):

- `src/lib/atlas-api.server.ts` gained one typed, fixed operation per Atlas mutation route; `src/lib/atlas-mutations.functions.ts` is their RPC boundary and `src/lib/atlas-mutations.ts` holds the client hooks and the single invalidation table.
- `src/lib/workflow-graph.ts` is the semantic graph model — parser, serializer, validator, rename — shared by the editor, the server-side re-validation, and the tests.
- `workflows.$id.tsx` renders the Atlas-native editor; `workflows.index.tsx` creates; `triggers.tsx`, `runs.$id.tsx`, `fleet.tsx`, and `workspaces.tsx` mutate through Atlas.
- `src/routes/api.artifacts.$id.content.ts` is the one route handler: thin transport glue that streams artifact bytes with the bearer attached server-side.
- The mock store and the timer-based simulator (`workflow-scaffold-store.ts`, `workflow-simulator.ts`) are **deleted**, not disabled.

Streaming paths added in Phase 4 (2026-07-21):

- `src/routes/api.jobs.$id.events.ts` is the second route handler: thin transport glue that relays Atlas's per-job SSE with the bearer attached server-side. `src/lib/atlas-api.server.ts` gained the one typed stream operation behind it (`atlasOpenJobEventStream`).
- `src/lib/job-stream.ts` is the typed stream client — SSE parsing, seq dedupe, exclusive-`after` resume, verified gap crossing, bounded backoff, and the transport idle watchdog — consumed through `src/lib/use-job-stream.ts`.
- `runs.$id.tsx` combines per-job SSE (per running node's `job_id`) with persisted run refetch, renders the run's `graph_snapshot` as a read-only canvas highlighted from runtime node state, and keeps the live log bounded (500 events in memory, 150 rows in the DOM).

Operational pages wired in Phase 5 (2026-07-21):

- `conversations.tsx` (fixed latest-100 window + create), `deliveries.tsx` (real `run_id`/`status`
  filters + bounded retry), `audit.tsx` and `usage.tsx` (Atlas-applied `limit`/date ranges), and
  `users.tsx` (admin user CRUD and API-token mint/rename/revoke) read Atlas through the same
  typed-operation → RPC → view-model path as every earlier page. `settings.tsx` states what
  Atlas does **not** provide (no settings API) and shows only real values from
  `GET /api/metrics`.
- `artifacts.tsx` (2026-07-23, requires Atlas `5c08ee3`) renders the global listing from
  `GET /api/artifacts?limit=&run_id=&job_id=&key=&kind=&include_content=false`: a newest-first display window whose
  response carries `total` and the clamped `limit`, shown as "latest N of TOTAL" with
  Atlas-applied `kind`/`run_id`/`job_id`/`key` filters and the same authenticated `file_ref`
  download proxy as run detail. Flow uses Atlas's metadata-only opt-in, so rows contain no
  top-level `content` before they reach the BFF. Opening Preview fetches one inline artifact from
  `GET /api/artifacts/{id}` on demand and bounds the browser payload. The run/job-scoped routes
  remain the complete, untruncated reads.
- `src/routes/api.exports.audit-csv.ts` and `src/routes/api.exports.usage-csv.ts` are thin
  same-origin transport glue for the two `format=csv` exports: session validated in the
  handler, bearer attached server-side, correct filename substituted for Atlas's shared
  `atlas-usage.csv`.
- The raw API token from `POST /api/tokens` reaches the browser exactly once, as the direct
  result of the admin's mint action, and lives only in transient dialog state — never in a
  TanStack cache, storage, or URL. Token metadata types structurally exclude any token value.

No scaffold pages remain: every route reads Atlas or explicitly states the missing Atlas
capability.

## Backend capabilities confirmed

Atlas already owns:

- users, roles, bearer login, `/api/me`, API token management
- workers, worker polling and capability snapshots
- workspaces and conversations
- ad-hoc jobs, job state, job events, cancellation and artifacts
- workflow definitions, templates, validation and suggestions
- workflow runs, runtime nodes, runtime edges and approvals
- workflow triggers and trigger events
- artifacts, file content, deliveries, audit and usage
- workflow execution, pause/resume/cancel/recovery and worker calls

The thClaws worker contract used by Atlas includes `GET /healthz`, `GET /v1/agent/info`, and `POST /agent/run`. Worker streaming includes named events such as `session`, `text`, `usage`, `result`, and `error`, followed by `[DONE]`.

## UI-to-Atlas endpoint map

| UI surface          | Atlas endpoint(s)                                                                                         | Notes                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------- | --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Auth                | `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/me`                                            | Login/`me` expose safe session id/expiry metadata; login can return 429 + `Retry-After`                                                                                                                                                                                                                                                                                      |
| Users               | `GET/POST /api/users`, `GET/PUT/DELETE /api/users/{id}`                                                   | Admin-only mutations                                                                                                                                                                                                                                                                                                                                                         |
| API tokens          | `GET/POST /api/tokens`, token update/revoke endpoints                                                     | Raw token returned once; metadata includes immutable purpose and optional expiry                                                                                                                                                                                                                                                                                             |
| Dashboard           | `/api/metrics`, `/api/workers`, `/api/workflows`, `/api/workflow-runs`                                    | Prefer aggregate metrics for headline cards                                                                                                                                                                                                                                                                                                                                  |
| Fleet               | `/api/workers`, `/api/workers/poll`, `/api/workers/{id}/poll`                                             | Worker tokens never reach the browser                                                                                                                                                                                                                                                                                                                                        |
| Workspaces          | `/api/workspaces`, `/api/workspaces/{id}`                                                                 | Workspace directory is on the worker machine                                                                                                                                                                                                                                                                                                                                 |
| Conversations       | `/api/conversations`                                                                                      | Session binding is Atlas-owned                                                                                                                                                                                                                                                                                                                                               |
| Jobs                | `/api/jobs`, `/api/jobs/{id}`, `/api/jobs/{id}/cancel`                                                    | Job response may include worker/workspace projections                                                                                                                                                                                                                                                                                                                        |
| Job stream          | `GET /api/jobs/{job_id}/events?after=<seq>`                                                               | SSE with exclusive cursor, terminal `close`, `retry: 3000`, and unsequenced 15-second keepalive comments; no `Last-Event-ID`                                                                                                                                                                                                                                                 |
| Workflows           | `/api/workflows`, `/api/workflow-templates`, `/api/workflows/{id}`                                        | Definitions may carry nullable `default_reply`; conditional PUT uses `expected_version`                                                                                                                                                                                                                                                                                      |
| Workflow packs      | `GET /api/packs/{definitionId}/export`, `POST /api/packs/import`                                          | Export requires `read`; import requires `workflows.manage`; import creates new rows atomically                                                                                                                                                                                                                                                                               |
| Workflow validation | `/api/workflows/{id}/validate`                                                                            | Validate before enabling/running                                                                                                                                                                                                                                                                                                                                             |
| Editor AI assists   | `/api/workflows/{id}/explain`, `/{id}/repair`, `/api/workflows/suggest-workers`, `/{id}/suggest-triggers` | Explain is non-saving; Repair replaces only the local canvas preview after an explicit accept; worker suggestions apply only a returned id; trigger rows are created one by one by explicit click                                                                                                                                                                            |
| Workflow run        | `POST /api/workflow-runs`                                                                                 | Returns `202` for async start                                                                                                                                                                                                                                                                                                                                                |
| Run detail          | `GET /api/workflow-runs/{id}`                                                                             | Includes run, runtime nodes, edges, approvals                                                                                                                                                                                                                                                                                                                                |
| Run actions         | `/pause`, `/resume`, `/cancel`, `/deliver`                                                                | Mutations must reconcile query state                                                                                                                                                                                                                                                                                                                                         |
| Run events          | `GET /api/workflow-runs/{run_id}/events?after=<seq>&limit=<n>`                                            | Persisted JSON cursor page `{events,after,next_after,has_more}`; not SSE; combine with per-job SSE for live progress                                                                                                                                                                                                                                                         |
| Approvals           | `/api/approvals`, `/api/approvals/{id}/approve`, `/reject`, `/choose`                                     | Required for human gates                                                                                                                                                                                                                                                                                                                                                     |
| Run artifacts       | `/api/workflow-runs/{id}/artifacts`, `/files`, `/api/artifacts/{id}`, `/{id}/content`                     | Inline preview by id; file download through Atlas authorization                                                                                                                                                                                                                                                                                                              |
| Artifact listing    | `GET /api/artifacts?limit=&run_id=&job_id=&key=&kind=&include_content=false` (Atlas `5c08ee3`)            | Windowed newest-first + `total`; Flow uses the metadata-only opt-in so upstream and BFF list rows are metadata-only                                                                                                                                                                                                                                                          |
| Triggers            | `/api/workflow-triggers`, `/{id}`, `/{id}/fire`, `/{id}/events`                                           | Atlas owns schedule/webhook/internal trigger logic                                                                                                                                                                                                                                                                                                                           |
| Deliveries          | `/api/deliveries`, `/api/deliveries/{id}/retry`                                                           | Return-path delivery ledger. Holds TWO kinds of row: run-completion callbacks and `approval_overdue` reminders (D2c-2). The only discriminator is `payload.event` on the row — `payload` is null for a completion, whose body Atlas rebuilds from the run on every attempt. `retry` does NOT require a completed run: a reminder belongs to a run still `waiting_for_human`. |
| Approval reminders  | `POST /api/workflows/{id}/test-approval-webhook`                                                          | Sends one synthetic `approval_overdue` event to the URL the sweep would really use (`policy.approval_webhook_url`, else `ATLAS_APPROVAL_WEBHOOK_URL`). Writes NO delivery row, so the ledger keeps answering "did a real reminder go out". A refusal is a 200 with `{ok:false, reason}`; only an unconfigured URL is a 400.                                                  |
| Audit               | `/api/audit`                                                                                              | Filter and paginate; do not synthesize audit rows in UI                                                                                                                                                                                                                                                                                                                      |
| Usage               | `/api/usage`                                                                                              | Use server-provided aggregates and export actions                                                                                                                                                                                                                                                                                                                            |
| Settings            | No complete generic settings endpoint confirmed                                                           | Keep deployment information read-only until Atlas exposes a safe contract                                                                                                                                                                                                                                                                                                    |

### AI editor assists

The editor's AI actions are proposal-first and do not auto-save:

- `POST /api/workflows/{workflow_id}/explain` returns `{explanation}`. Atlas uses the
  `workflow_builder` worker when configured and otherwise returns a deterministic local
  explanation; the flow-designer call allows the one-hour builder wait.
- `POST /api/workflows/{workflow_id}/repair` accepts `{graph, policy, triggers}` and returns
  `{draft}` using the same validated draft shape as Draft with AI. The editor sends the current
  canvas preview and only replaces that preview after **Use repair in canvas**; it never saves
  automatically. The call allows one builder wait and never retries in the frontend.
- `POST /api/workflows/suggest-workers` accepts `{graph, policy}` and returns `{suggestions}`.
  Each suggestion has `node_id`, `role`, `reason`, `state` (`matched`, `fallback`, or
  `unavailable`), and optional real `worker_id`/`workspace_id`. Atlas can answer with its local
  matcher without a builder; the UI applies a returned worker id only after an explicit click.
- `POST /api/workflows/{workflow_id}/suggest-triggers` optionally accepts
  `{plain_language_prompt}` and returns `{triggers}` of non-persisted trigger drafts. Each row is
  created later through the existing trigger mutation after an explicit **Create trigger** click.
  This builder-backed call also allows the one-hour wait and is never silently retried.

All four calls are session-bound typed server functions. A configured `workflow_builder` worker
is required for AI-backed explain/repair/trigger suggestions; Atlas's 400/403 text remains
actionable in the UI.

## Data model adapters

### Worker

The UI mock combines worker and workspace data. Atlas separates them. The adapter must map:

- Atlas `last_seen_at` to a formatted `last_seen` display value.
- Atlas `agent_info` to version/capability display.
- Workspace relations to workspace keys; do not invent directories locally.
- Atlas worker state/error fields to the UI status vocabulary.

### Worker and workspace writes

Workers and workspaces are separate Atlas resources:

- `POST /api/workers` is an upsert matched by `id` or `base_url`. A worker create/edit carries
  `name`, `base_url`, optional `role`/`tags`, and an optional `token`. It does not carry workspace
  mappings. Omitting `token` preserves the stored credential.
- `POST /api/workspaces` is an upsert matched by `id` or by `(worker_id, workspace_key)`. A
  workspace create/edit must carry `worker_id`, `workspace_key`, and `workspace_dir`; `company`
  and `tags` are optional. The `worker_id` is required because the directory exists on that
  worker's machine.
- Creating a workspace with the same `(worker_id, workspace_key)` rewrites that existing mapping
  rather than adding a duplicate. Deleting a worker deletes its workspace rows by Atlas cascade.

### Workflow definition

The canvas must serialize the Atlas semantic graph, not the React Flow layout object. Verified against `atlas/workflows.py` (`validate_workflow_graph`) and `docs/specs/workflow-definition.schema.json`, the graph requires:

- root `name`, `graph`, and `policy`
- graph `start`, `nodes`, and `edges`
- optional root `default_reply`, using the run `input._meta.reply` shape; a run-level reply
  wins, `null` clears the default, and packs deliberately omit it
- **every edge** carries a `condition`; the UI default is `{ "type": "always" }` (the executor defaults a missing one, but the JSON schema requires it, so always emit it)
- `join.mode` is **always** emitted (`all` | `any` | `quorum`); the schema requires it even though the executor defaults to `all`. For `quorum`, emit a positive integer `quorum` not exceeding the distinct incoming-edge count
- `manager.schema = "manager_decision_v1"` on every manager node
- no layout state or unknown UI fields in the API payload
- optional `policy.approval_webhook_url` (string, or `null` to clear the override) and
  `policy.approval_overdue_hours` (ascending, unique, positive integers). Both are D2c-2, both
  override the deployment `ATLAS_APPROVAL_*` defaults, and the position in the hours list IS the
  escalation level Atlas sends. `parseWorkflowPolicy` fails closed on unknown policy keys, so a
  key Atlas gains and this client does not is not a cosmetic gap — the editor refuses to open
  the workflow at all until the client model is updated.

**`policy.max_minutes` excludes time parked at a `human_gate` (D2c-1, 2026-08-12).** It was
wall clock from `started_at`, so an approval answered later than `max_minutes` (default **30
minutes**) was recorded `approved` and then the run failed, and the node that approval
authorized never dispatched. Atlas now credits the measured wait back. Do not present
`max_minutes` in the UI as a bound on how long a gate may wait — it is a compute budget, and
the other four policy keys still bound compute.

**`status` is execution policy (status enforcement, 2026-08-09).** The definition's `status`
accepts exactly `draft`, `active`, or `disabled` (create defaults to `draft`; pack import defaults
omitted/null status to `active`). Flow's server function validator only omits absent/null; any
present non-vocabulary value (`""`, `false`, `0`, `"archived"`) is rejected before forwarding to
Atlas. Atlas create/import validation now follows the same rule in the inspected working tree.
Atlas enforces runnable state at every start path via one shared guard
(`atlas/workflows.py ensure_workflow_runnable`): `draft` allows explicit test runs only,
`active` allows test and production, `disabled` blocks everything. Trigger fire always uses
production mode, and trigger `enabled` remains an independent switch. A status change is
audited as `workflow_definition.status_change` with the old/new pair; migration 016
backfilled pre-enforcement rows to `active` (preserving explicit `disabled`) so nothing
stopped running. The editor saves `status` with the same `expected_version` payload as
every other field.

Atlas falsy-status follow-up verified 2026-08-10: DB create rejects `""`, `false`, and `0` while
omitted/null still defaults to `draft`; pack validate/import rejects `""`, `false`, and `0` while
omitted/null still defaults to `active`.

Atlas's executor accepts **exactly four** node `type` strings — `worker`, `manager`, `join`, `human_gate` (`atlas/workflows.py:173` rejects anything else). Of the UI's eight `NodeKind`s, only these map to a native graph node; `condition`, `loop`, and `fanout` are graph/edge constructs (not nodes), and `trigger` is a separate resource. See the compatibility matrix below. Do not silently send unsupported node types.

`default_reply` is validated on workflow POST/PUT using the same reply validator as run input.
When a run omits `_meta.reply`, Atlas copies the stored default into the persisted run input and
re-validates it against the **current** outbound allowlist; an explicit run reply wins and is not
blocked by a stale stored default. Trigger-started and synchronous definition-backed runs share
that path. `POST /api/workflows/{id}/validate` remains graph/policy-only, and solution packs
deliberately omit deployment-specific defaults.

**`interface` (Milestone C, Atlas commit `15c4876aa4f86e109a3cc52d6a299f46791053a2`).** An
optional root field, following the exact same three-state PUT rule as `default_reply`: an
absent key preserves whatever is stored, an explicit `null` clears it, and an object replaces it
after Atlas re-validates it against the current graph. `schema_version` is the interface-_format_
version (distinct from both `version` and the pack schema version); this client edits only
`schema_version: 1` and leaves any other value completely untouched — never silently dropped or
reinterpreted (`src/lib/atlas-mappers.ts`'s `WorkflowEditableInterface`). See
`atlas/workflow_interface.py` for the full bounded profile (keyword allowlist, byte/count/depth
bounds, the exact-object rule for root and start-path-intermediate segments) and
`docs/WORKFLOW_TEST_INTEGRATION_CONTRACT_PLAN.md` §5 for its product-level restatement, which
`src/lib/workflow-interface-contract.ts` mirrors client-side for fast authoring feedback — Atlas's
own save-time response remains authoritative. `PUT /api/workflows/{id}` and
`POST /api/workflows/{id}/validate` both re-check a **stored** interface against a graph-only
edit even when the request omits `interface`, so a graph change that makes a declared path
impossible is rejected at save time, not discovered later.

#### Output artifacts, collected files, and handoff

There are three different file/result concepts in a workflow, and they must not be collapsed into
one UI field:

- `outputs: ["key"]` on a `worker` node declares exactly one artifact key for the worker's reply.
  Without `outputs`, the job may succeed but creates no reply artifact. With `outputs`, Atlas
  stores the whole `assistant_text` under that key; the key is also what `{artifact.key}`,
  `artifact_equals`, and `artifact_in` reference. It is not a filename.
- `output_format: "json"` only changes how Atlas parses the worker's reply before storing the
  artifact. Omit it for text; do not infer it from the presence of `outputs`.
- To produce downloadable files, the prompt must make the worker write files under its workspace
  and the node must set `collect_files` to workspace-relative glob patterns. Atlas forwards those
  patterns to thClaws, snapshots matching files after the job succeeds, and stores them as
  `file_ref` artifacts. Only `file_ref` artifacts have raw bytes behind
  `GET /api/artifacts/{id}/content`.
- To pass previously collected files to a downstream node, set edge `push_files` to artifact-key
  glob patterns and set workflow policy `file_handoff: true`. This is only for inter-node handoff;
  it is not required just to collect final run artifacts.

`collect_files` patterns are validated at save time: non-empty strings, relative to the workspace,
no `..`, no absolute paths, no control characters, at most 4,096 characters each, and bounded by
Atlas's effective artifact file cap.

#### Agent routing fields

`company` and `model` on `worker`/`manager` nodes are Atlas runtime fields:

- `company` is an advanced routing hint. When no explicit `workspace_id` is supplied, Atlas can
  use it to choose a workspace whose `company` matches. It is not a display-only label.
- `model` is a model override forwarded to the selected thClaws worker as the job's requested
  model. Atlas records the requested/effective model for visibility and usage accounting; Atlas
  does not store model provider keys.

## Workflow node compatibility matrix

Ground truth: `atlas/workflows.py`, `docs/specs/workflow-definition.schema.json`,
`docs/specs/workflow-visual-builder-spec-en.md`, and
`docs/specs/workflow-trigger.schema.json`. Node semantics remain compatible at Atlas `375ac85`;
the workflow root additionally supports `default_reply`.

| Editor concept                                | Atlas representation                                         | Status                          | Request fields (Atlas)                                                                                                                                                                                                   | Round-trip                                                                                                      | Validation (Atlas)                                                              | UI when unsupported                                            |
| --------------------------------------------- | ------------------------------------------------------------ | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `worker`                                      | node `type: "worker"`                                        | **Supported**                   | `prompt`, `worker_id`, `workspace_id`/`workspace_key`, `company`, `model`, `role`, `tags`, `outputs` (exactly 1 artifact key), `output_format:"json"`, `budget_units`, `execution:"stream"\|"callback"`, `collect_files` | 1:1 node                                                                                                        | required `id`,`type`; `outputs` exactly 1; `execution` enum                     | —                                                              |
| `manager`                                     | node `type: "manager"`                                       | **Supported**                   | worker fields **plus required** `schema:"manager_decision_v1"`; output drives `manager_selected` edges                                                                                                                   | 1:1 node                                                                                                        | `schema` const `manager_decision_v1`; outgoing edges must be `manager_selected` | —                                                              |
| `join`                                        | node `type: "join"`                                          | **Supported**                   | `mode:"all"\|"any"\|"quorum"`, `quorum` (int, when quorum)                                                                                                                                                               | 1:1 node                                                                                                        | `mode` required by schema; `quorum` ≤ distinct incoming edges                   | —                                                              |
| `human_gate` (display label “Human decision”) | node `type: "human_gate"`                                    | **Supported**                   | `label`, `reason`, `choices[]` (each unique `id`+`label`)                                                                                                                                                                | 1:1 node with the same internal type                                                                            | gate with `choices` requires outgoing `human_selected` edges                    | —                                                              |
| `condition`                                   | **edge** `condition` object, not a node                      | **Unsupported as a node**       | edge `condition.type` ∈ `always`, `artifact_equals`, `artifact_in`, `manager_selected`, `human_selected`, `max_iterations_below`                                                                                         | Authored in the **edge inspector**; never a node, so nothing to round-trip as a node                            | any other `condition.type` rejected                                             | Edit conditions on edges; there is no `condition` palette node |
| `loop`                                        | **guarded graph cycle**, not a node                          | **Unsupported as a node**       | cycle guarded by `policy.max_iterations` (>0) or an edge `max_iterations_below` `{ node, max }`                                                                                                                          | Model as a cycle + guard; no `loop` node survives round-trip                                                    | an unguarded cycle is rejected                                                  | Express as a back-edge with a guard; do not emit a `loop` node |
| `fanout`                                      | **emergent** (multiple matching outgoing edges), not a node  | **Unsupported as a node**       | none; Atlas schedules every matching outgoing edge                                                                                                                                                                       | Model as parallel edges (+ `join` to reconverge)                                                                | no `fanout` type in the allowed set                                             | Represent as parallel edges; do not emit a `fanout` node       |
| `trigger`                                     | separate **workflow-trigger** resource, not in `graph.nodes` | **Unsupported as a graph node** | trigger `type` ∈ `manual`, `schedule`, `webhook`, `workflow_run_completed`, `artifact_created`, `worker_status_changed`; per `workflow-trigger.schema.json`                                                              | Export to the trigger CRUD endpoints / drafts array, never to `graph.nodes`; graph entry is the `start` node id | a `trigger` node in `graph.nodes` is rejected at `workflows.py:173`             | Route to the trigger inspector/resource, not the graph payload |

**The canvas palette exposes only the four native node types.** There are no `condition`/`loop`/`fanout`/`trigger` pseudo-nodes and no round-trip machinery to convert them: conditions are authored in the edge inspector, fan-out is multiple outgoing edges, loops are guarded back-edges, and triggers live in a separate trigger panel outside `graph.nodes`.

The mock scaffold and its `kind: "approval"` value were deleted before the Atlas editor was
introduced. The current model uses `human_gate` directly; “Human decision” is display copy only.
There is no `approval` API alias, round-trip mapping, or migration because there was no
persisted legacy client data to convert.

**Round-trip fixtures were the entry requirement for Phase 3, and they exist.** `tests/fixtures/workflow-graphs.ts` holds one graph that uses all four native kinds and all six condition types together — deliberately one graph rather than four, because the interesting rules are the ones that relate kinds to each other. `tests/unit/workflow-graph.test.ts` asserts `parse → serialize` is identity for it, for each kind alone, for each condition alone, and for every policy key at its maximum; `tests/contract/mutations.contract.test.ts` posts the same fixtures to a real Atlas and reads them back.

Where the parser is strict and where it is not, and why the distinction matters:

- **Fails closed on parse** — an unknown node type, an unknown condition type, any field the schema does not declare (which is how a React Flow `position` or an edge `label` can never reach Atlas), duplicate node ids, and a blank entry in a string list. These make the workflow unopenable, and the UI says so instead of loading the part it understood and deleting the rest on the next save.
- **Opens, then flags** — rules the published schema adds but Atlas's runtime validator does not enforce: an artifact key that is not an identifier, an empty `artifact_in` list, a non-identifier node id. Atlas legitimately stores these (a pack import can write one), so refusing to open them would leave a workflow uneditable by the only tool that can fix it.

## Mutation endpoint map (current at Atlas `375ac85`)

Every row was read out of `atlas/app.py`'s dispatcher and its handler, then re-checked by an independent pass. `PUT` and `DELETE` are genuinely routed (`atlas/app.py:164-174`); the complete `PUT` set is users, tokens, workflows, and workflow-triggers, and everything else updates by `POST` to the collection.

<!-- prettier-ignore -->
| Action               | Method and path                                   | Success | Response envelope             | Notes                                                                                                                                                                                                                                                                                                                        |
| -------------------- | ------------------------------------------------- | ------- | ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Draft workflow       | `POST /api/workflows/draft`                      | 200     | `{draft}`                     | Validates a plain-language proposal without saving it; Atlas may run at most two builder jobs (one bounded self-repair retry) and returns warnings when the retry succeeds; requires a configured `workflow_builder` worker                                                                                                           |
| Create workflow      | `POST /api/workflows`                             | 201     | `{workflow}`                  | `graph` required; `name` optional server-side; a client-supplied `id` would be honoured, so we never send one; optional `interface` validated against `graph` at write time                                                                                                                                                  |
| Update workflow      | `PUT /api/workflows/{id}`                         | 200     | `{workflow}`                  | `expected_version` atomically matches then increments version; stale save is 409; do not combine with `version`; `interface` follows the same absent/null/object three-state rule as `default_reply`, one version bump either way                                                                                            |
| Delete workflow      | `DELETE /api/workflows/{id}`                      | 200     | `{deleted: true}`             | Cascades triggers and runs                                                                                                                                                                                                                                                                                                   |
| Validate workflow    | `POST /api/workflows/{id}/validate`               | 200     | `{ok: true}`                  | Needs a **stored** workflow; the only path that resolves worker/workspace references                                                                                                                                                                                                                                         |
| Export workflow pack | `GET /api/packs/{definitionId}/export`            | 200     | `{pack}`                      | Requires `read`; an unknown definition is Atlas `400`; the bundle includes graph, policy, interface, and triggers                                                                                                                                                                                                            |
| Import workflow pack | `POST /api/packs/import`                          | 201     | `{pack, workflows, triggers}` | Requires `workflows.manage`; request body is the bundle itself; validation and writes are atomic, and every import creates new workflow rows                                                                                                                                                                                 |
| Start run            | `POST /api/workflow-runs`                         | 202     | `{run}`                       | `workflow_definition_id` required; `input` must be an object; `execution_mode` ∈ `test`/`production`, omitted = `production` (this client always sends it explicitly — the editor Test Run sends `test`); a status refusal is 409 `{"error":"workflow_not_runnable","reason":…,"status":…}` with no run created; optional `expected_workflow_version` (Milestone C) compared against the same definition row loaded to start the run — 409/no run on mismatch; when the workflow has an interface, `input` is also validated against its `input_schema` — 400/no run on failure |
| Pause / cancel run   | `POST /api/workflow-runs/{id}/{pause\|cancel}`    | 200     | `{run}`                       | Pause only from `running`; cancel from any non-terminal state                                                                                                                                                                                                                                                                |
| Resume run           | `POST /api/workflow-runs/{id}/resume`             | 202     | `{run}`                       | `{retry_interrupted: true}` is **required** to resume `recovery_required`                                                                                                                                                                                                                                                    |
| Deliver run          | `POST /api/workflow-runs/{id}/deliver`            | 202     | `{delivery}`                  | Only a succeeded or failed run, and only with a `_meta.reply.callback_url`                                                                                                                                                                                                                                                   |
| Approve / reject     | `POST /api/approvals/{id}/{approve\|reject}`      | 202/200 | `{approval, run}`             | Not nested further; `approve` is refused on a gate that declares choices                                                                                                                                                                                                                                                     |
| Choose               | `POST /api/approvals/{id}/choose`                 | 202     | `{approval, run}`             | Body key is `choice`                                                                                                                                                                                                                                                                                                         |
| Retry delivery       | `POST /api/deliveries/{id}/retry`                 | 202     | `{delivery}`                  | Resets the row to pending and makes one attempt                                                                                                                                                                                                                                                                              |
| Trigger CRUD         | `POST` / `PUT` / `DELETE /api/workflow-triggers…` | 201/200 | `{trigger}`                   | `enabled` comes back as SQLite `1`/`0`; enable/disable is `PUT {enabled}`; `config` is replaced wholesale                                                                                                                                                                                                                    |
| Fire trigger         | `POST /api/workflow-triggers/{id}/fire`           | 202     | `{trigger, event, run}`       | Manual, schedule, and webhook only                                                                                                                                                                                                                                                                                           |
| Worker upsert        | `POST /api/workers`                               | 201     | `{worker}`                    | **Upsert** matched on `id` **or** `base_url`; a blank `token` preserves the stored one                                                                                                                                                                                                                                       |
| Worker delete / poll | `DELETE /api/workers/{id}`, `POST …/poll`         | 200     | `{deleted}` / `{worker}`      | Delete cascades the worker's workspaces                                                                                                                                                                                                                                                                                      |
| Workspace upsert     | `POST /api/workspaces`                            | 201     | `{workspace}`                 | Upsert matched on `id` or `(worker_id, workspace_key)`                                                                                                                                                                                                                                                                       |
| Cancel job           | `POST /api/jobs/{id}/cancel`                      | 200     | `{job}`                       | Resulting state is `cancel_requested`, not `cancelled`                                                                                                                                                                                                                                                                       |
| Artifact bytes       | `GET /api/artifacts/{id}/content`                 | 200     | **raw bytes**                 | `file_ref` only; the ASCII `filename` is the literal string `download`                                                                                                                                                                                                                                                       |

Rejections are always a single `{"error": "<one sentence>"}` with status 400 — there is no error list and no field path. One deliberate exception: a run start refused by workflow status answers 409 with the stable machine-readable body `{"error": "workflow_not_runnable", "reason": "draft_requires_test_mode" | "workflow_disabled" | "status_not_runnable", "status": "<current status>"}`; `atlasStartWorkflowRun` rewrites it server-side into actionable copy naming the status and the next action before it reaches the browser. `mapAtlasValidationMessage` reads the subject back out of the sentence so a server rejection lands on the same node the local checks would have highlighted.

## Job event SSE contract

Verified against `atlas/app.py` (`_stream_job_events`, `_is_authorized`), `atlas/db.py`
(`get_job_events_after`), and `docs/specs/openapi.yaml`. Atlas commit `375ac85` (all three
functions byte-identical to `bc49652`).

- **Endpoint:** `GET /api/jobs/{job_id}/events?after=<seq>` → `Content-Type: text/event-stream`, `Connection: close`.
- **Resume:** `after` is an **exclusive** lower bound (`seq > after`, default `0`) — resume from the last confirmed sequence. It is the only query parameter; there is **no** `Last-Event-ID`, `limit`, or `timeout`.
- **Frame shape:** each frame has `id: <seq>`, `event: <type>`, and `data:` JSON that also carries `seq` and (for data rows) `created_at`. Deduplicate by `id`/`seq`.
- **Normal end:** an explicit `event: close` with `data: { "state": <succeeded|failed|cancelled|missing> }` at `seq = last+1` once the job is terminal. Treat `close` as the terminal marker (`missing` = job row absent).
- **Disconnect:** EOF **without** a `close` frame is a mid-stream disconnect — reconnect with `after=<last seq>` and bounded exponential backoff.
- **Transport controls:** Atlas sends `retry: 3000` when the connection opens and an
  unsequenced `: keepalive` comment about every 15 seconds while the job is not terminal, whether
  or not events are flowing. A keepalive proves transport activity but is not a timeline event
  and never advances `seq`. Atlas checks the heartbeat on its 0.4 s poll loop, so keepalives land
  just over 15 s apart.
  flow-designer shows a stream as stale after 30 s without a byte (two heartbeats) and
  reconnects after 45 s (`IDLE_STALE_MS`, `IDLE_RECONNECT_MS` in `src/lib/job-stream.ts`).
- **Auth:** Atlas accepts the bearer as an `Authorization` header **or** a `?token=<token>` query param on GET `/events` paths (its `queryToken` scheme, for browser `EventSource`). flow-designer does **not** use the query-token path from the browser — the Atlas bearer never leaves the server. Stream through a same-origin server transport that adds the `Authorization` header server-side. The events route requires only the `read` permission, so any authenticated role can stream.
- **Run-level:** there is no unified live run stream. Persisted run history is cursor-paged by
  `after`/`next_after`/`has_more`; `GET /api/workflow-runs/{run_id}` returns
  `{run,nodes,edges,approvals}`. Combine it with per-job SSE and run refetch.

### Workflow run

Do not recreate the UI `run.log` field. Read run metadata, runtime nodes, approvals, artifacts, and job event streams from their Atlas endpoints and combine them in a view model.

### Run input: what Atlas does and does not check

`POST /api/workflow-runs` validates that `input` is a JSON object and that the reserved `_meta` envelope is well-formed. **Whether there is a business schema depends on the workflow.** A workflow with no `interface` (or an unrecognised one) behaves exactly as before this section originally described: a run whose start node references a `{input.x}` that was not supplied is still created and still answered `202`; the failure happens later, on the background thread that renders that node's prompt.

**Since Milestone C (Atlas commit `15c4876aa4f86e109a3cc52d6a299f46791053a2`), a workflow _with_ a
`schema_version: 1` interface is different.** `validate_run_input` runs before the run is created:
it checks the complete input's canonical byte size against a 1 MiB effective-input cap (before the
`_meta`/`_trigger_chain` projection below, so neither field can be padded to dodge it), then
validates the business projection against the stored `input_schema`. Either failure is a **400**
with a field/path-aware message and **no run created** — this is the one case where "any UI that
claims Atlas rejects bad input before creating a run" is no longer guessing. An interface-enabled
run also accepts an optional `expected_workflow_version`; a mismatch is a **409** with no run
created, checked _before_ business-schema validation (so a stale version wins over an
also-invalid body). Neither response should be retried automatically — see the badge/mode split
in the [application integration guide](guides/application-integration-en.md).

Business values round-trip unchanged either way — nested objects, arrays, and every JSON scalar. The single documented mutation is additive and confined to the reserved envelope: `WorkflowRunner._with_default_reply` merges the workflow's `default_reply` into `_meta.reply` when the caller omitted one, and it runs _before_ the interface-enabled size check — a large `default_reply.correlation_id` can push an otherwise-tiny business input over the 1 MiB cap. `tests/contract/mutations.contract.test.ts` and `tests/contract/workflow-interface.contract.test.ts` assert this against a real Atlas.

Reserved-field projection removes exactly `_meta` and `_trigger_chain` before business-schema
validation — never every underscore-prefixed key, which would be a validation bypass
(`atlas/workflow_interface.py`'s `business_projection`; mirrored client-side as
`businessProjection` in `src/lib/workflow-interface-contract.ts`).

Two gaps a caller has to design around, because Atlas offers no mechanism for either:

- **No dedupe on the direct route.** Two POSTs are two runs. A trigger's `POST /api/workflow-triggers/{id}/fire` does support a dedupe key; this route does not.
- **No trigger-level version pin.** `expected_workflow_version` exists only on the direct
  `POST /api/workflow-runs` route (Milestone C); `POST /api/workflow-triggers/{id}/fire` does not
  accept it in this Atlas version, in either contract mode — a fixed-payload trigger that cannot
  satisfy a declared interface records a **failed** trigger event and starts no run, without
  wedging the schedule slot.

### Prompt placeholders — worker versus manager

`_FIELD_RE` (`atlas/workflows.py:31`) is the only placeholder grammar Atlas has:

```python
re.compile(r"{([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)+)}")
```

At least one dot is mandatory, so `{input}` and `{files_dir}` are not placeholders — the latter is substituted separately by a plain string replace (`atlas/workflows.py:1623`). There is no array-index syntax. `render_prompt` resolves exactly five roots: `input`, `artifact`, `run`, `node`, `job`; anything else raises `unknown prompt variable` and fails the node. A path resolves only when every intermediate segment is a dict holding that key (`_resolve_path`), so an intermediate scalar or array is a miss.

**Both worker and manager prompts are interpolated, as of the manager-prompt-parity fix (Atlas
commit `15c4876aa4f86e109a3cc52d6a299f46791053a2`, requalified for Milestone C).** A worker's
prompt reaches `render_prompt` at `atlas/workflows.py:1668`; `_manager_prompt`
(`atlas/workflows.py:2249`) now does the same for a manager's prompt as its first step, before
appending the fixed `manager_decision_v1` instruction and a JSON context of `{graph, current_node,
artifacts, counters, policy}` — that JSON context legitimately still carries the node's stored,
unrendered `prompt` field verbatim as _data_ (it is a dump of the graph/node definition, not
another rendering pass), which is not the same thing as the rendered instruction line failing to
substitute. A `{input.x}` in a manager prompt is therefore substituted and fail-closed on an
unresolved path exactly like a worker's.

Before this fix (any Atlas checkout older than `57be15f`), `_prepare_worker_node_payload` routed a
manager node to `_manager_prompt` with no `render_prompt` call at all, and its context contained
no `input`. A `{input.x}` in a manager prompt reached the model as eight literal characters,
**not substituted and not an error**. `src/lib/workflow-run-contract.ts`'s observed-contract
extractor was requalified to match the parity fix: it now treats a worker's and a manager's
`{input.*}` identically (contributing to `inputPaths`, blocking when the referencing node is the
graph's start node, warning otherwise), where it previously carried a separate always-advisory
`managerReferences` bucket. See [ATLAS_LIMITATIONS.md](ATLAS_LIMITATIONS.md) for the historical
note on the pre-fix docs/executable-path disagreement.

A parent reference and a child reference are **not** in conflict. `_prompt_value`
(`atlas/workflows.py:2193`) JSON-encodes a dict, so given `{"user":{"name":"Alice"}}` the prompt
`{input.user}` renders `{"name":"Alice"}` and `{input.user.name}` renders `Alice` — one object
satisfies both, and the generated example nests accordingly.

`__proto__` is an ordinary dict key to Python, so the grammar matches `{input.__proto__.x}` and
Atlas would substitute it from a caller-supplied key of that name. Any JavaScript client building
an object from these paths must therefore use null-prototype containers and own-property checks;
`{}` plus direct assignment writes the leaf onto `Object.prototype`.

### Response envelopes

Every one of these is wrapped, and `src/lib/atlas-api.server.ts` asserts the exact shapes:

| Call                                             | Body                                                        |
| ------------------------------------------------ | ----------------------------------------------------------- |
| `POST /api/workflow-runs`                        | `{"run": {…}}`                                              |
| `GET /api/workflow-runs/{id}`                    | `{"run": …, "nodes": …, "edges": …, "approvals": …}`        |
| `GET /api/workflow-runs/{id}/artifacts`          | `{"artifacts": [...]}`                                      |
| `POST /api/workflows/{id}/test-approval-webhook` | `{"test": {"ok": bool, "status"?: int, "reason"?: string}}` |

Two fields on those payloads are newer than most of this document and are already consumed
here. Each `approvals[]` row carries `overdue_level` (integer, 0 = nobody has been chased yet),
which drives the "Escalated to level N" line on the pending-approval card. Each delivery row
carries `payload` — the frozen event body for an `approval_overdue` reminder, `null` for a
run-completion delivery — and `payload.event` is the only thing that tells the two kinds of
delivery apart on the Deliveries page.

`SNIPPET_ENVELOPE` in `src/lib/workflow-run-contract.ts` is the single source of truth for the
generated integration examples, and `tests/contract/mutations.contract.test.ts` walks those paths
against a live Atlas so a snippet cannot claim an access path the wire does not satisfy.

`src/lib/workflow-run-contract.ts` mirrors the placeholder grammar above (using `\p{L}\p{N}_`
because JavaScript's `\w` is ASCII-only while Python's is Unicode-aware); since the
manager-prompt-parity requalification it treats a worker's and a manager's `{input.*}` reference
identically, and no longer carries a separate manager-only bucket (see the requalification note
above).

`GET /api/workflow-runs/{id}` and the `POST /api/workflow-runs` create response also carry
`interface_snapshot` and `workflow_version_snapshot` (Milestone C) alongside the pre-existing
`graph_snapshot`/`policy_snapshot` — all four are returned by Atlas's plain `SELECT *` but are
**absent from the formal `openapi.yaml` `WorkflowRun` schema** (it only declares
`additionalProperties: true`); Atlas's own prose API reference documents them, and this repo's
`AtlasWorkflowRun` type (`src/lib/atlas-types.ts`) names all four explicitly rather than trusting
a codegen pass from the OpenAPI document.

## Role and permission matrix (UI gating only)

Atlas enforces these centrally in `_dispatch`; the frontend mirrors them **only** to hide/disable
actions (UX). Never use this as the security boundary. Re-verified unchanged at Atlas `375ac85`.

Role → permissions:

| Role       | Permissions                                                                                                                                                      |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `admin`    | all: `read`, `audit.read`, `jobs.run`, `workflows.run`, `approvals.decide`, `workflows.manage`, `workers.poll`, `resources.manage`, `deliveries.read`, `admin`   |
| `operator` | `read`, `jobs.run`, `workflows.run`, `approvals.decide`, `workflows.manage`, `workers.poll`, `resources.manage`, `deliveries.read` (no `admin`, no `audit.read`) |
| `auditor`  | `read`, `audit.read`, `deliveries.read`                                                                                                                          |
| `viewer`   | `read`                                                                                                                                                           |
| `approver` | `read`, `approvals.decide` (Atlas G1, `5cdb931`; adopted in U1, re-verified at `163a943`)                                                                        |

Route → required permission (used to decide which UI actions to show):

| Route (method)                                          | Permission         |
| ------------------------------------------------------- | ------------------ |
| any `GET`, plus `/api/me`, `POST /api/auth/logout`      | `read`             |
| `/api/users`, `/api/tokens`                             | `admin`            |
| `/api/workers` mutations                                | `admin`            |
| `POST /api/workers/poll`, `POST /api/workers/{id}/poll` | `workers.poll`     |
| `/api/audit`, `/api/usage`                              | `audit.read`       |
| `/api/jobs` (non-GET), `/api/routes/resolve`            | `jobs.run`         |
| `/api/approvals` (non-GET)                              | `approvals.decide` |
| `/api/workflows` (non-GET)                              | `workflows.manage` |
| `/api/workflow-runs`, `/api/artifacts` (non-GET)        | `workflows.run`    |
| `/api/workflow-triggers/{id}/fire`                      | `workflows.run`    |
| `/api/workflow-triggers` (other non-GET)                | `workflows.manage` |
| `/api/deliveries` (non-GET)                             | `workflows.run`    |
| `/api/packs` `POST`                                     | `workflows.manage` |
| everything else (non-GET)                               | `resources.manage` |

## Gate approvers and the approver inbox (U1, Atlas G1 `5cdb931`)

Adopted 2026-12-01 on `feat/u1-approver-inbox`; contract-tested in
`tests/contract/approvals-g1.contract.test.ts` against Atlas `5cdb931` (on Atlas `main` as
`a57ebe0`). Plan: `docs/APPROVER_INBOX_PLAN.md`.

- `GET /api/approvals?state=pending&eligible=me&limit=100` — the inbox. Atlas filters before the
  limit: restricted gates whose saved eligible set holds the caller, plus legacy gates for any
  decider; override authority alone does not qualify. Atlas before G1 ignores `eligible` (its
  handler reads only `limit`, `state`, `run_id`), so the same call lists every pending approval.
  `listApprovalsFn` accepts only `"me"`; Atlas answers anything else with
  `400 invalid_eligible_filter`.
- `POST /api/approvals/{id}/{approve|reject|choose}` with `{"override": true, "reason": ...}` —
  the admin override, sent only from the explicit **Admin override…** dialog.
  `decideApprovalFn` requires `override` to be a boolean and the reason to be 1–500 code points
  after trimming. `atlasDecideApproval` rewrites `403 approval_not_eligible` (kind `forbidden`)
  and `400 invalid_override_reason` (kind `validation`) into copy plus a stable `code`.
- Approval rows gain `decided_by`, `decided_by_username`, `decided_via`
  (`eligible | admin_override | legacy`), always present on G1 and null on pending, cancelled
  and pre-G1 decisions. The client keys G1 detection on the presence of `decided_via`
  (`hasDecisionReceipt`). `decided_by` (an account ID) is not shown.
- Trigger-started runs gain `trigger: {id, created_by, created_by_username}`; shown on run
  detail as the trigger and its creation-time username. Absent on direct and older runs.
- `approval_unstaffed` run events (`payload.approval_id`) mark a restricted gate whose eligible
  set resolved to nobody. Atlas has no event-type filter, so `findUnstaffedApprovalsFn` scans at
  most 5 pages of 1,000 events server-side and reports `complete: false` beyond that (see
  `ATLAS_LIMITATIONS.md`).
- `atlasLogin`, `atlasGetMeResponse` and `isAtlasUser` accept `approver` (it is in
  `ATLAS_ROLES`), so the Users page also offers the role.

## Gate-required workers (U2, Atlas G4 `163a943`)

Contract as read in `docs/specs/api-reference-en.md` and `docs/adr/0004-gate-required-workers.md`
at Atlas `163a943`:

- Every Worker carries a boolean `gate_required` (false on new and migrated rows). Only
  `POST /api/workers/{id}/gate-required` with exactly `{"gate_required": <boolean>}` changes
  it (admin; `400 invalid_gate_required`; unknown worker `404`; a same-value call adds no audit
  row). Upsert and polling never write it.
- `403 {"error":"worker_gate_required","worker_id"}` refuses a marked winning worker without
  authority. Of the routes flow-designer calls, only the AI builder routes can return it
  (`draft`, `explain`, `repair`, `suggest-triggers`, `suggest-workers`) when the selected
  `workflow_builder` worker is marked. flow-designer sends no ad-hoc job and no route preview.
- `400 {"error":"workflow_worker_gate_required","worker_id","node_key","reason"}` rejects a
  worker or manager pin to a marked worker (directly or through its workspace) without a
  qualifying guard, on create, PUT, validate, pack import and the final draft or repair
  result. `reason` is one of `node_is_start`, `missing_incoming_edges`,
  `invalid_predecessor`, `guard_join_is_start`, `guard_join_missing_incoming_edges`,
  `guard_gate_requires_approvers_and_exclusion`.
- A guarding gate is a `human_gate` with valid `approvers` and `exclude_requester: true`,
  directly before the protected node or before its sole `all` join.
- Background refusals put `worker_gate_required` in the node, job or handoff `error`, or
  `worker_gate_required_recovery_replay` when the visit was already dispatched once. A replay
  needs a new run and a new approval.
- ADR 0004 decision 12: `POST /api/workflow-triggers/{id}/fire` makes the **firing** account
  the run's private requester, so whoever fires from flow-designer cannot decide or override
  that run's gates with `exclude_requester: true`. Scheduler and internal-event fires keep
  `system:trigger`. The requester is never returned; the run's `trigger` receipt is
  provenance only.

Adopted in flow-designer (U2):

- `readGateRefusal` (`src/lib/gate-refusals.ts`), called from `atlasRequest`, turns the 403
  into its own error kind `gate_required` (code `worker_gate_required`), so no surface presents
  it as a role problem. The two 400s (`workflow_worker_gate_required`, and G1's
  `invalid_gate_approvers` with `unknown_user`, `inactive_user`, `user_cannot_decide`,
  `role_cannot_decide`, `invalid_shape`) stay `validation` with a code and copy for each
  `reason`. Their message starts "workflow node <key> ", so the editor anchors it to that node
  as it does Atlas's own validator sentences.
- The gate inspector reads and writes `approvers` and keeps their nested key presence on a
  round trip (one username per line, since Atlas allows a comma in a username). A graph whose
  selectors the model does not understand still fails closed.
- The editor omits `graph` and `policy` from its PUT when they equal what it loaded or last
  saved and Atlas has not moved since, so Atlas keeps its stored bytes. Re-sending the
  editor's normalised form (an implicit edge condition written out, say) would count as a
  content change and make Atlas G4 re-check every gate-required pin. When the only change is
  a status of `draft` or `disabled`, the save is Atlas's status-only PUT (`status` and
  `expected_version` alone, `atlasDemoteWorkflow`), which also skips the G1 approver checks.
  Together they keep a stale workflow demotable (ADR 0003 status-only rule, ADR 0004
  decision 3). The editor compares gate selectors by meaning (`comparableGraphJson`: sorted
  lists, no empty list or false `exclude_requester`), so a touched and reverted field is not a
  change.
- Fleet shows `gate_required` (null on an Atlas before G4, shown as "not reported") and lets
  an admin set it through `setWorkerGateRequiredFn` behind a confirmation.
- Run detail explains `worker_gate_required` and
  `worker_gate_required_recovery_replay` next to Atlas's raw error, only when the error is
  exactly that code: worker text that mentions it is not Atlas's refusal.
- The trigger Fire confirmation says the firer becomes the run's requester. Contract fixtures
  were checked: none assumed `system:trigger` for an API fire.
- Contract: `tests/contract/g4-adoption.contract.test.ts` (10 cases against `163a943`; the
  tenth reaches `worker_gate_required_recovery_replay` for real, through a paused failure).

## Retirement follow-ups F1, F2, F4 (2026-12-02, Atlas `163a943`)

Contract-tested in `tests/contract/u0-followups.contract.test.ts`.

- `POST /api/workflow-triggers/{id}/fire` answers 202 with `{trigger, event, run}` even when no
  run starts. A disabled trigger or a duplicate dedupe key gives an `ignored` event, and a
  refused start gives a `failed` event whose `error` is the refusal's text (for example
  `workflow_not_runnable: draft_requires_test_mode (status: draft)`). `fireTriggerFn` now
  returns `{runId, eventState, eventError}` (`src/lib/trigger-fire.ts`), and the triggers page
  says "Run started" or "No run started" with the reason.
- `GET /api/workflow-triggers/{id}/events?limit=` lists a trigger's fires, newest first.
  Atlas writes a `received` row before the `started` one, so one successful fire is two rows.
  `listTriggerEventsFn` maps state, run, error and time; the payload is not shown.
- `GET /api/jobs/{id}` carries `parent_job_id`, `callback_deadline_at` and the handoff fields
  (`handoff_worker_id`, `handoff_workspace_id`, `handoff_job_id`, `handoff_error`). Job detail
  shows them. A running job streams over the same-origin relay `api.jobs.$id.events`.

## Trigger fire input (2026-12-03, Atlas `c36e9c5`)

`tests/e2e/trigger-followups.spec.ts` checks against the real Atlas: a fire without a required
field, the sample prefill, the local schema check, the Draft warning, the payload on the run and
on the trigger event, and the latch. `tests/unit/u0-followups.test.ts` covers the `{}` cases of
`fireInputSeed`. The `default_reply` merge is read from Atlas's source (`atlas/workflows.py`),
not tested here.

- `fire_trigger` passes the fire's `payload` to `start_workflow` as the run input. On an enabled
  trigger, a fire without a field the workflow's interface requires is answered 202 with a
  `failed` event (`$: missing required property '…'`) and no run. Until 2026-12-03 the Fire
  dialog always sent `{}`, so such a workflow could not be fired from flow-designer at all.
- The Fire dialog now sends the JSON object typed there. It starts from the workflow's v1
  `interface.sample_input` (read through `editableWorkflowQuery`), or `{}` when there is none,
  the interface is a version this client cannot read, or the workflow cannot be read. A v1
  `input_schema` is checked locally first, with the same validator Run live test uses; Atlas's
  check stays the authority. A workflow whose status is not Active gets a warning, tied to the
  Fire button, since Atlas starts no run for it.
- Atlas stores the payload on the trigger event, and a run it starts takes the payload as its
  input.
- One confirmation is one fire: a ref latch stops a second click in the same task. The page sends
  no `dedupe_key`.
- When the workflow has a `default_reply` and the payload brings no `_meta.reply`, Atlas merges
  the default into the run's stored input.

## Atlas workflow templates (F3, 2026-12-02, Atlas `163a943`)

- `GET /api/workflow-templates` returns `{templates: [{id, name, description, graph, policy}]}`
  (four built-ins). `listWorkflowTemplatesFn` parses each like a stored workflow and fails
  closed (`toAtlasTemplateView` in `src/lib/workflow-examples.ts`); `/workflows` offers them
  under **From Atlas** and creates through the normal `POST /api/workflows`.
- The templates route by `role`. Atlas's create resolves role routing and refuses with
  `400 workflow node <key> role has no matching worker: <role>` until some worker has each
  role, as its `role` or one of its `tags`; nodes pinned to a worker or workspace are exempt.
  Every card names the roles of its unpinned nodes and shows that refusal in place. Contract-tested in
  `tests/contract/u0-followups.contract.test.ts`.

## Error and auth contract

- `401`: clear/revalidate the flow-designer session and redirect to `/auth`.
- `403`: render a forbidden state and keep the user on the page when possible.
- `404`: use route-level not-found handling for missing workflow/run/job IDs.
- `409`: show a conflict/retry action; do not blindly retry mutations.
- Login `429` carries `Retry-After`; disable/count down and require a fresh explicit submit.
  Other mutations still require explicit retry; reads/streams use bounded retry only.
- Every request must preserve Atlas error text for diagnostics without exposing credentials.

## Contract questions resolved by source inspection

Verified against Atlas `375ac85`; these are settled facts, not reasons to create a second backend:

- **Browser session cookie:** Atlas issues none (bearer-token only). flow-designer owns the browser session cookie and holds the Atlas bearer server-side.
- **Dashboard-session lifecycle:** login sessions expire after 8 hours by default, only five
  remain active per user by default, and login backoff is enforced in Atlas. Login and `/api/me`
  return public token id/expiry metadata for UI lifecycle handling.
- **SSE resume:** no `Last-Event-ID`; resume via `after=<seq>` (exclusive), dedupe by `id`/`seq`, terminal `event: close`. See the Job event SSE contract above.
- **Run-level live stream:** none. Combine per-job SSE with run refetch.
- **Roles:** exactly `admin`, `operator`, `viewer`, `auditor`, plus `approver` since Atlas G1 (`atlas/db.py` `ROLES`); permissions per role in `atlas/app.py` `ROLE_PERMISSIONS`. The UI hides/disables by role but always relies on Atlas for enforcement.
- **List pagination:** most lists remain bounded `limit` windows with no total. Workflow-run
  events are the exception: their additive sequence cursor returns `next_after` and `has_more`.

## Deployment decisions to resolve before coding

These depend on how Atlas and flow-designer are deployed and are the user's to make. They are enumerated with recommendations in `CONFIGURATION.md`:

- deployed Atlas private origin and the frontend public origin
- CORS/reverse-proxy topology (same-origin BFF vs split-origin)
- httpOnly cookie/session strategy, signing/encryption, and key rotation
- behavior across multiple stateless frontend replicas
- retention/pagination policy the UI should assume for run/job events
