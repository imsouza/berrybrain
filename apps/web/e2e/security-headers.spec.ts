import { expect, test } from "@playwright/test";

test("pages refuse to be framed and keep their type", async ({ request }) => {
  for (const path of ["/", "/login", "/brain"]) {
    const response = await request.get(path, { maxRedirects: 0 });
    const headers = response.headers();
    expect(headers["x-frame-options"], path).toBe("DENY");
    expect(headers["content-security-policy"], path).toContain("frame-ancestors 'none'");
    expect(headers["x-content-type-options"], path).toBe("nosniff");
    expect(headers["permissions-policy"], path).toContain("microphone=(self)");
  }
});

test("API answers keep only their own security headers", async ({ request }) => {
  const response = await request.get("/api/v1/setup/status");
  expect(response.headers()["x-frame-options"]).toBe("DENY");
});
