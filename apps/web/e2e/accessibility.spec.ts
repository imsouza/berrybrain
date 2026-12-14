import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

const WCAG_TAGS = [
  "wcag2a",
  "wcag2aa",
  "wcag21a",
  "wcag21aa",
  "wcag22aa",
];

async function expectNoWcagViolations(page: Page) {
  const result = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  const violations = result.violations.map((violation) => ({
    id: violation.id,
    impact: violation.impact,
    targets: violation.nodes.map((node) => node.target),
  }));
  expect(violations, JSON.stringify(violations, null, 2)).toEqual([]);
}

test.describe("WCAG 2.2 AA automated gate", () => {
  test("landing page has no detectable WCAG A/AA violations", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expectNoWcagViolations(page);
  });

  for (const theme of ["light", "dark"]) {
    test(`each landing section is accessible in the ${theme} theme`, async ({ page }) => {
      test.slow();
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.addInitScript((value) => localStorage.setItem("bb_theme", value), theme);
      await page.goto("/");
      const stops = page.getByRole("navigation", { name: "Page sections" }).getByRole("link");
      for (let index = 0; index < 7; index += 1) {
        await stops.nth(index).click();
        await expect(stops.nth(index)).toHaveAttribute("aria-current", "step");
        await expect(page.locator(".bb-scene").nth(index).locator(".bb-scene-text")).toBeInViewport();
        await expectNoWcagViolations(page);
      }
    });
  }

  test("login page has no detectable WCAG A/AA violations", async ({ page }) => {
    await page.goto("/login");
    await expect(
      page.getByRole("heading", { name: "Sign in to this local instance." }),
    ).toBeVisible();
    await expectNoWcagViolations(page);
  });

  test("auth-loading skeleton exposes an accessible status", async ({ page }) => {
    await page.route("**/api/v1/auth/me", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      await route.fulfill({
        status: 401,
        contentType: "application/json",
        body: JSON.stringify({ detail: "Not authenticated" }),
      });
    });

    await page.goto("/");

    await expect(page.getByRole("status", { name: "Checking access" })).toBeVisible();
  });

  test("keyboard focus is visible and reduced motion disables long animation", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/");
    await page.keyboard.press("Tab");
    const focused = page.locator(":focus-visible");
    await expect(focused).toBeVisible();
    const outline = await focused.evaluate((element) =>
      getComputedStyle(element).outlineStyle,
    );
    expect(outline).not.toBe("none");
    const longAnimations = await page.evaluate(() =>
      document
        .getAnimations()
        .filter(
          (animation) => Number(animation.effect?.getTiming().duration || 0) > 100,
        )
        .length,
    );
    expect(longAnimations).toBe(0);
  });
});
