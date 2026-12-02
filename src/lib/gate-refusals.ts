/**
 * Copy for Atlas's G1 and G4 governance refusals (ADR 0003, ADR 0004; Atlas `163a943`).
 *
 * Pure and client-safe. `atlasRequest` calls `readGateRefusal` on every failed response, so
 * each refusal gets its own state wherever it can arrive, instead of a bare code word or a
 * "your role" message:
 *
 *  - `403 worker_gate_required` is a worker setting, not an RBAC denial, so it gets its own
 *    kind (`gate_required`). Every `kind === "forbidden"` branch, which presents a role
 *    problem, skips it by construction.
 *  - `400 workflow_worker_gate_required` and `400 invalid_gate_approvers` stay `validation`.
 *    Their message starts "workflow node <key> " so `mapAtlasValidationMessage` puts it on
 *    the node, as it already does for Atlas's own validator sentences.
 */

import type { AtlasErrorKind } from "./atlas-types";

/** `reason` of `workflow_worker_gate_required` (ADR 0004 "API and schema"). */
export const GATE_REQUIRED_REASONS: Record<string, string> = {
  node_is_start:
    "it is the start node, so no approval can come before it. Start at an approval gate that leads straight to it.",
  missing_incoming_edges: "nothing leads into it. Connect an approval gate directly before it.",
  invalid_predecessor:
    "every edge into it must come straight from a qualifying approval gate, or from a single “all branches” join fed only by such gates.",
  guard_join_is_start:
    "the join guarding it is the start node. Start at an approval gate that feeds the join.",
  guard_join_missing_incoming_edges:
    "the join guarding it has no incoming edges. Feed it from qualifying approval gates.",
  guard_gate_requires_approvers_and_exclusion:
    "the approval gate before it must restrict who decides and exclude the requester.",
};

/** `reason` of `invalid_gate_approvers` (ADR 0003, selector validation precedence). */
export const GATE_APPROVER_REASONS: Record<string, string> = {
  invalid_shape:
    "its approvers are malformed. Name at least one user or role, with no duplicates or surrounding spaces.",
  role_cannot_decide: "a listed role cannot decide approvals. Use admin, operator or approver.",
  unknown_user: "a listed username does not exist in Atlas.",
  inactive_user: "a listed user is disabled.",
  user_cannot_decide: "a listed user's role cannot decide approvals.",
};

export interface GateRefusal {
  kind: AtlasErrorKind;
  code: string;
  message: string;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function reasonCopy(table: Record<string, string>, reason: string | undefined): string {
  return reason !== undefined && Object.hasOwn(table, reason)
    ? table[reason]!
    : `Atlas reported reason ${reason ?? "(none)"}.`;
}

/** The structured G1/G4 refusal in a failed Atlas response, or undefined for anything else. */
export function readGateRefusal(status: number, body: unknown): GateRefusal | undefined {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return undefined;
  const fields = body as Record<string, unknown>;
  const code = fields.error;
  const workerId = text(fields.worker_id) ?? "(unknown)";
  const nodeKey = text(fields.node_key);

  if (status === 403 && code === "worker_gate_required") {
    return {
      kind: "gate_required",
      code,
      message: `Atlas refused to send work to worker ${workerId}: an admin marked it as requiring a human gate, so it takes work only from a workflow node placed right after a qualifying approval (directly, or through a single “all branches” join fed only by such gates). This is a worker setting, not your role.`,
    };
  }
  if (status === 400 && code === "workflow_worker_gate_required" && nodeKey) {
    return {
      kind: "validation",
      code,
      message: `workflow node ${nodeKey} uses worker ${workerId}, which requires a human gate: ${reasonCopy(
        GATE_REQUIRED_REASONS,
        text(fields.reason),
      )}`,
    };
  }
  if (status === 400 && code === "invalid_gate_approvers" && nodeKey) {
    return {
      kind: "validation",
      code,
      message: `workflow node ${nodeKey} cannot be saved: ${reasonCopy(
        GATE_APPROVER_REASONS,
        text(fields.reason),
      )}`,
    };
  }
  return undefined;
}

/**
 * What a node, job or run `error` that Atlas wrote for a G4 refusal means, or null.
 *
 * Atlas puts the bare code in the existing node, job or handoff error field
 * (`worker_gate_required`, or `worker_gate_required_recovery_replay` for a workflow visit it
 * already dispatched once). Only the exact code counts: text a worker wrote that merely mentions
 * it is not Atlas's policy refusal. The raw text stays on screen; this adds the consequence.
 */
export function explainGateRequiredError(error: string | null | undefined): string | null {
  switch (error?.trim()) {
    case "worker_gate_required_recovery_replay":
      return "Atlas would not send this step again: it was already dispatched once under its approval, and a worker that requires a human gate never repeats work under the same approval. Start a new run to get a fresh approval.";
    case "worker_gate_required":
      return "Atlas refused to dispatch this work: its worker requires a human gate, and the work did not come straight from a qualifying approval (for example, the worker was marked after the workflow was saved). Fix the workflow or the request, then start again.";
    default:
      return null;
  }
}
