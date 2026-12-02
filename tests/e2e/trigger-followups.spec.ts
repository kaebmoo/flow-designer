import { expect, test, type Page } from "@playwright/test";

import { ADMIN_CREDENTIALS } from "../contract/atlas-instance";
import { readSeed } from "./global-setup";

/**
 * Retirement follow-ups F1 and F4 on the triggers page: a fire says whether a run started, and
 * why not when none did, and a trigger's fire history opens from its row. Real Atlas. Every run
 * the test starts is cancelled and its workflows (with their triggers) are deleted; the cancelled
 * run itself stays in Atlas's history, as runs do.
 */

let cachedSeed: ReturnType<typeof readSeed> | undefined;
function seed() {
  cachedSeed ??= readSeed();
  return cachedSeed;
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
  return JSON.parse(text) as Record<string, unknown>;
}

/** A gate-only workflow (no worker needed) with one manual trigger; returns both ids. */
async function triggeredWorkflow(name: string, status: "draft" | "active") {
  const workflow = await atlas("POST", "/api/workflows", {
    name,
    status,
    graph: { start: "review", nodes: [{ id: "review", type: "human_gate" }], edges: [] },
    policy: {},
  });
  const workflowId = (workflow.workflow as { id: string }).id;
  await atlas("POST", "/api/workflow-triggers", {
    workflow_definition_id: workflowId,
    name,
    type: "manual",
    enabled: true,
    config: {},
  });
  return workflowId;
}

async function signIn(page: Page) {
  await page.goto("/auth");
  await page.locator('form[data-hydrated="true"]').waitFor({ state: "attached" });
  await page.getByLabel("Username").fill(ADMIN_CREDENTIALS.username);
  await page.getByLabel("Password").fill(ADMIN_CREDENTIALS.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
}

async function fire(page: Page, name: string) {
  const row = page.getByRole("row").filter({ hasText: name });
  await row.getByRole("button", { name: "Fire" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Fire trigger" }).click();
  return row;
}

test("a fire says whether a run started, and the trigger's history shows each fire", async ({
  page,
}) => {
  const stamp = Date.now();
  const draftName = `F1 draft ${stamp}`;
  const activeName = `F1 active ${stamp}`;
  const workflowIds = [
    await triggeredWorkflow(draftName, "draft"),
    await triggeredWorkflow(activeName, "active"),
  ];
  try {
    await signIn(page);
    await page.goto("/triggers?limit=500");
    await page.locator('[data-hydrated="true"]').waitFor({ state: "attached" });

    // A Draft workflow: Atlas accepts the fire and starts nothing; the row says so and why.
    const draftRow = await fire(page, draftName);
    const refused = draftRow.getByRole("alert").filter({ hasText: "No run started." });
    await expect(refused).toContainText("This workflow is Draft");

    // An Active workflow: a run starts, and the row links to it.
    const activeRow = await fire(page, activeName);
    await expect(activeRow.getByRole("status")).toContainText("Run started.");
    const runLink = activeRow.getByRole("link", { name: "Open run" });
    await expect(runLink).toHaveAttribute("href", /\/runs\/wfr_/);

    // History: the fire, newest first, with its run.
    await activeRow.getByRole("button", { name: "History" }).click();
    const dialog = page.getByRole("dialog", { name: `Fire history of “${activeName}”` });
    await expect(dialog.getByRole("row").filter({ hasText: "started" })).toBeVisible();
    await expect(dialog.getByRole("link", { name: /^wfr_/ })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    // Focus goes back to the button that opened it, not to the top of the page.
    await expect(activeRow.getByRole("button", { name: "History" })).toBeFocused();
  } finally {
    // Whatever this test started parks at its gate: cancel it, found through Atlas rather than
    // the page, so an early failure leaves no pending approval in the shared Atlas either.
    for (const id of workflowIds) {
      const listed = await atlas(
        "GET",
        `/api/workflow-runs?workflow_definition_id=${id}&limit=50`,
      ).catch(() => ({ runs: [] }));
      for (const run of (listed.runs as Array<{ id: string; state: string }>) ?? []) {
        if (!["succeeded", "failed", "cancelled"].includes(run.state)) {
          await atlas("POST", `/api/workflow-runs/${run.id}/cancel`).catch(() => undefined);
        }
      }
    }
    for (const id of workflowIds) {
      await atlas("DELETE", `/api/workflows/${id}`).catch(() => undefined);
    }
  }
});

test("every trigger dialog hands focus back to the control that opened it", async ({ page }) => {
  const name = `Focus ${Date.now()}`;
  const workflowId = await triggeredWorkflow(name, "draft");
  try {
    await signIn(page);
    await page.goto("/triggers?limit=500");
    await page.locator('[data-hydrated="true"]').waitFor({ state: "attached" });
    const row = page.getByRole("row").filter({ hasText: name });

    // Closed with Escape (create, edit, history) or with the dialog's own cancel button (fire,
    // delete), every opener gets focus back instead of the page's <body>.
    for (const [label, opener] of [
      ["Edit", row.getByRole("button", { name: "Edit" })],
      ["History", row.getByRole("button", { name: "History" })],
      ["New trigger", page.getByRole("button", { name: "New trigger" })],
    ] as const) {
      await opener.click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(opener, `${label} gets focus back`).toBeFocused();
    }
    for (const [label, opener, cancel] of [
      ["Fire", row.getByRole("button", { name: "Fire" }), "Cancel"],
      ["Delete", row.getByRole("button", { name: "Delete" }), "Keep it"],
    ] as const) {
      await opener.click();
      const dialog = page.getByRole("alertdialog");
      await dialog.getByRole("button", { name: cancel }).click();
      await expect(dialog).toHaveCount(0);
      await expect(opener, `${label} gets focus back`).toBeFocused();
    }

    // Saving closes the form as well: focus goes back to the Edit button.
    const edit = row.getByRole("button", { name: "Edit" });
    await edit.click();
    await page.getByRole("dialog").getByRole("button", { name: "Save trigger" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(edit, "Edit gets focus back after a save").toBeFocused();

    // A confirmed delete removes the row and its button, so focus goes to "New trigger".
    await row.getByRole("button", { name: "Delete" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Delete trigger" }).click();
    await expect(row).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "New trigger" }),
      "New trigger takes focus when the opener is gone",
    ).toBeFocused();
  } finally {
    await atlas("DELETE", `/api/workflows/${workflowId}`).catch(() => undefined);
  }
});
