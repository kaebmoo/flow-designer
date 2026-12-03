import { expect, test, type Page } from "@playwright/test";

import { ADMIN_CREDENTIALS } from "../contract/atlas-instance";
import { readSeed } from "./global-setup";

/**
 * Retirement follow-ups F1 and F4 on the triggers page: a fire says whether a run started, and
 * why not when none did, and a trigger's fire history opens from its row. A fire also sends the
 * run input typed in its dialog, which starts from the workflow's declared sample. Real Atlas. Every run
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
async function triggeredWorkflow(
  name: string,
  status: "draft" | "active",
  extra: Record<string, unknown> = {},
) {
  const workflow = await atlas("POST", "/api/workflows", {
    name,
    status,
    graph: { start: "review", nodes: [{ id: "review", type: "human_gate" }], edges: [] },
    policy: {},
    ...extra,
  });
  const workflowId = (workflow.workflow as { id: string }).id;
  const trigger = await atlas("POST", "/api/workflow-triggers", {
    workflow_definition_id: workflowId,
    name,
    type: "manual",
    enabled: true,
    config: {},
  });
  return { workflowId, triggerId: (trigger.trigger as { id: string }).id };
}

async function signIn(page: Page) {
  await page.goto("/auth");
  await page.locator('form[data-hydrated="true"]').waitFor({ state: "attached" });
  await page.getByLabel("Username").fill(ADMIN_CREDENTIALS.username);
  await page.getByLabel("Password").fill(ADMIN_CREDENTIALS.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
}

async function fire(page: Page, name: string, input?: string) {
  const row = page.getByRole("row").filter({ hasText: name });
  await row.getByRole("button", { name: "Fire" }).click();
  const dialog = page.getByRole("alertdialog");
  if (input !== undefined) await dialog.getByLabel("Run input JSON").fill(input);
  await dialog.getByRole("button", { name: "Fire trigger" }).click();
  return row;
}

/** Cancels whatever a test's workflows started, found through Atlas, then deletes them. */
async function cleanUp(workflowIds: string[]) {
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

test("a fire says whether a run started, and the trigger's history shows each fire", async ({
  page,
}) => {
  const stamp = Date.now();
  const draftName = `F1 draft ${stamp}`;
  const activeName = `F1 active ${stamp}`;
  const workflowIds = [
    (await triggeredWorkflow(draftName, "draft")).workflowId,
    (await triggeredWorkflow(activeName, "active")).workflowId,
  ];
  try {
    await signIn(page);
    await page.goto("/triggers?limit=500");
    await page.locator('[data-hydrated="true"]').waitFor({ state: "attached" });

    // A Draft workflow: the dialog says so before the fire, Atlas accepts the fire and starts
    // nothing, and the row says so and why.
    const draftRow = page.getByRole("row").filter({ hasText: draftName });
    await draftRow.getByRole("button", { name: "Fire" }).click();
    const confirm = page.getByRole("alertdialog");
    await expect(confirm.getByTestId("fire-run-warning")).toContainText("This workflow is Draft");
    // And on the button that spends the fire, so a screen reader hears it there too.
    await expect(confirm.getByRole("button", { name: "Fire trigger" })).toHaveAccessibleDescription(
      /This workflow is Draft/,
    );
    await confirm.getByRole("button", { name: "Fire trigger" }).click();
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
    await cleanUp(workflowIds);
  }
});

test("a fire sends the run input, starting from the workflow's sample", async ({ page }) => {
  const name = `Fire input ${Date.now()}`;
  const sample = { complaint: "Streetlight out on Main St" };
  const { workflowId, triggerId } = await triggeredWorkflow(name, "active", {
    interface: {
      schema_version: 1,
      input_schema: {
        type: "object",
        required: ["complaint"],
        properties: { complaint: { type: "string", minLength: 1 } },
      },
      sample_input: sample,
    },
  });
  try {
    await signIn(page);
    await page.goto("/triggers?limit=500");
    await page.locator('[data-hydrated="true"]').waitFor({ state: "attached" });
    const row = page.getByRole("row").filter({ hasText: name });

    // Not JSON: Fire stays off and the field says why.
    await row.getByRole("button", { name: "Fire" }).click();
    const dialog = page.getByRole("alertdialog");
    const input = dialog.getByLabel("Run input JSON");
    await expect(input).toHaveValue(`${JSON.stringify(sample, null, 2)}\n`);
    // An Active workflow gets no Draft/Disabled warning.
    await expect(dialog.getByTestId("fire-run-warning")).toHaveCount(0);
    await input.fill("{");
    await expect(dialog.getByRole("alert")).toContainText("That is not valid JSON");
    await expect(dialog.getByRole("button", { name: "Fire trigger" })).toBeDisabled();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);

    // The sample as offered: a run starts with it as its input.
    await fire(page, name);
    await expect(row.getByRole("status")).toContainText("Run started.");
    const href = await row.getByRole("link", { name: "Open run" }).getAttribute("href");
    const runId = href?.split("/").pop() ?? "";
    const detail = await atlas("GET", `/api/workflow-runs/${runId}`);
    expect((detail.run as { input: Record<string, unknown> }).input).toMatchObject(sample);
    // Atlas also keeps the payload on the trigger's fire event.
    const events = async () =>
      (await atlas("GET", `/api/workflow-triggers/${triggerId}/events?limit=50`)).events as Array<{
        state: string;
        payload: unknown;
      }>;
    const started = (await events()).find((event) => event.state === "started");
    const stored = started?.payload;
    expect(typeof stored === "string" ? JSON.parse(stored) : stored).toEqual(sample);

    // Atlas's own refusal, which the dialog's schema check stands in front of: a fire without
    // the required field is recorded as failed and starts no run.
    const refused = await atlas("POST", `/api/workflow-triggers/${triggerId}/fire`, {
      payload: {},
    });
    expect(refused.run).toBeNull();
    expect(refused.event).toMatchObject({ state: "failed" });
    expect((refused.event as { error: string }).error).toContain(
      "missing required property 'complaint'",
    );

    // Without the required field, the declared schema keeps Fire off before Atlas is asked.
    await row.getByRole("button", { name: "Fire" }).click();
    await input.fill("{}");
    await expect(dialog.getByRole("alert")).toContainText("missing required property 'complaint'");
    await expect(dialog.getByRole("button", { name: "Fire trigger" })).toBeDisabled();

    // Two clicks inside one task are still one fire: the second must not start another run.
    await input.fill(JSON.stringify(sample));
    await dialog.getByRole("button", { name: "Fire trigger" }).evaluate((button) => {
      (button as HTMLButtonElement).click();
      (button as HTMLButtonElement).click();
    });
    await expect(dialog).toHaveCount(0);
    await expect(row.getByRole("status")).toContainText("Run started.");
    const runs = await atlas(
      "GET",
      `/api/workflow-runs?workflow_definition_id=${workflowId}&limit=50`,
    );
    expect(runs.runs as unknown[]).toHaveLength(2);
    // Every fire Atlas received: the first one, the refused API fire and the double click's one.
    expect((await events()).filter((event) => event.state === "received")).toHaveLength(3);
  } finally {
    await cleanUp([workflowId]);
  }
});

test("every trigger dialog hands focus back to the control that opened it", async ({ page }) => {
  const name = `Focus ${Date.now()}`;
  const { workflowId } = await triggeredWorkflow(name, "draft");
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
