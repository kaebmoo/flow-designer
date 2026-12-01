/**
 * Governance-proof U1 against a REAL Atlas with G1 gate approvers (ADR 0003).
 *
 * Every assertion goes through the typed operations this client ships, so it proves the wire
 * contract the inbox and run detail depend on: the approver role signs in, `eligible=me` lists a
 * restricted gate for its member only, an out-of-set decider is refused with
 * `approval_not_eligible`, an admin override needs a reason and is recorded as such, receipts
 * name who decided and how, trigger-started runs carry their creator, and an unstaffed gate is
 * found by the bounded event scan. Gate-only workflows park without any worker.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  AtlasError,
  atlasCreateUser,
  atlasCreateWorkflow,
  atlasCreateWorkflowTrigger,
  atlasDecideApproval,
  atlasFindUnstaffedApprovals,
  atlasFireWorkflowTrigger,
  atlasGetMe,
  atlasGetWorkflowRun,
  atlasListApprovals,
  atlasLogin,
  atlasStartWorkflowRun,
  atlasUpdateUser,
} from "@/lib/atlas-api.server";
import { toApprovalView, toRunView } from "@/lib/atlas-mappers";
import type { AtlasApproval } from "@/lib/atlas-types";
import { resetServerEnvCache } from "@/lib/env.server";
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
let restrictedWorkflowId = "";
let unstaffedWorkflowId = "";

const APPROVER = { username: "reviewer", password: "contract-reviewer-password" };
const DEPARTED = { username: "departed", password: "contract-departed-password" };

function gateWorkflow(name: string, approvers: Record<string, unknown>) {
  return {
    name,
    status: "active",
    graph: {
      start: "review",
      nodes: [{ id: "review", type: "human_gate", label: "Legal review", approvers }],
      edges: [],
    },
    policy: {},
  };
}

beforeAll(async () => {
  if (!available) return;
  atlas = await startIsolatedAtlas();
  process.env.ATLAS_API_ORIGIN = atlas.origin;
  process.env.PUBLIC_ORIGIN = "http://localhost:3000";
  process.env.SESSION_SECRET = "g".repeat(32);
  process.env.NODE_ENV = "test";
  resetServerEnvCache();

  adminToken = (await atlasLogin(ADMIN_CREDENTIALS)).token;
  operatorToken = (await atlasLogin(OPERATOR_CREDENTIALS)).token;
  await atlasCreateUser(adminToken, { ...APPROVER, role: "approver", status: "active" });
  const departed = await atlasCreateUser(adminToken, {
    ...DEPARTED,
    role: "approver",
    status: "active",
  });
  approverToken = (await atlasLogin(APPROVER)).token;

  restrictedWorkflowId = (
    await atlasCreateWorkflow(
      adminToken,
      gateWorkflow("U1 restricted gate", { roles: ["approver"] }),
    )
  ).id;
  // Saved while the named account is active (an active save requires it), then the account is
  // disabled: the next visit resolves nobody, so Atlas parks the gate unstaffed (D1).
  unstaffedWorkflowId = (
    await atlasCreateWorkflow(
      adminToken,
      gateWorkflow("U1 unstaffed gate", { users: ["departed"] }),
    )
  ).id;
  await atlasUpdateUser(adminToken, departed.id, { status: "disabled" });
}, 60_000);

afterAll(() => {
  atlas?.stop();
  resetServerEnvCache();
});

async function startParkedRun(workflowDefinitionId: string): Promise<AtlasApproval> {
  const run = await atlasStartWorkflowRun(adminToken, {
    workflowDefinitionId,
    input: {},
    executionMode: "production",
  });
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const [approval] = await atlasListApprovals(adminToken, { runId: run.id, state: "pending" });
    if (approval) return approval;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`run ${run.id} never parked at its gate`);
}

async function refusal(promise: Promise<unknown>): Promise<AtlasError> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(AtlasError);
  return error as AtlasError;
}

describe.skipIf(!available)("Atlas G1 approver inbox contract", () => {
  it("an approver can sign in and /api/me accepts the role", async () => {
    const login = await atlasLogin(APPROVER);
    expect(login.user.role).toBe("approver");
    const me = await atlasGetMe(approverToken);
    expect(me).toMatchObject({ username: "reviewer", role: "approver" });
  });

  it("eligible=me lists a restricted gate for its member only, with receipt keys", async () => {
    const approval = await startParkedRun(restrictedWorkflowId);

    const mine = await atlasListApprovals(approverToken, { state: "pending", eligible: "me" });
    expect(mine.map((row) => row.id)).toContain(approval.id);
    expect(toApprovalView(mine.find((row) => row.id === approval.id)!).receipt).toEqual({
      id: null,
      username: null,
      method: null,
    });

    const operators = await atlasListApprovals(operatorToken, { state: "pending", eligible: "me" });
    expect(operators.map((row) => row.id)).not.toContain(approval.id);
  });

  it("refuses an out-of-set decider, and records a member's decision as eligible", async () => {
    const approval = await startParkedRun(restrictedWorkflowId);

    const denied = await refusal(
      atlasDecideApproval(operatorToken, approval.id, { kind: "approve" }),
    );
    expect(denied.kind).toBe("forbidden");
    expect(denied.code).toBe("approval_not_eligible");

    const decided = await atlasDecideApproval(approverToken, approval.id, { kind: "approve" });
    expect(decided.approval).toMatchObject({
      state: "approved",
      decided_by_username: "reviewer",
      decided_via: "eligible",
    });
  });

  it("an admin override needs explicit opt-in and a reason, and is recorded as an override", async () => {
    const approval = await startParkedRun(restrictedWorkflowId);

    const noOptIn = await refusal(
      atlasDecideApproval(adminToken, approval.id, { kind: "approve" }),
    );
    expect(noOptIn.code).toBe("approval_not_eligible");

    const blank = await refusal(
      atlasDecideApproval(
        adminToken,
        approval.id,
        { kind: "approve" },
        { override: { reason: "  " } },
      ),
    );
    expect(blank.kind).toBe("validation");
    expect(blank.code).toBe("invalid_override_reason");

    const decided = await atlasDecideApproval(
      adminToken,
      approval.id,
      { kind: "reject" },
      { override: { reason: "Reviewer on leave; contract expires today" } },
    );
    const view = toApprovalView(decided.approval);
    expect(view.state.label).toBe("rejected");
    expect(view.receipt).toMatchObject({ username: "admin", method: "admin_override" });
    expect(view.receipt?.id).toEqual(expect.any(String));
    // The rationale is audit-only; it never comes back on the approval.
    expect(JSON.stringify(decided.approval)).not.toContain("Reviewer on leave");
  });

  it("a trigger-started run carries its trigger and the trigger's creator", async () => {
    const trigger = await atlasCreateWorkflowTrigger(adminToken, {
      workflowDefinitionId: restrictedWorkflowId,
      name: "U1 manual trigger",
      type: "manual",
      config: {},
      enabled: true,
    });
    const fired = await atlasFireWorkflowTrigger(adminToken, trigger.id);
    const runId = (fired.run as { id: string }).id;
    const detail = await atlasGetWorkflowRun(adminToken, runId);
    expect(toRunView(detail.run).trigger).toEqual({ id: trigger.id, createdByUsername: "admin" });
  });

  it("finds a gate Atlas parked unstaffed, and only that one", async () => {
    const unstaffed = await startParkedRun(unstaffedWorkflowId);
    const found = await atlasFindUnstaffedApprovals(adminToken, unstaffed.run_id);
    expect(found).toEqual({ approvalIds: [unstaffed.id], complete: true });

    const staffed = await startParkedRun(restrictedWorkflowId);
    expect(await atlasFindUnstaffedApprovals(adminToken, staffed.run_id)).toEqual({
      approvalIds: [],
      complete: true,
    });
  });
});
