import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";

const source = readFileSync(new URL("../src/lib/dates.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
const { serverTime, timeAgo } = await import(`data:text/javascript,${encodeURIComponent(outputText)}`);

test("a time without a zone is UTC", () => {
  assert.equal(serverTime("2026-12-14T23:39:11"), Date.UTC(2026, 11, 14, 23, 39, 11));
  assert.equal(serverTime("2026-12-14T23:39:11.250"), Date.UTC(2026, 11, 14, 23, 39, 11, 250));
});

test("a time with a zone keeps it", () => {
  assert.equal(serverTime("2026-12-14T23:39:11Z"), Date.UTC(2026, 11, 14, 23, 39, 11));
  assert.equal(serverTime("2026-12-14T20:39:11-03:00"), Date.UTC(2026, 11, 14, 23, 39, 11));
});

test("a missing time is not a number", () => {
  assert.ok(Number.isNaN(serverTime(null)));
  assert.ok(Number.isNaN(serverTime("")));
});

test("recent times are said in words", () => {
  const now = Date.UTC(2026, 11, 14, 12, 0, 0);
  assert.equal(timeAgo(now - 20_000, now), "now");
  assert.equal(timeAgo(now - 5 * 60_000, now), "5 min ago");
  assert.equal(timeAgo(now - 3 * 3_600_000, now), "3 h ago");
  assert.equal(timeAgo(now - 30 * 3_600_000, now), "yesterday");
});
