/**
 * Retirement follow-ups F1, F2 and F4 against a REAL Atlas: what a fire returns when a run does
 * and does not start, a trigger's fire history, and a job's handoff fields. Workers point at a
 * closed port, so every job fails fast and nothing is dispatched.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  atlasCreateWorkflow,
  atlasCreateWorkflowTrigger,
  atlasFireWorkflowTrigger,
  atlasGetJob,
  atlasListTriggerEvents,
  atlasListWorkflowTemplates,
  atlasLogin,
  atlasUpdateWorkflowTrigger,
  atlasUpsertWorker,
} from "@/lib/atlas-api.server";
import { toJobDetailView, toTriggerEventView } from "@/lib/atlas-mappers";
import { resetServerEnvCache } from "@/lib/env.server";
import { describeFireOutcome, toFireOutcome } from "@/lib/trigger-fire";
import { toAtlasTemplateView } from "@/lib/workflow-examples";
import { serializeWorkflowGraph, serializeWorkflowPolicy } from "@/lib/workflow-graph";
import {
  ADMIN_CREDENTIALS,
  atlasAvailable,
  startIsolatedAtlas,
  type AtlasInstance,
} from "./atlas-instance";

const available = atlasAvailable();
let atlas: AtlasInstance | undefined;
let adminToken = "";

beforeAll(async () => {
  if (!available) return;
  atlas = await startIsolatedAtlas();
  process.env.ATLAS_API_ORIGIN = atlas.origin;
  process.env.PUBLIC_ORIGIN = "http://localhost:3000";
  process.env.SESSION_SECRET = "f".repeat(32);
  process.env.NODE_ENV = "test";
  resetServerEnvCache();
  adminToken = (await atlasLogin(ADMIN_CREDENTIALS)).token;
}, 60_000);

afterAll(() => {
  atlas?.stop();
  resetServerEnvCache();
});

/** A gate-only workflow parks without any worker; `status` decides whether a fire may start it. */
async function gateWorkflow(name: string, status: "draft" | "active") {
  return atlasCreateWorkflow(adminToken, {
    name,
    status,
    graph: { start: "review", nodes: [{ id: "review", type: "human_gate" }], edges: [] },
    policy: {},
  });
}

async function manualTrigger(workflowDefinitionId: string, name: string) {
  return atlasCreateWorkflowTrigger(adminToken, {
    workflowDefinitionId,
    name,
    type: "manual",
    enabled: true,
    config: {},
  });
}

describe.skipIf(!available)("retirement follow-ups against Atlas", () => {
  it("F1: a fire reports whether a run started, and why not", async () => {
    const active = await manualTrigger((await gateWorkflow("F1 active", "active")).id, "F1 a");
    const started = toFireOutcome(await atlasFireWorkflowTrigger(adminToken, active.id));
    expect(started.runId).toMatch(/^wfr_/);
    expect(describeFireOutcome(started, "F1 a").title).toBe("Run started");

    const draft = await manualTrigger((await gateWorkflow("F1 draft", "draft")).id, "F1 d");
    const refused = describeFireOutcome(
      toFireOutcome(await atlasFireWorkflowTrigger(adminToken, draft.id)),
      "F1 d",
    );
    expect(refused).toMatchObject({ tone: "warning", title: "No run started", runId: null });
    expect(refused.description).toMatch(/This workflow is Draft/);

    await atlasUpdateWorkflowTrigger(adminToken, active.id, { enabled: false });
    const ignored = describeFireOutcome(
      toFireOutcome(await atlasFireWorkflowTrigger(adminToken, active.id)),
      "F1 a",
    );
    expect(ignored.description).toMatch(/trigger is disabled/);
  });

  it("F4: a trigger's fire history comes back newest first, with its run", async () => {
    const trigger = await manualTrigger((await gateWorkflow("F4", "active")).id, "F4");
    const first = toFireOutcome(await atlasFireWorkflowTrigger(adminToken, trigger.id));
    await atlasUpdateWorkflowTrigger(adminToken, trigger.id, { enabled: false });
    await atlasFireWorkflowTrigger(adminToken, trigger.id);

    const history = (await atlasListTriggerEvents(adminToken, trigger.id, { limit: 50 })).map(
      toTriggerEventView,
    );
    // Atlas records `received` before it starts the run, so one fire is two rows.
    expect(history.map((event) => event.state.label)).toEqual(["ignored", "started", "received"]);
    expect(history[1]!.runId).toBe(first.runId);
    expect(history[0]).toMatchObject({ runId: null, error: "trigger disabled" });
  });

  it("F2: a job's handoff target and follow-up are on its detail", async () => {
    const source = await atlasUpsertWorker(adminToken, {
      name: "F2 source",
      base_url: "http://127.0.0.1:9/f2-source",
    });
    const target = await atlasUpsertWorker(adminToken, {
      name: "F2 target",
      base_url: "http://127.0.0.1:9/f2-target",
    });
    // Submitted directly: flow-designer has no ad-hoc job UI, but it shows what Atlas stores.
    const response = await fetch(`${atlas!.origin}/api/jobs`, {
      method: "POST",
      headers: { authorization: `Bearer ${adminToken}`, "content-type": "application/json" },
      body: JSON.stringify({
        prompt: "Collect facts",
        worker_id: source.id,
        handoff: { enabled: true, worker_id: target.id, prompt: "Write from {result}" },
      }),
    });
    expect(response.status).toBe(202);
    const jobId = ((await response.json()) as { job: { id: string } }).job.id;

    const view = toJobDetailView(await atlasGetJob(adminToken, jobId));
    expect(view.handoff).toMatchObject({ workerId: target.id, workspaceId: null });
    expect(view.callbackDeadline).toBeNull();
    expect(view.parentJobId).toBeNull();
  });

  it("F3: every Atlas template opens in this editor, and creates once its roles have workers", async () => {
    const templates = (await atlasListWorkflowTemplates(adminToken)).map(toAtlasTemplateView);
    expect(templates.length).toBeGreaterThan(0);
    for (const template of templates) {
      expect("example" in template, `${template.id} is modelled`).toBe(true);
    }
    const first = templates[0]!;
    if (!("example" in first)) return;
    expect(first.roles.length).toBeGreaterThan(0);
    const body = {
      name: first.example.name,
      description: first.example.description,
      graph: serializeWorkflowGraph(first.example.graph),
      policy: serializeWorkflowPolicy(first.example.policy),
    };

    // Atlas resolves role routing on create: no worker with the role, no workflow.
    const refused = await atlasCreateWorkflow(adminToken, body).then(
      () => null,
      (error: unknown) => error as { kind: string; message: string },
    );
    expect(refused?.kind).toBe("validation");
    expect(refused?.message).toMatch(/role has no matching worker/);

    for (const role of first.roles) {
      await atlasUpsertWorker(adminToken, {
        name: `F3 ${role}`,
        base_url: `http://127.0.0.1:9/f3-${role}`,
        role,
      });
    }
    const created = await atlasCreateWorkflow(adminToken, body);
    expect(created.name).toBe(first.name);
    expect((created.graph as { start: string }).start).toBe(first.example.graph.start);
  });
});
