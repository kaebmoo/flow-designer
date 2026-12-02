import { expect, test, type Page } from "@playwright/test";

import { ADMIN_CREDENTIALS } from "../contract/atlas-instance";
import { readSeed } from "./global-setup";

/**
 * Governance-proof U2: the Users page offers the approver role, Fleet sets Atlas G4's
 * `gate_required` behind a confirmation, and the gate inspector edits G1 `approvers` — with
 * Atlas's refusal of an unguarded protected node landing on that node. Real Atlas throughout.
 *
 * Every worker, workflow and user made here is removed again: the e2e Atlas is shared, and
 * `reads.spec.ts` counts the fleet.
 */

let cachedSeed: ReturnType<typeof readSeed> | undefined;
function seed() {
  cachedSeed ??= readSeed();
  return cachedSeed;
}

async function atlas(method: "GET" | "POST" | "PUT" | "DELETE", path: string, body?: unknown) {
  const { atlasOrigin, adminToken } = seed();
  const response = await fetch(`${atlasOrigin}${path}`, {
    method,
    headers: { authorization: `Bearer ${adminToken}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path} failed: ${response.status} ${text}`);
  return JSON.parse(text) as Record<string, unknown>;
}

async function registerWorker(name: string): Promise<string> {
  const created = await atlas("POST", "/api/workers", {
    name,
    base_url: `http://127.0.0.1:9/${name}`,
  });
  return (created.worker as { id: string }).id;
}

async function signIn(page: Page) {
  await page.goto("/auth");
  await page.locator('form[data-hydrated="true"]').waitFor({ state: "attached" });
  await page.getByLabel("Username").fill(ADMIN_CREDENTIALS.username);
  await page.getByLabel("Password").fill(ADMIN_CREDENTIALS.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
}

async function open(page: Page, path: string) {
  await page.goto(path);
  await page.locator('[data-hydrated="true"]').waitFor({ state: "attached" });
}

test.beforeEach(async ({ page }) => {
  await signIn(page);
});

test("an admin creates an approver account on the Users page", async ({ page }) => {
  const username = `e2e-approver-${Date.now()}`;
  await open(page, "/users");
  await page.getByRole("button", { name: "Create user" }).click();
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password", { exact: true }).fill("e2e-approver-password");
  await page.getByLabel("Role").selectOption("approver");
  await page.getByRole("button", { name: "Create user" }).last().click();

  const row = page.getByRole("row").filter({ hasText: username });
  await expect(row.getByText("Approver", { exact: true })).toBeVisible();
  const users = (await atlas("GET", "/api/users")).users as Array<{
    id: string;
    username: string;
    role: string;
  }>;
  const created = users.find((user) => user.username === username);
  expect(created?.role).toBe("approver");
  await atlas("DELETE", `/api/users/${created!.id}`);
});

test("Fleet requires and clears a worker's human gate through a confirmation", async ({ page }) => {
  const name = `u2-gate-${Date.now()}`;
  const workerId = await registerWorker(name);
  try {
    await open(page, "/fleet");
    const row = page.getByRole("row").filter({ hasText: name });
    await expect(row.getByText("Not required", { exact: true })).toBeVisible();

    await row.getByRole("button", { name: `Require a human gate for ${name}` }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText("Atlas records the change in the audit log.");
    await dialog.getByRole("button", { name: "Require a human gate" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(row.getByText("Required", { exact: true })).toBeVisible();
    const marked = (await atlas("GET", `/api/workers/${workerId}`)).worker as {
      gate_required: boolean;
    };
    expect(marked.gate_required).toBe(true);

    await row.getByRole("button", { name: `Clear the human gate requirement for ${name}` }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Stop requiring it" }).click();
    await expect(row.getByText("Not required", { exact: true })).toBeVisible();
    const cleared = (await atlas("GET", `/api/workers/${workerId}`)).worker as {
      gate_required: boolean;
    };
    expect(cleared.gate_required).toBe(false);
  } finally {
    await atlas("DELETE", `/api/workers/${workerId}`).catch(() => undefined);
  }
});

test("the gate inspector edits approvers, and Atlas's refusal of an unguarded node lands on it", async ({
  page,
}) => {
  const workerName = `u2-protected-${Date.now()}`;
  const workerId = await registerWorker(workerName);
  let workflowId = "";
  try {
    await atlas("POST", `/api/workers/${workerId}/gate-required`, { gate_required: true });
    const created = await atlas("POST", "/api/workflows", {
      name: `U2 guarded ${Date.now()}`,
      status: "draft",
      graph: {
        start: "review",
        nodes: [
          {
            id: "review",
            type: "human_gate",
            label: "Release review",
            approvers: { roles: ["approver"], exclude_requester: true },
          },
          { id: "send", type: "worker", prompt: "Send it", worker_id: workerId },
        ],
        edges: [{ from: "review", to: "send", condition: { type: "always" } }],
      },
      policy: {},
    });
    workflowId = (created.workflow as { id: string }).id;

    await open(page, `/workflows/${workflowId}`);
    // Selected by keyboard, as the canvas documents: a forced pointer click lands on whichever
    // node the auto-layout happens to put on top at that point.
    const gate = page.getByRole("group", { name: /^Human decision, review,/ });
    await gate.focus();
    await gate.press("Enter");
    await expect(page.getByRole("switch", { name: /Restrict who decides/ })).toBeChecked();
    const exclude = page.getByRole("switch", { name: /Exclude the requester/ });
    await expect(exclude).toBeChecked();

    // Without requester exclusion the gate no longer guards `send`: Atlas refuses the save,
    // and the refusal is anchored to the protected node rather than left as a banner.
    await exclude.click();
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("button", { name: /send: .*requires a human gate/ })).toBeVisible();
    await expect(page.getByTestId("workflow-dirty-state")).toHaveText("Unsaved changes");

    await exclude.click();
    await page.getByRole("checkbox", { name: "Operator" }).click();
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByTestId("workflow-dirty-state")).toHaveText("Saved");

    const stored = (await atlas("GET", `/api/workflows/${workflowId}`)).workflow as {
      graph: { nodes: Array<{ id: string; approvers?: unknown }> };
    };
    expect(stored.graph.nodes.find((node) => node.id === "review")?.approvers).toEqual({
      roles: ["approver", "operator"],
      exclude_requester: true,
    });
  } finally {
    if (workflowId) await atlas("DELETE", `/api/workflows/${workflowId}`).catch(() => undefined);
    await atlas("DELETE", `/api/workers/${workerId}`).catch(() => undefined);
  }
});

test("run detail explains a node Atlas refused because its worker requires a human gate", async ({
  page,
}) => {
  const workerName = `u2-late-${Date.now()}`;
  const workerId = await registerWorker(workerName);
  let workflowId = "";
  try {
    // Saved while the worker is unmarked, behind a legacy gate; marked afterwards. Atlas then
    // refuses `send` at admission, before any network call, and writes the code on the node.
    const created = await atlas("POST", "/api/workflows", {
      name: `U2 marked later ${Date.now()}`,
      status: "active",
      graph: {
        start: "review",
        nodes: [
          { id: "review", type: "human_gate", label: "Go ahead" },
          { id: "send", type: "worker", prompt: "Send it", worker_id: workerId },
        ],
        edges: [{ from: "review", to: "send", condition: { type: "always" } }],
      },
      policy: {},
    });
    workflowId = (created.workflow as { id: string }).id;
    await atlas("POST", `/api/workers/${workerId}/gate-required`, { gate_required: true });
    const started = await atlas("POST", "/api/workflow-runs", {
      workflow_definition_id: workflowId,
      input: {},
      execution_mode: "production",
    });
    const runId = (started.run as { id: string }).id;
    let approvalId = "";
    await expect
      .poll(async () => {
        const listed = await atlas("GET", `/api/approvals?run_id=${runId}&state=pending`);
        approvalId = ((listed.approvals as Array<{ id: string }>)[0] ?? { id: "" }).id;
        return approvalId;
      })
      .not.toBe("");
    await atlas("POST", `/api/approvals/${approvalId}/approve`);

    await open(page, `/runs/${runId}`);
    await expect(page.getByText("Human gate required (send).")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(/did not come straight from a qualifying approval/)).toBeVisible();
  } finally {
    if (workflowId) await atlas("DELETE", `/api/workflows/${workflowId}`).catch(() => undefined);
    // Refused before dispatch, so no job references the worker and Atlas lets it go.
    await atlas("DELETE", `/api/workers/${workerId}`).catch(() => undefined);
  }
});

test("the approver fields keep stored names whole and a reverted edit is no change", async ({
  page,
}) => {
  // Atlas allows a comma in a username, and a draft may name an account that does not exist yet.
  // `exclude_requester` is deliberately absent, as an API client may store it.
  const created = await atlas("POST", "/api/workflows", {
    name: `U2 comma approver ${Date.now()}`,
    status: "draft",
    graph: {
      start: "review",
      nodes: [
        {
          id: "review",
          type: "human_gate",
          label: "Review",
          approvers: { users: ["Smith, John"] },
        },
      ],
      edges: [],
    },
    policy: {},
  });
  const workflowId = (created.workflow as { id: string }).id;
  const dirty = page.getByTestId("workflow-dirty-state");
  try {
    await open(page, `/workflows/${workflowId}`);
    const gate = page.getByRole("group", { name: /^Human decision, review,/ });
    await gate.focus();
    await gate.press("Enter");
    const users = page.getByRole("textbox", { name: /^Users/ });
    await expect(users).toHaveValue("Smith, John");
    await expect(dirty).toHaveText("Saved");

    // On, away to another panel and back, then off: the same meaning as stored (no key), so
    // nothing is left to save, even though the inspector was rebuilt in between.
    const exclude = page.getByRole("switch", { name: /Exclude the requester/ });
    await exclude.click();
    await expect(dirty).toHaveText("Unsaved changes");
    await page.getByRole("button", { name: "Run policy" }).click();
    await expect(exclude).toHaveCount(0);
    await gate.focus();
    await gate.press("Enter");
    await exclude.click();
    await expect(dirty).toHaveText("Saved");

    // One name per line, so a typed comma stays inside the name.
    await users.fill("Smith, John\nDoe, Jane");
    await page.getByRole("button", { name: "Save" }).click();
    await expect(dirty).toHaveText("Saved");
    const stored = (await atlas("GET", `/api/workflows/${workflowId}`)).workflow as {
      graph: { nodes: Array<{ approvers?: unknown }> };
    };
    // The reverted toggle may travel as an explicit `false` with this real change; same meaning.
    expect(stored.graph.nodes[0]?.approvers).toMatchObject({ users: ["Smith, John", "Doe, Jane"] });
    expect(
      (stored.graph.nodes[0]?.approvers as { exclude_requester?: boolean }).exclude_requester,
    ).not.toBe(true);

    // Replacing the selectors from outside the field (the restriction switch) resets its text.
    const restrict = page.getByRole("switch", { name: /Restrict who decides/ });
    await restrict.click();
    await expect(users).toHaveCount(0);
    await restrict.click();
    await expect(users).toHaveValue("");
    await expect(page.getByRole("checkbox", { name: "Approver" })).toBeChecked();
  } finally {
    await atlas("DELETE", `/api/workflows/${workflowId}`).catch(() => undefined);
  }
});

test("disabling a workflow whose named approver lost the right to decide is a status-only save", async ({
  page,
}) => {
  const username = `u2-demoted-${Date.now()}`;
  const user = (
    await atlas("POST", "/api/users", {
      username,
      password: "u2-demoted-password",
      role: "approver",
      status: "active",
    })
  ).user as { id: string };
  let workflowId = "";
  try {
    const created = await atlas("POST", "/api/workflows", {
      name: `U2 demoted approver ${Date.now()}`,
      status: "active",
      graph: {
        start: "review",
        nodes: [
          {
            id: "review",
            type: "human_gate",
            label: "Review",
            approvers: { users: [username], exclude_requester: true },
          },
        ],
        edges: [],
      },
      policy: {},
    });
    workflowId = (created.workflow as { id: string }).id;
    // The named account can no longer decide, so the stored selectors no longer validate.
    await atlas("PUT", `/api/users/${user.id}`, { role: "viewer" });

    await open(page, `/workflows/${workflowId}`);
    await page.getByLabel("Workflow status").selectOption("disabled");
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByTestId("workflow-dirty-state")).toHaveText("Saved");
    const stored = (await atlas("GET", `/api/workflows/${workflowId}`)).workflow as {
      status: string;
    };
    expect(stored.status).toBe("disabled");
  } finally {
    if (workflowId) await atlas("DELETE", `/api/workflows/${workflowId}`).catch(() => undefined);
    await atlas("DELETE", `/api/users/${user.id}`).catch(() => undefined);
  }
});

test("an admin disables a stale workflow whose worker was marked after it was saved", async ({
  page,
}) => {
  const workerName = `u2-stale-${Date.now()}`;
  const workerId = await registerWorker(workerName);
  let workflowId = "";
  try {
    // Stored the way an API client may write it: the edge has no explicit condition. The editor
    // normalises that, so re-sending its own form would look like a graph change to Atlas G4.
    const created = await atlas("POST", "/api/workflows", {
      name: `U2 stale ${Date.now()}`,
      status: "active",
      graph: {
        start: "review",
        nodes: [
          { id: "review", type: "human_gate", label: "Go ahead" },
          { id: "send", type: "worker", prompt: "Send it", worker_id: workerId },
        ],
        edges: [{ from: "review", to: "send" }],
      },
      policy: {},
    });
    workflowId = (created.workflow as { id: string }).id;
    await atlas("POST", `/api/workers/${workerId}/gate-required`, { gate_required: true });

    await open(page, `/workflows/${workflowId}`);
    // Renamed as well, so this is not the status-only PUT: the graph and policy are omitted.
    const retiredName = `U2 stale retired ${Date.now()}`;
    await page.getByLabel("Workflow name").fill(retiredName);
    await page.getByLabel("Workflow status").selectOption("disabled");
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByTestId("workflow-dirty-state")).toHaveText("Saved");

    const stored = (await atlas("GET", `/api/workflows/${workflowId}`)).workflow as {
      status: string;
      name: string;
      graph: { edges: Array<Record<string, unknown>> };
    };
    expect(stored.status).toBe("disabled");
    expect(stored.name).toBe(retiredName);
    expect(stored.graph.edges[0]).toEqual({ from: "review", to: "send" });
  } finally {
    if (workflowId) await atlas("DELETE", `/api/workflows/${workflowId}`).catch(() => undefined);
    await atlas("DELETE", `/api/workers/${workerId}`).catch(() => undefined);
  }
});

test("a status-only save disables a workflow whose stored graph fails a local check", async ({
  page,
}) => {
  // Atlas accepts any non-empty node id; this editor flags a non-identifier one. The status-only
  // save sends no graph, so that local issue must not block taking the workflow out of service.
  const created = await atlas("POST", "/api/workflows", {
    name: `U2 local issue ${Date.now()}`,
    status: "active",
    graph: {
      start: "review-step",
      nodes: [{ id: "review-step", type: "human_gate", label: "Review" }],
      edges: [],
    },
    policy: {},
  });
  const workflowId = (created.workflow as { id: string }).id;
  try {
    await open(page, `/workflows/${workflowId}`);
    await page.getByLabel("Workflow status").selectOption("disabled");
    const save = page.getByRole("button", { name: "Save" });
    await expect(save).toBeEnabled();
    await save.click();
    await expect(page.getByTestId("workflow-dirty-state")).toHaveText("Saved");
    const stored = (await atlas("GET", `/api/workflows/${workflowId}`)).workflow as {
      status: string;
    };
    expect(stored.status).toBe("disabled");
  } finally {
    await atlas("DELETE", `/api/workflows/${workflowId}`).catch(() => undefined);
  }
});

test("AI help names a marked builder as a worker setting, not a permission problem", async ({
  page,
}) => {
  // The shared e2e Atlas has no builder; this one exists only for this test.
  const builderId = (
    await atlas("POST", "/api/workers", {
      name: `u2-builder-${Date.now()}`,
      base_url: `http://127.0.0.1:9/u2-builder-${Date.now()}`,
      role: "workflow_builder",
    })
  ).worker as { id: string };
  let workflowId = "";
  try {
    await atlas("POST", `/api/workers/${builderId.id}/gate-required`, { gate_required: true });
    const created = await atlas("POST", "/api/workflows", {
      name: `U2 explain ${Date.now()}`,
      status: "draft",
      graph: {
        start: "review",
        nodes: [{ id: "review", type: "human_gate", label: "Review" }],
        edges: [],
      },
      policy: {},
    });
    workflowId = (created.workflow as { id: string }).id;

    await open(page, `/workflows/${workflowId}`);
    await page.getByRole("button", { name: "Explain" }).click();
    const alert = page
      .getByRole("alert")
      .filter({ hasText: "builder worker requires a human gate" });
    await expect(alert).toBeVisible();
    await expect(alert).not.toContainText("Atlas permission:");
    await alert.getByText("Technical details").click();
    await expect(alert).toContainText(builderId.id);
  } finally {
    if (workflowId) await atlas("DELETE", `/api/workflows/${workflowId}`).catch(() => undefined);
    await atlas("DELETE", `/api/workers/${builderId.id}`).catch(() => undefined);
  }
});
