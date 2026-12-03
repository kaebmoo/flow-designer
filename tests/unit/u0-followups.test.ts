/**
 * Retirement follow-ups F1, F2 and F4: what a trigger fire did, a trigger's fire history, and
 * the job detail's handoff and callback deadline.
 */

import { describe, expect, it } from "vitest";

import { jobDetailNeedsPolling, toJobDetailView, toTriggerEventView } from "@/lib/atlas-mappers";
import type { AtlasJob, AtlasTriggerEvent } from "@/lib/atlas-types";
import { describeFireOutcome, fireInputSeed, toFireOutcome } from "@/lib/trigger-fire";
import { toAtlasTemplateView } from "@/lib/workflow-examples";
import { returnFocusTarget } from "@/hooks/use-return-focus";

describe("trigger fire outcome (F1)", () => {
  it("says a run started and links it", () => {
    const outcome = toFireOutcome({
      trigger: { id: "trg_1" },
      event: { id: "evt_1", state: "started", error: null },
      run: { id: "wfr_1" },
    });
    expect(outcome).toEqual({ runId: "wfr_1", eventState: "started", eventError: null });
    expect(describeFireOutcome(outcome, "Nightly")).toMatchObject({
      tone: "success",
      title: "Run started",
      runId: "wfr_1",
    });
  });

  it("names a refused start with the same copy a direct start gets", () => {
    const draft = describeFireOutcome(
      toFireOutcome({
        event: {
          state: "failed",
          error: "workflow_not_runnable: draft_requires_test_mode (status: draft)",
        },
        run: null,
      }),
      "Nightly",
    );
    expect(draft).toMatchObject({ tone: "warning", title: "No run started", runId: null });
    expect(draft.description).toMatch(/This workflow is Draft/);

    const disabled = describeFireOutcome(
      toFireOutcome({
        event: {
          state: "failed",
          error: "workflow_not_runnable: workflow_disabled (status: disabled)",
        },
        run: null,
      }),
      "Nightly",
    );
    expect(disabled.description).toMatch(/This workflow is Disabled/);
  });

  it("explains an ignored fire and passes any other error through", () => {
    const ignored = (error: string) =>
      describeFireOutcome(toFireOutcome({ event: { state: "ignored", error }, run: null }), "T");
    expect(ignored("trigger disabled").description).toMatch(/trigger is disabled/);
    expect(ignored("duplicate dedupe_key").description).toMatch(/same dedupe key/);
    expect(
      describeFireOutcome(
        toFireOutcome({ event: { state: "failed", error: "boom" }, run: null }),
        "T",
      ).description,
    ).toBe("Atlas recorded the fire as failed: boom");
    expect(describeFireOutcome(toFireOutcome({}), "T").title).toBe("No run started");
  });
});

describe("trigger fire input", () => {
  const schema = { type: "object", required: ["complaint"] };

  it("starts from the workflow's declared sample input, checked against its schema", () => {
    const seed = fireInputSeed({
      kind: "v1",
      value: { schema_version: 1, input_schema: schema, sample_input: { complaint: "Noise" } },
    });
    expect(seed).toEqual({
      text: '{\n  "complaint": "Noise"\n}\n',
      source: "sample",
      inputSchema: schema,
    });
  });

  it("starts from an empty object, and says why, without a usable sample", () => {
    expect(
      fireInputSeed({ kind: "v1", value: { schema_version: 1, input_schema: schema } }),
    ).toEqual({ text: "{}\n", source: "none", inputSchema: schema });
    expect(fireInputSeed({ kind: "absent" })).toEqual({
      text: "{}\n",
      source: "none",
      inputSchema: null,
    });
    expect(fireInputSeed(undefined)).toEqual({ text: "{}\n", source: "unread", inputSchema: null });
    // A format this client cannot read is neither offered as an example nor checked against.
    expect(
      fireInputSeed({
        kind: "unsupported",
        schemaVersion: 2,
        raw: { schema_version: 2, input_schema: schema, sample_input: { complaint: "x" } },
      }),
    ).toEqual({ text: "{}\n", source: "unsupported", inputSchema: null });
  });
});

describe("trigger fire history (F4)", () => {
  it("maps state, run and error, and leaves the payload out", () => {
    const event: AtlasTriggerEvent & { payload: unknown } = {
      id: "evt_1",
      trigger_id: "trg_1",
      run_id: "wfr_1",
      state: "started",
      error: null,
      dedupe_key: null,
      created_at: "2026-12-02T01:02:03Z",
      payload: { secret: "business input" },
    };
    const view = toTriggerEventView(event);
    expect(view).toMatchObject({ id: "evt_1", runId: "wfr_1", error: null });
    expect(view.state.label).toBe("started");
    expect(JSON.stringify(view)).not.toContain("business input");
  });
});

describe("job detail handoff and deadline (F2)", () => {
  const job: AtlasJob = {
    id: "job_1",
    conversation_id: null,
    worker_id: "wrk_1",
    workspace_id: null,
    parent_job_id: null,
    state: "running",
    prompt: "p",
    model: "",
    route_reason: "",
    thclaws_session_id: null,
    assistant_text: "",
    error: null,
    cancel_requested: 0,
    execution: "stream",
    callback_deadline_at: null,
    created_at: "2026-12-02T00:00:00Z",
    started_at: null,
    finished_at: null,
    updated_at: "2026-12-02T00:00:00Z",
    collect_files: [],
  };

  it("has no handoff or deadline when Atlas sets none", () => {
    const view = toJobDetailView({ ...job, handoff_worker_id: null, handoff_prompt: "" });
    expect(view.handoff).toBeNull();
    expect(view.callbackDeadline).toBeNull();
    expect(view.parentJobId).toBeNull();
  });

  it("shows the handoff target, follow-up job and error, and a callback deadline", () => {
    const view = toJobDetailView({
      ...job,
      execution: "callback",
      callback_deadline_at: "2026-12-02T01:00:00Z",
      parent_job_id: "job_0",
      handoff_worker_id: "wrk_2",
      handoff_workspace_id: null,
      handoff_job_id: "job_2",
      handoff_error: "worker_gate_required",
    });
    expect(view.handoff).toEqual({
      workerId: "wrk_2",
      workspaceId: null,
      jobId: "job_2",
      error: "worker_gate_required",
    });
    expect(view.callbackDeadline).not.toBeNull();
    expect(view.parentJobId).toBe("job_0");
  });

  it("keeps polling a succeeded job until Atlas resolves its handoff, within a bound", () => {
    const withHandoff = (state: string, jobId: string | null, error: string | null) =>
      toJobDetailView({
        ...job,
        state,
        handoff_worker_id: "wrk_2",
        handoff_job_id: jobId,
        handoff_error: error,
      });
    expect(jobDetailNeedsPolling(withHandoff("running", null, null), 600_000)).toBe(true);
    expect(jobDetailNeedsPolling(withHandoff("succeeded", null, null), 5_000)).toBe(true);
    expect(jobDetailNeedsPolling(withHandoff("succeeded", "job_2", null), 5_000)).toBe(false);
    expect(jobDetailNeedsPolling(withHandoff("succeeded", null, "handoff skipped"), 5_000)).toBe(
      false,
    );
    // Atlas's crash window can leave a handoff unresolved for good: stop after the bound,
    // measured from when this page first saw the success.
    expect(jobDetailNeedsPolling(withHandoff("succeeded", null, null), 61_000)).toBe(false);
    // A job that did not succeed never hands off, so there is nothing to wait for.
    expect(jobDetailNeedsPolling(withHandoff("failed", null, null), 5_000)).toBe(false);
    expect(jobDetailNeedsPolling(toJobDetailView({ ...job, state: "succeeded" }), 5_000)).toBe(
      false,
    );
  });
});

describe("Atlas workflow templates (F3)", () => {
  it("parses a template into a creatable example and names the worker roles it needs", () => {
    const view = toAtlasTemplateView({
      id: "pair",
      name: "Pair",
      description: "Two steps",
      graph: {
        start: "a",
        nodes: [
          { id: "a", type: "worker", role: "writer", prompt: "x" },
          { id: "b", type: "worker", role: "writer", prompt: "y" },
        ],
        edges: [{ from: "a", to: "b", condition: { type: "always" } }],
      },
      policy: { max_jobs: 2 },
    });
    expect("example" in view).toBe(true);
    if (!("example" in view)) return;
    expect(view.roles).toEqual(["writer"]);
    expect(view.example.graph.nodes).toHaveLength(2);
  });

  it("leaves pinned nodes out of the roles, since Atlas does not resolve their role", () => {
    const view = toAtlasTemplateView({
      id: "pinned",
      name: "Pinned",
      graph: {
        start: "a",
        nodes: [
          { id: "a", type: "worker", role: "writer", prompt: "x", worker_id: "wrk_1" },
          { id: "b", type: "manager", role: "lead", prompt: "y", schema: "manager_decision_v1" },
          { id: "c", type: "worker", role: "editor", prompt: "z", workspace_id: "wsp_1" },
        ],
        edges: [
          { from: "a", to: "b", condition: { type: "always" } },
          { from: "b", to: "c", condition: { type: "manager_selected", target: "c" } },
        ],
      },
    });
    expect("example" in view && view.roles).toEqual(["lead"]);
  });

  it("names a template by its id when Atlas sends no usable name or description", () => {
    const view = toAtlasTemplateView({
      id: "nameless",
      name: { en: "Odd" } as unknown as string,
      description: 42 as unknown as string,
      graph: { start: "a", nodes: [{ id: "a", type: "human_gate" }], edges: [] },
    });
    expect(view.name).toBe("nameless");
    expect(view.description).toBe("");
  });

  it("lists a template this editor cannot model, with the reason, and never offers it", () => {
    const view = toAtlasTemplateView({
      id: "odd",
      name: "Odd",
      graph: { start: "a", nodes: [{ id: "a", type: "teleport" }], edges: [] },
    });
    expect("unavailable" in view && view.unavailable).toMatch(/unsupported type/);
    expect("example" in view).toBe(false);
  });
});

describe("returnFocusTarget", () => {
  const element = (connected: boolean, disabled = false) => ({
    isConnected: connected,
    matches: (selector: string) => selector === ":disabled" && disabled,
  });
  const body = { tag: "body" };

  it("returns to the opener while it is on the page and enabled", () => {
    const opener = element(true);
    expect(returnFocusTarget(opener, element(true), body, body)).toBe(opener);
  });

  it("falls back once the opener left the page or was disabled", () => {
    const fallback = element(true);
    expect(returnFocusTarget(element(false), fallback, body, body)).toBe(fallback);
    expect(returnFocusTarget(element(true, true), fallback, null, body)).toBe(fallback);
  });

  it("leaves focus alone when the page already moved it elsewhere", () => {
    const elsewhere = { tag: "refusal note" };
    expect(returnFocusTarget(element(false), element(true), elsewhere, body)).toBeNull();
  });
});
