/**
 * Governance-proof U2: the pieces of the G1 + G4 adoption that hold logic of their own — the
 * refusal copy and kinds, the node-error explanation, gate `approvers` in the graph model, and
 * the worker's `gate_required` flag.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  AtlasError,
  atlasDemoteWorkflow,
  atlasDraftWorkflow,
  atlasGetMe,
  atlasUpdateWorkflow,
} from "@/lib/atlas-api.server";
import { describeAtlasError, toClientAtlasError, toWorkerView } from "@/lib/atlas-mappers";
import { retryRead } from "@/lib/atlas-queries";
import type { AtlasWorker } from "@/lib/atlas-types";
import { resetServerEnvCache } from "@/lib/env.server";
import {
  GATE_APPROVER_REASONS,
  GATE_REQUIRED_REASONS,
  explainGateRequiredError,
  readGateRefusal,
} from "@/lib/gate-refusals";
import { describeWorkflowDraftError } from "@/lib/workflow-ai-draft";
import {
  classifyWorkflowSave,
  comparableGraphJson,
  mapAtlasValidationMessage,
  parseWorkflowGraph,
  serializeWorkflowGraph,
  validateWorkflow,
  type WorkflowGraph,
} from "@/lib/workflow-graph";

describe("readGateRefusal", () => {
  it("gives a refused gate-required worker its own kind, never a role problem", () => {
    const refusal = readGateRefusal(403, { error: "worker_gate_required", worker_id: "wrk_9" });
    expect(refusal?.kind).toBe("gate_required");
    expect(refusal?.code).toBe("worker_gate_required");
    expect(refusal?.message).toContain("wrk_9");
    expect(refusal?.message).toMatch(/not your role/);
  });

  it("leaves an ordinary RBAC 403 and unrelated 400s alone", () => {
    expect(readGateRefusal(403, { error: "forbidden" })).toBeUndefined();
    expect(readGateRefusal(400, { error: "workflow name is required" })).toBeUndefined();
    expect(readGateRefusal(403, null)).toBeUndefined();
  });

  it.each(Object.keys(GATE_REQUIRED_REASONS))(
    "puts workflow_worker_gate_required %s on the node with its own copy",
    (reason) => {
      const refusal = readGateRefusal(400, {
        error: "workflow_worker_gate_required",
        worker_id: "wrk_9",
        node_key: "send",
        reason,
      });
      expect(refusal?.kind).toBe("validation");
      expect(refusal?.code).toBe("workflow_worker_gate_required");
      expect(refusal?.message).toContain(GATE_REQUIRED_REASONS[reason]);
      expect(mapAtlasValidationMessage(refusal!.message).target).toEqual({
        kind: "node",
        nodeId: "send",
      });
    },
  );

  it("gives each of the six G4 reasons distinct copy", () => {
    expect(Object.keys(GATE_REQUIRED_REASONS).sort()).toEqual([
      "guard_gate_requires_approvers_and_exclusion",
      "guard_join_is_start",
      "guard_join_missing_incoming_edges",
      "invalid_predecessor",
      "missing_incoming_edges",
      "node_is_start",
    ]);
    expect(new Set(Object.values(GATE_REQUIRED_REASONS)).size).toBe(6);
  });

  it.each(Object.keys(GATE_APPROVER_REASONS))(
    "puts invalid_gate_approvers %s on the gate node",
    (reason) => {
      const refusal = readGateRefusal(400, {
        error: "invalid_gate_approvers",
        node_key: "review",
        reason,
      });
      expect(refusal?.code).toBe("invalid_gate_approvers");
      expect(refusal?.message).toContain(GATE_APPROVER_REASONS[reason]);
      expect(mapAtlasValidationMessage(refusal!.message).target).toEqual({
        kind: "node",
        nodeId: "review",
      });
    },
  );

  it("names an unknown reason instead of reading an inherited property", () => {
    for (const reason of ["brand_new", "constructor", "toString"]) {
      const refusal = readGateRefusal(400, {
        error: "workflow_worker_gate_required",
        worker_id: "wrk_9",
        node_key: "send",
        reason,
      });
      expect(refusal?.message).toContain(`Atlas reported reason ${reason}.`);
    }
  });
});

describe("explainGateRequiredError", () => {
  it("separates a missing guard from a refused replay", () => {
    const plain = explainGateRequiredError("worker_gate_required");
    const replay = explainGateRequiredError("worker_gate_required_recovery_replay");
    expect(plain).toMatch(/did not come straight from a qualifying approval/);
    expect(replay).toMatch(/new run/);
    expect(replay).not.toBe(plain);
  });

  it("explains only Atlas's exact code, never worker text that mentions it", () => {
    expect(explainGateRequiredError(null)).toBeNull();
    expect(explainGateRequiredError("worker timed out")).toBeNull();
    expect(explainGateRequiredError("node send failed: worker_gate_required")).toBeNull();
    expect(explainGateRequiredError("not_worker_gate_required_x")).toBeNull();
  });
});

describe("AI help refused by a G1/G4 validation", () => {
  it.each(["workflow_worker_gate_required", "invalid_gate_approvers"])(
    "shows Atlas's %s copy instead of asking to simplify the description",
    (code) => {
      const message = "workflow node send uses worker wrk_9, which requires a human gate: …";
      const shown = describeWorkflowDraftError({ kind: "validation", message, code });
      expect(shown.message).toBe(message);
      expect(shown.forbidden).toBe(false);
    },
  );

  it("keeps the simplify advice for an ordinary validation failure", () => {
    const shown = describeWorkflowDraftError({ kind: "validation", message: "bad graph" });
    expect(shown.message).not.toBe("bad graph");
    expect(shown.detail).toBe("bad graph");
  });
});

describe("atlasRequest wiring", () => {
  beforeEach(() => {
    process.env.ATLAS_API_ORIGIN = "http://127.0.0.1:8787";
    process.env.PUBLIC_ORIGIN = "http://localhost:3000";
    process.env.SESSION_SECRET = "s".repeat(32);
    process.env.NODE_ENV = "test";
    resetServerEnvCache();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    resetServerEnvCache();
  });

  function respond(body: unknown, status: number) {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json" },
        }),
      ),
    );
  }

  it("turns a marked builder's 403 into gate_required with a code the browser receives", async () => {
    respond({ error: "worker_gate_required", worker_id: "wrk_builder" }, 403);
    const error = await atlasDraftWorkflow("tok", "x").catch((e) => e);
    expect(error).toBeInstanceOf(AtlasError);
    expect(error.kind).toBe("gate_required");
    expect(error.status).toBe(403);
    const client = toClientAtlasError(error);
    expect(client).toMatchObject({ kind: "gate_required", code: "worker_gate_required" });
    expect(describeAtlasError(client).title).toBe("Worker needs a human gate");
    expect(retryRead(0, client)).toBe(false);

    const draft = describeWorkflowDraftError(client);
    expect(draft.forbidden).toBe(false);
    expect(draft.message).toMatch(/builder worker requires a human gate/);
  });

  it("sends a demotion as Atlas's status-only PUT: status and expected_version, nothing else", async () => {
    respond({ workflow: { id: "wfd_1", version: 3 } }, 200);
    await atlasDemoteWorkflow("tok", "wfd_1", "disabled", 3).catch(() => undefined);
    const [, init] = (fetch as unknown as { mock: { calls: [string, RequestInit][] } }).mock
      .calls[0]!;
    expect(init.method).toBe("PUT");
    expect(JSON.parse(String(init.body))).toEqual({ status: "disabled", expected_version: 3 });
  });

  it("leaves graph and policy out of a PUT when the caller omits them", async () => {
    respond({ workflow: { id: "wfd_1", version: 3 } }, 200);
    await atlasUpdateWorkflow("tok", "wfd_1", { name: "Renamed", status: "disabled" }).catch(
      () => undefined,
    );
    const [, init] = (fetch as unknown as { mock: { calls: [string, RequestInit][] } }).mock
      .calls[0]!;
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body).not.toHaveProperty("graph");
    expect(body).not.toHaveProperty("policy");
    expect(body).toMatchObject({ name: "Renamed", status: "disabled" });
  });

  it("keeps a plain RBAC 403 a forbidden role problem", async () => {
    respond({ error: "forbidden" }, 403);
    const error = await atlasGetMe("tok").catch((e) => e);
    expect(error.kind).toBe("forbidden");
    expect(describeWorkflowDraftError(toClientAtlasError(error)).forbidden).toBe(true);
  });
});

describe("gate approvers in the graph model", () => {
  function graphWith(approvers: unknown): unknown {
    return {
      start: "review",
      nodes: [{ id: "review", type: "human_gate", label: "Review", approvers }],
      edges: [],
    };
  }

  function parsed(raw: unknown): WorkflowGraph {
    const result = parseWorkflowGraph(raw);
    if (!result.ok) throw new Error(result.reason);
    return result.value;
  }

  it("round-trips the selectors and keeps nested key presence", () => {
    for (const approvers of [
      { roles: ["approver"] },
      { users: ["alice"], roles: [], exclude_requester: false },
      { users: ["alice", "bob"], exclude_requester: true },
    ]) {
      const raw = graphWith(approvers);
      expect(serializeWorkflowGraph(parsed(raw))).toEqual(raw);
    }
  });

  it("omits approvers on a legacy gate", () => {
    const raw = {
      start: "review",
      nodes: [{ id: "review", type: "human_gate" }],
      edges: [],
    };
    expect(serializeWorkflowGraph(parsed(raw))).toEqual(raw);
  });

  it("refuses to open selectors it does not understand", () => {
    for (const approvers of [
      null,
      ["approver"],
      { roles: ["approver"], groups: ["x"] },
      { roles: "approver" },
      { roles: ["approver"], exclude_requester: "yes" },
    ]) {
      expect(parseWorkflowGraph(graphWith(approvers)).ok).toBe(false);
    }
  });

  it("flags the ADR 0003 shape errors on the gate before Atlas sees them", () => {
    const issues = (approvers: unknown) =>
      validateWorkflow(parsed(graphWith(approvers)), {})
        .filter((issue) => issue.target.kind === "node" && issue.target.field === "approvers")
        .map((issue) => issue.message);

    expect(issues({ roles: ["approver"], exclude_requester: true })).toEqual([]);
    expect(issues({ users: [], roles: [] })).toEqual([
      "Name at least one approver user or role, or stop restricting who decides.",
    ]);
    expect(issues({ users: [" alice"] })).toEqual([
      "Approver usernames cannot be blank or start or end with a space.",
    ]);
    expect(issues({ users: ["alice", "alice"] })).toEqual(["Duplicate approver username: alice"]);
    expect(issues({ roles: ["viewer"] })).toEqual([
      "Role viewer cannot decide approvals. Use admin, operator or approver.",
    ]);
    expect(issues({ roles: ["admin", "admin"] })).toEqual(["Duplicate approver role: admin"]);
  });
});

describe("worker gate_required", () => {
  const worker: AtlasWorker = {
    id: "wrk_1",
    name: "Publisher",
    base_url: "http://127.0.0.1:9",
    role: "",
    tags: [],
    status: "unknown",
    last_seen_at: null,
    agent_info: {},
    last_error: null,
    created_at: "2026-12-02T00:00:00Z",
    updated_at: "2026-12-02T00:00:00Z",
    sync_mode: "none",
    token_set: false,
  };

  it("reads the boolean, and says nothing when an Atlas before G4 omits it", () => {
    expect(toWorkerView({ ...worker, gate_required: true }).gateRequired).toBe(true);
    expect(toWorkerView({ ...worker, gate_required: false }).gateRequired).toBe(false);
    expect(toWorkerView(worker).gateRequired).toBeNull();
  });
});

describe("comparableGraphJson", () => {
  const graph = (approvers: unknown) => ({
    start: "review",
    nodes: [{ id: "review", type: "human_gate", approvers }],
    edges: [],
  });

  it("treats selectors that mean the same to Atlas as equal", () => {
    expect(comparableGraphJson(graph({ users: ["b", "a"] }))).toBe(
      comparableGraphJson(graph({ users: ["a", "b"], roles: [], exclude_requester: false })),
    );
  });

  it("keeps every real difference", () => {
    const base = comparableGraphJson(graph({ users: ["a"] }));
    expect(comparableGraphJson(graph({ users: ["a"], exclude_requester: true }))).not.toBe(base);
    expect(comparableGraphJson(graph({ users: ["a"], roles: ["approver"] }))).not.toBe(base);
    expect(comparableGraphJson(graph(undefined))).not.toBe(base);
  });
});

describe("classifyWorkflowSave", () => {
  const gate = (approvers: unknown) => ({
    start: "review",
    nodes: [{ id: "review", type: "human_gate", approvers }],
    edges: [],
  });
  const loaded = {
    name: "Ops",
    description: "",
    status: "active",
    graph: gate({ users: ["bob"] }),
    policy: {},
    defaultReply: undefined,
    interfaceDraft: { mode: "none" },
  };
  const clean = { serverMoved: false, interfaceUnchanged: true };

  it("sends a demotion as status-only, even after a reverted selector edit", () => {
    expect(classifyWorkflowSave({ ...loaded, status: "disabled" }, loaded, clean)).toEqual({
      contentUnchanged: true,
      statusOnly: true,
    });
    const reverted = {
      ...loaded,
      status: "draft",
      graph: gate({ users: ["bob"], roles: [], exclude_requester: false }),
    };
    expect(classifyWorkflowSave(reverted, loaded, clean).statusOnly).toBe(true);
  });

  it("never drops another change into a status-only save", () => {
    for (const changed of [
      { name: "Ops renamed" },
      { description: "now described" },
      { defaultReply: { channel: "x" } },
      { interfaceDraft: { mode: "v1" } },
    ]) {
      const result = classifyWorkflowSave(
        { ...loaded, status: "disabled", ...changed },
        loaded,
        clean,
      );
      expect(result).toEqual({ contentUnchanged: true, statusOnly: false });
    }
    expect(
      classifyWorkflowSave({ ...loaded, status: "disabled" }, loaded, {
        serverMoved: false,
        interfaceUnchanged: false,
      }).statusOnly,
    ).toBe(false);
  });

  it("is never status-only for activation, and resends content after a real change or a move", () => {
    const draftLoaded = { ...loaded, status: "draft" };
    expect(
      classifyWorkflowSave({ ...draftLoaded, status: "active" }, draftLoaded, clean).statusOnly,
    ).toBe(false);
    const edited = { ...loaded, status: "disabled", graph: gate({ users: ["bob", "amy"] }) };
    expect(classifyWorkflowSave(edited, loaded, clean)).toEqual({
      contentUnchanged: false,
      statusOnly: false,
    });
    expect(
      classifyWorkflowSave({ ...loaded, status: "disabled" }, loaded, {
        serverMoved: true,
        interfaceUnchanged: true,
      }),
    ).toEqual({ contentUnchanged: false, statusOnly: false });
  });
});
