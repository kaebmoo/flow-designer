/**
 * Governance-proof U2 against a REAL Atlas with G1 + G4 (ADR 0003, ADR 0004; Atlas `163a943`).
 *
 * Every assertion goes through the typed operations and mappers this client ships, so it proves
 * the wire contract the Fleet page, the gate inspector, the editor and run detail depend on.
 * Workers point at a closed port: G4 refuses before any network call, and every run here parks
 * at a gate or is refused before dispatch. The one exception is the recovery-replay case, which
 * needs a first dispatch to really happen, so its worker is the thClaws stub.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  AtlasError,
  atlasCreateUser,
  atlasCreateWorkflow,
  atlasCreateWorkflowTrigger,
  atlasDecideApproval,
  atlasDemoteWorkflow,
  atlasDraftWorkflow,
  atlasExportPack,
  atlasFireWorkflowTrigger,
  atlasGetWorkflow,
  atlasGetWorkflowRun,
  atlasImportPack,
  atlasListApprovals,
  atlasListAudit,
  atlasListWorkers,
  atlasLogin,
  atlasRunAction,
  atlasSetWorkerGateRequired,
  atlasStartWorkflowRun,
  atlasUpdateUser,
  atlasUpdateWorkflow,
  atlasUpsertWorker,
  atlasValidateWorkflow,
} from "@/lib/atlas-api.server";
import { toClientAtlasError, toWorkerView } from "@/lib/atlas-mappers";
import type { AtlasApproval, AtlasPackBundle, AtlasWorkflowRunDetail } from "@/lib/atlas-types";
import { resetServerEnvCache } from "@/lib/env.server";
import { explainGateRequiredError } from "@/lib/gate-refusals";
import { describeWorkflowDraftError } from "@/lib/workflow-ai-draft";
import {
  mapAtlasValidationMessage,
  parseWorkflowGraph,
  serializeWorkflowGraph,
} from "@/lib/workflow-graph";
import { startStubWorker } from "../fixtures/thclaws-stub";
import {
  ADMIN_CREDENTIALS,
  OPERATOR_CREDENTIALS,
  atlasAvailable,
  startIsolatedAtlas,
  type AtlasInstance,
} from "./atlas-instance";

const available = atlasAvailable();
let atlas: AtlasInstance | undefined;
let adminToken = "";
let operatorToken = "";
let approverToken = "";
let protectedWorkerId = "";

const APPROVER = { username: "gate-reviewer", password: "contract-gate-reviewer-password" };
const GUARD = { roles: ["approver"], exclude_requester: true };

/** A gate (with these selectors, or legacy when omitted) feeding a node pinned to `workerId`. */
function gatedGraph(workerId: string, approvers?: Record<string, unknown>, prompt = "Send it") {
  return {
    start: "review",
    nodes: [
      {
        id: "review",
        type: "human_gate",
        label: "Release review",
        ...(approvers && { approvers }),
      },
      { id: "send", type: "worker", prompt, worker_id: workerId },
    ],
    edges: [{ from: "review", to: "send", condition: { type: "always" } }],
  };
}

function workflow(name: string, graph: Record<string, unknown>, status = "active") {
  return { name, status, graph, policy: {} };
}

async function refusal(promise: Promise<unknown>): Promise<AtlasError> {
  const error = await promise.then(
    () => {
      throw new Error("expected Atlas to refuse");
    },
    (value: unknown) => value,
  );
  if (!(error instanceof AtlasError)) throw new Error(`expected AtlasError, got ${String(error)}`);
  return error;
}

async function pendingApproval(runId: string): Promise<AtlasApproval> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const [approval] = await atlasListApprovals(adminToken, { runId, state: "pending" });
    if (approval) return approval;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`run ${runId} never parked at its gate`);
}

async function until(condition: () => boolean | Promise<boolean>, what: string): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** The errors of the `send` attempts that have failed, oldest attempt first. */
function sendErrors(detail: AtlasWorkflowRunDetail): (string | null)[] {
  return detail.nodes
    .filter((node) => node.node_key === "send" && node.state === "failed")
    .sort((a, b) => a.attempt - b.attempt)
    .map((node) => node.error);
}

async function registerWorker(name: string, extra: { role?: string } = {}) {
  return atlasUpsertWorker(adminToken, {
    name,
    base_url: `http://127.0.0.1:9/${name.toLowerCase().replace(/\W+/g, "-")}`,
    ...extra,
  });
}

beforeAll(async () => {
  if (!available) return;
  atlas = await startIsolatedAtlas();
  process.env.ATLAS_API_ORIGIN = atlas.origin;
  process.env.PUBLIC_ORIGIN = "http://localhost:3000";
  process.env.SESSION_SECRET = "u".repeat(32);
  process.env.NODE_ENV = "test";
  resetServerEnvCache();

  adminToken = (await atlasLogin(ADMIN_CREDENTIALS)).token;
  operatorToken = (await atlasLogin(OPERATOR_CREDENTIALS)).token;
  await atlasCreateUser(adminToken, { ...APPROVER, role: "approver", status: "active" });
  approverToken = (await atlasLogin(APPROVER)).token;
  protectedWorkerId = (await registerWorker("Publisher")).id;
}, 60_000);

afterAll(() => {
  atlas?.stop();
  resetServerEnvCache();
});

describe.skipIf(!available)("Atlas G4 gate-required workers (U2)", () => {
  it("reports the flag on every worker and lets only an admin change it, with one audit row", async () => {
    const before = (await atlasListWorkers(adminToken)).find((w) => w.id === protectedWorkerId)!;
    expect(before.gate_required).toBe(false);
    expect(toWorkerView(before).gateRequired).toBe(false);

    const denied = await refusal(
      atlasSetWorkerGateRequired(operatorToken, protectedWorkerId, true),
    );
    expect(denied.kind).toBe("forbidden");

    const marked = await atlasSetWorkerGateRequired(adminToken, protectedWorkerId, true);
    expect(toWorkerView(marked).gateRequired).toBe(true);
    // A same-value call succeeds and changes nothing, including the audit log.
    await atlasSetWorkerGateRequired(adminToken, protectedWorkerId, true);
    const listed = (await atlasListWorkers(adminToken)).find((w) => w.id === protectedWorkerId)!;
    expect(listed.gate_required).toBe(true);

    const changes = (await atlasListAudit(adminToken, { limit: 500 })).filter(
      (entry) =>
        entry.action === "worker.gate_required_changed" && entry.resource_id === protectedWorkerId,
    );
    expect(changes).toHaveLength(1);
    expect(changes[0]!.details).toMatchObject({ old: false, new: true });

    const cleared = await atlasSetWorkerGateRequired(adminToken, protectedWorkerId, false);
    expect(toWorkerView(cleared).gateRequired).toBe(false);
    await atlasSetWorkerGateRequired(adminToken, protectedWorkerId, true);

    const missing = await refusal(atlasSetWorkerGateRequired(adminToken, "wrk_missing", true));
    expect(missing.kind).toBe("not_found");
  });

  it("refuses an unguarded pin on save, validate and pack import, on the node, with its reason", async () => {
    // The node is the graph start: nothing can gate it.
    const startError = await refusal(
      atlasCreateWorkflow(
        adminToken,
        workflow("U2 unguarded start", {
          start: "send",
          nodes: [{ id: "send", type: "worker", prompt: "x", worker_id: protectedWorkerId }],
          edges: [],
        }),
      ),
    );
    expect(startError.kind).toBe("validation");
    expect(startError.code).toBe("workflow_worker_gate_required");
    expect(startError.message).toMatch(/start node/);
    expect(mapAtlasValidationMessage(startError.message).target).toEqual({
      kind: "node",
      nodeId: "send",
    });

    // A legacy gate before it is not a guard.
    const legacyError = await refusal(
      atlasCreateWorkflow(adminToken, workflow("U2 legacy guard", gatedGraph(protectedWorkerId))),
    );
    expect(legacyError.code).toBe("workflow_worker_gate_required");
    expect(legacyError.message).toMatch(/restrict who decides and exclude the requester/);

    // A qualifying gate saves; validating the legacy shape against it is refused the same way.
    const guarded = await atlasCreateWorkflow(
      adminToken,
      workflow("U2 guarded", gatedGraph(protectedWorkerId, GUARD)),
    );
    const validateError = await refusal(
      atlasValidateWorkflow(adminToken, guarded.id, {
        graph: gatedGraph(protectedWorkerId),
        policy: {},
      }),
    );
    expect(validateError.code).toBe("workflow_worker_gate_required");
    expect(mapAtlasValidationMessage(validateError.message).target).toEqual({
      kind: "node",
      nodeId: "send",
    });

    const bundle = await atlasExportPack(adminToken, guarded.id);
    const unguarded = {
      ...bundle,
      workflows: [{ ...bundle.workflows[0]!, graph: gatedGraph(protectedWorkerId) }],
    } as unknown as AtlasPackBundle;
    const importError = await refusal(atlasImportPack(adminToken, unguarded));
    expect(importError.kind).toBe("validation");
    expect(importError.code).toBe("workflow_worker_gate_required");
  });

  it("round-trips gate approvers through the editor model exactly as Atlas stores them", async () => {
    const raw = gatedGraph(protectedWorkerId, {
      users: [APPROVER.username],
      roles: ["approver"],
      exclude_requester: true,
    });
    const parsed = parseWorkflowGraph(raw);
    if (!parsed.ok) throw new Error(parsed.reason);
    const saved = await atlasCreateWorkflow(
      adminToken,
      workflow("U2 approvers round trip", serializeWorkflowGraph(parsed.value)),
    );
    const read = await atlasGetWorkflow(adminToken, saved.id);
    const reparsed = parseWorkflowGraph(read.graph);
    if (!reparsed.ok) throw new Error(reparsed.reason);
    expect(serializeWorkflowGraph(reparsed.value)).toEqual(read.graph);
    expect(read.graph).toEqual(raw);
  });

  it("puts Atlas's approver selector refusal on the gate node", async () => {
    const error = await refusal(
      atlasCreateWorkflow(
        adminToken,
        workflow("U2 unknown approver", gatedGraph(protectedWorkerId, { users: ["nobody-here"] })),
      ),
    );
    expect(error.kind).toBe("validation");
    expect(error.code).toBe("invalid_gate_approvers");
    expect(error.message).toMatch(/does not exist in Atlas/);
    expect(mapAtlasValidationMessage(error.message).target).toEqual({
      kind: "node",
      nodeId: "review",
    });
  });

  it("fails a run at the node when its worker was marked after the workflow was saved", async () => {
    const late = await registerWorker("Late marked");
    const saved = await atlasCreateWorkflow(
      adminToken,
      workflow("U2 marked after save", gatedGraph(late.id)),
    );
    await atlasSetWorkerGateRequired(adminToken, late.id, true);

    const run = await atlasStartWorkflowRun(adminToken, {
      workflowDefinitionId: saved.id,
      input: {},
      executionMode: "production",
    });
    const approval = await pendingApproval(run.id);
    await atlasDecideApproval(adminToken, approval.id, { kind: "approve" });

    let nodeError: string | null = null;
    for (let attempt = 0; attempt < 100 && !nodeError; attempt += 1) {
      const detail = await atlasGetWorkflowRun(adminToken, run.id);
      nodeError = detail.nodes.find((node) => node.node_key === "send")?.error ?? null;
      if (!nodeError) await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(nodeError).toBe("worker_gate_required");
    expect(explainGateRequiredError(nodeError)).toMatch(/qualifying approval/);
  });

  it("refuses to send a step again after it failed while its run was paused", async () => {
    // Atlas keeps a guarded visit's attempts when the step fails on a paused run, so resuming
    // would repeat dispatched work under the same approval: G4's recovery-replay refusal.
    const stub = await startStubWorker();
    try {
      const held = await atlasUpsertWorker(adminToken, { name: "Replay", base_url: stub.origin });
      await atlasSetWorkerGateRequired(adminToken, held.id, true);
      const saved = await atlasCreateWorkflow(
        adminToken,
        workflow(
          "U2 recovery replay",
          gatedGraph(held.id, GUARD, "stub:count=1;interval=0;hold;nodone"),
        ),
      );
      const run = await atlasStartWorkflowRun(adminToken, {
        workflowDefinitionId: saved.id,
        input: {},
        executionMode: "production",
      });
      await atlasDecideApproval(approverToken, (await pendingApproval(run.id)).id, {
        kind: "approve",
      });
      await until(() => stub.runsServed() === 1, "the first dispatch");

      await atlasRunAction(adminToken, run.id, "pause");
      stub.release(); // the held stream ends without [DONE]: the step fails on a paused run
      await until(async () => {
        const detail = await atlasGetWorkflowRun(adminToken, run.id);
        return detail.run.state === "paused" && sendErrors(detail).length === 1;
      }, "the paused failure");

      await atlasRunAction(adminToken, run.id, "resume");
      let errors: (string | null)[] = [];
      await until(async () => {
        errors = sendErrors(await atlasGetWorkflowRun(adminToken, run.id));
        return errors.length === 2 || stub.runsServed() > 1; // a re-dispatch fails fast below
      }, "the second attempt");
      expect(stub.runsServed()).toBe(1); // refused before it reached the worker
      expect(errors[1]).toBe("worker_gate_required_recovery_replay");
      expect(explainGateRequiredError(errors[1])).toMatch(/already dispatched once/);
    } finally {
      await stub.close();
    }
  });

  it("refuses AI help from a marked builder as a worker setting, not a role problem", async () => {
    const builder = await registerWorker("Builder", { role: "workflow_builder" });
    await atlasSetWorkerGateRequired(adminToken, builder.id, true);

    const error = await refusal(atlasDraftWorkflow(adminToken, "Summarise the weekly report"));
    expect(error.kind).toBe("gate_required");
    expect(error.status).toBe(403);
    expect(error.code).toBe("worker_gate_required");
    expect(error.message).toContain(builder.id);
    const shown = describeWorkflowDraftError(toClientAtlasError(error));
    expect(shown.forbidden).toBe(false);
    expect(shown.message).toMatch(/builder worker requires a human gate/);

    await atlasSetWorkerGateRequired(adminToken, builder.id, false);
  });
});

describe.skipIf(!available)("keeping a stale workflow demotable", () => {
  it("omitting an unchanged graph keeps Atlas's bytes and skips the G4 pin re-check", async () => {
    const stale = await registerWorker("Stale pin");
    // An edge with no explicit condition: Atlas stores it as given, the editor would write it out.
    const raw = {
      start: "review",
      nodes: [
        { id: "review", type: "human_gate", label: "Go ahead" },
        { id: "send", type: "worker", prompt: "Send it", worker_id: stale.id },
      ],
      edges: [{ from: "review", to: "send" }],
    };
    const saved = await atlasCreateWorkflow(adminToken, workflow("U2 stale pin", raw));
    await atlasSetWorkerGateRequired(adminToken, stale.id, true);

    const parsed = parseWorkflowGraph(raw);
    if (!parsed.ok) throw new Error(parsed.reason);
    const resent = await refusal(
      atlasUpdateWorkflow(adminToken, saved.id, {
        name: "U2 stale pin retired",
        status: "disabled",
        graph: serializeWorkflowGraph(parsed.value),
        policy: {},
      }),
    );
    expect(resent.code).toBe("workflow_worker_gate_required");

    const retired = await atlasUpdateWorkflow(adminToken, saved.id, {
      name: "U2 stale pin retired",
      status: "disabled",
    });
    expect(retired.status).toBe("disabled");
    expect(retired.graph).toEqual(raw);
  });

  it("only the status-only PUT retires a workflow whose named approver lost the right to decide", async () => {
    const named = await atlasCreateUser(adminToken, {
      username: "u2-named",
      password: "contract-u2-named-password",
      role: "approver",
      status: "active",
    });
    const saved = await atlasCreateWorkflow(
      adminToken,
      workflow("U2 named approver", {
        start: "review",
        nodes: [
          {
            id: "review",
            type: "human_gate",
            label: "Named review",
            approvers: { users: ["u2-named"], exclude_requester: true },
          },
        ],
        edges: [],
      }),
    );
    await atlasUpdateUser(adminToken, named.id, { role: "viewer" });

    const withName = await refusal(
      atlasUpdateWorkflow(adminToken, saved.id, { name: saved.name, status: "disabled" }),
    );
    expect(withName.code).toBe("invalid_gate_approvers");
    expect(withName.message).toMatch(/cannot decide/);

    const stale = await refusal(
      atlasDemoteWorkflow(adminToken, saved.id, "disabled", saved.version + 1),
    );
    expect(stale.kind).toBe("conflict");

    const demoted = await atlasDemoteWorkflow(adminToken, saved.id, "disabled", saved.version);
    expect(demoted.status).toBe("disabled");
  });
});

describe.skipIf(!available)("ADR 0004 decision 12: the firing account is the requester", () => {
  async function firedRun(token: string, triggerId: string): Promise<string> {
    const fired = await atlasFireWorkflowTrigger(token, triggerId);
    return (fired.run as { id: string }).id;
  }

  it("excludes whoever fires the trigger, not the trigger's creator", async () => {
    const saved = await atlasCreateWorkflow(
      adminToken,
      workflow("U2 fired gate", {
        start: "review",
        nodes: [
          {
            id: "review",
            type: "human_gate",
            label: "Fired review",
            approvers: { roles: ["admin", "approver"], exclude_requester: true },
          },
        ],
        edges: [],
      }),
    );
    const trigger = await atlasCreateWorkflowTrigger(adminToken, {
      workflowDefinitionId: saved.id,
      name: "U2 manual",
      type: "manual",
      enabled: true,
      config: {},
    });

    // The admin created the trigger but an operator fired it: the admin may decide.
    const byOperator = await firedRun(operatorToken, trigger.id);
    const operatorGate = await pendingApproval(byOperator);
    const decided = await atlasDecideApproval(adminToken, operatorGate.id, { kind: "approve" });
    expect(decided.approval.decided_via).toBe("eligible");

    // The admin fired it: Atlas excludes the admin from deciding and from overriding.
    const byAdmin = await firedRun(adminToken, trigger.id);
    const adminGate = await pendingApproval(byAdmin);
    const eligible = await atlasListApprovals(adminToken, {
      runId: byAdmin,
      state: "pending",
      eligible: "me",
    });
    expect(eligible.map((a) => a.id)).not.toContain(adminGate.id);
    const decide = await refusal(
      atlasDecideApproval(adminToken, adminGate.id, { kind: "approve" }),
    );
    expect(decide.code).toBe("approval_not_eligible");
    const override = await refusal(
      atlasDecideApproval(
        adminToken,
        adminGate.id,
        { kind: "approve" },
        { override: { reason: "I fired it myself" } },
      ),
    );
    expect(override.kind).toBe("forbidden");

    // The receipt names the trigger's creator for provenance; the requester is never returned.
    const detail = await atlasGetWorkflowRun(adminToken, byAdmin);
    expect(detail.run.trigger?.created_by_username).toBe("admin");
    expect(Object.keys(detail.run)).not.toContain("requester");

    const byApprover = await atlasDecideApproval(approverToken, adminGate.id, { kind: "approve" });
    expect(byApprover.approval.decided_via).toBe("eligible");
  });
});
