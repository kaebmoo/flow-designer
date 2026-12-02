import { expect, test, type Page } from "@playwright/test";

import { ADMIN_CREDENTIALS } from "../contract/atlas-instance";
import { readSeed } from "./global-setup";

/**
 * WCAG 2.4.3 and the "never title= alone" rule, on the dialogs and disabled controls that missed
 * them: a confirmed delete that removes its own opener hands focus to the page's add button, a
 * run-action confirmation hands focus back to its button, and a disabled control's reason is its
 * accessible description. Everything created here is removed again; `reads.spec.ts` counts the
 * fleet.
 */

function seed() {
  return readSeed();
}

async function atlas(method: "GET" | "POST" | "DELETE", path: string, body?: unknown) {
  const { atlasOrigin, adminToken } = seed();
  const response = await fetch(`${atlasOrigin}${path}`, {
    method,
    headers: { authorization: `Bearer ${adminToken}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path} failed: ${response.status} ${text}`);
  return text ? (JSON.parse(text) as Record<string, unknown>) : {};
}

async function open(page: Page, path: string) {
  await page.goto(path);
  await page.locator('[data-hydrated="true"]').waitFor({ state: "attached" });
}

test.beforeEach(async ({ page }) => {
  await page.goto("/auth");
  await page.locator('form[data-hydrated="true"]').waitFor({ state: "attached" });
  await page.getByLabel("Username").fill(ADMIN_CREDENTIALS.username);
  await page.getByLabel("Password").fill(ADMIN_CREDENTIALS.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
});

test("a confirmed delete hands focus to the page's add button once its row is gone", async ({
  page,
}) => {
  const stamp = Date.now();
  const username = `a11y-user-${stamp}`;
  const workerName = `a11y-worker-${stamp}`;
  const hostName = `a11y-host-${stamp}`;
  const key = `a11y-ws-${stamp}`;
  const tokenName = `a11y-token-${stamp}`;
  let userId = "";
  let workerId = "";
  let hostId = "";
  try {
    // Users: the deleted user's row button is gone, so "Create user" takes focus.
    userId = (
      (
        await atlas("POST", "/api/users", {
          username,
          password: "a11y-user-password",
          role: "viewer",
          status: "active",
        })
      ).user as { id: string }
    ).id;
    await open(page, "/users");
    await page.getByRole("button", { name: `Delete ${username}` }).click();
    await page.getByRole("button", { name: "Delete user" }).click();
    await expect(page.getByRole("row").filter({ hasText: username })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Create user" })).toBeFocused();
    userId = "";

    // Tokens: a revoked token's button is gone or disabled, so "Mint token" takes focus.
    const me = (await atlas("GET", "/api/me")).user as { id: string };
    await atlas("POST", "/api/tokens", { user_id: me.id, name: tokenName });
    await open(page, "/users");
    await page.getByRole("button", { name: `Revoke token ${tokenName}` }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Revoke token" }).click();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Mint token" })).toBeFocused();

    // Fleet: the same for a worker, with "Add worker".
    workerId = (
      (
        await atlas("POST", "/api/workers", {
          name: workerName,
          base_url: `http://127.0.0.1:9/${workerName}`,
        })
      ).worker as { id: string }
    ).id;
    await open(page, "/fleet");
    await page.getByRole("button", { name: `Delete ${workerName}` }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Delete worker" }).click();
    await expect(page.getByRole("row").filter({ hasText: workerName })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Add worker" })).toBeFocused();
    workerId = "";

    // Workspaces: the same for a workspace, with "Map workspace".
    hostId = (
      (
        await atlas("POST", "/api/workers", {
          name: hostName,
          base_url: `http://127.0.0.1:9/${hostName}`,
        })
      ).worker as { id: string }
    ).id;
    await atlas("POST", "/api/workspaces", {
      worker_id: hostId,
      workspace_key: key,
      workspace_dir: `/tmp/${key}`,
    });
    await open(page, "/workspaces");
    // The create form returns focus to the button that opened it.
    const mapWorkspace = page.getByRole("button", { name: "Map workspace" });
    await mapWorkspace.click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(mapWorkspace).toBeFocused();

    await page.getByRole("button", { name: `Delete ${key}` }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Delete workspace" }).click();
    await expect(page.getByRole("row").filter({ hasText: key })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Map workspace" })).toBeFocused();
  } finally {
    // Whatever the UI did not delete is removed here, so a failure cannot leak into the fleet
    // counts later specs read.
    if (userId) await atlas("DELETE", `/api/users/${userId}`).catch(() => undefined);
    if (workerId) await atlas("DELETE", `/api/workers/${workerId}`).catch(() => undefined);
    if (hostId) await atlas("DELETE", `/api/workers/${hostId}`).catch(() => undefined);
  }
});

test("a run-action confirmation returns focus, and a blocked action explains itself", async ({
  page,
}) => {
  const created = await atlas("POST", "/api/workflows", {
    name: `a11y run ${Date.now()}`,
    status: "active",
    graph: { start: "review", nodes: [{ id: "review", type: "human_gate" }], edges: [] },
    policy: {},
  });
  const workflowId = (created.workflow as { id: string }).id;
  const started = await atlas("POST", "/api/workflow-runs", {
    workflow_definition_id: workflowId,
    input: {},
    execution_mode: "production",
  });
  const runId = (started.run as { id: string }).id;
  try {
    await open(page, `/runs/${runId}`);

    // A parked run cannot pause: the reason is the button's accessible description.
    const pause = page.getByRole("button", { name: "Pause", exact: true });
    await expect(pause).toBeDisabled();
    await expect(pause).toHaveAccessibleDescription(/pauses a run only from "running"/);
    await expect(pause).not.toHaveAttribute("title");

    // Leaving the cancel confirmation hands focus back to Cancel.
    const cancel = page.getByRole("button", { name: "Cancel", exact: true });
    await cancel.click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Leave it alone" }).click();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(cancel).toBeFocused();

    // Approving the gate removes its buttons: focus goes to the Approvals section.
    const parked = page.locator("section").filter({
      has: page.getByRole("heading", { name: "Waiting for a human decision" }),
    });
    await parked.getByRole("button", { name: "Approve", exact: true }).first().click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Approve and continue" })
      .click();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(page.locator("#approvals")).toBeFocused();
  } finally {
    await atlas("POST", `/api/workflow-runs/${runId}/cancel`).catch(() => undefined);
    await atlas("DELETE", `/api/workflows/${workflowId}`).catch(() => undefined);
  }
});

test("a trigger Atlas fires itself says why Fire is unavailable", async ({ page }) => {
  const name = `a11y event trigger ${Date.now()}`;
  const created = await atlas("POST", "/api/workflows", {
    name,
    status: "active",
    graph: { start: "review", nodes: [{ id: "review", type: "human_gate" }], edges: [] },
    policy: {},
  });
  const workflowId = (created.workflow as { id: string }).id;
  try {
    await atlas("POST", "/api/workflow-triggers", {
      workflow_definition_id: workflowId,
      name,
      type: "artifact_created",
      enabled: false,
      config: {},
    });
    await open(page, "/triggers?limit=500");
    const fire = page
      .getByRole("row")
      .filter({ hasText: name })
      .getByRole("button", { name: "Fire" });
    await expect(fire).toBeDisabled();
    await expect(fire).toHaveAccessibleDescription(/cannot be fired by hand/);
    await expect(fire).not.toHaveAttribute("title");
  } finally {
    await atlas("DELETE", `/api/workflows/${workflowId}`).catch(() => undefined);
  }
});

test("a confirmed cancel disables its own button and hands focus to Run control", async ({
  page,
}) => {
  const created = await atlas("POST", "/api/workflows", {
    name: `a11y cancel ${Date.now()}`,
    status: "active",
    graph: { start: "review", nodes: [{ id: "review", type: "human_gate" }], edges: [] },
    policy: {},
  });
  const workflowId = (created.workflow as { id: string }).id;
  try {
    const started = await atlas("POST", "/api/workflow-runs", {
      workflow_definition_id: workflowId,
      input: {},
      execution_mode: "production",
    });
    await open(page, `/runs/${(started.run as { id: string }).id}`);
    const cancel = page.getByRole("button", { name: "Cancel", exact: true });
    await cancel.click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Cancel the run" }).click();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(cancel).toBeDisabled();
    await expect(page.getByRole("region", { name: "Run control" })).toBeFocused();
  } finally {
    await atlas("DELETE", `/api/workflows/${workflowId}`).catch(() => undefined);
  }
});
