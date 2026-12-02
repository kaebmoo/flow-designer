import { expect, test, type Page } from "@playwright/test";

import { ADMIN_CREDENTIALS } from "../contract/atlas-instance";
import { startStubWorker, type StubWorker } from "../fixtures/thclaws-stub";
import { readSeed } from "./global-setup";

/**
 * Retirement follow-up F2: the standalone job detail streams a running job, shows its handoff and
 * links its artifacts. Atlas genuinely runs the job against the thClaws stub.
 *
 * `zz-` so it runs after `reads.spec.ts`: the stub worker gains job history, so Atlas will not
 * delete it, and the reads spec counts the fleet. `zz-live` and `zz-resilience` still follow.
 */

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

let stub: StubWorker;
let stubWorkerId = "";

test.beforeAll(async () => {
  stub = await startStubWorker();
  const created = await atlas("POST", "/api/workers", {
    name: "E2E Job Detail Stub",
    base_url: stub.origin,
    role: "jobdetail",
  });
  stubWorkerId = (created.worker as { id: string }).id;
});

test.afterAll(async () => {
  await stub?.close();
});

async function signIn(page: Page) {
  await page.goto("/auth");
  await page.locator('form[data-hydrated="true"]').waitFor({ state: "attached" });
  await page.getByLabel("Username").fill(ADMIN_CREDENTIALS.username);
  await page.getByLabel("Password").fill(ADMIN_CREDENTIALS.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
}

test("job detail streams a running job, shows its handoff, and links its artifacts", async ({
  page,
}) => {
  // Signed in first, so the job's running window is spent on the page, not on the login.
  await signIn(page);
  // Held until released below, so it is observed running however slowly the page loads.
  const submitted = await atlas("POST", "/api/jobs", {
    prompt: "stub:count=1;interval=0;hold",
    worker_id: stubWorkerId,
    handoff: { enabled: true, worker_id: stubWorkerId, prompt: "Follow up on {result}" },
  });
  const jobId = (submitted.job as { id: string }).id;
  await page.goto(`/jobs?job=${jobId}`);
  await page.locator('[data-hydrated="true"]').waitFor({ state: "attached" });
  const pane = page.getByRole("complementary", { name: `Job ${jobId} details` });

  // Inside an aria-live="off" region: the pane announces its load, never each streamed frame.
  await expect(pane.locator('[aria-live="off"]').getByTestId(`job-stream-${jobId}`)).toBeVisible({
    timeout: 15_000,
  });
  // The handoff's own target field, not the job's worker field that shows the same id.
  const target = pane.getByText("Target worker", { exact: true }).locator("..");
  await expect(target).toContainText(stubWorkerId);
  await expect(pane.getByRole("link", { name: "Artifacts from this job" })).toHaveAttribute(
    "href",
    new RegExp(`job=${jobId}`),
  );

  await expect.poll(() => stub.holding(), { timeout: 15_000 }).toBeGreaterThan(0);
  stub.release();
  // Once Atlas finishes the job the stream closes, the persisted state takes over, and the
  // handoff's follow-up job appears.
  await expect(pane.getByTestId(`job-stream-${jobId}`)).toHaveCount(0, { timeout: 30_000 });
  await expect(pane.getByText("Follow-up job", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(pane.getByRole("link", { name: /^job_/ })).toBeVisible();
});
