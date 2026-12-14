import { test, expect } from "@playwright/test";

test.describe("Home page", () => {
  test("loads public landing", async ({ page }) => {
    await page.route("**/api/v1/setup/status", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ needsSetup: false }) }),
    );
    await page.route("**/api/v1/auth/me", (route) => route.fulfill({ status: 401, body: "{}" }));
    await page.goto("/");
    await expect(page).toHaveTitle(/BerryBrain/);
    await expect(page.getByRole("heading", { level: 1, name: "Your notes, connected." })).toBeVisible();
    await expect(page.locator("header").getByRole("link", { name: "Open BerryBrain", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "GitHub", exact: true }).first()).toBeVisible();
    const donate = page.getByRole("link", { name: "♥ Donate" });
    await expect(donate).toBeVisible();
    await expect(donate).toHaveAttribute("href", "https://ko-fi.com/berrybrain");
    await expect(page.locator('script[src*="storage.ko-fi.com"]')).toHaveCount(0);
    for (const title of [
      "Write plain notes.",
      "See the links.",
      "Ask. Get the source.",
      "Eight agents do the rest.",
      "Your notes stay yours.",
      "Three commands. Done.",
    ]) {
      await expect(page.getByRole("heading", { level: 2, name: title })).toBeVisible();
    }
  });

  for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 680 }, { width: 390, height: 844 }]) {
    test(`each landing section fills a ${viewport.width}x${viewport.height} window`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto("/");
      const header = (await page.locator("header").boundingBox())!.height;
      const stops = page.getByRole("navigation", { name: "Page sections" }).getByRole("link");
      await expect(stops).toHaveCount(7);
      for (let index = 0; index < 7; index += 1) {
        await stops.nth(index).click();
        await expect(stops.nth(index)).toHaveAttribute("aria-current", "step");
        const section = page.locator(".bb-scene").nth(index);
        await expect.poll(async () => Math.abs((await section.boundingBox())!.y - header)).toBeLessThan(2);
        // As tall as the window, and nothing goes out of it.
        const height = (await section.boundingBox())!.height;
        expect(Math.abs(height - (viewport.height - header))).toBeLessThan(2);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    });
  }

  test("the landing page moves by itself until the reader takes over", async ({ page }) => {
    await page.clock.install();
    await page.goto("/");
    const pause = page.getByRole("button", { name: "Pause automatic scroll" });
    await page.clock.runFor(2_000);
    await expect(pause).toBeVisible();
    await page.mouse.wheel(0, 1);
    await expect(page.getByRole("button", { name: "Start automatic scroll" })).toBeVisible();
    await page.getByRole("button", { name: "Start automatic scroll" }).click();
    await expect(pause).toBeVisible();
  });

  test("the landing page stays still for reduced motion", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/");
    await page.waitForTimeout(1_500);
    await expect(page.getByRole("button", { name: "Start automatic scroll" })).toBeVisible();
    // Nothing waits for an animation to be readable.
    await expect(page.getByText("Saved", { exact: true })).toBeAttached();
  });

  test("the landing page says what changes between a local and a cloud AI", async ({ page }) => {
    await page.goto("/#yours");
    const place = page.getByRole("group", { name: "Where the AI runs" });
    await expect(page.getByText("Ollama, on your computer")).toBeVisible();
    // The address opens this screen directly: on a slow computer, its script can arrive after it.
    await expect(async () => {
      await place.getByRole("button", { name: "Cloud" }).click();
      await expect(page.getByText("Tokens and cost on screen")).toBeVisible({ timeout: 1_000 });
    }).toPass();
    await expect(page.getByText("Markdown files on your disk")).toBeVisible();
  });

  test("labels @-- note references as a future capability", async ({ page }) => {
    await page.route("**/api/v1/setup/status", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ needsSetup: false }) }),
    );
    await page.goto("/docs");
    await expect(page.getByRole("heading", { name: "Planned: searchable note references with @--" })).toBeVisible();
    await expect(page.getByText(/not available in the current release/i)).toBeVisible();
  });
});
