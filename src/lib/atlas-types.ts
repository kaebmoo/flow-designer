/**
 * API-facing Atlas types.
 *
 * These mirror what Atlas actually returns (verified against the Atlas checkout at
 * bc49652), not what would be convenient for the UI. Components consume the view models in
 * `atlas-mappers.ts` instead of these shapes, so an Atlas response change is absorbed in one
 * place. This module is import-safe from client code: it contains types and pure guards only.
 *
 * Phase 2 adds the read-only domain entities. Every field below was read out of the Atlas
 * checkout at `bc49652` (`atlas/db.py` schema + `atlas/app.py` handlers), not out of the
 * OpenAPI document — where the two disagree, the code is what ships.
 */

import { ATLAS_LIMIT_MAX, ATLAS_LIMIT_MIN } from "./atlas-limits";
import type { JsonObject, JsonValue } from "./workflow-graph";

/** The five roles Atlas recognises (`approver` since Atlas G1). Atlas is the only authority that enforces them. */
export const ATLAS_ROLES = ["admin", "operator", "viewer", "auditor", "approver"] as const;
export type AtlasRole = (typeof ATLAS_ROLES)[number];

export const ATLAS_USER_STATUSES = ["active", "disabled"] as const;
export type AtlasUserStatus = (typeof ATLAS_USER_STATUSES)[number];

/**
 * A user as returned by `POST /api/auth/login` and `GET /api/me`.
 *
 * `id` is nullable on purpose: Atlas's loopback bypass (`ATLAS_LOOPBACK_NO_AUTH`) and its
 * legacy shared-token identity both return `{"id": null, "role": "admin"}` with username
 * `local` / `legacy`. Treating `id` as a guaranteed string would crash the BFF against a
 * loopback-configured Atlas. `created_at`/`updated_at` are present on login but *absent*
 * from `/api/me`, so both are optional.
 */
export interface AtlasUser {
  id: string | null;
  username: string;
  role: AtlasRole;
  status?: AtlasUserStatus;
  created_at?: string;
  updated_at?: string;
}

/** `POST /api/auth/login` — 200. `token` is the raw bearer, shown exactly once. */
export interface AtlasLoginResponse {
  token: string;
  user: AtlasUser;
  session?: AtlasSession;
}

/** `GET /api/me` — 200. */
export interface AtlasMeResponse {
  user: AtlasUser;
  session?: AtlasSession;
}

/** Public dashboard-session metadata; never the bearer secret. */
export interface AtlasSession {
  token_id: string;
  expires_at: string;
}

export function isAtlasSession(value: unknown): value is AtlasSession {
  if (value === null || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.token_id === "string" &&
    candidate.token_id.length > 0 &&
    typeof candidate.expires_at === "string" &&
    candidate.expires_at.length > 0 &&
    !Number.isNaN(Date.parse(candidate.expires_at))
  );
}

/** `POST /api/auth/logout` — 200. */
export interface AtlasLogoutResponse {
  logged_out: boolean;
}

/**
 * Every Atlas error body is this single-key envelope (`atlas/app.py` `_json` error paths,
 * normative as `schemas.Error` in the Atlas OpenAPI document).
 */
export interface AtlasErrorBody {
  error: string;
}

/**
 * Normalised failure kinds. Every Atlas call funnels into exactly one of these so callers
 * branch on a closed union instead of re-deriving meaning from status codes.
 *
 * `conflict` and `rate_limited` are carried because Atlas `bc49652` emits them for conditional
 * workflow saves and login backoff respectively.
 */
export type AtlasErrorKind =
  | "validation" // 400/422 — request rejected
  | "unauthorized" // 401 — no session, or the bearer is expired/revoked
  | "forbidden" // 403 — authenticated but the role lacks the permission
  | "gate_required" // 403 worker_gate_required — a worker setting (Atlas G4), never a role problem
  | "not_found" // 404
  | "conflict" // 409
  | "rate_limited" // 429
  | "server" // 5xx
  | "timeout" // the request deadline elapsed
  | "network" // DNS/TCP/TLS failure — Atlas was never reached
  | "protocol"; // reached Atlas, but the response was not the JSON we require

export function isAtlasRole(value: unknown): value is AtlasRole {
  return typeof value === "string" && (ATLAS_ROLES as readonly string[]).includes(value);
}

/**
 * Structural guard for an Atlas user. Deliberately permissive about unknown extra fields
 * (Atlas may add some) and strict about the ones we actually depend on.
 */
export function isAtlasUser(value: unknown): value is AtlasUser {
  if (value === null || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  const idOk = candidate.id === null || typeof candidate.id === "string";
  return idOk && typeof candidate.username === "string" && isAtlasRole(candidate.role);
}

/** Extracts Atlas's `{"error": "..."}` message, or undefined if the body is not that shape. */
export function readAtlasErrorMessage(value: unknown): string | undefined {
  if (value === null || typeof value !== "object") return undefined;
  const candidate = (value as Record<string, unknown>).error;
  return typeof candidate === "string" ? candidate : undefined;
}

// ---------------------------------------------------------------------------
// Domain entities (read-only, Phase 2)
// ---------------------------------------------------------------------------

/**
 * Atlas state vocabularies are deliberately typed as plain `string`.
 *
 * `atlas/db.py` stores them as free TEXT with no CHECK constraint, and the executor can add a
 * state without a schema migration. Narrowing them to a union here would make an unrecognised
 * Atlas state a *type* error the compiler cannot see and a *runtime* value the UI would drop
 * on the floor. Instead the UI renders whatever Atlas said and falls back to a neutral tone.
 */

/**
 * `GET /api/workers` / `GET /api/workers/{id}` (`atlas/app.py:399,417`).
 *
 * `token` is never present: the handler runs every worker through `_public_worker`
 * (`atlas/app.py:1226-1230`), which pops the token and substitutes `token_set`.
 */
export interface AtlasWorker {
  id: string;
  name: string;
  base_url: string;
  role: string;
  tags: string[];
  status: string;
  last_seen_at: string | null;
  agent_info: Record<string, unknown>;
  last_error: string | null;
  created_at: string;
  updated_at: string;
  sync_mode: string;
  token_set: boolean;
  /** Atlas G4 (ADR 0004): always a boolean there; absent from an Atlas before G4. */
  gate_required?: boolean;
}

/** `GET /api/workspaces/{id}` (`atlas/app.py:471`). */
export interface AtlasWorkspace {
  id: string;
  worker_id: string;
  workspace_key: string;
  workspace_dir: string;
  company: string;
  tags: string[];
  created_at: string;
  updated_at: string;
}

/**
 * `GET /api/workspaces` (`atlas/app.py:458`).
 *
 * The list SQL joins `workers` (`atlas/db.py:2202-2212`); the by-id route does not. The two
 * shapes genuinely differ, so they are two types rather than one optional-field type.
 */
export interface AtlasWorkspaceListRow extends AtlasWorkspace {
  worker_name: string;
  worker_status: string;
}

/** The semantic graph Atlas stores. Only the fields the read-only UI needs are named. */
export interface AtlasWorkflowGraph {
  start?: string;
  nodes?: unknown[];
  edges?: unknown[];
}

/**
 * Atlas's authoritative, optional per-workflow application interface
 * (`atlas/workflow_interface.py`, Atlas checkout `15c4876aa4f86e109a3cc52d6a299f46791053a2`).
 *
 * `schema_version` is the interface-*format* version, distinct from both the workflow's own
 * `version` and the pack schema version. This client understands exactly
 * {@link WORKFLOW_INTERFACE_SCHEMA_VERSION}; any other value must be treated as unknown and left
 * completely alone — see `toWorkflowEditableView` in `atlas-mappers.ts`, which is the one place
 * that decides editable-vs-read-only, never a silent drop or reinterpretation.
 */
export interface AtlasWorkflowInterfaceOutput {
  key: string;
  /** Atlas's v1 vocabulary is exactly `"text"` and `"json"`, typed open for forward safety. */
  kind: string;
  title?: string;
  description?: string;
}

export interface AtlasWorkflowInterface {
  schema_version: number;
  /**
   * Typed as {@link JsonObject}, not `Record<string, unknown>`, on purpose: this type crosses
   * the `createServerFn` boundary (as part of {@link WorkflowEditableView.interface} and
   * {@link AtlasWorkflowRun.interface_snapshot}), and TanStack Start's serializability check
   * rejects an `unknown` index signature. `JsonObject` is a closed recursive JSON union, so it
   * passes that check the same way `default_reply` already does.
   */
  input_schema: JsonObject;
  sample_input?: JsonObject;
  outputs?: AtlasWorkflowInterfaceOutput[];
  primary_output?: string;
}

/** The only interface schema version this client can edit. */
export const WORKFLOW_INTERFACE_SCHEMA_VERSION = 1;

/**
 * Structural guard only — enough to route a value to the versioned mapper. Does not validate
 * Atlas's bounded profile; that check is `workflow-interface-contract.ts`'s job, and the
 * authoritative check is Atlas's own `PUT`/`POST /api/workflows` response.
 */
export function isAtlasWorkflowInterfaceShape(value: unknown): value is AtlasWorkflowInterface {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.schema_version === "number" &&
    candidate.input_schema !== null &&
    typeof candidate.input_schema === "object" &&
    !Array.isArray(candidate.input_schema)
  );
}

/**
 * Workflow status is execution policy, enforced by Atlas at every start path
 * (`atlas/workflows.py ensure_workflow_runnable`): draft allows explicit test runs only,
 * active allows test and production, disabled blocks everything. The BFF validates this closed
 * vocabulary before forwarding create/update mutations, so it is safe to offer as a selector.
 */
export const WORKFLOW_STATUSES = ["draft", "active", "disabled"] as const;
export type WorkflowStatus = (typeof WORKFLOW_STATUSES)[number];

export function isWorkflowStatus(value: unknown): value is WorkflowStatus {
  return (WORKFLOW_STATUSES as readonly unknown[]).includes(value);
}

/** Which class of run a start request is; Atlas checks it against the workflow's status. */
export type WorkflowExecutionMode = "test" | "production";

/**
 * `GET /api/workflows` / `GET /api/workflows/{id}` (`atlas/app.py:541,590`).
 *
 * There is no `enabled` column on a definition (`atlas/db.py:312-322`) — `enabled` belongs to
 * triggers. `graph`/`policy` decode to `{}` rather than null when the column is SQL NULL.
 *
 * `interface` is optional as well as nullable: an Atlas checkout before migration 015 omits the
 * key entirely, while a migrated Atlas with no stored interface answers `"interface": null`. Both
 * mean exactly the same thing — a legacy workflow with no authoritative contract — so every
 * consumer must treat `undefined` and `null` identically here; only the write side (`interface`
 * on {@link AtlasWorkflowWrite} in `atlas-api.server.ts`) gives the two states different meaning.
 */
export interface AtlasWorkflowDefinition {
  id: string;
  name: string;
  description: string;
  version: number;
  status: string;
  graph: AtlasWorkflowGraph;
  policy: Record<string, unknown>;
  default_reply?: AtlasWorkflowDefaultReply | null;
  interface?: AtlasWorkflowInterface | null;
  created_at: string;
  updated_at: string;
}

/** POST /api/workflows/draft — validated proposal; never persisted by Atlas. */
export interface AtlasWorkflowDraft {
  name: string;
  description: string;
  graph: JsonObject;
  policy: JsonObject;
  triggers: JsonObject[];
  explanation: string;
  warnings: string[];
}

/** `POST /api/workflows/suggest-workers` — one proposal per unresolved agent node. */
export interface AtlasWorkerSuggestion {
  node_id: string;
  role: string;
  worker_id?: string;
  workspace_id?: string;
  reason: string;
  state: "matched" | "fallback" | "unavailable";
}

export function isAtlasWorkerSuggestion(value: unknown): value is AtlasWorkerSuggestion {
  if (!isPlainAtlasObject(value)) return false;
  return (
    typeof value.node_id === "string" &&
    typeof value.role === "string" &&
    typeof value.reason === "string" &&
    (value.state === "matched" || value.state === "fallback" || value.state === "unavailable") &&
    (value.worker_id === undefined || typeof value.worker_id === "string") &&
    (value.workspace_id === undefined || typeof value.workspace_id === "string")
  );
}

/** `TriggerDraft` returned by repair and suggest-triggers; it is not persisted by Atlas. */
export interface AtlasTriggerDraft {
  name?: string;
  type?: string;
  config: JsonObject;
  enabled?: boolean;
}

export function isAtlasTriggerDraft(value: unknown): value is AtlasTriggerDraft {
  if (!isPlainAtlasObject(value) || !isPlainAtlasObject(value.config)) return false;
  return (
    (value.name === undefined || typeof value.name === "string") &&
    (value.type === undefined || typeof value.type === "string") &&
    (value.enabled === undefined || typeof value.enabled === "boolean")
  );
}

export function isAtlasWorkflowDraft(value: unknown): value is AtlasWorkflowDraft {
  if (!isPlainAtlasObject(value)) return false;
  return (
    typeof value.name === "string" &&
    typeof value.description === "string" &&
    isPlainAtlasObject(value.graph) &&
    isPlainAtlasObject(value.policy) &&
    Array.isArray(value.triggers) &&
    value.triggers.every(isPlainAtlasObject) &&
    typeof value.explanation === "string" &&
    Array.isArray(value.warnings) &&
    value.warnings.every((warning) => typeof warning === "string")
  );
}

/** The opaque-but-typed bundle carried by the pack endpoints. Unknown JSON keys are preserved. */
export interface AtlasPackWorkflow {
  name: string;
  description: string;
  version: number;
  status: string;
  graph: JsonObject;
  policy: JsonObject;
  interface?: AtlasWorkflowInterface | null;
}

export interface AtlasPackTrigger {
  workflow: number;
  name: string;
  type: string;
  config: JsonObject;
  enabled: boolean;
}

export interface AtlasPackSignature {
  algorithm: string;
  value: string;
}

/** `GET /api/packs/{definitionId}/export` returns the bundle itself under `pack`. */
export interface AtlasPackBundle {
  schema_version: number;
  name: string;
  version: string;
  description: string;
  roles: JsonValue[];
  sample_input: JsonObject;
  docs: string;
  workflows: AtlasPackWorkflow[];
  triggers: AtlasPackTrigger[];
  signature?: AtlasPackSignature;
}

export interface AtlasPackCreatedWorkflow extends JsonObject {
  id: string;
  name: string;
}

export interface AtlasPackCreatedTrigger extends JsonObject {
  id: string;
}

/** `POST /api/packs/import` — 201. */
export interface AtlasPackImportResponse {
  pack: { name: string; version: string };
  workflows: AtlasPackCreatedWorkflow[];
  triggers: AtlasPackCreatedTrigger[];
}

function isPlainAtlasObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function isAtlasPackBundle(value: unknown): value is AtlasPackBundle {
  if (!isPlainAtlasObject(value)) return false;
  return (
    value.schema_version !== undefined &&
    typeof value.schema_version === "number" &&
    typeof value.name === "string" &&
    typeof value.version === "string" &&
    typeof value.description === "string" &&
    Array.isArray(value.roles) &&
    isPlainAtlasObject(value.sample_input) &&
    typeof value.docs === "string" &&
    Array.isArray(value.workflows) &&
    Array.isArray(value.triggers)
  );
}

export function isAtlasPackImportResponse(value: unknown): value is AtlasPackImportResponse {
  if (!isPlainAtlasObject(value)) return false;
  const pack = value.pack;
  if (
    !isPlainAtlasObject(pack) ||
    typeof pack.name !== "string" ||
    typeof pack.version !== "string"
  ) {
    return false;
  }
  if (!Array.isArray(value.workflows) || !Array.isArray(value.triggers)) return false;
  return (
    value.workflows.every(
      (workflow) =>
        isPlainAtlasObject(workflow) &&
        typeof workflow.id === "string" &&
        typeof workflow.name === "string",
    ) &&
    value.triggers.every((trigger) => isPlainAtlasObject(trigger) && typeof trigger.id === "string")
  );
}

export interface AtlasWorkflowDefaultReply {
  mode?: "webhook" | "none";
  callback_url?: string | null;
  correlation_id?: string;
  [key: string]: unknown;
}

export function isAtlasWorkflowDefaultReply(
  value: unknown,
): value is AtlasWorkflowDefaultReply | null {
  if (value === null) return true;
  if (value === undefined || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  if (candidate.mode !== undefined && candidate.mode !== "webhook" && candidate.mode !== "none") {
    return false;
  }
  if (
    candidate.callback_url !== undefined &&
    candidate.callback_url !== null &&
    typeof candidate.callback_url !== "string"
  ) {
    return false;
  }
  if (candidate.correlation_id !== undefined && typeof candidate.correlation_id !== "string") {
    return false;
  }
  return true;
}

/**
 * `GET /api/workflow-runs` (envelope key `runs`) and the `run` of `GET /api/workflow-runs/{id}`
 * (`atlas/app.py:643,668`).
 *
 * `graph_snapshot`/`policy_snapshot`/`interface_snapshot`/`workflow_version_snapshot` are
 * returned by `SELECT *` on both routes even though the Atlas OpenAPI schema omits all four
 * (confirmed by `openapi.yaml`'s `WorkflowRun` component: `additionalProperties: true`, no named
 * property for any of them — Atlas's own API reference documents them in prose instead). They are
 * typed here so the mapper can drop the unbounded ones explicitly rather than forwarding a blob
 * to the browser on every list row.
 */
export interface AtlasWorkflowRun {
  id: string;
  workflow_definition_id: string | null;
  name: string;
  state: string;
  input: Record<string, unknown>;
  current_nodes: string[];
  counters: Record<string, unknown>;
  error: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  updated_at: string;
  /** Nullable defensively: rows written before Atlas migration 004 have no snapshot. */
  graph_snapshot: AtlasWorkflowGraph | null;
  policy_snapshot: Record<string, unknown> | null;
  /**
   * The `interface` the workflow definition had at the moment this run was created, frozen —
   * never the live definition's. `undefined` on an Atlas older than migration 015; `null` on a
   * migrated Atlas whose run started against a workflow with no interface (or a pre-migration
   * run, backfilled to `null`). Both again mean "no authoritative contract for this run" and must
   * be treated identically; see `toRunDetailView` in `atlas-mappers.ts`.
   */
  interface_snapshot?: AtlasWorkflowInterface | null;
  /** The workflow `version` this run started against, frozen the same way. */
  workflow_version_snapshot?: number | null;
  /** Present only on trigger-started runs created by a G1 Atlas; absent on direct and older runs. */
  trigger?: AtlasRunTriggerReceipt;
}

/** A runtime node of a run (`atlas/app.py:669`, `atlas/db.py:340-356`). Ordered oldest-first. */
export interface AtlasRuntimeNode {
  id: string;
  run_id: string;
  node_key: string;
  state: string;
  job_id: string | null;
  attempt: number;
  input_artifacts: string[];
  output_artifacts: string[];
  error: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  updated_at: string;
}

/** A runtime edge of a run (`atlas/app.py:670`, `atlas/db.py:358-366`). Has no `updated_at`. */
export interface AtlasRuntimeEdge {
  id: string;
  run_id: string;
  from_node: string;
  to_node: string;
  condition_result: Record<string, unknown>;
  created_at: string;
}

/** A human-gate approval attached to a run (`atlas/app.py:671`, `atlas/db.py:380-397`). */
export interface AtlasApproval {
  id: string;
  run_id: string;
  workflow_node_id: string | null;
  node_key: string;
  approval_key: string;
  label: string;
  reason: string;
  choices: Array<{ id?: string; label?: string }>;
  selected_choice: string | null;
  state: string;
  created_at: string;
  decided_at: string | null;
  updated_at: string;
  /** Highest overdue-reminder step already notified (D2c-2); 0 or absent means none. */
  overdue_level?: number;
  /**
   * Decision receipt (Atlas G1, ADR 0003). Always present on a G1 Atlas, null on pending,
   * cancelled and pre-G1 decisions; the keys are absent entirely on an Atlas before G1, which is
   * how this client tells the two apart (`hasDecisionReceipt`).
   */
  decided_by?: string | null;
  decided_by_username?: string | null;
  decided_via?: AtlasDecisionMethod | null;
}

/** How a G1 approval was decided: a saved eligible member, an explicit admin override, or the pre-G1 rule. */
export type AtlasDecisionMethod = "eligible" | "admin_override" | "legacy";

/** Trigger receipt on a trigger-started run (Atlas G1): the trigger and who created it, frozen at creation. */
export interface AtlasRunTriggerReceipt {
  id: string;
  created_by: string | null;
  created_by_username: string | null;
}

/** `GET /api/workflow-runs/{id}` (`atlas/app.py:666-673`). */
export interface AtlasWorkflowRunDetail {
  run: AtlasWorkflowRun;
  nodes: AtlasRuntimeNode[];
  edges: AtlasRuntimeEdge[];
  approvals: AtlasApproval[];
}

/** `GET /api/jobs/{id}` (`atlas/app.py:515`). A plain `SELECT *`, so no joined columns. */
export interface AtlasJob {
  id: string;
  conversation_id: string | null;
  worker_id: string;
  workspace_id: string | null;
  parent_job_id: string | null;
  state: string;
  prompt: string;
  model: string;
  route_reason: string;
  thclaws_session_id: string | null;
  assistant_text: string;
  error: string | null;
  /** SQLite integer, not a JSON boolean. */
  cancel_requested: number;
  execution: string;
  callback_deadline_at: string | null;
  /** Handoff: a follow-up job Atlas submits when this one finishes. Null when none is set. */
  handoff_worker_id?: string | null;
  handoff_workspace_id?: string | null;
  handoff_prompt?: string;
  handoff_job_id?: string | null;
  handoff_error?: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  updated_at: string;
  collect_files: string[];
}

/**
 * `GET /api/jobs` (`atlas/app.py:503`).
 *
 * The list SQL joins worker and workspace (`atlas/db.py:2605-2618`); the by-id route does not.
 * `workspace_key` is null when the job has no workspace (LEFT JOIN).
 */
export interface AtlasJobListRow extends AtlasJob {
  worker_name: string;
  workspace_key: string | null;
}

/**
 * `GET /api/metrics` (`atlas/app.py:376-380`, `atlas/db.py:753-786`).
 *
 * The three maps are SQL `GROUP BY` results, so a state with zero rows is *absent*, not zero.
 * Callers must default a missing key rather than assume every state is present.
 *
 * These are lifetime totals. Atlas exposes no windowed (24h) run aggregate outside
 * `/api/usage`, which requires the `audit.read` permission — see `docs/ATLAS_LIMITATIONS.md`.
 */
export interface AtlasMetrics {
  workers: Record<string, number>;
  jobs: Record<string, number>;
  workflow_runs: Record<string, number>;
  workflow_definitions: number;
  triggers_enabled: number;
  approvals_pending: number;
  artifacts: number;
  usage_events: number;
  usage_units: number;
  schema_version: number;
  version: string;
  time: string;
}

// ---------------------------------------------------------------------------
// Mutation-era entities (Phase 3)
// ---------------------------------------------------------------------------

/** One entry of `GET /api/workflow-templates`: Atlas's built-in starter workflows. */
export interface AtlasWorkflowTemplate {
  id: string;
  name: string;
  description?: string;
  graph: unknown;
  policy?: unknown;
}

/**
 * One row of `GET /api/workflow-triggers/{id}/events`, newest first. `payload` is the fire's
 * business input and is deliberately not typed or shown.
 */
export interface AtlasTriggerEvent {
  id: string;
  trigger_id: string;
  run_id: string | null;
  state: string;
  error: string | null;
  dedupe_key: string | null;
  created_at: string;
}

/**
 * `GET/POST/PUT /api/workflow-triggers…` (`atlas/app.py:759-814`, `atlas/db.py:413-425`).
 *
 * `enabled` is the SQLite integer 1/0, **not** a JSON boolean — the column is `INTEGER` and
 * `row_to_dict` decodes only `config` (`atlas/db.py:134-156`). Typing it as `boolean` here
 * would make `enabled === true` silently false for an enabled trigger.
 *
 * The three `last_event_*` fields are present on the **list** route only; the by-id, create,
 * and update routes are a plain `SELECT *` and omit them (`atlas/db.py:1493-1496`).
 */
export interface AtlasWorkflowTrigger {
  id: string;
  workflow_definition_id: string;
  name: string;
  type: string;
  config: Record<string, unknown>;
  enabled: number;
  last_fired_at: string | null;
  next_fire_at: string | null;
  created_at: string;
  updated_at: string;
  last_event_state?: string | null;
  last_event_error?: string | null;
  last_event_at?: string | null;
}

/** `GET /api/workflow-triggers/{id}/events` (`atlas/db.py:427-435`). */
export interface AtlasTriggerEvent {
  id: string;
  trigger_id: string;
  run_id: string | null;
  payload: Record<string, unknown>;
  state: string;
  error: string | null;
  created_at: string;
}

/** `GET /api/deliveries`, `POST /api/deliveries/{id}/retry` (`atlas/db.py:520-533`). */
export interface AtlasDelivery {
  id: string;
  run_id: string;
  url: string;
  correlation_id: string | null;
  status: string;
  attempts: number;
  max_attempts: number;
  last_error: string | null;
  created_at: string;
  updated_at: string;
  delivered_at: string | null;
  /**
   * Frozen event body for a non-completion delivery (`approval_overdue`); absent or `{}` for a
   * run-completion delivery, whose body Atlas rebuilds from the run on every attempt.
   */
  payload?: JsonObject | null;
}

/**
 * `GET /api/artifacts/{id}`, `GET /api/workflow-runs/{id}/artifacts` (`atlas/db.py:399-411`).
 *
 * `content` is a decoded JSON value when `kind === "json"` and a plain string otherwise
 * (`_public_artifact`, `atlas/app.py:1425-1429`). For `kind === "file_ref"` it is the opaque
 * upload id — the bytes come from `GET /api/artifacts/{id}/content`, which is the only Atlas
 * route in this client that does not answer with JSON.
 */
export interface AtlasArtifactListRow {
  id: string;
  run_id: string | null;
  job_id: string | null;
  key: string;
  kind: string;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface AtlasArtifact extends AtlasArtifactListRow {
  content: unknown;
}

/** The artifact kinds Atlas accepts (`atlas/db.py:22`). */
export const ARTIFACT_KINDS = [
  "text",
  "json",
  "markdown",
  "file_ref",
  "summary",
  "decision",
] as const;

function isArtifactKind(value: unknown): boolean {
  return typeof value === "string" && (ARTIFACT_KINDS as readonly string[]).includes(value);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasOwn(value: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function isNullableString(value: unknown): boolean {
  return value === null || typeof value === "string";
}

function isArtifactMetadata(value: unknown): value is Record<string, unknown> {
  return isPlainRecord(value);
}

function isAtlasArtifactBase(value: unknown): value is AtlasArtifactListRow {
  if (!isPlainRecord(value)) return false;
  return (
    typeof value.id === "string" &&
    value.id.length > 0 &&
    isNullableString(value.run_id) &&
    isNullableString(value.job_id) &&
    typeof value.key === "string" &&
    value.key.length > 0 &&
    isArtifactKind(value.kind) &&
    isArtifactMetadata(value.metadata) &&
    typeof value.created_at === "string" &&
    value.created_at.length > 0 &&
    typeof value.updated_at === "string" &&
    value.updated_at.length > 0
  );
}

/** Global artifact list rows are metadata-only: `content` must not be present. */
export function isAtlasArtifactListRow(value: unknown): value is AtlasArtifactListRow {
  return isPlainRecord(value) && isAtlasArtifactBase(value) && !hasOwn(value, "content");
}

/** By-id and run/job-scoped artifact rows carry inline content. */
export function isAtlasArtifact(value: unknown): value is AtlasArtifact {
  return isPlainRecord(value) && isAtlasArtifactBase(value) && hasOwn(value, "content");
}

/**
 * `GET /api/artifacts?limit=&run_id=&job_id=&key=&kind=` — the global listing.
 *
 * A newest-first *display window*, not the complete set: `total` counts every artifact
 * matching the filters and `limit` is the effective (clamped) window size, so a client can
 * say "latest N of TOTAL" truthfully. The run/job-scoped routes remain the untruncated reads.
 */
export interface AtlasArtifactListing {
  artifacts: AtlasArtifactListRow[];
  total: number;
  limit: number;
}

export function isAtlasArtifactListing(value: unknown): value is AtlasArtifactListing {
  if (!isPlainRecord(value)) return false;
  if (!Array.isArray(value.artifacts)) return false;
  if (!value.artifacts.every(isAtlasArtifactListRow)) return false;
  if (typeof value.total !== "number" || !Number.isInteger(value.total) || value.total < 0) {
    return false;
  }
  if (
    typeof value.limit !== "number" ||
    !Number.isInteger(value.limit) ||
    value.limit < ATLAS_LIMIT_MIN ||
    value.limit > ATLAS_LIMIT_MAX
  ) {
    return false;
  }
  return value.artifacts.length <= value.limit && value.artifacts.length <= value.total;
}

/** `POST /api/approvals/{id}/…` — the runner's return value *is* the whole body. */
export interface AtlasApprovalDecision {
  approval: AtlasApproval;
  run: AtlasWorkflowRun;
}

/**
 * `GET /api/workflow-runs/{id}/events?after=&limit=` (`atlas/app.py`, Atlas `bc49652`).
 * Persisted history, not SSE.
 *
 * `id` is an `INTEGER PRIMARY KEY AUTOINCREMENT` (`atlas/db.py:369`), so unlike every other
 * Atlas row it is a number — which is why these rows do not satisfy `isAtlasRow`.
 */
export interface AtlasWorkflowEvent {
  id: number;
  run_id: string;
  seq: number;
  event_type: string;
  node_key: string | null;
  payload: Record<string, unknown>;
  created_at: string;
}

export interface AtlasWorkflowEventPage {
  events: AtlasWorkflowEvent[];
  after: number;
  next_after: number;
  has_more: boolean;
}

export function isAtlasWorkflowEventPage(value: unknown): value is AtlasWorkflowEventPage {
  if (value === null || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  if (!Array.isArray(candidate.events) || !candidate.events.every(isAtlasWorkflowEvent))
    return false;
  return (
    isNonNegativeInteger(candidate.after) &&
    isNonNegativeInteger(candidate.next_after) &&
    typeof candidate.has_more === "boolean" &&
    candidate.next_after >= candidate.after
  );
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isAtlasWorkflowEvent(value: unknown): value is AtlasWorkflowEvent {
  if (value === null || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return (
    isNonNegativeInteger(candidate.id) &&
    typeof candidate.run_id === "string" &&
    isNonNegativeInteger(candidate.seq) &&
    typeof candidate.event_type === "string" &&
    (candidate.node_key === null || typeof candidate.node_key === "string") &&
    candidate.payload !== null &&
    typeof candidate.payload === "object" &&
    !Array.isArray(candidate.payload) &&
    typeof candidate.created_at === "string"
  );
}

// ---------------------------------------------------------------------------
// Operational-page entities (Phase 5)
// ---------------------------------------------------------------------------

/**
 * `GET /api/conversations`, `POST /api/conversations` (`atlas/app.py:479-486`,
 * `atlas/db.py:214-226`).
 *
 * The list is a **fixed window of the 100 most recently updated rows** — `list_conversations`
 * hardcodes `LIMIT 100` and accepts no parameter (`atlas/db.py:2245-2248`). There is no
 * get-by-id, update, or delete route: anything but the two operations above 404s.
 */
export interface AtlasConversation {
  id: string;
  title: string;
  preferred_worker_id: string | null;
  preferred_workspace_id: string | null;
  workspace_key: string;
  company: string;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

/** `GET /api/users/{id}` and the `user` of create/update (`atlas/db.py:896-902`). */
export interface AtlasUserRow {
  id: string;
  username: string;
  /** Constrained by Atlas (`_validate_role_status`), but typed open for forward safety. */
  role: string;
  status: string;
  created_at: string;
  updated_at: string;
}

/**
 * `GET /api/users` (`atlas/db.py:912-922`).
 *
 * The list SQL joins a live (un-revoked) token count per user; the by-id route does not.
 */
export interface AtlasUserListRow extends AtlasUserRow {
  token_count: number;
}

/**
 * Token **metadata** — `GET /api/tokens`, `GET/PUT /api/tokens/{id}` (`atlas/db.py:988-1014`).
 *
 * Never contains the token value: the SELECT lists columns explicitly and excludes
 * `token_hash`. The raw token exists in exactly one response — the create's `api_token`.
 */
export interface AtlasApiToken {
  id: string;
  user_id: string;
  name: string;
  last_used_at: string | null;
  created_at: string;
  revoked_at: string | null;
  username: string;
  purpose: "api" | "session";
  expires_at: string | null;
}

export function isAtlasApiToken(value: unknown): value is AtlasApiToken {
  if (value === null || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.id === "string" &&
    typeof candidate.user_id === "string" &&
    typeof candidate.name === "string" &&
    (candidate.purpose === "api" || candidate.purpose === "session") &&
    (candidate.expires_at === null ||
      (typeof candidate.expires_at === "string" &&
        !Number.isNaN(Date.parse(candidate.expires_at)))) &&
    (candidate.last_used_at === null || typeof candidate.last_used_at === "string") &&
    typeof candidate.created_at === "string" &&
    (candidate.revoked_at === null || typeof candidate.revoked_at === "string") &&
    typeof candidate.username === "string"
  );
}

/**
 * `POST /api/tokens` — 201 (`atlas/app.py:329-337`).
 *
 * `api_token` is the raw bearer, returned **once**; no later route can recover it (Atlas
 * stores only its hash). It must never enter a query cache, storage, a URL, or a log.
 */
export interface AtlasTokenCreated {
  token: AtlasApiToken;
  api_token: string;
}

/**
 * `GET /api/audit` rows (`atlas/db.py:452-460`, `727-751`). Newest first, bounded by `limit`;
 * `from`/`to` are inclusive created_at bounds. `id` is an autoincrement integer, so these rows
 * do not satisfy `isAtlasRow`.
 */
export interface AtlasAuditEntry {
  id: number;
  action: string;
  actor: string;
  resource_type: string;
  resource_id: string;
  details: Record<string, unknown>;
  created_at: string;
}

/** One row of the usage ledger (`atlas/db.py:842-859`; fields per `usage.py` CSV order). */
export interface AtlasUsageEvent {
  id: string;
  idempotency_key: string;
  run_id: string | null;
  job_id: string | null;
  node_key: string | null;
  worker_id: string | null;
  actor: string;
  kind: string;
  status: string | null;
  units: number;
  seconds: number | null;
  started_at: string | null;
  finished_at: string | null;
  model: string | null;
  tokens_prompt: number | null;
  tokens_output: number | null;
  created_at: string;
  metadata: Record<string, unknown>;
}

/**
 * `summarize_usage` (`atlas/usage.py:52-70`).
 *
 * `estimated_cost_usd` is a per-event visibility **estimate** Atlas froze at write time — the
 * ledger is mediation/CDR source data, not an invoice, and nothing here is a billable charge.
 */
export interface AtlasUsageTotals {
  workflow_runs: number;
  successful_workflow_runs: number;
  jobs: number;
  budget_units: number;
  wall_seconds: number;
  job_wall_seconds: number;
  tokens_prompt: number;
  tokens_output: number;
  estimated_cost_usd: number;
}

/**
 * `GET /api/usage?format=json` (`atlas/app.py:382-395`).
 *
 * No `limit` and no pagination exist on this route: the range decides the size, and the whole
 * ledger for that range comes back in one response.
 */
export interface AtlasUsageResponse {
  usage: AtlasUsageEvent[];
  totals: AtlasUsageTotals;
  from: string | null;
  to: string | null;
}

/** Structural guard for any Atlas row: an object carrying a non-empty string `id`. */
export function isAtlasRow(value: unknown): boolean {
  if (value === null || typeof value !== "object") return false;
  const id = (value as Record<string, unknown>).id;
  return typeof id === "string" && id.length > 0;
}

/** Guards `{ "<key>": [ …rows ] }`, the envelope every Atlas list route returns. */
export function isAtlasRowListEnvelope(value: unknown, key: string): boolean {
  if (value === null || typeof value !== "object") return false;
  const rows = (value as Record<string, unknown>)[key];
  return Array.isArray(rows) && rows.every(isAtlasRow);
}

/** Guards `{ "<key>": { …row } }`, the envelope every Atlas by-id route returns. */
export function isAtlasRowEnvelope(value: unknown, key: string): boolean {
  if (value === null || typeof value !== "object") return false;
  return isAtlasRow((value as Record<string, unknown>)[key]);
}
