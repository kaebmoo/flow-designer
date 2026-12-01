import { expect, test, type Page } from "@playwright/test";

import { ADMIN_CREDENTIALS } from "../contract/atlas-instance";
import { readSeed } from "./global-setup";

/**
 * Governance-proof U1 at a phone viewport: an Atlas `approver` (only `read` +
 * `approvals.decide`) signs in, finds the inbox from the navigation, opens nothing it cannot
 * read, and approves a gate restricted to its role through the confirmation — then sees Atlas's
 * receipt naming it as the eligible approver. Real Atlas, real G1 eligibility; no fixtures.
 */

test.use({ viewport: { width: 380, height: 800 } });

const REVIEWER = { username: "inbox-reviewer", password: "inbox-reviewer-password" };

let cachedSeed: ReturnType<typeof readSeed> | undefined;
function seed() {
  cachedSeed ??= readSeed();
  return cachedSeed;
}

async function atlas(method: "GET" | "POST", path: string, body?: unknown) {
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

/** A run parked at a gate only the `approver` role may decide; returns the run id. */
async function parkRestrictedRun(label: string): Promise<string> {
  const created = await atlas("POST", "/api/workflows", {
    name: `Inbox spec ${label}`,
    status: "active",
    graph: {
      start: "review",
      nodes: [{ id: "review", type: "human_gate", label, approvers: { roles: ["approver"] } }],
      edges: [],
    },
    policy: {},
  });
  const workflowId = (created.workflow as { id: string }).id;
  const started = await atlas("POST", "/api/workflow-runs", {
    workflow_definition_id: workflowId,
    input: {},
    execution_mode: "production",
  });
  const runId = (started.run as { id: string }).id;
  await expect
    .poll(async () => {
      const listed = await atlas("GET", `/api/approvals?run_id=${runId}&state=pending`);
      return (listed.approvals as unknown[]).length;
    })
    .toBe(1);
  return runId;
}

async function signInAsReviewer(page: Page, credentials = REVIEWER) {
  await page.goto("/auth");
  await page.locator('form[data-hydrated="true"]').waitFor({ state: "attached" });
  await page.getByLabel("Username").fill(credentials.username);
  await page.getByLabel("Password").fill(credentials.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
}

// Both tests need an active approver: without one a `roles: ["approver"]` gate parks unstaffed.
test.beforeAll(async () => {
  await atlas("POST", "/api/users", { ...REVIEWER, role: "approver", status: "active" });
});

test("an approver decides a gate assigned to its role from the phone inbox", async ({ page }) => {
  const label = "Sign the supplier contract";
  const runId = await parkRestrictedRun(label);

  await signInAsReviewer(page);
  await page.locator('[data-hydrated="true"]').waitFor({ state: "attached" });

  // The navigation offers the inbox and none of the pages this role cannot read.
  await page.getByRole("button", { name: "Open navigation" }).click();
  const nav = page.getByRole("navigation", { name: "Primary navigation" });
  await expect(nav.getByRole("link", { name: "Approvals" })).toBeVisible();
  for (const hidden of ["Audit Log", "Usage", "Webhook Deliveries", "Users & Tokens"]) {
    await expect(nav.getByRole("link", { name: hidden })).toHaveCount(0);
  }
  await nav.getByRole("link", { name: "Approvals" }).click();
  await expect(page).toHaveURL(/\/approvals$/);

  const card = page.getByRole("listitem").filter({ hasText: label });
  await expect(card).toBeVisible();
  await expect(card.getByRole("link", { name: runId })).toBeVisible();

  // Nothing on the card scrolls sideways at 380 px.
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);

  await card.getByRole("button", { name: "Approve" }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog.getByText("Approve this gate and continue?")).toBeVisible();
  await dialog.getByRole("button", { name: "Approve and continue" }).click();

  const decided = page.getByRole("region", { name: "Decided just now" });
  await expect(
    decided.getByText(`Decided by ${REVIEWER.username} · eligible approver`),
  ).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: label })).toHaveCount(0);

  const detail = await atlas("GET", `/api/workflow-runs/${runId}`);
  expect((detail.run as { state: string }).state).toBe("succeeded");
});

test("an admin outside a gate's approvers decides it only as a reasoned override", async ({
  page,
}) => {
  const label = "Release the payment batch";
  const runId = await parkRestrictedRun(label);

  await signInAsReviewer(page, ADMIN_CREDENTIALS);
  await page.goto(`/runs/${runId}`);
  await page.locator('[data-hydrated="true"]').waitFor({ state: "attached" });

  // Atlas's eligible=me answer replaces the ordinary buttons: a refused attempt would be audited.
  const parked = page.locator("section").filter({
    has: page.getByRole("heading", { name: "Waiting for a human decision" }),
  });
  await expect(parked.getByText("Not an eligible approver")).toBeVisible();
  await expect(parked.getByRole("button", { name: "Approve" })).toHaveCount(0);

  await parked.getByRole("button", { name: "Admin override…" }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Approve as override" }).click();
  await expect(dialog.getByText("A reason is required.")).toBeVisible();

  await dialog.getByLabel("Reason (required)").fill("Assigned reviewer is on leave");
  await dialog.getByRole("button", { name: "Approve as override" }).click();
  await expect(dialog).toHaveCount(0);

  const approvalsSection = page.locator("#approvals");
  await expect(approvalsSection.getByText("Decided by admin · admin override")).toBeVisible();
  const detail = await atlas("GET", `/api/workflow-runs/${runId}`);
  expect((detail.run as { state: string }).state).toBe("succeeded");
});

test("a gate reached while the page is open is judged by a fresh eligibility answer", async ({
  page,
}) => {
  // Two restricted gates in a row. The first is decided by someone else while this page is open,
  // so the page learns about the second gate only from its run poll: an eligibility answer cached
  // for the first gate must not mark the second "not eligible".
  const created = await atlas("POST", "/api/workflows", {
    name: "Inbox spec two gates",
    status: "active",
    graph: {
      start: "first",
      nodes: [
        {
          id: "first",
          type: "human_gate",
          label: "First sign-off",
          approvers: { roles: ["approver"] },
        },
        {
          id: "second",
          type: "human_gate",
          label: "Second sign-off",
          approvers: { roles: ["approver"] },
        },
      ],
      edges: [{ from: "first", to: "second", condition: { type: "always" } }],
    },
    policy: {},
  });
  const started = await atlas("POST", "/api/workflow-runs", {
    workflow_definition_id: (created.workflow as { id: string }).id,
    input: {},
    execution_mode: "production",
  });
  const runId = (started.run as { id: string }).id;
  let firstId = "";
  await expect
    .poll(async () => {
      const listed = await atlas("GET", `/api/approvals?run_id=${runId}&state=pending`);
      firstId = ((listed.approvals as Array<{ id: string }>)[0] ?? { id: "" }).id;
      return firstId;
    })
    .not.toBe("");

  await signInAsReviewer(page);
  await page.goto(`/runs/${runId}`);
  await page.locator('[data-hydrated="true"]').waitFor({ state: "attached" });
  const parked = page.locator("section").filter({
    has: page.getByRole("heading", { name: "Waiting for a human decision" }),
  });
  const first = parked.getByRole("listitem").filter({ hasText: "First sign-off" });
  await expect(first.getByRole("button", { name: "Approve" })).toBeVisible();

  // Another session (the same approver, over the API) decides the first gate.
  const login = await fetch(`${seed().atlasOrigin}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(REVIEWER),
  });
  const { token } = (await login.json()) as { token: string };
  const decided = await fetch(`${seed().atlasOrigin}/api/approvals/${firstId}/approve`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
  });
  expect(decided.status).toBe(202);

  const second = parked.getByRole("listitem").filter({ hasText: "Second sign-off" });
  await expect(second.getByRole("button", { name: "Approve" })).toBeVisible({ timeout: 15_000 });
  await expect(parked.getByText("Not an eligible approver")).toHaveCount(0);
});
