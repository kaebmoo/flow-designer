/**
 * Server-only Atlas HTTP client.
 *
 * SERVER ONLY. Client code must never import this module — it holds the bearer token, the
 * private Atlas origin, and the timeout/retry policy. The browser reaches Atlas only through
 * `*.functions.ts` RPC wrappers.
 *
 * Design constraints (CLAUDE.md, docs/ARCHITECTURE.md):
 *  - Every export is a *typed, fixed operation*. `atlasRequest` is module-private on purpose:
 *    exporting it would turn this into a generic Atlas proxy, which is exactly the thing the
 *    architecture forbids, because it would let any caller reach any Atlas route.
 *  - Nothing here logs. Not the token, not the password, not the response body. There is no
 *    `console.*` call in this file, so there is no path by which a credential reaches a log.
 *  - Every failure becomes an `AtlasError` with a closed-union `kind`, so callers branch on
 *    meaning rather than re-deriving it from a status code.
 */

import { readGateRefusal } from "./gate-refusals";
import { workflowNotRunnableCopy } from "./trigger-fire";
import {
  isAtlasRowEnvelope,
  isAtlasRowListEnvelope,
  isAtlasApiToken,
  isAtlasArtifact,
  isAtlasArtifactListing,
  isAtlasSession,
  isAtlasTriggerDraft,
  isAtlasUser,
  isAtlasWorkerSuggestion,
  isAtlasWorkflowDefaultReply,
  isAtlasWorkflowDraft,
  isAtlasWorkflowEventPage,
  isAtlasPackBundle,
  isAtlasPackImportResponse,
  readAtlasErrorMessage,
  type AtlasApiToken,
  type AtlasTriggerEvent,
  type AtlasWorkflowTemplate,
  type AtlasApproval,
  type AtlasApprovalDecision,
  type AtlasArtifact,
  type AtlasArtifactListing,
  type AtlasAuditEntry,
  type AtlasConversation,
  type AtlasDelivery,
  type AtlasErrorKind,
  type AtlasJob,
  type AtlasJobListRow,
  type AtlasLoginResponse,
  type AtlasLogoutResponse,
  type AtlasMeResponse,
  type AtlasMetrics,
  type AtlasTokenCreated,
  type AtlasUsageResponse,
  type AtlasUser,
  type AtlasUserListRow,
  type AtlasUserRow,
  type AtlasWorker,
  type AtlasWorkflowDefinition,
  type AtlasWorkflowDraft,
  type AtlasTriggerDraft,
  type AtlasWorkerSuggestion,
  type AtlasWorkflowEventPage,
  type AtlasWorkflowInterface,
  type AtlasWorkflowRun,
  type AtlasWorkflowRunDetail,
  type AtlasWorkflowTrigger,
  type AtlasWorkspace,
  type AtlasWorkspaceListRow,
  type AtlasPackBundle,
  type AtlasPackImportResponse,
} from "./atlas-types";
import { clampAtlasLimit } from "./atlas-limits";
import { scanUnstaffedApprovals, UNSTAFFED_SCAN_PAGE_SIZE } from "./unstaffed-scan";
import { MAX_RETRY_AFTER_SECONDS } from "./atlas-retry";
import { getServerEnv } from "./env.server";

/** Atlas is on a private network; 10s is generous for it and still bounds a hung socket. */
export const DEFAULT_ATLAS_TIMEOUT_MS = 10_000;
/** A synchronous builder job can wait as long as Atlas's one-hour per-job default. */
export const WORKFLOW_BUILDER_TIMEOUT_MS = 60 * 60 * 1_000;
/** A draft can spend two synchronous builder jobs; keep both waits inside one request deadline. */
export const DRAFT_WORKFLOW_TIMEOUT_MS = 2 * WORKFLOW_BUILDER_TIMEOUT_MS;
export { MAX_RETRY_AFTER_SECONDS } from "./atlas-retry";

export class AtlasError extends Error {
  readonly kind: AtlasErrorKind;
  /** HTTP status when Atlas answered; undefined for timeout/network failures. */
  readonly status?: number;
  /** True when Atlas's own `{"error": "..."}` text produced this message. */
  readonly fromAtlas: boolean;
  /** Safe delta-seconds value from a 429 Retry-After header, when valid and bounded. */
  readonly retryAfterSeconds?: number;
  /**
   * Atlas's parsed JSON error body, when there was one. SERVER-SIDE ONLY: it never crosses
   * the RPC boundary (`toClientAtlasError` forwards kind, message, and `code` alone). Exists
   * so an operation wrapper can read the structured fields of a stable contract — today that
   * is `{"error": "workflow_not_runnable", "reason": ..., "status": ...}` — and rewrite the
   * message into actionable copy before the error travels to the browser.
   */
  readonly body?: Record<string, unknown>;
  /**
   * Stable machine-readable token the UI may branch on (forwarded to the client, unlike
   * `body`). Set only by operation wrappers that recognise a stable Atlas contract.
   */
  readonly code?: string;

  constructor(
    kind: AtlasErrorKind,
    message: string,
    options: {
      status?: number;
      fromAtlas?: boolean;
      retryAfterSeconds?: number;
      body?: Record<string, unknown>;
      code?: string;
      cause?: unknown;
    } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "AtlasError";
    this.kind = kind;
    this.status = options.status;
    this.fromAtlas = options.fromAtlas ?? false;
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.body = options.body;
    this.code = options.code;
  }
}

export function isAtlasError(value: unknown): value is AtlasError {
  return value instanceof AtlasError;
}

/** Maps an HTTP status onto the normalised kind. */
export function atlasErrorKindForStatus(status: number): AtlasErrorKind {
  if (status === 400 || status === 422) return "validation";
  if (status === 401) return "unauthorized";
  if (status === 403) return "forbidden";
  if (status === 404) return "not_found";
  if (status === 409) return "conflict";
  if (status === 429) return "rate_limited";
  if (status >= 500) return "server";
  // Any other 4xx is still a rejected request; validation is the honest bucket.
  if (status >= 400) return "validation";
  return "protocol";
}

/** Fallback copy used when Atlas gives us no usable `{"error": "..."}` text. */
function defaultMessageForKind(kind: AtlasErrorKind): string {
  switch (kind) {
    case "validation":
      return "Atlas rejected the request.";
    case "unauthorized":
      return "Atlas rejected the credentials.";
    case "forbidden":
      return "Your Atlas role does not allow this action.";
    case "gate_required":
      return "Atlas refused because the worker requires a human gate.";
    case "not_found":
      return "Atlas has no such resource.";
    case "conflict":
      return "Atlas reported a conflict with the current state.";
    case "rate_limited":
      return "Atlas is rate limiting this client.";
    case "server":
      return "Atlas failed to process the request.";
    case "timeout":
      return "Atlas did not respond in time.";
    case "network":
      return "Atlas is unreachable.";
    case "protocol":
      return "Atlas returned an unexpected response.";
  }
}

/** Atlas uses delta-seconds for login backoff; reject dates, decimals, negatives, and huge values. */
export function parseRetryAfterSeconds(value: string | null): number | undefined {
  if (value === null || !/^\d+$/.test(value.trim())) return undefined;
  const seconds = Number(value.trim());
  return Number.isSafeInteger(seconds) && seconds > 0 && seconds <= MAX_RETRY_AFTER_SECONDS
    ? seconds
    : undefined;
}

interface AtlasRequestOptions {
  method: "GET" | "POST" | "PUT" | "DELETE";
  path: `/api/${string}`;
  /**
   * Fixed query parameters for this operation.
   *
   * Each exported operation supplies literal keys it knows Atlas accepts. Nothing here is
   * forwarded from a client-chosen key/value pair — that would be the generic proxy the
   * architecture forbids. `undefined` values are omitted rather than sent as "undefined".
   */
  query?: Record<string, string | number | undefined>;
  /** Server-side only. Never accept this from client input; it comes from the sealed session. */
  token?: string;
  body?: unknown;
  timeoutMs?: number;
  /** Caller cancellation, e.g. a navigation aborting an in-flight load. */
  signal?: AbortSignal;
}

/**
 * The single place an HTTP request to Atlas is made.
 *
 * Module-private by design — see the file header. Exported operations below wrap it with a
 * fixed method, a fixed path, and a typed response guard.
 */
async function atlasRequest(options: AtlasRequestOptions): Promise<unknown> {
  const { atlasApiOrigin } = getServerEnv();
  const timeoutMs = options.timeoutMs ?? DEFAULT_ATLAS_TIMEOUT_MS;

  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal = options.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal;

  const headers: Record<string, string> = { accept: "application/json" };
  if (options.token) {
    headers.authorization = `Bearer ${options.token}`;
  }

  // Atlas reads bodies by Content-Length, so a POST/PUT always carries an explicit JSON body —
  // `{}` when there is nothing to send — rather than no body at all. DELETE carries none,
  // which is also why it needs no request-body handling on the client.
  const hasBody = options.method === "POST" || options.method === "PUT";
  if (hasBody) {
    headers["content-type"] = "application/json";
  }

  let search = "";
  if (options.query) {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(options.query)) {
      if (value !== undefined) params.set(key, String(value));
    }
    const encoded = params.toString();
    if (encoded) search = `?${encoded}`;
  }

  let response: Response;
  try {
    response = await fetch(`${atlasApiOrigin}${options.path}${search}`, {
      method: options.method,
      headers,
      body: hasBody ? JSON.stringify(options.body ?? {}) : undefined,
      signal,
      redirect: "error",
    });
  } catch (cause) {
    if (timeoutSignal.aborted) {
      throw new AtlasError("timeout", defaultMessageForKind("timeout"), { cause });
    }
    if (options.signal?.aborted) {
      // A caller-initiated cancel is not a failure to report; let it propagate untouched.
      throw cause;
    }
    // `cause` may name the private Atlas origin, so it is attached for server-side debugging
    // but never used to build the message that can travel to a browser.
    throw new AtlasError("network", defaultMessageForKind("network"), { cause });
  }

  // Atlas answers every `/api/*` route with `application/json`. Anything else means we hit a
  // proxy error page, or one of Atlas's non-JSON paths (an undefined HTTP method yields a
  // 501 HTML body from the stdlib handler), and must not be parsed as our contract.
  const contentType = response.headers.get("content-type") ?? "";
  const isJson = contentType.split(";")[0]!.trim().toLowerCase() === "application/json";

  let payload: unknown;
  let parsed = false;
  if (isJson) {
    try {
      payload = await response.json();
      parsed = true;
    } catch {
      parsed = false;
    }
  }

  if (!response.ok) {
    // G1/G4 refusals carry structured fields and get their own copy and, for a gate-required
    // worker, their own kind (see `gate-refusals.ts`).
    const refusal = parsed ? readGateRefusal(response.status, payload) : undefined;
    const kind = refusal?.kind ?? atlasErrorKindForStatus(response.status);
    const atlasMessage = refusal?.message ?? (parsed ? readAtlasErrorMessage(payload) : undefined);
    throw new AtlasError(kind, atlasMessage ?? defaultMessageForKind(kind), {
      status: response.status,
      fromAtlas: atlasMessage !== undefined,
      code: refusal?.code,
      body:
        parsed && payload !== null && typeof payload === "object" && !Array.isArray(payload)
          ? (payload as Record<string, unknown>)
          : undefined,
      retryAfterSeconds:
        kind === "rate_limited"
          ? parseRetryAfterSeconds(response.headers.get("retry-after"))
          : undefined,
    });
  }

  if (!parsed) {
    throw new AtlasError("protocol", defaultMessageForKind("protocol"), {
      status: response.status,
    });
  }

  return payload;
}

/** Rejects a 2xx body that does not match the contract, rather than letting it flow onward. */
function expectShape<T>(payload: unknown, guard: (value: unknown) => boolean): T {
  if (!guard(payload)) {
    throw new AtlasError("protocol", defaultMessageForKind("protocol"));
  }
  return payload as T;
}

function hasUser(payload: unknown): boolean {
  return (
    payload !== null &&
    typeof payload === "object" &&
    isAtlasUser((payload as Record<string, unknown>).user)
  );
}

function hasWorkflow(payload: unknown): boolean {
  if (!isAtlasRowEnvelope(payload, "workflow")) return false;
  const workflow = (payload as { workflow: Record<string, unknown> }).workflow;
  return (
    (workflow.default_reply === undefined || isAtlasWorkflowDefaultReply(workflow.default_reply)) &&
    typeof workflow.version === "number" &&
    Number.isInteger(workflow.version) &&
    workflow.version >= 1
  );
}

// ---------------------------------------------------------------------------
// Typed, fixed Atlas operations. Phase 1 exposes authentication only.
// ---------------------------------------------------------------------------

/** Per-call knobs every operation accepts. Deliberately excludes anything URL- or auth-shaped. */
export interface AtlasCallOptions {
  /** Cancellation, e.g. a route change aborting an in-flight load. */
  signal?: AbortSignal;
  /** Overrides the default deadline for a call known to be slower or faster than usual. */
  timeoutMs?: number;
}

/**
 * `POST /api/auth/login`.
 *
 * Unauthenticated by definition — this is where a bearer and public session metadata are obtained.
 */
export async function atlasLogin(
  credentials: { username: string; password: string },
  options: AtlasCallOptions = {},
): Promise<AtlasLoginResponse> {
  const payload = await atlasRequest({
    method: "POST",
    path: "/api/auth/login",
    body: { username: credentials.username, password: credentials.password },
    ...options,
  });

  return expectShape<AtlasLoginResponse>(
    payload,
    (value) =>
      hasUser(value) &&
      typeof (value as Record<string, unknown>).token === "string" &&
      ((value as Record<string, unknown>).token as string).length > 0 &&
      ((value as Record<string, unknown>).session === undefined ||
        isAtlasSession((value as Record<string, unknown>).session)),
  );
}

/**
 * `GET /api/me` — the current Atlas identity for the supplied bearer.
 *
 * Throws `AtlasError("unauthorized")` when the token is missing, invalid, expired, or
 * revoked (Atlas returns 401 for all four).
 */
export async function atlasGetMeResponse(
  token: string,
  options: AtlasCallOptions = {},
): Promise<AtlasMeResponse> {
  const payload = await atlasRequest({
    method: "GET",
    path: "/api/me",
    token,
    ...options,
  });

  return expectShape<AtlasMeResponse>(
    payload,
    (value) =>
      hasUser(value) &&
      ((value as Record<string, unknown>).session === undefined ||
        isAtlasSession((value as Record<string, unknown>).session)),
  );
}

export async function atlasGetMe(
  token: string,
  options: AtlasCallOptions = {},
): Promise<AtlasUser> {
  return (await atlasGetMeResponse(token, options)).user;
}

/**
 * `POST /api/auth/logout` — revokes the bearer that authenticates this very request.
 *
 * Callers must treat this as best-effort: the local session is cleared whether or not Atlas
 * confirms the revocation.
 */
export async function atlasLogout(
  token: string,
  options: AtlasCallOptions = {},
): Promise<AtlasLogoutResponse> {
  const payload = await atlasRequest({
    method: "POST",
    path: "/api/auth/logout",
    token,
    body: {},
    ...options,
  });

  /**
   * `logged_out: true` is required, not merely an object.
   *
   * Atlas answers a successful revocation with exactly `{"logged_out": true}`
   * (`atlas/app.py:282`). Accepting any object meant a `{}` — from a proxy, a future Atlas
   * that reports a *failed* revocation in the body, or the keep-alive desync this client
   * already works around — would be reported to the caller as a confirmed revocation. The
   * caller then records `atlasRevoked: true` for a bearer that is still live.
   */
  return expectShape<AtlasLogoutResponse>(
    payload,
    (value) =>
      value !== null &&
      typeof value === "object" &&
      (value as Record<string, unknown>).logged_out === true,
  );
}

// ---------------------------------------------------------------------------
// Read operations (Phase 2).
//
// One exported function per Atlas route, each with the method and path baked in. A caller
// cannot choose a path, a method, or a query key — that is what keeps this a set of fixed
// operations rather than an Atlas proxy. Every one of these requires only the `read`
// permission in Atlas (`atlas/app.py:1195`), but Atlas re-checks that on every call: nothing
// here decides whether the caller is allowed to see the data.
// ---------------------------------------------------------------------------

/** `GET /api/metrics` — lifetime aggregates. The only aggregate endpoint open to `read`. */
export async function atlasGetMetrics(
  token: string,
  options: AtlasCallOptions = {},
): Promise<AtlasMetrics> {
  const payload = await atlasRequest({ method: "GET", path: "/api/metrics", token, ...options });

  return expectShape<{ metrics: AtlasMetrics }>(
    payload,
    (value) =>
      value !== null &&
      typeof value === "object" &&
      typeof (value as Record<string, unknown>).metrics === "object" &&
      (value as Record<string, unknown>).metrics !== null,
  ).metrics;
}

/**
 * `GET /api/workers` — the whole table.
 *
 * Atlas accepts no `limit` and no filter on this route (`atlas/db.py:2029-2035`), so there is
 * deliberately no pagination parameter to pass through.
 */
export async function atlasListWorkers(
  token: string,
  options: AtlasCallOptions = {},
): Promise<AtlasWorker[]> {
  const payload = await atlasRequest({ method: "GET", path: "/api/workers", token, ...options });

  return expectShape<{ workers: AtlasWorker[] }>(payload, (value) =>
    isAtlasRowListEnvelope(value, "workers"),
  ).workers;
}

/** `GET /api/workers/{id}`. Throws `AtlasError("not_found")` when Atlas has no such worker. */
export async function atlasGetWorker(
  token: string,
  workerId: string,
  options: AtlasCallOptions = {},
): Promise<AtlasWorker> {
  const payload = await atlasRequest({
    method: "GET",
    path: `/api/workers/${encodeURIComponent(workerId)}`,
    token,
    ...options,
  });

  return expectShape<{ worker: AtlasWorker }>(payload, (value) =>
    isAtlasRowEnvelope(value, "worker"),
  ).worker;
}

/** `GET /api/workspaces` — the whole table, joined with worker name/status. No `limit`. */
export async function atlasListWorkspaces(
  token: string,
  options: AtlasCallOptions = {},
): Promise<AtlasWorkspaceListRow[]> {
  const payload = await atlasRequest({ method: "GET", path: "/api/workspaces", token, ...options });

  return expectShape<{ workspaces: AtlasWorkspaceListRow[] }>(payload, (value) =>
    isAtlasRowListEnvelope(value, "workspaces"),
  ).workspaces;
}

/** `GET /api/workspaces/{id}`. Returns the un-joined row: no `worker_name`/`worker_status`. */
export async function atlasGetWorkspace(
  token: string,
  workspaceId: string,
  options: AtlasCallOptions = {},
): Promise<AtlasWorkspace> {
  const payload = await atlasRequest({
    method: "GET",
    path: `/api/workspaces/${encodeURIComponent(workspaceId)}`,
    token,
    ...options,
  });

  return expectShape<{ workspace: AtlasWorkspace }>(payload, (value) =>
    isAtlasRowEnvelope(value, "workspace"),
  ).workspace;
}

/**
 * `GET /api/workflows?limit=` — newest-updated first.
 *
 * `limit` is the only parameter Atlas accepts here, and the response carries no total, cursor,
 * or has-more flag. Treat the result as a bounded window, never as "all workflows".
 */
export async function atlasListWorkflows(
  token: string,
  params: { limit?: number } = {},
  options: AtlasCallOptions = {},
): Promise<AtlasWorkflowDefinition[]> {
  const payload = await atlasRequest({
    method: "GET",
    path: "/api/workflows",
    token,
    query: { limit: clampAtlasLimit(params.limit) },
    ...options,
  });

  return expectShape<{ workflows: AtlasWorkflowDefinition[] }>(payload, (value) =>
    isAtlasRowListEnvelope(value, "workflows"),
  ).workflows;
}

/** `GET /api/workflows/{id}`. Throws `AtlasError("not_found")` for an unknown id. */
export async function atlasGetWorkflow(
  token: string,
  workflowId: string,
  options: AtlasCallOptions = {},
): Promise<AtlasWorkflowDefinition> {
  const payload = await atlasRequest({
    method: "GET",
    path: `/api/workflows/${encodeURIComponent(workflowId)}`,
    token,
    ...options,
  });

  return expectShape<{ workflow: AtlasWorkflowDefinition }>(payload, hasWorkflow).workflow;
}

/** POST /api/workflows/draft — a validated, unsaved AI proposal. */
export async function atlasDraftWorkflow(
  token: string,
  plainLanguagePrompt: string,
  options: AtlasCallOptions = {},
): Promise<AtlasWorkflowDraft> {
  const payload = await atlasRequest({
    method: "POST",
    path: "/api/workflows/draft",
    token,
    body: { plain_language_prompt: plainLanguagePrompt },
    ...options,
    timeoutMs: options.timeoutMs ?? DRAFT_WORKFLOW_TIMEOUT_MS,
  });

  return expectShape<{ draft: AtlasWorkflowDraft }>(
    payload,
    (value) =>
      value !== null &&
      typeof value === "object" &&
      isAtlasWorkflowDraft((value as Record<string, unknown>).draft),
  ).draft;
}

/** `POST /api/workflows/{id}/explain` — AI when configured, deterministic text otherwise. */
export async function atlasExplainWorkflow(
  token: string,
  workflowId: string,
  options: AtlasCallOptions = {},
): Promise<string> {
  const payload = await atlasRequest({
    method: "POST",
    path: `/api/workflows/${encodeURIComponent(workflowId)}/explain`,
    token,
    body: {},
    ...options,
    timeoutMs: options.timeoutMs ?? WORKFLOW_BUILDER_TIMEOUT_MS,
  });
  return expectShape<{ explanation: string }>(
    payload,
    (value) =>
      value !== null &&
      typeof value === "object" &&
      typeof (value as Record<string, unknown>).explanation === "string",
  ).explanation;
}

/** `POST /api/workflows/{id}/repair` — returns a validated, unsaved replacement proposal. */
export async function atlasRepairWorkflow(
  token: string,
  workflowId: string,
  candidate: {
    graph: Record<string, unknown>;
    policy: Record<string, unknown>;
    triggers?: Record<string, unknown>[];
  },
  options: AtlasCallOptions = {},
): Promise<AtlasWorkflowDraft> {
  const payload = await atlasRequest({
    method: "POST",
    path: `/api/workflows/${encodeURIComponent(workflowId)}/repair`,
    token,
    body: {
      graph: candidate.graph,
      policy: candidate.policy,
      triggers: candidate.triggers ?? [],
    },
    ...options,
    timeoutMs: options.timeoutMs ?? WORKFLOW_BUILDER_TIMEOUT_MS,
  });
  return expectShape<{ draft: AtlasWorkflowDraft }>(
    payload,
    (value) =>
      value !== null &&
      typeof value === "object" &&
      isAtlasWorkflowDraft((value as Record<string, unknown>).draft),
  ).draft;
}

/** `POST /api/workflows/suggest-workers` — local matching works without a builder. */
export async function atlasSuggestWorkflowWorkers(
  token: string,
  candidate: { graph: Record<string, unknown>; policy: Record<string, unknown> },
  options: AtlasCallOptions = {},
): Promise<AtlasWorkerSuggestion[]> {
  const payload = await atlasRequest({
    method: "POST",
    path: "/api/workflows/suggest-workers",
    token,
    body: { graph: candidate.graph, policy: candidate.policy },
    ...options,
    timeoutMs: options.timeoutMs ?? WORKFLOW_BUILDER_TIMEOUT_MS,
  });
  return expectShape<{ suggestions: AtlasWorkerSuggestion[] }>(payload, (value) => {
    if (value === null || typeof value !== "object") return false;
    const suggestions = (value as Record<string, unknown>).suggestions;
    return Array.isArray(suggestions) && suggestions.every(isAtlasWorkerSuggestion);
  }).suggestions;
}

/** `POST /api/workflows/{id}/suggest-triggers` — proposal only until each row is created. */
export async function atlasSuggestWorkflowTriggers(
  token: string,
  workflowId: string,
  plainLanguagePrompt?: string,
  options: AtlasCallOptions = {},
): Promise<AtlasTriggerDraft[]> {
  const payload = await atlasRequest({
    method: "POST",
    path: `/api/workflows/${encodeURIComponent(workflowId)}/suggest-triggers`,
    token,
    body: plainLanguagePrompt ? { plain_language_prompt: plainLanguagePrompt } : {},
    ...options,
    timeoutMs: options.timeoutMs ?? WORKFLOW_BUILDER_TIMEOUT_MS,
  });
  return expectShape<{ triggers: AtlasTriggerDraft[] }>(payload, (value) => {
    if (value === null || typeof value !== "object") return false;
    const triggers = (value as Record<string, unknown>).triggers;
    return Array.isArray(triggers) && triggers.every(isAtlasTriggerDraft);
  }).triggers;
}

/** `GET /api/packs/{definitionId}/export` — 200, `{ pack }`. */
export async function atlasExportPack(
  token: string,
  definitionId: string,
  options: AtlasCallOptions = {},
): Promise<AtlasPackBundle> {
  const payload = await atlasRequest({
    method: "GET",
    path: `/api/packs/${encodeURIComponent(definitionId)}/export`,
    token,
    ...options,
  });

  return expectShape<{ pack: AtlasPackBundle }>(
    payload,
    (value) =>
      value !== null &&
      typeof value === "object" &&
      isAtlasPackBundle((value as Record<string, unknown>).pack),
  ).pack;
}

/** `POST /api/packs/import` — 201, body is the bundle itself, not an envelope. */
export async function atlasImportPack(
  token: string,
  bundle: AtlasPackBundle,
  options: AtlasCallOptions = {},
): Promise<AtlasPackImportResponse> {
  const payload = await atlasRequest({
    method: "POST",
    path: "/api/packs/import",
    token,
    body: bundle,
    ...options,
  });

  return expectShape<AtlasPackImportResponse>(payload, isAtlasPackImportResponse);
}

/**
 * `GET /api/workflow-runs?limit=&workflow_definition_id=` — newest-created first.
 *
 * Atlas exposes no state filter on this route, so a state filter is necessarily applied to the
 * returned window in the UI rather than pushed down to the server. The envelope key is `runs`,
 * not `workflow_runs`.
 */
export async function atlasListWorkflowRuns(
  token: string,
  params: { limit?: number; workflowDefinitionId?: string } = {},
  options: AtlasCallOptions = {},
): Promise<AtlasWorkflowRun[]> {
  const payload = await atlasRequest({
    method: "GET",
    path: "/api/workflow-runs",
    token,
    query: {
      limit: clampAtlasLimit(params.limit),
      workflow_definition_id: params.workflowDefinitionId || undefined,
    },
    ...options,
  });

  return expectShape<{ runs: AtlasWorkflowRun[] }>(payload, (value) =>
    isAtlasRowListEnvelope(value, "runs"),
  ).runs;
}

/**
 * `GET /api/workflow-runs/{id}` — run, runtime nodes, runtime edges, approvals.
 *
 * Atlas caps the embedded `approvals` at its default 100 with no truncation signal
 * (`atlas/app.py:671`); a run with more approvals needs `GET /api/approvals?run_id=`, which is
 * mutation-era work and out of Phase 2 scope.
 */
export async function atlasGetWorkflowRun(
  token: string,
  runId: string,
  options: AtlasCallOptions = {},
): Promise<AtlasWorkflowRunDetail> {
  const payload = await atlasRequest({
    method: "GET",
    path: `/api/workflow-runs/${encodeURIComponent(runId)}`,
    token,
    ...options,
  });

  return expectShape<AtlasWorkflowRunDetail>(
    payload,
    (value) =>
      isAtlasRowEnvelope(value, "run") &&
      isAtlasRowListEnvelope(value, "nodes") &&
      isAtlasRowListEnvelope(value, "edges") &&
      isAtlasRowListEnvelope(value, "approvals"),
  );
}

/**
 * `GET /api/jobs?limit=` — newest-created first.
 *
 * `limit` is the only parameter; Atlas has no state, worker, or workspace filter here.
 */
export async function atlasListJobs(
  token: string,
  params: { limit?: number } = {},
  options: AtlasCallOptions = {},
): Promise<AtlasJobListRow[]> {
  const payload = await atlasRequest({
    method: "GET",
    path: "/api/jobs",
    token,
    query: { limit: clampAtlasLimit(params.limit) },
    ...options,
  });

  return expectShape<{ jobs: AtlasJobListRow[] }>(payload, (value) =>
    isAtlasRowListEnvelope(value, "jobs"),
  ).jobs;
}

/** `GET /api/jobs/{id}`. Returns the un-joined row: no `worker_name`/`workspace_key`. */
export async function atlasGetJob(
  token: string,
  jobId: string,
  options: AtlasCallOptions = {},
): Promise<AtlasJob> {
  const payload = await atlasRequest({
    method: "GET",
    path: `/api/jobs/${encodeURIComponent(jobId)}`,
    token,
    ...options,
  });

  return expectShape<{ job: AtlasJob }>(payload, (value) => isAtlasRowEnvelope(value, "job")).job;
}

// ---------------------------------------------------------------------------
// Read operations added in Phase 3, for the surfaces mutations act on.
// ---------------------------------------------------------------------------

/**
 * `GET /api/approvals?limit=&state=&run_id=&eligible=` — newest-first.
 *
 * Needed as its own call because `GET /api/workflow-runs/{id}` truncates its embedded
 * `approvals` at Atlas's default 100 with no truncation signal (`atlas/app.py:671`).
 *
 * `eligible: "me"` (Atlas G1) keeps only the gates the caller may decide as a saved member, plus
 * legacy gates for any decider; it filters before the limit. An Atlas before G1 ignores the key
 * (its handler reads only `limit`, `state` and `run_id`), so the same call lists every match there.
 */
export async function atlasListApprovals(
  token: string,
  params: { limit?: number; state?: string; runId?: string; eligible?: "me" } = {},
  options: AtlasCallOptions = {},
): Promise<AtlasApproval[]> {
  const payload = await atlasRequest({
    method: "GET",
    path: "/api/approvals",
    token,
    query: {
      limit: clampAtlasLimit(params.limit),
      state: params.state || undefined,
      run_id: params.runId || undefined,
      eligible: params.eligible,
    },
    ...options,
  });

  return expectShape<{ approvals: AtlasApproval[] }>(payload, (value) =>
    isAtlasRowListEnvelope(value, "approvals"),
  ).approvals;
}

/** `GET /api/deliveries?limit=&run_id=&status=`. Requires the `deliveries.read` permission. */
export async function atlasListDeliveries(
  token: string,
  params: { limit?: number; runId?: string; status?: string } = {},
  options: AtlasCallOptions = {},
): Promise<AtlasDelivery[]> {
  const payload = await atlasRequest({
    method: "GET",
    path: "/api/deliveries",
    token,
    query: {
      limit: clampAtlasLimit(params.limit),
      run_id: params.runId || undefined,
      status: params.status || undefined,
    },
    ...options,
  });

  return expectShape<{ deliveries: AtlasDelivery[] }>(payload, (value) =>
    isAtlasRowListEnvelope(value, "deliveries"),
  ).deliveries;
}

/**
 * `GET /api/workflow-runs/{id}/artifacts` — every artifact of the run.
 *
 * Deliberately unbounded on Atlas's side: the route iterates the full set by rowid keyset so a
 * run whose nodes collected more than a page is not silently truncated (`atlas/app.py:679-681`).
 */
export async function atlasListRunArtifacts(
  token: string,
  runId: string,
  options: AtlasCallOptions = {},
): Promise<AtlasArtifact[]> {
  const payload = await atlasRequest({
    method: "GET",
    path: `/api/workflow-runs/${encodeURIComponent(runId)}/artifacts`,
    token,
    ...options,
  });

  return expectShape<{ artifacts: AtlasArtifact[] }>(
    payload,
    (value) =>
      value !== null &&
      typeof value === "object" &&
      Array.isArray((value as Record<string, unknown>).artifacts) &&
      ((value as Record<string, unknown>).artifacts as unknown[]).every(isAtlasArtifact),
  ).artifacts;
}

/**
 * `GET /api/artifacts?limit=&run_id=&job_id=&key=&kind=` — the global artifact listing.
 *
 * A newest-first display window plus a truthful `total`; the run/job-scoped routes stay the
 * complete, untruncated reads. `kind` is validated by Atlas against its artifact-kind set and
 * an unknown value is a 400.
 */
export async function atlasListArtifacts(
  token: string,
  params: { limit?: number; runId?: string; jobId?: string; key?: string; kind?: string } = {},
  options: AtlasCallOptions = {},
): Promise<AtlasArtifactListing> {
  const payload = await atlasRequest({
    method: "GET",
    path: "/api/artifacts",
    token,
    query: {
      limit: clampAtlasLimit(params.limit),
      run_id: params.runId || undefined,
      job_id: params.jobId || undefined,
      key: params.key || undefined,
      kind: params.kind || undefined,
      include_content: "false",
    },
    ...options,
  });

  return expectShape<AtlasArtifactListing>(payload, isAtlasArtifactListing);
}

/** `GET /api/artifacts/{id}` — metadata plus inline content for every kind but `file_ref`. */
export async function atlasGetArtifact(
  token: string,
  artifactId: string,
  options: AtlasCallOptions = {},
): Promise<AtlasArtifact> {
  const payload = await atlasRequest({
    method: "GET",
    path: `/api/artifacts/${encodeURIComponent(artifactId)}`,
    token,
    ...options,
  });

  return expectShape<{ artifact: AtlasArtifact }>(
    payload,
    (value) =>
      value !== null &&
      typeof value === "object" &&
      isAtlasArtifact((value as Record<string, unknown>).artifact),
  ).artifact;
}

/**
 * `GET /api/workflow-runs/{id}/events?after=&limit=` — persisted run history.
 *
 * The response is a sequence-cursor page. Live progress remains Phase 4's per-job SSE; this is
 * the durable record that survives a reload.
 *
 * These rows carry an integer `id`, so the row-envelope guards that require a string id do not
 * apply and the shape is checked directly.
 */
export async function atlasListRunEvents(
  token: string,
  runId: string,
  params: { limit?: number; after?: number } = {},
  options: AtlasCallOptions = {},
): Promise<AtlasWorkflowEventPage> {
  const payload = await atlasRequest({
    method: "GET",
    path: `/api/workflow-runs/${encodeURIComponent(runId)}/events`,
    token,
    query: { limit: clampAtlasLimit(params.limit), after: params.after ?? 0 },
    ...options,
  });

  return expectShape<AtlasWorkflowEventPage>(payload, isAtlasWorkflowEventPage);
}

/** `GET /api/workflow-triggers?limit=&workflow_definition_id=`. */
export async function atlasListWorkflowTriggers(
  token: string,
  params: { limit?: number; workflowDefinitionId?: string } = {},
  options: AtlasCallOptions = {},
): Promise<AtlasWorkflowTrigger[]> {
  const payload = await atlasRequest({
    method: "GET",
    path: "/api/workflow-triggers",
    token,
    query: {
      limit: clampAtlasLimit(params.limit),
      workflow_definition_id: params.workflowDefinitionId || undefined,
    },
    ...options,
  });

  return expectShape<{ triggers: AtlasWorkflowTrigger[] }>(payload, (value) =>
    isAtlasRowListEnvelope(value, "triggers"),
  ).triggers;
}

/** `GET /api/workflow-templates` — Atlas's built-in starter workflows (retirement F3). */
export async function atlasListWorkflowTemplates(
  token: string,
  options: AtlasCallOptions = {},
): Promise<AtlasWorkflowTemplate[]> {
  const payload = await atlasRequest({
    method: "GET",
    path: "/api/workflow-templates",
    token,
    ...options,
  });

  return expectShape<{ templates: AtlasWorkflowTemplate[] }>(payload, (value) =>
    isAtlasRowListEnvelope(value, "templates"),
  ).templates;
}

/** `GET /api/workflow-triggers/{id}/events` — a trigger's fire history, newest first. */
export async function atlasListTriggerEvents(
  token: string,
  triggerId: string,
  params: { limit?: number } = {},
  options: AtlasCallOptions = {},
): Promise<AtlasTriggerEvent[]> {
  const payload = await atlasRequest({
    method: "GET",
    path: `/api/workflow-triggers/${encodeURIComponent(triggerId)}/events`,
    token,
    query: { limit: clampAtlasLimit(params.limit) },
    ...options,
  });

  return expectShape<{ events: AtlasTriggerEvent[] }>(payload, (value) =>
    isAtlasRowListEnvelope(value, "events"),
  ).events;
}

// ---------------------------------------------------------------------------
// Mutations (Phase 3).
//
// Same rule as the reads: one exported function per Atlas route, method and path baked in.
// Nothing here retries — a retried mutation against an API with no idempotency key is how a
// workflow gets started twice. Retry is the user's explicit choice, made in the UI.
// ---------------------------------------------------------------------------

/**
 * What Atlas persists for a workflow definition. Layout state is structurally absent.
 *
 * `interface` follows the same three-state rule as `default_reply`: `undefined` omits the key
 * from the request body so Atlas preserves whatever it has stored, `null` sends an explicit
 * clear, and an object replaces it after Atlas re-validates it against the graph.
 */
export interface AtlasWorkflowWrite {
  name: string;
  description?: string;
  /**
   * Execution policy (`draft` | `active` | `disabled`), validated by Atlas against its
   * closed vocabulary. Omitted = preserve on update, default `draft` on create.
   */
  status?: string;
  graph: Record<string, unknown>;
  policy: Record<string, unknown>;
  default_reply?: Record<string, unknown> | null;
  interface?: AtlasWorkflowInterface | null;
  expected_version?: number;
}

/**
 * `POST /api/workflows` — 201.
 *
 * `id` is deliberately never sent even though Atlas would honour a client-supplied primary key
 * (`atlas/db.py:1065`): the id is Atlas's to mint, and letting the browser choose one invites a
 * collision the UI cannot detect. `triggers` is likewise not sent — Atlas validates the key but
 * never persists it (`atlas/app.py:1277`), so sending it would look like it worked.
 */
export async function atlasCreateWorkflow(
  token: string,
  workflow: AtlasWorkflowWrite,
  options: AtlasCallOptions = {},
): Promise<AtlasWorkflowDefinition> {
  const payload = await atlasRequest({
    method: "POST",
    path: "/api/workflows",
    token,
    body: {
      name: workflow.name,
      description: workflow.description ?? "",
      graph: workflow.graph,
      policy: workflow.policy,
      ...(workflow.status === undefined ? {} : { status: workflow.status }),
      ...(workflow.default_reply === undefined ? {} : { default_reply: workflow.default_reply }),
      ...(workflow.interface === undefined ? {} : { interface: workflow.interface }),
    },
    ...options,
  });

  return expectShape<{ workflow: AtlasWorkflowDefinition }>(payload, hasWorkflow).workflow;
}

/**
 * `PUT /api/workflows/{id}` — 200.
 *
 * Atlas re-validates the merged graph and policy, then persists whichever keys the body
 * carries (`atlas/app.py:592-599`).
 *
 * `expected_version` is the only concurrency precondition. Atlas increments its server version
 * exactly once on a matching save and rejects a stale write with 409; `version` is never sent.
 *
 * `interface` follows the exact three-state rule `default_reply` already uses: omitted from the
 * body when `undefined` (Atlas preserves whatever it has stored), sent as `null` for an explicit
 * clear, sent as an object to replace it — Atlas re-validates the replacement against the graph
 * and rejects the whole write with 400 if it does not pass, exactly like a bad `default_reply` or
 * a bad graph does today.
 */
export async function atlasUpdateWorkflow(
  token: string,
  workflowId: string,
  // Graph and policy may be omitted: Atlas then keeps the stored values byte for byte, which
  // is what lets a demotion pass Atlas G4's unchanged-content rule (ADR 0004 decision 3).
  workflow: Omit<AtlasWorkflowWrite, "graph" | "policy"> &
    Partial<Pick<AtlasWorkflowWrite, "graph" | "policy">>,
  options: AtlasCallOptions = {},
): Promise<AtlasWorkflowDefinition> {
  const payload = await atlasRequest({
    method: "PUT",
    path: `/api/workflows/${encodeURIComponent(workflowId)}`,
    token,
    body: {
      name: workflow.name,
      description: workflow.description ?? "",
      ...(workflow.graph === undefined ? {} : { graph: workflow.graph }),
      ...(workflow.policy === undefined ? {} : { policy: workflow.policy }),
      ...(workflow.status === undefined ? {} : { status: workflow.status }),
      ...(workflow.default_reply === undefined ? {} : { default_reply: workflow.default_reply }),
      ...(workflow.interface === undefined ? {} : { interface: workflow.interface }),
      ...(workflow.expected_version === undefined
        ? {}
        : { expected_version: workflow.expected_version }),
    },
    ...options,
  });

  return expectShape<{ workflow: AtlasWorkflowDefinition }>(payload, hasWorkflow).workflow;
}

/**
 * Atlas's status-only `PUT /api/workflows/{id}`: a body of exactly `status` (draft or disabled)
 * and `expected_version`. Atlas keeps everything else as stored and skips G1 approver checks
 * and the G4 pin check, so a stored definition can be taken out of service even when its
 * selectors or pins no longer validate (ADR 0003, ADR 0004 decision 3).
 */
export async function atlasDemoteWorkflow(
  token: string,
  workflowId: string,
  status: "draft" | "disabled",
  expectedVersion: number | undefined,
  options: AtlasCallOptions = {},
): Promise<AtlasWorkflowDefinition> {
  const payload = await atlasRequest({
    method: "PUT",
    path: `/api/workflows/${encodeURIComponent(workflowId)}`,
    token,
    body: {
      status,
      ...(expectedVersion === undefined ? {} : { expected_version: expectedVersion }),
    },
    ...options,
  });

  return expectShape<{ workflow: AtlasWorkflowDefinition }>(payload, hasWorkflow).workflow;
}

/** `DELETE /api/workflows/{id}` — 200 `{"deleted": true}`; 404 when it was already gone. */
export async function atlasDeleteWorkflow(
  token: string,
  workflowId: string,
  options: AtlasCallOptions = {},
): Promise<void> {
  const payload = await atlasRequest({
    method: "DELETE",
    path: `/api/workflows/${encodeURIComponent(workflowId)}`,
    token,
    ...options,
  });

  expectShape<{ deleted: true }>(
    payload,
    (value) =>
      value !== null &&
      typeof value === "object" &&
      (value as Record<string, unknown>).deleted === true,
  );
}

/**
 * `POST /api/workflows/{id}/validate` — 200 `{"ok": true}`, or 400 with one message.
 *
 * The workflow must already exist: the handler looks it up first and 404s otherwise
 * (`atlas/app.py:608-610`). This is the *only* way to get Atlas's reference checks —
 * `validate_workflow_references` resolves `worker_id`/`workspace_id`/`allowed_*_ids` against
 * Atlas's own tables (`atlas/workflows.py:304`), which no client can reproduce.
 *
 * Atlas raises one `ValueError` at a time, so a rejection is a single string, never a list.
 */
export async function atlasValidateWorkflow(
  token: string,
  workflowId: string,
  candidate: { graph: Record<string, unknown>; policy: Record<string, unknown> },
  options: AtlasCallOptions = {},
): Promise<void> {
  const payload = await atlasRequest({
    method: "POST",
    path: `/api/workflows/${encodeURIComponent(workflowId)}/validate`,
    token,
    body: { graph: candidate.graph, policy: candidate.policy },
    ...options,
  });

  expectShape<{ ok: true }>(
    payload,
    (value) =>
      value !== null && typeof value === "object" && (value as Record<string, unknown>).ok === true,
  );
}

/**
 * `POST /api/workflows/{id}/test-approval-webhook` — one synthetic approval reminder, sent now.
 *
 * Atlas resolves the same URL the overdue sweep would (workflow policy first, deployment default
 * second), sends inline, and reports the outcome instead of writing a delivery row — so this
 * proves the real path without putting a connectivity probe in the ledger that answers "did a
 * real reminder go out?". A refusal is a normal 200 body with `ok: false` and Atlas's own reason;
 * only a missing configuration is a 4xx.
 */
export async function atlasTestApprovalWebhook(
  token: string,
  workflowId: string,
  options: AtlasCallOptions = {},
): Promise<{ ok: boolean; status?: number; reason?: string }> {
  const payload = await atlasRequest({
    method: "POST",
    path: `/api/workflows/${encodeURIComponent(workflowId)}/test-approval-webhook`,
    token,
    body: {},
    ...options,
  });

  const result = expectShape<{ test: { ok: boolean; status?: number; reason?: string } }>(
    payload,
    (value) =>
      value !== null &&
      typeof value === "object" &&
      typeof (value as Record<string, unknown>).test === "object",
  );
  return result.test;
}

/**
 * `POST /api/workflow-runs` — 202 with the persisted run, including its real Atlas id.
 *
 * `expectedWorkflowVersion` is the same optimistic-concurrency shape the workflow save already
 * uses, compared by Atlas against the *same* definition row it loads to start the run — no second
 * read, no window for a version bump between the check and the compare. Atlas answers 409 and
 * creates no run on a mismatch; there is no dedupe key on this route, so a caller must not retry
 * a 409 automatically. Present only when the caller has a declared interface to pin against —
 * absent (never sent) for the legacy Observed path, matching every other Atlas checkout.
 */
/**
 * Rewrites Atlas's stable `workflow_not_runnable` refusal into copy an operator can act on,
 * naming the workflow's current status (from the error body — authoritative at refusal time,
 * not the possibly-stale one the page loaded) and the next action. Everything else passes
 * through untouched. The kind stays `conflict`, mirroring Atlas's 409.
 */
function describeWorkflowNotRunnable(error: unknown): unknown {
  if (!isAtlasError(error) || error.body?.error !== "workflow_not_runnable") return error;
  const message = workflowNotRunnableCopy(error.body.reason, error.body.status);
  return new AtlasError("conflict", message, {
    status: error.status,
    fromAtlas: true,
    body: error.body,
    code: "workflow_not_runnable",
  });
}

export async function atlasStartWorkflowRun(
  token: string,
  params: {
    workflowDefinitionId: string;
    input?: Record<string, unknown>;
    /**
     * Which class of run this is. Atlas checks it against the workflow's status (draft is
     * test-only, disabled runs nothing) and treats an omitted mode as production, so this
     * client always sends it explicitly.
     */
    executionMode: "test" | "production";
    expectedWorkflowVersion?: number;
    /**
     * When true, Atlas creates the run born-paused (state `paused`, no execution) so input
     * files can be attached race-free; an explicit `resume` starts it. Sent only when true —
     * absent keeps the exact legacy start-immediately request shape.
     */
    hold?: boolean;
  },
  options: AtlasCallOptions = {},
): Promise<AtlasWorkflowRun> {
  let payload: unknown;
  try {
    payload = await atlasRequest({
      method: "POST",
      path: "/api/workflow-runs",
      token,
      body: {
        workflow_definition_id: params.workflowDefinitionId,
        input: params.input ?? {},
        execution_mode: params.executionMode,
        ...(params.expectedWorkflowVersion === undefined
          ? {}
          : { expected_workflow_version: params.expectedWorkflowVersion }),
        ...(params.hold === true ? { hold: true } : {}),
      },
      ...options,
    });
  } catch (error) {
    throw describeWorkflowNotRunnable(error);
  }

  return expectShape<{ run: AtlasWorkflowRun }>(payload, (value) =>
    isAtlasRowEnvelope(value, "run"),
  ).run;
}

/**
 * `POST /api/workflow-runs/{run_id}/files?key=...` — upload one binary input file onto a run.
 *
 * Atlas reads the raw body by `Content-Length` (no multipart) and takes the display name from
 * `X-Filename`; the stored artifact is `kind: "file_ref"` in the flat upload store. The `key`
 * must match Atlas's `[A-Za-z_][A-Za-z0-9_.-]{0,127}` rule — validated here too so a bad key
 * fails before any bytes travel. Atlas enforces its own `ATLAS_MAX_UPLOAD_BYTES` cap
 * (10 MiB by default) and answers 400 beyond it.
 *
 * `body` may be a stream, so a large upload is relayed without this process ever holding the
 * whole file. Two consequences are load-bearing:
 *
 * - `contentLength` is passed separately and always sent. Atlas is a `http.server` handler that
 *   reads exactly `Content-Length` bytes and understands no chunked transfer-encoding at all —
 *   letting undici frame a stream body as chunked would feed Atlas the chunk headers as file
 *   bytes. It is also what Atlas checks its size cap against, before reading anything.
 * - A stream is single-use, so this call must never be retried. It is a mutation, so the
 *   retry helpers do not wrap it; keep it that way.
 */
const RUN_FILE_KEY_RE = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;

/** Handshake, Atlas's own write to disk, and its reply — everything that is not the bytes. */
const UPLOAD_BASE_TIMEOUT_MS = 30_000;

/**
 * The throughput this call refuses to wait below: ~64 KiB/s.
 *
 * Deliberately far under any link an operator would upload from, because the number is a
 * stall detector, not a service level. At the 32 MiB cap it allows about nine minutes.
 */
const UPLOAD_MIN_BYTES_PER_SECOND = 64 * 1024;

function uploadTimeoutMs(contentLength: number): number {
  const transfer = Math.ceil(Math.max(contentLength, 0) / UPLOAD_MIN_BYTES_PER_SECOND) * 1_000;
  return UPLOAD_BASE_TIMEOUT_MS + transfer;
}

export async function atlasUploadRunFile(
  token: string,
  params: {
    runId: string;
    key: string;
    filename: string;
    contentType: string;
    body: ReadableStream<Uint8Array> | ArrayBuffer;
    contentLength: number;
  },
  options: AtlasCallOptions = {},
): Promise<AtlasArtifact> {
  if (!RUN_FILE_KEY_RE.test(params.key)) {
    throw new AtlasError("validation", "file artifact key is invalid");
  }
  const { atlasApiOrigin } = getServerEnv();
  // Sized to the file, not a flat wall clock. Atlas reads the entire body before it answers,
  // so a large upload legitimately holds this call open for as long as the bytes take — a
  // fixed 30 s aborted a perfectly legal 32 MiB file on any ordinary link, and the operator
  // saw a timeout rather than the upload it actually was.
  const timeoutMs = options.timeoutMs ?? uploadTimeoutMs(params.contentLength);
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal = options.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal;

  let response: Response;
  try {
    response = await fetch(
      `${atlasApiOrigin}/api/workflow-runs/${encodeURIComponent(params.runId)}/files?key=${encodeURIComponent(params.key)}`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": params.contentType || "application/octet-stream",
          "content-length": String(params.contentLength),
          // Atlas sanitises this into the stored filename; it is display metadata, not a path.
          // Percent-encoded because fetch() refuses any header byte above U+00FF — a Thai or
          // emoji filename would otherwise throw before the request is even sent. Atlas
          // unquotes it back to the real name on receipt.
          "x-filename": encodeURIComponent(params.filename),
        },
        body: params.body,
        // Required by undici whenever the body is a stream; harmless otherwise. Not in the
        // DOM `RequestInit` type, hence the cast rather than a lie about the shape.
        ...({ duplex: "half" } as RequestInit),
        signal,
        redirect: "error",
      },
    );
  } catch (cause) {
    if (timeoutSignal.aborted) {
      throw new AtlasError("timeout", defaultMessageForKind("timeout"), { cause });
    }
    if (options.signal?.aborted) throw cause;
    throw new AtlasError("network", defaultMessageForKind("network"), { cause });
  }

  if (!response.ok) {
    const kind = atlasErrorKindForStatus(response.status);
    let atlasMessage: string | undefined;
    try {
      atlasMessage = readAtlasErrorMessage(await response.json());
    } catch {
      atlasMessage = undefined;
    }
    throw new AtlasError(kind, atlasMessage ?? defaultMessageForKind(kind), {
      status: response.status,
      fromAtlas: atlasMessage !== undefined,
    });
  }

  const payload: unknown = await response.json();
  return expectShape<{ artifact: AtlasArtifact }>(
    payload,
    (value) =>
      value !== null &&
      typeof value === "object" &&
      isAtlasArtifact((value as Record<string, unknown>).artifact),
  ).artifact;
}

/** The run lifecycle actions Atlas exposes under `POST /api/workflow-runs/{id}/{action}`. */
export type AtlasRunAction = "pause" | "resume" | "cancel";

/**
 * `POST /api/workflow-runs/{id}/{pause|resume|cancel}` — returns the updated run.
 *
 * `retryInterrupted` matters only for `resume`, and only for a run in `recovery_required`:
 * Atlas refuses with "workflow run requires explicit retry_interrupted authorization" unless
 * the flag is `true` (`atlas/workflows.py:480-482`). It is a deliberate authorization step —
 * retrying an interrupted node can duplicate work that a remote worker may still be doing —
 * so it is never defaulted on.
 */
export async function atlasRunAction(
  token: string,
  runId: string,
  action: AtlasRunAction,
  params: { retryInterrupted?: boolean } = {},
  options: AtlasCallOptions = {},
): Promise<AtlasWorkflowRun> {
  const payload = await atlasRequest({
    method: "POST",
    path: `/api/workflow-runs/${encodeURIComponent(runId)}/${action}`,
    token,
    body: action === "resume" ? { retry_interrupted: params.retryInterrupted === true } : {},
    ...options,
  });

  return expectShape<{ run: AtlasWorkflowRun }>(payload, (value) =>
    isAtlasRowEnvelope(value, "run"),
  ).run;
}

/** `POST /api/workflow-runs/{id}/deliver` — 202. Only a succeeded/failed run is deliverable. */
export async function atlasDeliverRun(
  token: string,
  runId: string,
  options: AtlasCallOptions = {},
): Promise<AtlasDelivery> {
  const payload = await atlasRequest({
    method: "POST",
    path: `/api/workflow-runs/${encodeURIComponent(runId)}/deliver`,
    token,
    body: {},
    ...options,
  });

  return expectShape<{ delivery: AtlasDelivery }>(payload, (value) =>
    isAtlasRowEnvelope(value, "delivery"),
  ).delivery;
}

/**
 * `POST /api/approvals/{id}/{approve|reject|choose}`.
 *
 * The runner's return value is the whole body — `{approval, run}` — rather than a nested
 * envelope (`atlas/workflows.py:652`, emitted directly at `atlas/app.py:747`).
 *
 * Atlas splits the decision by whether the gate declares choices: `approve` is rejected with
 * "approval requires a branch choice" when it does (`atlas/workflows.py:628-629`), and
 * `choose` with "approval does not declare branch choices" when it does not
 * (`atlas/workflows.py:657-658`). The caller picks the right one from the approval row.
 *
 * `override` (Atlas G1, ADR 0003) sends `{"override": true, "reason": ...}` for an admin outside a
 * gate's eligible set. It is only ever sent when the operator asked for it explicitly; Atlas
 * ignores it from an eligible or legacy decider and refuses it from everyone else.
 */
export async function atlasDecideApproval(
  token: string,
  approvalId: string,
  decision: { kind: "approve" } | { kind: "reject" } | { kind: "choose"; choice: string },
  options: AtlasCallOptions & { override?: { reason: string } } = {},
): Promise<AtlasApprovalDecision> {
  const { override, ...callOptions } = options;
  const body: Record<string, unknown> =
    decision.kind === "choose" ? { choice: decision.choice } : {};
  if (override) Object.assign(body, { override: true, reason: override.reason });
  let payload: unknown;
  try {
    payload = await atlasRequest({
      method: "POST",
      path: `/api/approvals/${encodeURIComponent(approvalId)}/${decision.kind}`,
      token,
      body,
      ...callOptions,
    });
  } catch (error) {
    throw describeApprovalRefusal(error);
  }

  return expectShape<AtlasApprovalDecision>(
    payload,
    (value) => isAtlasRowEnvelope(value, "approval") && isAtlasRowEnvelope(value, "run"),
  );
}

/**
 * Atlas G1's two eligibility refusals, rewritten into copy and a stable `code` the decision UI
 * branches on (the override offer, the reason field). Everything else passes through untouched.
 */
function describeApprovalRefusal(error: unknown): unknown {
  if (!isAtlasError(error)) return error;
  const code = error.body?.error;
  if (code === "approval_not_eligible") {
    return new AtlasError(
      "forbidden",
      "You are not an eligible approver for this gate. Atlas assigns gates to named people or roles; an admin outside that set can decide only as an explicit, reasoned override — unless the gate excludes the run's requester and you started the run, directly or by firing its trigger.",
      { status: error.status, fromAtlas: true, body: error.body, code },
    );
  }
  if (code === "invalid_override_reason") {
    return new AtlasError(
      "validation",
      "Atlas needs a reason for an admin override: 1 to 500 characters after trimming spaces.",
      { status: error.status, fromAtlas: true, body: error.body, code },
    );
  }
  return error;
}

/**
 * Approval IDs that Atlas recorded as unstaffed on this run (`approval_unstaffed` run events,
 * Atlas G1): restricted gates whose eligible set resolved to nobody. Bounded; see
 * `scanUnstaffedApprovals`.
 */
export async function atlasFindUnstaffedApprovals(
  token: string,
  runId: string,
  options: AtlasCallOptions = {},
): Promise<{ approvalIds: string[]; complete: boolean }> {
  return scanUnstaffedApprovals((after) =>
    atlasListRunEvents(token, runId, { limit: UNSTAFFED_SCAN_PAGE_SIZE, after }, options),
  );
}

/** `POST /api/deliveries/{id}/retry` — 202. Atlas resets the row to pending and tries once. */
export async function atlasRetryDelivery(
  token: string,
  deliveryId: string,
  options: AtlasCallOptions = {},
): Promise<AtlasDelivery> {
  const payload = await atlasRequest({
    method: "POST",
    path: `/api/deliveries/${encodeURIComponent(deliveryId)}/retry`,
    token,
    body: {},
    ...options,
  });

  return expectShape<{ delivery: AtlasDelivery }>(payload, (value) =>
    isAtlasRowEnvelope(value, "delivery"),
  ).delivery;
}

/** What a trigger write carries. `workflow_definition_id` is required on create. */
export interface AtlasTriggerWrite {
  workflowDefinitionId: string;
  name: string;
  type: string;
  enabled: boolean;
  config: Record<string, unknown>;
}

/** `POST /api/workflow-triggers` — 201. */
export async function atlasCreateWorkflowTrigger(
  token: string,
  trigger: AtlasTriggerWrite,
  options: AtlasCallOptions = {},
): Promise<AtlasWorkflowTrigger> {
  const payload = await atlasRequest({
    method: "POST",
    path: "/api/workflow-triggers",
    token,
    body: {
      workflow_definition_id: trigger.workflowDefinitionId,
      name: trigger.name,
      type: trigger.type,
      enabled: trigger.enabled,
      config: trigger.config,
    },
    ...options,
  });

  return expectShape<{ trigger: AtlasWorkflowTrigger }>(payload, (value) =>
    isAtlasRowEnvelope(value, "trigger"),
  ).trigger;
}

/**
 * `PUT /api/workflow-triggers/{id}` — 200. Partial: only the keys sent are persisted.
 *
 * Two Atlas behaviours the caller has to know about:
 *  - `config` is replaced wholesale, never deep-merged (`atlas/db.py:1511-1512`).
 *  - `next_fire_at` is recomputed only when the body carries `type` or `config`
 *    (`atlas/app.py:802-806`), so a bare enable/disable keeps the existing schedule slot.
 *
 * There is no dedicated enable/disable route: `{ enabled }` alone is how it is done, which is
 * also why `enabled` is separable from the rest of the write here.
 */
export async function atlasUpdateWorkflowTrigger(
  token: string,
  triggerId: string,
  patch: { name?: string; type?: string; enabled?: boolean; config?: Record<string, unknown> },
  options: AtlasCallOptions = {},
): Promise<AtlasWorkflowTrigger> {
  const body: Record<string, unknown> = {};
  if (patch.name !== undefined) body.name = patch.name;
  if (patch.type !== undefined) body.type = patch.type;
  if (patch.enabled !== undefined) body.enabled = patch.enabled;
  if (patch.config !== undefined) body.config = patch.config;

  const payload = await atlasRequest({
    method: "PUT",
    path: `/api/workflow-triggers/${encodeURIComponent(triggerId)}`,
    token,
    body,
    ...options,
  });

  return expectShape<{ trigger: AtlasWorkflowTrigger }>(payload, (value) =>
    isAtlasRowEnvelope(value, "trigger"),
  ).trigger;
}

/** `DELETE /api/workflow-triggers/{id}` — 200. Cascades the trigger's event history. */
export async function atlasDeleteWorkflowTrigger(
  token: string,
  triggerId: string,
  options: AtlasCallOptions = {},
): Promise<void> {
  const payload = await atlasRequest({
    method: "DELETE",
    path: `/api/workflow-triggers/${encodeURIComponent(triggerId)}`,
    token,
    ...options,
  });

  expectShape<{ deleted: true }>(
    payload,
    (value) =>
      value !== null &&
      typeof value === "object" &&
      (value as Record<string, unknown>).deleted === true,
  );
}

/**
 * `POST /api/workflow-triggers/{id}/fire` — 202.
 *
 * Only `manual`, `schedule`, and `webhook` may be fired by hand; Atlas rejects the three
 * event-driven types with "<type> triggers are fired by Atlas events" (`atlas/app.py:774-775`).
 * The response is the trigger service's own result object, not a row envelope.
 */
export async function atlasFireWorkflowTrigger(
  token: string,
  triggerId: string,
  params: { payload?: Record<string, unknown>; dedupeKey?: string } = {},
  options: AtlasCallOptions = {},
): Promise<Record<string, unknown>> {
  const result = await atlasRequest({
    method: "POST",
    path: `/api/workflow-triggers/${encodeURIComponent(triggerId)}/fire`,
    token,
    body: {
      payload: params.payload ?? {},
      ...(params.dedupeKey === undefined ? {} : { dedupe_key: params.dedupeKey }),
    },
    ...options,
  });

  return expectShape<Record<string, unknown>>(
    result,
    (value) => value !== null && typeof value === "object",
  );
}

/**
 * `POST /api/workers` — 201. An **upsert**, not a create.
 *
 * Atlas matches on `id` OR `base_url` (`atlas/db.py:1966`) and answers 201 either way, so this
 * one route is both "add worker" and "edit worker" — there is no `PUT /api/workers/{id}`. The
 * conflict target being `base_url` matters: adding a worker at a URL that already exists
 * silently edits that worker rather than creating a second one.
 *
 * A blank `token` leaves the stored credential untouched (`atlas/db.py:1972-1974`), which is
 * what lets the UI edit a worker without ever handling its secret.
 */
export async function atlasUpsertWorker(
  token: string,
  worker: {
    id?: string;
    name: string;
    base_url: string;
    role?: string;
    tags?: string[];
    token?: string;
  },
  options: AtlasCallOptions = {},
): Promise<AtlasWorker> {
  const payload = await atlasRequest({
    method: "POST",
    path: "/api/workers",
    token,
    body: {
      ...(worker.id === undefined ? {} : { id: worker.id }),
      name: worker.name,
      base_url: worker.base_url,
      role: worker.role ?? "",
      tags: worker.tags ?? [],
      // Omitted rather than sent empty, so an edit cannot blank an existing credential.
      ...(worker.token ? { token: worker.token } : {}),
    },
    ...options,
  });

  return expectShape<{ worker: AtlasWorker }>(payload, (value) =>
    isAtlasRowEnvelope(value, "worker"),
  ).worker;
}

/**
 * `DELETE /api/workers/{id}` — 200.
 *
 * Atlas refuses a worker that has job history, but a worker with workspaces and no jobs
 * deletes silently and takes every workspace row with it
 * (`workspaces.worker_id … ON DELETE CASCADE`, `atlas/db.py:211`). The caller must say so
 * before asking for confirmation.
 */
export async function atlasDeleteWorker(
  token: string,
  workerId: string,
  options: AtlasCallOptions = {},
): Promise<void> {
  const payload = await atlasRequest({
    method: "DELETE",
    path: `/api/workers/${encodeURIComponent(workerId)}`,
    token,
    ...options,
  });

  expectShape<{ deleted: true }>(
    payload,
    (value) =>
      value !== null &&
      typeof value === "object" &&
      (value as Record<string, unknown>).deleted === true,
  );
}

/** `POST /api/workers/{id}/poll` — refreshes one worker's capability snapshot. */
export async function atlasPollWorker(
  token: string,
  workerId: string,
  options: AtlasCallOptions = {},
): Promise<AtlasWorker> {
  const payload = await atlasRequest({
    method: "POST",
    path: `/api/workers/${encodeURIComponent(workerId)}/poll`,
    token,
    body: {},
    // A poll dials the worker itself, so it inherits that machine's latency, not Atlas's.
    timeoutMs: options.timeoutMs ?? 30_000,
    signal: options.signal,
  });

  return expectShape<{ worker: AtlasWorker }>(payload, (value) =>
    isAtlasRowEnvelope(value, "worker"),
  ).worker;
}

/**
 * `POST /api/workers/{id}/gate-required` (Atlas G4, admin) — the only write of the flag. Atlas
 * audits a change in the same transaction; a same-value call changes nothing.
 */
export async function atlasSetWorkerGateRequired(
  token: string,
  workerId: string,
  gateRequired: boolean,
  options: AtlasCallOptions = {},
): Promise<AtlasWorker> {
  const payload = await atlasRequest({
    method: "POST",
    path: `/api/workers/${encodeURIComponent(workerId)}/gate-required`,
    token,
    body: { gate_required: gateRequired },
    timeoutMs: options.timeoutMs,
    signal: options.signal,
  });

  return expectShape<{ worker: AtlasWorker }>(payload, (value) =>
    isAtlasRowEnvelope(value, "worker"),
  ).worker;
}

/** `POST /api/workers/poll` — polls every worker, sequentially, on Atlas's side. */
export async function atlasPollAllWorkers(
  token: string,
  options: AtlasCallOptions = {},
): Promise<AtlasWorker[]> {
  const payload = await atlasRequest({
    method: "POST",
    path: "/api/workers/poll",
    token,
    body: {},
    timeoutMs: options.timeoutMs ?? 60_000,
    signal: options.signal,
  });

  return expectShape<{ workers: AtlasWorker[] }>(payload, (value) =>
    isAtlasRowListEnvelope(value, "workers"),
  ).workers;
}

/**
 * `POST /api/workspaces` — 201. Also an upsert: Atlas matches on `id`, or on the
 * `(worker_id, workspace_key)` pair (`atlas/db.py:2162-2165`). There is no `PUT`.
 */
export async function atlasUpsertWorkspace(
  token: string,
  workspace: {
    id?: string;
    worker_id: string;
    workspace_key: string;
    workspace_dir: string;
    company?: string;
    tags?: string[];
  },
  options: AtlasCallOptions = {},
): Promise<AtlasWorkspace> {
  const payload = await atlasRequest({
    method: "POST",
    path: "/api/workspaces",
    token,
    body: {
      ...(workspace.id === undefined ? {} : { id: workspace.id }),
      worker_id: workspace.worker_id,
      workspace_key: workspace.workspace_key,
      workspace_dir: workspace.workspace_dir,
      company: workspace.company ?? "",
      tags: workspace.tags ?? [],
    },
    ...options,
  });

  return expectShape<{ workspace: AtlasWorkspace }>(payload, (value) =>
    isAtlasRowEnvelope(value, "workspace"),
  ).workspace;
}

/** `DELETE /api/workspaces/{id}` — 200. Jobs that referenced it keep a null `workspace_id`. */
export async function atlasDeleteWorkspace(
  token: string,
  workspaceId: string,
  options: AtlasCallOptions = {},
): Promise<void> {
  const payload = await atlasRequest({
    method: "DELETE",
    path: `/api/workspaces/${encodeURIComponent(workspaceId)}`,
    token,
    ...options,
  });

  expectShape<{ deleted: true }>(
    payload,
    (value) =>
      value !== null &&
      typeof value === "object" &&
      (value as Record<string, unknown>).deleted === true,
  );
}

/**
 * `POST /api/jobs/{id}/cancel` — 200 with the job row.
 *
 * The returned `state` is the literal `"cancel_requested"`, not `"cancelled"`
 * (`atlas/db.py:2412` writes both the flag and the state in one statement). Cancelling an
 * already-terminal job is a silent no-op that returns the row unchanged.
 */
export async function atlasCancelJob(
  token: string,
  jobId: string,
  options: AtlasCallOptions = {},
): Promise<AtlasJob> {
  const payload = await atlasRequest({
    method: "POST",
    path: `/api/jobs/${encodeURIComponent(jobId)}/cancel`,
    token,
    body: {},
    ...options,
  });

  return expectShape<{ job: AtlasJob }>(payload, (value) => isAtlasRowEnvelope(value, "job")).job;
}

/**
 * `GET /api/artifacts/{id}/content` — the only Atlas route here that is not JSON.
 *
 * Atlas serves raw bytes with a `Content-Disposition` whose ASCII `filename` is the literal
 * string `download` (`atlas/app.py:939`), and it serves them only for `kind === "file_ref"`.
 * The bytes are returned rather than parsed, so a route handler can stream them to the browser
 * with a filename taken from the artifact's own metadata.
 *
 * This bypasses `atlasRequest` because that function's contract is "the response is JSON or it
 * is a protocol error" — which is exactly right for every other route and exactly wrong here.
 */
export async function atlasDownloadArtifact(
  token: string,
  artifactId: string,
  options: AtlasCallOptions = {},
): Promise<{ bytes: ArrayBuffer; contentType: string }> {
  const { atlasApiOrigin } = getServerEnv();
  const timeoutMs = options.timeoutMs ?? 30_000;
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal = options.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal;

  let response: Response;
  try {
    response = await fetch(
      `${atlasApiOrigin}/api/artifacts/${encodeURIComponent(artifactId)}/content`,
      {
        method: "GET",
        headers: { authorization: `Bearer ${token}` },
        signal,
        redirect: "error",
      },
    );
  } catch (cause) {
    if (timeoutSignal.aborted) {
      throw new AtlasError("timeout", defaultMessageForKind("timeout"), { cause });
    }
    if (options.signal?.aborted) throw cause;
    throw new AtlasError("network", defaultMessageForKind("network"), { cause });
  }

  if (!response.ok) {
    // A failure on this route still answers with Atlas's JSON error envelope.
    const kind = atlasErrorKindForStatus(response.status);
    let atlasMessage: string | undefined;
    try {
      atlasMessage = readAtlasErrorMessage(await response.json());
    } catch {
      atlasMessage = undefined;
    }
    throw new AtlasError(kind, atlasMessage ?? defaultMessageForKind(kind), {
      status: response.status,
      fromAtlas: atlasMessage !== undefined,
    });
  }

  return {
    bytes: await response.arrayBuffer(),
    contentType: response.headers.get("content-type") ?? "application/octet-stream",
  };
}

/**
 * `GET /api/jobs/{job_id}/events?after=<seq>` — the per-job SSE stream (Phase 4).
 *
 * A typed, fixed operation like every other export: the path and the single query parameter
 * Atlas accepts are decided here, not by the caller. It bypasses `atlasRequest` because the
 * response is a long-lived `text/event-stream`, not JSON, and it must not carry an overall
 * timeout — a healthy stream is *supposed* to stay open. The timeout below bounds only the
 * connect phase (dial + status + headers) and is disarmed the moment headers arrive; from
 * then on the caller's `signal` (the browser client going away) is the only thing that ends
 * the request from our side. Atlas itself sends `Connection: close` on this route.
 */
export async function atlasOpenJobEventStream(
  token: string,
  jobId: string,
  after: number,
  signal?: AbortSignal,
): Promise<Response> {
  const { atlasApiOrigin } = getServerEnv();

  const controller = new AbortController();
  if (signal) {
    if (signal.aborted) controller.abort();
    // The listener stays for the stream's lifetime: a client disconnect must cancel the
    // upstream Atlas read, or every abandoned tab would hold an Atlas thread open.
    signal.addEventListener("abort", () => controller.abort(), { once: true });
  }
  const connectTimer = setTimeout(() => controller.abort(), DEFAULT_ATLAS_TIMEOUT_MS);

  let response: Response;
  try {
    response = await fetch(
      `${atlasApiOrigin}/api/jobs/${encodeURIComponent(jobId)}/events?after=${after}`,
      {
        method: "GET",
        headers: { authorization: `Bearer ${token}`, accept: "text/event-stream" },
        signal: controller.signal,
        redirect: "error",
      },
    );
  } catch (cause) {
    clearTimeout(connectTimer);
    if (signal?.aborted) throw cause;
    if (controller.signal.aborted) {
      throw new AtlasError("timeout", defaultMessageForKind("timeout"), { cause });
    }
    throw new AtlasError("network", defaultMessageForKind("network"), { cause });
  }
  clearTimeout(connectTimer);

  if (!response.ok) {
    const kind = atlasErrorKindForStatus(response.status);
    let atlasMessage: string | undefined;
    try {
      atlasMessage = readAtlasErrorMessage(await response.json());
    } catch {
      atlasMessage = undefined;
    }
    throw new AtlasError(kind, atlasMessage ?? defaultMessageForKind(kind), {
      status: response.status,
      fromAtlas: atlasMessage !== undefined,
    });
  }

  const contentType = (response.headers.get("content-type") ?? "").split(";")[0]!.trim();
  if (contentType.toLowerCase() !== "text/event-stream") {
    throw new AtlasError("protocol", defaultMessageForKind("protocol"), {
      status: response.status,
    });
  }
  return response;
}

// ---------------------------------------------------------------------------
// Operational-page operations (Phase 5).
//
// Same discipline as everything above: one exported function per Atlas route, method, path,
// and permitted query keys baked in. Atlas alone authorises — users/tokens are admin-only and
// audit/usage require `audit.read`, and a 403 from Atlas travels back as a 403.
// ---------------------------------------------------------------------------

/**
 * `GET /api/conversations` — a **fixed window of the 100 most recently updated** rows.
 *
 * Atlas accepts no parameter on this route (`atlas/db.py:2245-2248` hardcodes `LIMIT 100`),
 * so there is deliberately nothing to pass. There is also no get-by-id, update, or delete
 * conversation route in Atlas at all.
 */
export async function atlasListConversations(
  token: string,
  options: AtlasCallOptions = {},
): Promise<AtlasConversation[]> {
  const payload = await atlasRequest({
    method: "GET",
    path: "/api/conversations",
    token,
    ...options,
  });

  return expectShape<{ conversations: AtlasConversation[] }>(payload, (value) =>
    isAtlasRowListEnvelope(value, "conversations"),
  ).conversations;
}

/**
 * `POST /api/conversations` — 201. Requires `resources.manage` (admin/operator): the route
 * falls through `_required_permission`'s default branch (`atlas/app.py:1211`).
 */
export async function atlasCreateConversation(
  token: string,
  conversation: { title: string; workspace_key?: string; company?: string },
  options: AtlasCallOptions = {},
): Promise<AtlasConversation> {
  const payload = await atlasRequest({
    method: "POST",
    path: "/api/conversations",
    token,
    body: {
      title: conversation.title,
      workspace_key: conversation.workspace_key ?? "",
      company: conversation.company ?? "",
    },
    ...options,
  });

  return expectShape<{ conversation: AtlasConversation }>(payload, (value) =>
    isAtlasRowEnvelope(value, "conversation"),
  ).conversation;
}

/** `GET /api/users` — admin only; every row carries a live (un-revoked) `token_count`. */
export async function atlasListUsers(
  token: string,
  options: AtlasCallOptions = {},
): Promise<AtlasUserListRow[]> {
  const payload = await atlasRequest({ method: "GET", path: "/api/users", token, ...options });

  return expectShape<{ users: AtlasUserListRow[] }>(payload, (value) =>
    isAtlasRowListEnvelope(value, "users"),
  ).users;
}

/**
 * `POST /api/users` — 201, admin only.
 *
 * Atlas validates role against exactly {admin, operator, viewer, auditor, approver} and status against
 * {active, disabled}; a duplicate username is a 400, not a 409 (`atlas/db.py:875-894`).
 */
export async function atlasCreateUser(
  token: string,
  user: { username: string; password: string; role: string; status: string },
  options: AtlasCallOptions = {},
): Promise<AtlasUserRow> {
  const payload = await atlasRequest({
    method: "POST",
    path: "/api/users",
    token,
    body: {
      username: user.username,
      password: user.password,
      role: user.role,
      status: user.status,
    },
    ...options,
  });

  return expectShape<{ user: AtlasUserRow }>(payload, (value) => isAtlasRowEnvelope(value, "user"))
    .user;
}

/**
 * `PUT /api/users/{id}` — 200, admin only. A **partial** update: only the keys present in the
 * body are persisted (`atlas/db.py:924-953`), so the patch here sends exactly what changed.
 */
export async function atlasUpdateUser(
  token: string,
  userId: string,
  patch: { username?: string; password?: string; role?: string; status?: string },
  options: AtlasCallOptions = {},
): Promise<AtlasUserRow> {
  const body: Record<string, unknown> = {};
  if (patch.username !== undefined) body.username = patch.username;
  if (patch.password !== undefined) body.password = patch.password;
  if (patch.role !== undefined) body.role = patch.role;
  if (patch.status !== undefined) body.status = patch.status;

  const payload = await atlasRequest({
    method: "PUT",
    path: `/api/users/${encodeURIComponent(userId)}`,
    token,
    body,
    ...options,
  });

  return expectShape<{ user: AtlasUserRow }>(payload, (value) => isAtlasRowEnvelope(value, "user"))
    .user;
}

/**
 * `DELETE /api/users/{id}` — 200, admin only. Cascades the user's API tokens
 * (`api_tokens.user_id … ON DELETE CASCADE`, `atlas/db.py:180`), so the caller must say so
 * before confirming.
 */
export async function atlasDeleteUser(
  token: string,
  userId: string,
  options: AtlasCallOptions = {},
): Promise<void> {
  const payload = await atlasRequest({
    method: "DELETE",
    path: `/api/users/${encodeURIComponent(userId)}`,
    token,
    ...options,
  });

  expectShape<{ deleted: true }>(
    payload,
    (value) =>
      value !== null &&
      typeof value === "object" &&
      (value as Record<string, unknown>).deleted === true,
  );
}

/** `GET /api/tokens?user_id=` — admin only. Metadata rows only; never a token value. */
export async function atlasListApiTokens(
  token: string,
  params: { userId?: string } = {},
  options: AtlasCallOptions = {},
): Promise<AtlasApiToken[]> {
  const payload = await atlasRequest({
    method: "GET",
    path: "/api/tokens",
    token,
    query: { user_id: params.userId || undefined },
    ...options,
  });

  return expectShape<{ tokens: AtlasApiToken[] }>(
    payload,
    (value) =>
      value !== null &&
      typeof value === "object" &&
      Array.isArray((value as Record<string, unknown>).tokens) &&
      ((value as Record<string, unknown>).tokens as unknown[]).every(isAtlasApiToken),
  ).tokens;
}

/**
 * `POST /api/tokens` — 201, admin only.
 *
 * The response's `api_token` is the raw bearer, returned **once** — Atlas stores only a hash,
 * so no later call can recover it. The caller hands it to the admin exactly once and must keep
 * it out of every cache, store, URL, and log.
 */
export async function atlasCreateApiToken(
  token: string,
  params: { userId: string; name: string; expiresAt?: string | null },
  options: AtlasCallOptions = {},
): Promise<AtlasTokenCreated> {
  const payload = await atlasRequest({
    method: "POST",
    path: "/api/tokens",
    token,
    body: {
      user_id: params.userId,
      name: params.name,
      ...(params.expiresAt === undefined ? {} : { expires_at: params.expiresAt }),
    },
    ...options,
  });

  return expectShape<AtlasTokenCreated>(
    payload,
    (value) =>
      isAtlasRowEnvelope(value, "token") &&
      isAtlasApiToken((value as Record<string, unknown>).token) &&
      typeof (value as Record<string, unknown>).api_token === "string" &&
      ((value as Record<string, unknown>).api_token as string).length > 0,
  );
}

/** `PUT /api/tokens/{id}` — 200, admin only. Renames; the only field the route persists. */
export async function atlasRenameApiToken(
  token: string,
  tokenId: string,
  name: string,
  options: AtlasCallOptions = {},
): Promise<AtlasApiToken> {
  const payload = await atlasRequest({
    method: "PUT",
    path: `/api/tokens/${encodeURIComponent(tokenId)}`,
    token,
    body: { name },
    ...options,
  });

  return expectShape<{ token: AtlasApiToken }>(
    payload,
    (value) =>
      isAtlasRowEnvelope(value, "token") &&
      isAtlasApiToken((value as Record<string, unknown>).token),
  ).token;
}

/**
 * `DELETE /api/tokens/{id}` — 200 `{"revoked": true}`, admin only.
 *
 * Atlas also exposes `POST /api/tokens/{id}/revoke` as an additive alias for the same
 * revocation; this client deliberately uses only the DELETE form — one fixed operation per
 * effect. Revocation is a soft delete (`revoked_at` is stamped), so the row stays listed.
 */
export async function atlasRevokeApiToken(
  token: string,
  tokenId: string,
  options: AtlasCallOptions = {},
): Promise<void> {
  const payload = await atlasRequest({
    method: "DELETE",
    path: `/api/tokens/${encodeURIComponent(tokenId)}`,
    token,
    ...options,
  });

  expectShape<{ revoked: true }>(
    payload,
    (value) =>
      value !== null &&
      typeof value === "object" &&
      (value as Record<string, unknown>).revoked === true,
  );
}

/** Query params Atlas accepts on `GET /api/audit`; `from`/`to` are inclusive ISO-8601 bounds. */
export interface AtlasAuditParams {
  limit?: number;
  from?: string;
  to?: string;
}

/**
 * `GET /api/audit?limit=&from=&to=` — newest first, admin/auditor only (`audit.read`).
 *
 * The guard is bespoke because audit rows carry an integer autoincrement `id`, which the
 * string-id row-envelope guards reject.
 */
export async function atlasListAudit(
  token: string,
  params: AtlasAuditParams = {},
  options: AtlasCallOptions = {},
): Promise<AtlasAuditEntry[]> {
  const payload = await atlasRequest({
    method: "GET",
    path: "/api/audit",
    token,
    query: {
      limit: clampAtlasLimit(params.limit),
      from: params.from || undefined,
      to: params.to || undefined,
    },
    ...options,
  });

  return expectShape<{ audit: AtlasAuditEntry[] }>(
    payload,
    (value) =>
      value !== null &&
      typeof value === "object" &&
      Array.isArray((value as Record<string, unknown>).audit),
  ).audit;
}

/** Query params Atlas accepts on `GET /api/usage`. There is no `limit` on this route at all. */
export interface AtlasUsageParams {
  from?: string;
  to?: string;
}

/**
 * `GET /api/usage?from=&to=` — the usage ledger for the range plus period totals,
 * admin/auditor only (`audit.read`).
 *
 * Unbounded by design on Atlas's side: the range is the only size control, so the timeout is
 * wider than the default and callers bound what they *render*, not what Atlas sends.
 */
export async function atlasGetUsage(
  token: string,
  params: AtlasUsageParams = {},
  options: AtlasCallOptions = {},
): Promise<AtlasUsageResponse> {
  const payload = await atlasRequest({
    method: "GET",
    path: "/api/usage",
    token,
    query: { from: params.from || undefined, to: params.to || undefined },
    timeoutMs: options.timeoutMs ?? 30_000,
    signal: options.signal,
  });

  return expectShape<AtlasUsageResponse>(
    payload,
    (value) =>
      value !== null &&
      typeof value === "object" &&
      Array.isArray((value as Record<string, unknown>).usage) &&
      typeof (value as Record<string, unknown>).totals === "object" &&
      (value as Record<string, unknown>).totals !== null,
  );
}

/**
 * Shared fetch for the two `format=csv` exports — the only Atlas routes besides artifact
 * content and SSE that do not answer JSON. Private, like `atlasRequest`: the two exported
 * wrappers below fix the path and the permitted query keys.
 *
 * Returns the validated `Response` (status checked, content type checked) rather than the
 * body, so callers can **stream** Atlas's bytes onward. `/api/usage` has no `limit`, meaning
 * an export can be arbitrarily large — buffering it into one string would hold the whole
 * ledger in this server's memory per request. Like the SSE operation, the timeout bounds only
 * the connect phase (dial + status + headers) and is disarmed once headers arrive; a caller
 * `signal` (the browser abandoning the download) is what ends the relay after that.
 */
async function atlasCsvRequest(
  path: `/api/${string}`,
  query: Record<string, string | number | undefined>,
  token: string,
  options: AtlasCallOptions,
): Promise<Response> {
  const { atlasApiOrigin } = getServerEnv();
  const connectTimeoutMs = options.timeoutMs ?? DEFAULT_ATLAS_TIMEOUT_MS;

  const controller = new AbortController();
  if (options.signal) {
    if (options.signal.aborted) controller.abort();
    options.signal.addEventListener("abort", () => controller.abort(), { once: true });
  }
  const connectTimer = setTimeout(() => controller.abort(), connectTimeoutMs);

  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) params.set(key, String(value));
  }
  params.set("format", "csv");

  let response: Response;
  try {
    response = await fetch(`${atlasApiOrigin}${path}?${params.toString()}`, {
      method: "GET",
      headers: { authorization: `Bearer ${token}`, accept: "text/csv" },
      signal: controller.signal,
      redirect: "error",
    });
  } catch (cause) {
    clearTimeout(connectTimer);
    if (options.signal?.aborted) throw cause;
    if (controller.signal.aborted) {
      throw new AtlasError("timeout", defaultMessageForKind("timeout"), { cause });
    }
    throw new AtlasError("network", defaultMessageForKind("network"), { cause });
  }
  clearTimeout(connectTimer);

  if (!response.ok) {
    // Failures on these routes still answer with Atlas's JSON error envelope.
    const kind = atlasErrorKindForStatus(response.status);
    let atlasMessage: string | undefined;
    try {
      atlasMessage = readAtlasErrorMessage(await response.json());
    } catch {
      atlasMessage = undefined;
    }
    throw new AtlasError(kind, atlasMessage ?? defaultMessageForKind(kind), {
      status: response.status,
      fromAtlas: atlasMessage !== undefined,
    });
  }

  const contentType = (response.headers.get("content-type") ?? "").split(";")[0]!.trim();
  if (contentType.toLowerCase() !== "text/csv") {
    throw new AtlasError("protocol", defaultMessageForKind("protocol"), {
      status: response.status,
    });
  }
  return response;
}

/**
 * `GET /api/audit?format=csv` — the same bounded window as the JSON route, as CSV.
 *
 * Atlas's own `Content-Disposition` on this route names the file `atlas-usage.csv` (its `_csv`
 * helper hardcodes that name for both exports, `atlas/app.py:1133-1141`); the same-origin
 * export route sets a correct filename of its own when relaying. The returned `Response`'s
 * body is Atlas's CSV byte stream, ready to relay without buffering.
 */
export async function atlasExportAuditCsv(
  token: string,
  params: AtlasAuditParams = {},
  options: AtlasCallOptions = {},
): Promise<Response> {
  return atlasCsvRequest(
    "/api/audit",
    {
      limit: clampAtlasLimit(params.limit),
      from: params.from || undefined,
      to: params.to || undefined,
    },
    token,
    options,
  );
}

/** `GET /api/usage?format=csv` — one row per raw usage event in the range, as a stream. */
export async function atlasExportUsageCsv(
  token: string,
  params: AtlasUsageParams = {},
  options: AtlasCallOptions = {},
): Promise<Response> {
  return atlasCsvRequest(
    "/api/usage",
    { from: params.from || undefined, to: params.to || undefined },
    token,
    options,
  );
}
