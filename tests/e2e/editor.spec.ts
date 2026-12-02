import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

import { ADMIN_CREDENTIALS } from "../contract/atlas-instance";
import { readSeed } from "./global-setup";

/**
 * Browser acceptance for the Atlas-native workflow editor.
 *
 * Everything below goes through the real path: the browser talks to the RPC boundary, which
 * talks to a real isolated Atlas that `globalSetup` booted and seeded. Nothing is stubbed — a
 * stubbed save would prove the button dispatches an action, not that Atlas stored a graph it
 * will accept back.
 */

let cachedSeed: ReturnType<typeof readSeed> | undefined;
function seedIds() {
  cachedSeed ??= readSeed();
  return cachedSeed;
}

async function signIn(page: Page) {
  await page.goto("/auth");
  await page.locator('form[data-hydrated="true"]').waitFor({ state: "attached" });
  await page.getByLabel("Username").fill(ADMIN_CREDENTIALS.username);
  await page.getByLabel("Password").fill(ADMIN_CREDENTIALS.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
}

/**
 * Waits for React to own the page before driving it.
 *
 * Every authenticated page is server-rendered, so its buttons are present and clickable before
 * hydration — and a click in that window is swallowed silently. The shell publishes
 * `data-hydrated` once mounted; waiting on it means these tests exercise the app rather than
 * racing it.
 */
async function ready(page: Page) {
  await page.locator('[data-hydrated="true"]').waitFor({ state: "attached" });
}

/** Creates a workflow through the UI and returns the Atlas id from the resulting URL. */
async function createWorkflow(page: Page): Promise<string> {
  await page.goto("/workflows?limit=100");
  await ready(page);
  await page.getByRole("button", { name: /New workflow/ }).click();
  await page.waitForURL(/\/workflows\/wfd_[a-z0-9]+$/);
  const id = new URL(page.url()).pathname.split("/").pop()!;
  expect(id).toMatch(/^wfd_/);
  return id;
}

const canvas = (page: Page) => page.getByRole("application", { name: "Workflow canvas" });
const dirtyState = (page: Page) => page.getByTestId("workflow-dirty-state");

test.describe("workflow editor", () => {
  test.beforeEach(async ({ page }) => {
    await signIn(page);
  });

  test("the palette offers exactly the four node types Atlas has", async ({ page }) => {
    await createWorkflow(page);

    for (const kind of ["AI Task", "AI Decision", "Wait for branches", "Human decision"]) {
      await expect(page.getByRole("button", { name: new RegExp(`^${kind}`) })).toBeVisible();
    }
    // The four kinds Atlas rejects must not be offerable. A palette entry for any of them would
    // let a user draw a graph that cannot be saved.
    for (const absent of ["Trigger", "Condition", "Loop", "Fan out", "Fan-out"]) {
      await expect(page.getByRole("button", { name: new RegExp(`^${absent}`) })).toHaveCount(0);
    }
  });

  test("workflow editor keeps global navigation as a rail", async ({ page }) => {
    await createWorkflow(page);

    await expect(page.getByRole("button", { name: "Expand navigation" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Dashboard" })).toBeVisible();
  });

  test("standard pages expand navigation without obscuring content", async ({ page }) => {
    const collapse = page.getByRole("button", { name: "Collapse navigation" });
    if (await collapse.count()) await collapse.click();

    const main = page.locator("main");
    const collapsedX = (await main.boundingBox())!.x;
    await page.getByRole("button", { name: "Expand navigation" }).click();
    await page.waitForTimeout(250);

    expect((await main.boundingBox())!.x).toBeGreaterThan(collapsedX);
    await expect(page.getByRole("button", { name: "Close navigation" })).toHaveCount(0);
  });

  test("the canvas zoom controls keep enough icon contrast to be readable", async ({ page }) => {
    await createWorkflow(page);

    for (const name of ["Zoom in", "Zoom out", "Fit view"]) {
      const button = page.getByRole("button", { name });
      await expect(button).toBeVisible();

      const colors = await button.evaluate((element) => {
        const themeProbe = document.createElement("span");
        themeProbe.style.backgroundColor = "var(--color-card)";
        themeProbe.style.color = "var(--color-foreground)";
        document.body.append(themeProbe);
        const buttonStyle = window.getComputedStyle(element);
        const iconStyle = window.getComputedStyle(element.querySelector("svg")!);
        const themeStyle = window.getComputedStyle(themeProbe);
        const result = {
          background: buttonStyle.backgroundColor,
          icon: iconStyle.fill,
          expectedBackground: themeStyle.backgroundColor,
          expectedIcon: themeStyle.color,
        };
        themeProbe.remove();
        return result;
      });

      expect(colors.background, `${name} button background`).toBe(colors.expectedBackground);
      expect(colors.icon, `${name} icon color`).toBe(colors.expectedIcon);
    }
  });

  test("status: a new workflow starts Draft; saving Active bumps the version and survives reload", async ({
    page,
  }) => {
    const id = await createWorkflow(page);
    const statusSelect = page.getByLabel("Workflow status");

    // A UI-created workflow visibly starts as Draft (Atlas's default) in the selector, the
    // toolbar names the Atlas id, and just loading the value does not dirty the editor.
    await expect(statusSelect).toHaveValue("draft");
    await expect(page.getByText(id, { exact: true })).toBeVisible();
    await expect(dirtyState(page)).toHaveText("Saved");

    // The status change saves through the same optimistic path as everything else — the
    // version line advances to v2, proving the save really went through expected_version.
    await statusSelect.selectOption("active");
    await expect(dirtyState(page)).toHaveText("Unsaved changes");
    await page.getByRole("button", { name: "Save" }).click();
    await expect(dirtyState(page)).toHaveText("Saved");
    await expect(statusSelect).toHaveValue("active");
    await expect(page.getByText(/^v2/, { exact: false })).toBeVisible();

    // Atlas is the source of truth: a full reload shows the stored value, not client state.
    await page.reload();
    await ready(page);
    await expect(page.getByLabel("Workflow status")).toHaveValue("active");
  });

  test("a saved graph survives a full reload, and the layout is kept separately", async ({
    page,
  }) => {
    const id = await createWorkflow(page);

    // The workflow starts with one worker node; add a second and connect nothing yet.
    await page.getByRole("button", { name: /^AI Decision/ }).click();
    await expect(dirtyState(page)).toHaveText("Unsaved changes");

    // Renaming must rewrite graph.start too, since the first node is the start.
    await page
      .getByRole("button", { name: /^AI Task/ })
      .first()
      .isVisible();
    await canvas(page).getByText("worker_1", { exact: true }).click();
    const idField = page.getByLabel("Node id");
    await idField.fill("collect");
    await idField.blur();
    await expect(canvas(page).getByText("collect", { exact: true })).toBeVisible();

    await page.getByRole("button", { name: "Save" }).click();
    await expect(dirtyState(page)).toHaveText("Saved");

    // Move a node, which is layout and must NOT make the workflow dirty.
    const node = canvas(page).locator('[data-node-kind="manager"]').first();
    const box = (await node.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 140, box.y + box.height / 2 + 90, { steps: 8 });
    await page.mouse.up();
    await expect(dirtyState(page)).toHaveText("Saved");

    // Compared through stored graph coordinates rather than screen pixels: the canvas fits the
    // view on load, so the same node legitimately lands at different screen coordinates while
    // holding exactly the same position in the graph.
    //
    // Reads the exact key the app itself reads/writes (`layoutStorageKey`), not "whatever layout
    // key happens to exist": `migrateLayoutVersion` copies forward without deleting the version
    // it copied from, so once more than one save has happened, more than one version's key is
    // present at once, and a scan for "a key with this prefix" is ambiguous about which one it
    // returns — a false positive/negative in the test, not evidence of an app bug either way.
    const readStoredLayout = (graphVersion: number) =>
      page.evaluate((key) => {
        const raw = window.localStorage.getItem(key);
        return raw
          ? (JSON.parse(raw) as {
              layout_version: number;
              nodes: Record<string, { x: number; y: number }>;
              viewport?: { x: number; y: number; zoom: number };
            })
          : null;
        // Mirrors `layoutStorageKey` in `src/lib/workflow-graph.ts` exactly.
      }, `flow-designer:layout:${id}:v${graphVersion}`);

    // The rename above was this workflow's first save, so its layout is stored under version 2.
    let version = 2;
    const beforeReload = await readStoredLayout(version);
    expect(beforeReload).not.toBeNull();
    expect(beforeReload!.layout_version).toBe(1);
    const movedNodeId = Object.keys(beforeReload!.nodes).find((id) => id.startsWith("manager_"))!;
    expect(movedNodeId).toBeTruthy();

    // Atlas increments the semantic version on every conditional save. The current canvas must
    // be copied to that new key before the editor switches versions. Repeated a few times in a
    // row, so consecutive version bumps within one session are covered, not just the first.
    for (let repeat = 0; repeat < 4; repeat += 1) {
      await page
        .getByLabel("Workflow description")
        .fill(`saved without moving the canvas ${repeat}`);
      await page.getByRole("button", { name: "Save" }).click();
      await expect(dirtyState(page)).toHaveText("Saved");
      version += 1;
      const afterVersionBump = await readStoredLayout(version);
      expect(afterVersionBump!.nodes[movedNodeId]).toEqual(beforeReload!.nodes[movedNodeId]);
    }

    await page.reload();
    await page.waitForURL(new RegExp(`/workflows/${id}$`));
    await ready(page);

    // Semantics came back from Atlas.
    await expect(canvas(page).getByText("collect", { exact: true })).toBeVisible();
    await expect(canvas(page).locator('[data-node-start="true"]')).toHaveCount(1);
    await expect(canvas(page).locator('[data-node-kind="manager"]')).toHaveCount(1);

    // Layout came back from this browser, not from Atlas — the same coordinates, unchanged by a
    // round trip that only ever carried semantics.
    const afterReload = await readStoredLayout(version);
    expect(afterReload!.nodes[movedNodeId]).toEqual(beforeReload!.nodes[movedNodeId]);
  });

  test("layout is local: clearing it falls back to auto-layout and the graph is untouched", async ({
    page,
  }) => {
    const id = await createWorkflow(page);
    await page.getByRole("button", { name: /^Wait for branches/ }).click();
    await page.getByRole("button", { name: "Save" }).click();
    await expect(dirtyState(page)).toHaveText("Saved");

    // Nothing Atlas stores mentions a position — proven by wiping this browser's storage and
    // seeing the nodes still arrive, arranged by the auto-layout instead.
    await page.evaluate(() => window.localStorage.clear());
    await page.reload();
    await page.waitForURL(new RegExp(`/workflows/${id}$`));
    await ready(page);
    await expect(canvas(page).locator('[data-node-kind="join"]')).toHaveCount(1);
    await expect(canvas(page).locator('[data-node-kind="worker"]')).toHaveCount(1);
  });

  test("keyboard delete removes the node, marks the editor dirty, and clears the inspector", async ({
    page,
  }) => {
    await createWorkflow(page);
    await page.getByRole("button", { name: /^Wait for branches/ }).click();
    await page.getByRole("button", { name: "Save" }).click();
    await expect(dirtyState(page)).toHaveText("Saved");

    await canvas(page).locator('[data-node-kind="join"]').click();
    await expect(page.getByLabel("Node id")).toHaveValue(/join_/);

    await canvas(page).press("Delete");
    const confirmation = page.getByRole("alertdialog");
    await expect(confirmation).toContainText(/removes .* related edge/);
    await confirmation.getByRole("button", { name: "Delete node", exact: true }).click();
    await expect(confirmation).toHaveCount(0);

    await expect(canvas(page).locator('[data-node-kind="join"]')).toHaveCount(0);
    // The scaffold's bug: a keyboard delete left the flag clean and the inspector stranded.
    await expect(dirtyState(page)).toHaveText("Unsaved changes");
    await expect(page.getByLabel("Node id")).toHaveCount(0);
  });

  test("the start node cannot be deleted until another entry point is selected", async ({
    page,
  }) => {
    await createWorkflow(page);

    await canvas(page).locator('[data-node-kind="worker"]').click();
    const deleteNode = page.getByRole("button", { name: "Delete node", exact: true });
    await expect(deleteNode).toBeDisabled();
    await expect(deleteNode).toHaveAttribute("title", /Choose a different start node/);

    await canvas(page).press("Delete");
    await expect(canvas(page).locator('[data-node-kind="worker"]')).toHaveCount(1);
    await expect(dirtyState(page)).toHaveText("Saved");
  });

  test("warns before leaving a semantic draft and lets the operator keep editing", async ({
    page,
  }) => {
    await createWorkflow(page);
    await page.getByRole("button", { name: /^Wait for branches/ }).click();

    const workflows = page.getByRole("link", { name: "Workflows", exact: true });
    await workflows.click();
    const warning = page.getByRole("alertdialog");
    await expect(warning).toContainText(/Discard unsaved workflow changes/);
    await warning.getByRole("button", { name: "Keep editing" }).click();
    await expect(page).toHaveURL(/\/workflows\/wfd_[a-z0-9]+$/);

    await workflows.click();
    await warning.getByRole("button", { name: "Discard changes" }).click();
    await expect(page).toHaveURL(/\/workflows\?limit=100$/);
  });

  test("edits and explicitly clears the nullable workflow default reply", async ({ page }) => {
    const id = await createWorkflow(page);
    await page.getByRole("button", { name: "Run policy", exact: true }).click();
    const replyMode = page.getByLabel("Workflow default reply mode");
    await replyMode.selectOption("none");
    await page.getByRole("button", { name: "Save" }).click();
    await expect(dirtyState(page)).toHaveText("Saved");

    await page.reload();
    await page.waitForURL(new RegExp(`/workflows/${id}$`));
    await ready(page);
    await page.getByRole("button", { name: "Run policy", exact: true }).click();
    await expect(page.getByLabel("Workflow default reply mode")).toHaveValue("none");

    await page.getByLabel("Workflow default reply mode").selectOption("clear");
    await page.getByRole("button", { name: "Save" }).click();
    await expect(dirtyState(page)).toHaveText("Saved");
    await page.reload();
    await page.waitForURL(new RegExp(`/workflows/${id}$`));
    await ready(page);
    await page.getByRole("button", { name: "Run policy", exact: true }).click();
    await expect(page.getByLabel("Workflow default reply mode")).toHaveValue("clear");
  });

  test("recovers a semantic draft after the tab loses its sealed session", async ({
    page,
    context,
  }) => {
    const id = await createWorkflow(page);
    await page.getByRole("button", { name: /^Wait for branches/ }).click();
    await expect(dirtyState(page)).toHaveText("Unsaved changes");
    await expect
      .poll(() =>
        page.evaluate(() =>
          Object.keys(window.sessionStorage).some((key) => key.includes(":draft:")),
        ),
      )
      .toBe(true);

    await context.clearCookies();
    await page.goto(`/workflows/${id}`);
    await expect(page).toHaveURL(/\/auth$/);
    await signIn(page);
    await page.goto(`/workflows/${id}`);
    await ready(page);

    await expect(page.getByRole("status")).toContainText(/semantic edits.*available/i);
    await page.getByRole("button", { name: "Restore draft" }).click();
    await expect(canvas(page).locator('[data-node-kind="join"]')).toHaveCount(1);
    await expect(dirtyState(page)).toHaveText("Unsaved changes");
  });

  test("local validation blocks the save and each problem selects what it is about", async ({
    page,
  }) => {
    await createWorkflow(page);

    // A quorum join with nothing feeding it is invalid: Atlas requires quorum <= the distinct
    // incoming upstream count, and this one has none.
    await page.getByRole("button", { name: /^Wait for branches/ }).click();
    await page.getByLabel("Mode").selectOption("quorum");

    const problem = page.getByRole("button", { name: /Quorum .* exceeds/ });
    await expect(problem).toBeVisible();
    await expect(page.getByRole("button", { name: "Save" })).toBeDisabled();

    await page.getByRole("button", { name: "Auto-arrange" }).click();
    await problem.click();
    await expect(page.getByLabel("Node id")).toHaveValue(/join_/);
  });

  /**
   * Built directly in Atlas rather than drawn.
   *
   * The constraint under test is the edge inspector's, and reaching it by simulating a React
   * Flow connection drag tests the drag simulation more than it tests the rule. Creating the
   * graph through Atlas also proves the other half: that a real stored manager graph parses back
   * into the editor intact. **Not covered here:** that dragging a new edge from a manager seeds
   * `manager_selected` — that seeding lives in `onConnect` and has no test.
   */
  test("an edge from a manager can only carry the manager_selected condition", async ({
    page,
    request,
  }) => {
    const seed = seedIds();
    const created = await request.post(`${seed.atlasOrigin}/api/workflows`, {
      headers: { authorization: `Bearer ${seed.adminToken}`, connection: "close" },
      data: {
        name: "Manager routing",
        description: "",
        graph: {
          start: "triage",
          nodes: [
            { id: "triage", type: "manager", schema: "manager_decision_v1", prompt: "Choose." },
            { id: "fast", type: "worker", prompt: "Quick." },
          ],
          edges: [
            {
              from: "triage",
              to: "fast",
              condition: { type: "manager_selected", target: "fast" },
            },
          ],
        },
        policy: {},
      },
    });
    expect(created.status()).toBe(201);
    const workflowId = ((await created.json()) as { workflow: { id: string } }).workflow.id;

    await page.goto(`/workflows/${workflowId}`);
    await ready(page);
    await expect(canvas(page).locator('[data-node-kind="manager"]')).toHaveCount(1);

    await canvas(page).locator(".react-flow__edge").first().click();

    const type = page.getByLabel("Type");
    await expect(type).toHaveValue("manager_selected");
    // The only option. Offering the others and rejecting them afterwards would be a worse
    // version of the same rule.
    await expect(type.locator("option")).toHaveCount(1);
  });

  test("a workflow Atlas stores but this editor cannot model is refused, not partly loaded", async ({
    page,
  }) => {
    // The seeded workflow's node carries a `label`, which Atlas's own validator ignores but the
    // published schema forbids. Loading "the part that parsed" and saving it back would delete
    // whatever was not understood, so the editor refuses the whole graph instead.
    await page.goto(`/workflows/${seedIds().workflowId}`);
    await ready(page);
    await expect(page.getByText("This workflow cannot be opened in the editor")).toBeVisible();
    await expect(page.getByText(/unsupported field/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Save" })).toHaveCount(0);
  });

  test("a save is refused when the workflow changed in Atlas since it was opened", async ({
    page,
    context,
  }) => {
    const id = await createWorkflow(page);
    // A whole second, because Atlas stamps `updated_at` to second resolution: two writes inside
    // the same second are indistinguishable to the guard, which is a documented Atlas
    // limitation rather than something this test should paper over.
    await page.waitForTimeout(1_100);

    // A second tab, signed in as the same operator — the situation the guard exists for.
    const other = await context.newPage();
    await other.goto(`/workflows/${id}`);
    await ready(other);
    await other.getByRole("button", { name: /^Wait for branches/ }).click();
    await other.getByRole("button", { name: "Save" }).click();
    await expect(other.getByTestId("workflow-dirty-state")).toHaveText("Saved");
    await other.close();

    // The first tab still holds the older baseline, so its save must be refused rather than
    // quietly overwriting the other tab's work.
    await page.getByRole("button", { name: /^AI Decision/ }).click();
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("alert")).toContainText(/rejected.*version/i);
    await expect(dirtyState(page)).toHaveText("Unsaved changes");
    await page.getByRole("button", { name: "Keep local draft" }).click();
    await expect(page.getByRole("button", { name: "Keep local draft" })).toHaveCount(0);
  });

  test("a clean editor that learns of a newer save does not adopt its version and overwrite it", async ({
    page,
    request,
  }) => {
    const seed = seedIds();
    const id = await createWorkflow(page);
    await page.waitForTimeout(1_100);

    // Someone else changes the graph while this tab sits clean on the older version.
    const headers = { authorization: `Bearer ${seed.adminToken}`, connection: "close" };
    const stored = (await (
      await request.get(`${seed.atlasOrigin}/api/workflows/${id}`, { headers })
    ).json()) as {
      workflow: { name: string; version: number; graph: { nodes: Array<Record<string, unknown>> } };
    };
    const graph = stored.workflow.graph;
    graph.nodes = graph.nodes.map((node, index) =>
      index === 0 ? { ...node, prompt: "Changed in another tab" } : node,
    );
    const moved = await request.put(`${seed.atlasOrigin}/api/workflows/${id}`, {
      headers,
      // A conditional save, as the editor makes: Atlas bumps the version only for these.
      data: {
        name: stored.workflow.name,
        graph,
        policy: {},
        expected_version: stored.workflow.version,
      },
    });
    expect(moved.ok()).toBeTruthy();

    // This tab refetches (the hidden→visible edge TanStack listens for) and shows the banner.
    await page.evaluate(() => {
      const visibility = (value: string) =>
        Object.defineProperty(document, "visibilityState", {
          configurable: true,
          get: () => value,
        });
      visibility("hidden");
      window.dispatchEvent(new Event("visibilitychange"));
      visibility("visible");
      window.dispatchEvent(new Event("visibilitychange"));
    });
    await expect(page.getByTestId("workflow-server-moved")).toBeVisible({ timeout: 20_000 });
    await expect(dirtyState(page)).toHaveText("Saved");

    // A save from the stale canvas must be refused, not sent with the newer version.
    await page.getByLabel("Workflow status").selectOption("disabled");
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("alert")).toContainText(/rejected.*version/i);
    const after = (await (
      await request.get(`${seed.atlasOrigin}/api/workflows/${id}`, { headers })
    ).json()) as { workflow: { graph: { nodes: Array<{ prompt?: string }> } } };
    expect(after.workflow.graph.nodes[0]?.prompt).toBe("Changed in another tab");
  });

  test("running a saved workflow returns a real Atlas run id", async ({ page }) => {
    // Nothing to save: "New workflow" creates the row in Atlas, so the editor opens clean.
    await createWorkflow(page);
    await expect(dirtyState(page)).toHaveText("Saved");

    await page
      .getByRole("button", { name: "Run live test", exact: true })
      .evaluate((button) => (button as HTMLButtonElement).click());
    await page.getByTestId("start-test-run").click();
    // Atlas mints the id — the scaffold minted `run_000NN` in the browser from an array length.
    await page.waitForURL(/\/runs\/wfr_[a-z0-9]+$/);
    expect(new URL(page.url()).pathname).toMatch(/\/runs\/wfr_/);
  });

  test("run and Atlas validation are unavailable while there are unsaved changes, and say why", async ({
    page,
  }) => {
    await createWorkflow(page);
    await page.getByRole("button", { name: /^Wait for branches/ }).click();
    await expect(dirtyState(page)).toHaveText("Unsaved changes");

    const run = page.getByRole("button", { name: "Run live test", exact: true });
    await expect(run).toBeDisabled();
    await expect(run).toHaveAttribute("aria-describedby", "workflow-readiness");

    const check = page.getByRole("button", { name: /Check against Atlas/ });
    await expect(check).toBeDisabled();
    await expect(check).toHaveAttribute("aria-describedby", "workflow-readiness");
    await expect(page.locator("#workflow-readiness")).toContainText(
      "save this version, verify it with Atlas, then run a live test",
    );
  });

  test("Atlas's rejection lands on the node it is about", async ({ page, request }) => {
    const seed = seedIds();
    /**
     * The routing fields offer Atlas's own workers, so a `worker_id` Atlas cannot resolve is no
     * longer something anyone can type. It is reached the way an operator actually reaches one:
     * pin a worker that exists, and have it removed from Atlas while the draft still names it.
     * A throwaway worker is used because Atlas refuses to delete one that has job history.
     */
    const atlasHeaders = { authorization: `Bearer ${seed.adminToken}`, connection: "close" };
    const registered = await request.post(`${seed.atlasOrigin}/api/workers`, {
      headers: atlasHeaders,
      data: { name: "doomed-worker", base_url: "http://127.0.0.1:9/doomed", role: "builder" },
    });
    expect(registered.status()).toBe(201);
    const workerId = ((await registered.json()) as { worker: { id: string } }).worker.id;

    let deleted = false;
    const deleteWorker = async () => {
      const response = await request.delete(`${seed.atlasOrigin}/api/workers/${workerId}`, {
        headers: atlasHeaders,
      });
      deleted = response.ok();
      return response;
    };

    try {
      await createWorkflow(page);
      await canvas(page).locator('[data-node-kind="worker"]').click({ force: true });
      await page.getByText("Routing (advanced)", { exact: true }).click();

      // Targeted by id, not by label: a `<select>`'s option text lands inside its wrapping
      // `<label>`, so a label lookup here would match on whatever happens to be in the list.
      const workerField = page.locator("#node-worker-id");
      await expect(workerField.locator(`option[value="${workerId}"]`)).toHaveCount(1);
      await workerField.selectOption(workerId);

      expect((await deleteWorker()).ok()).toBeTruthy();

      await page.getByRole("button", { name: "Save" }).click();

      // Atlas resolves worker ids against its own table on every write, so this is refused — and
      // its one-sentence message is anchored back to the node, not left as a bare banner.
      await expect(page.getByRole("alert")).toContainText(/unknown worker_id/);
      await expect(
        page.getByRole("button", { name: /worker_1: .*unknown worker_id/ }),
      ).toBeVisible();
      await expect(dirtyState(page)).toHaveText("Unsaved changes");
      // The id Atlas has forgotten is still the draft's, offered for correction rather than
      // silently dropped — dropping it would rewrite the graph behind the operator's back.
      await expect(workerField).toHaveValue(workerId);
    } finally {
      // Best effort, and deliberately unasserted: the delete that this test is *about* is
      // asserted above. This one only stops a failure before it from leaving a second worker
      // on the instance, which would resurface much later as `reads.spec.ts` finding two
      // workers where the fleet page promises "1 worker registered" — one root cause, two red
      // tests, in different files.
      if (!deleted) await deleteWorker().catch(() => undefined);
    }
  });

  test("Atlas confirms a graph whose references it can resolve", async ({ page }) => {
    await createWorkflow(page);
    await expect(dirtyState(page)).toHaveText("Saved");

    await page.getByRole("button", { name: /Check against Atlas/ }).click();
    await expect(page.getByRole("status")).toContainText(/Atlas accepted this graph/);
  });
});
