/**
 * What a trigger fire actually did, and the copy for it (retirement follow-up F1).
 *
 * Pure and client-safe. `POST /api/workflow-triggers/{id}/fire` answers 202 with
 * `{trigger, event, run}` even when no run starts: a disabled trigger or a duplicate dedupe key
 * is recorded as an `ignored` event, and a refused start (a Draft or Disabled workflow, say) as a
 * `failed` event whose `error` is the refusal's text. So "Atlas accepted the request" is not
 * "a run started"; this reads which one it was.
 */

import type { WorkflowEditableInterface } from "@/lib/atlas-mappers";

export interface FireInputSeed {
  text: string;
  /** Where `text` came from, so the dialog can say why it is what it is. */
  source: "sample" | "none" | "unsupported" | "unread";
  /** The declared v1 `input_schema` to check the input against, if any. */
  inputSchema: unknown;
}

/**
 * The Fire dialog's starting input.
 *
 * Atlas starts the run with the fire's `payload` as its input (`fire_trigger` passes it straight
 * to `start_workflow`), so a workflow whose interface requires a field can only be fired with
 * that field. The workflow's declared `sample_input` is the same example Run live test offers;
 * without one the dialog starts from an empty object. `undefined` means the workflow could not
 * be read.
 */
export function fireInputSeed(
  workflowInterface: WorkflowEditableInterface | undefined,
): FireInputSeed {
  if (workflowInterface?.kind !== "v1") {
    return {
      text: "{}\n",
      source:
        workflowInterface === undefined
          ? "unread"
          : workflowInterface.kind === "unsupported"
            ? "unsupported"
            : "none",
      inputSchema: null,
    };
  }
  const sample = workflowInterface.value.sample_input;
  return {
    text: `${JSON.stringify(sample ?? {}, null, 2)}\n`,
    source: sample ? "sample" : "none",
    inputSchema: workflowInterface.value.input_schema,
  };
}

/** The fields of Atlas's fire result this client acts on. */
export interface FireOutcome {
  runId: string | null;
  eventState: string | null;
  eventError: string | null;
}

/** Copy for Atlas's `workflow_not_runnable` refusal, shared by direct starts and fires. */
export function workflowNotRunnableCopy(reason: unknown, status: unknown): string {
  return reason === "draft_requires_test_mode"
    ? "This workflow is Draft, so production runs are blocked. Use Run live test, or set its status to Active and save."
    : reason === "workflow_disabled"
      ? "This workflow is Disabled — every run is blocked. Set its status to Active (or Draft for test-only runs) and save."
      : `Atlas refused to run this workflow: its status is “${String(status ?? "unknown")}”. Set it to Active and save.`;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function field(value: unknown, key: string): unknown {
  return value !== null && typeof value === "object"
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

export function toFireOutcome(result: Record<string, unknown>): FireOutcome {
  return {
    runId: text(field(result.run, "id")),
    eventState: text(field(result.event, "state")),
    eventError: text(field(result.event, "error")),
  };
}

export interface FireNotice {
  tone: "success" | "warning";
  title: string;
  description: string;
  runId: string | null;
}

/** The notice the triggers page shows after a fire Atlas accepted. */
export function describeFireOutcome(outcome: FireOutcome, triggerName: string): FireNotice {
  if (outcome.runId) {
    return {
      tone: "success",
      title: "Run started",
      description: `“${triggerName}” started run ${outcome.runId}.`,
      runId: outcome.runId,
    };
  }
  const error = outcome.eventError ?? "";
  // Atlas records the refusal as `workflow_not_runnable: <reason> (status: <status>)`.
  const notRunnable = /^workflow_not_runnable: (\S+) \(status: ([^)]*)\)/.exec(error);
  const description = notRunnable
    ? workflowNotRunnableCopy(notRunnable[1], notRunnable[2])
    : error === "trigger disabled"
      ? "The trigger is disabled. Enable it to let it start runs."
      : error === "duplicate dedupe_key"
        ? "Atlas already handled a fire with the same dedupe key."
        : error
          ? `Atlas recorded the fire as ${outcome.eventState ?? "not started"}: ${error}`
          : `Atlas recorded the fire as ${outcome.eventState ?? "not started"}.`;
  return { tone: "warning", title: "No run started", description, runId: null };
}
