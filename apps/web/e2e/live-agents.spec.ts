import { expect, test, type Page } from "@playwright/test";

const agent = (id: string, name: string, state: string, extra: Record<string, unknown> = {}) => ({
  id, name, role: `${name} role`, state, jobs: [], queued: 0, completedLastDay: 0, failedLastDay: 0,
  lastCompletedAt: null, ...extra,
});

const working = {
  id: 7, type: "FIND_CONNECTIONS", noteTitle: "Test note", notePath: "inbox/test.md",
  stage: "model_calling", provider: "ollama", model: "qwen3:4b", elapsedSeconds: 65,
};

const day = new Date().toISOString().slice(0, 10);
const bucket = (name: string, extra: Record<string, unknown> = {}) => ({
  name, calls: 12, failed: 1, measuredCalls: 11, inputTokens: 90_000, outputTokens: 10_000,
  costUsd: 0.25, costComplete: true, ...extra,
});

async function openHome(page: Page, options: { finished?: boolean } = {}) {
  let reads = 0;
  const prices: unknown[] = [];
  await page.addInitScript(() => { document.cookie = "bb_csrf=fixture-csrf; path=/"; });
  await page.route("**/api/v1/**", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    let body: unknown = {};
    if (path.endsWith("/auth/me")) body = { user: { id: 1 }, isAdmin: true };
    else if (path.endsWith("/bootstrap")) body = { configurationGate: { required: false, valid: true } };
    else if (path.endsWith("/setup/status")) body = { needsSetup: false };
    else if (path.endsWith("/settings")) body = { settings: [{ key: "onboarding_completed", value: "true" }] };
    else if (path.endsWith("/home/summary")) body = {
      status: { worker: "running", cloudStatus: "connected", cloudProvider: "cloud", pendingJobs: 3, activeJobs: 1 },
      progress: { mode: "indeterminate", percent: 0, active: 1, pending: 3, completed: 9, failed: 0, status: "running", currentStep: "Finding connections", lastResult: "Ready" },
      stats: { notes: { total: 1200, createdToday: 0, unassimilated: 0 }, connections: { total: 0, createdToday: 0 }, concepts: { total: 0, newToday: 0, withoutPermanentNote: 0 }, knowledge: { weakConcepts: 0, openGaps: 0 }, jobs: { pending: 3, active: 1, failed: 0, completedToday: 5, total: 9, byStatus: { completed: 9 } }, ai: { provider: "cloud", model: "a/model", embeddings: 1, metadata: 1 } },
      recentNotes: [], activeJobs: [], recentlyCompleted: [], recentActivity: [], recentConnections: [],
      graphSummary: { nodes: 0, edges: 0, orphans: 0, clusters: 0, centralNotes: [] }, needsAttention: [], jobsByType: {},
    };
    else if (path.endsWith("/agents/live")) {
      reads += 1;
      body = {
        agents: [
          agent("reader", "Reader", "idle", {
            lastCompletedAt: options.finished && reads > 1 ? "2026-12-14T12:00:05Z" : "2026-12-14T12:00:00Z",
          }),
          agent("connector", "Connector", "working", { jobs: [working], queued: 3 }),
          agent("judge", "Judge", "paused", { queued: 2 }),
        ],
        worker: { online: true, lastHeartbeatAt: null }, working: 1, queued: 5,
      };
    } else if (path.endsWith("/ai/usage")) body = {
      days: Number(url.searchParams.get("days")), total: bucket("total", { costComplete: false }),
      models: [bucket("cloud/model", { remote: true, costComplete: false }), bucket("qwen3:4b", { remote: false, costUsd: 0 })],
      tasks: [bucket("artifact-judge"), bucket("ask-answer", { inputTokens: 10 })], daily: [bucket(day)],
      prices: {}, unpricedModels: ["cloud/model"],
    };
    else if (path.endsWith("/ai/prices")) { prices.push(request.postDataJSON()); body = { prices: {} }; }
    else if (path.endsWith("/notes")) body = { notes: [], nextOffset: null, total: 0 };
    else if (path.endsWith("/folders")) body = { folders: [] };
    else if (path.endsWith("/insights")) body = { insights: [] };
    else if (path.endsWith("/pipeline-progress")) body = { notes: [] };
    else if (path.endsWith("/jobs")) body = { jobs: [], counts: {}, nextCursor: null };
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  });
  await page.goto("/brain");
  await expect(page.getByTestId("live-agents")).toBeVisible();
  return { prices };
}

test("agents show the real job as a sprite and as text", async ({ page }) => {
  await openHome(page);
  const agents = page.getByTestId("live-agents");
  await expect(agents.getByRole("status")).toHaveText("1 job running now · 5 in queue");
  const connector = agents.getByRole("listitem").filter({ hasText: "Connector" });
  await expect(connector).toContainText("Working");
  await expect(connector).toContainText("Finding connections");
  await expect(connector).toContainText("asking qwen3:4b");
  await expect(connector).toContainText(/1m \d\ds/);
  await expect(connector).toContainText("Test note");
  await expect(connector.locator("svg")).toHaveAttribute("data-state", "working");
  await expect(connector.locator("svg")).toHaveAttribute("aria-hidden", "true");
  await expect(agents.getByRole("listitem").filter({ hasText: "Judge" })).toContainText("Waits until the AI is available.");
  // The card opens the details; the note of the job opens from there.
  await connector.getByRole("button", { name: /^Connector: Working/ }).click();
  const details = page.getByRole("dialog", { name: "Connector, details" });
  await expect(details.getByRole("button", { name: "Test note" })).toBeVisible();
});

test("an agent celebrates only a job that really ended", async ({ page }) => {
  await openHome(page, { finished: true });
  const reader = page.getByTestId("live-agents").getByRole("listitem").filter({ hasText: "Reader" });
  await expect(reader.getByText("Done", { exact: true })).toBeVisible({ timeout: 8_000 });
  await expect(reader.getByText("Done", { exact: true })).toHaveCount(0, { timeout: 8_000 });
});

test("sprites stand still for people who ask for less motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openHome(page);
  const durations = await page.locator(".bb-sprite[data-state=working] .bb-sprite-body").evaluateAll((items) => (
    items.map((item) => getComputedStyle(item).animationIterationCount)
  ));
  // The card and the agents of the sidebar: every working berry stands still.
  expect(durations.length).toBeGreaterThan(0);
  expect([...new Set(durations)]).toEqual(["1"]);
});

test("AI usage shows tokens and accepts the price of a model", async ({ page }) => {
  const { prices } = await openHome(page);
  await expect(page.getByTestId("workspace-charts")).toContainText("100K tokens");
  await page.getByTestId("workspace-charts").getByRole("button", { name: "Details" }).click();
  const monitor = page.getByRole("dialog", { name: "Monitor" });
  await expect(monitor.getByText("some models have no price")).toBeVisible();
  await expect(monitor.getByRole("region", { name: "Use by task" })).toContainText("Judge");
  await monitor.getByLabel("Price of tokens read by cloud/model, US dollars per 1 million").fill("0,1");
  await monitor.getByLabel("Price of tokens written by cloud/model, US dollars per 1 million").fill("0.5");
  await monitor.getByRole("button", { name: "Save prices" }).click();
  await expect(monitor.getByText("Prices saved.")).toBeVisible();
  expect(prices).toEqual([{ prices: { "cloud/model": { input: 0.1, output: 0.5 } } }]);
  await page.keyboard.press("Escape");
  await expect(monitor).toHaveCount(0);
});

test("phone keeps the navigation at the bottom and the page without side scroll", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openHome(page);
  const navigation = page.getByRole("navigation", { name: "Workspace navigation" });
  const box = await navigation.boundingBox();
  expect(box!.y).toBeGreaterThan(700);
  expect(box!.width).toBe(390);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
});
