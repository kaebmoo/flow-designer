import { expect, test } from "@playwright/test";

import { ADMIN_CREDENTIALS } from "../contract/atlas-instance";
import { readSeed } from "./global-setup";

/**
 * Retirement follow-up F3: Atlas's built-in templates (`GET /api/workflow-templates`) are offered
 * beside this client's examples. Atlas creates one only once each role it names has a worker, and
 * its refusal shows on the card that asked. Every worker and workflow made here is removed again:
 * `reads.spec.ts` counts the fleet.
 */
test("an Atlas template is offered beside the examples and creates once its roles have workers", async ({
  page,
}) => {
  const { atlasOrigin, adminToken } = readSeed();
  const headers = { authorization: `Bearer ${adminToken}`, "content-type": "application/json" };
  await page.goto("/auth");
  await page.locator('form[data-hydrated="true"]').waitFor({ state: "attached" });
  await page.getByLabel("Username").fill(ADMIN_CREDENTIALS.username);
  await page.getByLabel("Password").fill(ADMIN_CREDENTIALS.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/dashboard$/);

  await page.goto("/workflows?limit=100");
  await page.locator('[data-hydrated="true"]').waitFor({ state: "attached" });
  // The seeded list is not empty, so the starters sit in their disclosure.
  await page.getByText("Start from a template").click();
  await expect(page.getByRole("region", { name: "Examples" })).toBeVisible();
  const card = page
    .getByRole("region", { name: "From Atlas" })
    .getByRole("article", { name: "News Desk" });
  await expect(card).toContainText("Needs workers with the roles");
  const roles = ["reporter", "fact_checker", "editor", "anchor"];
  for (const role of roles) await expect(card).toContainText(role);

  const workerIds: string[] = [];
  let workflowId = "";
  try {
    // No worker has those roles yet: Atlas refuses, and the card says why.
    await card.getByRole("button", { name: /Create/ }).click();
    await expect(card.getByRole("alert")).toContainText("role has no matching worker");

    for (const role of roles) {
      const response = await fetch(`${atlasOrigin}/api/workers`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: `e2e-f3-${role}`,
          base_url: `http://127.0.0.1:9/e2e-f3-${role}`,
          role,
        }),
      });
      workerIds.push(((await response.json()) as { worker: { id: string } }).worker.id);
    }
    await card.getByRole("button", { name: /Create/ }).click();
    await page.waitForURL(/\/workflows\/wfd_[a-z0-9]+$/);
    workflowId = new URL(page.url()).pathname.split("/").pop()!;
    await expect(page.getByLabel("Workflow name")).toHaveValue("News Desk");
  } finally {
    // The workflow first: its role nodes are not pins, so the workers delete freely after.
    if (workflowId) {
      await fetch(`${atlasOrigin}/api/workflows/${workflowId}`, { method: "DELETE", headers });
    }
    for (const id of workerIds) {
      await fetch(`${atlasOrigin}/api/workers/${id}`, { method: "DELETE", headers });
    }
  }
});
