import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const source = readFileSync(new URL("../src/contexts/workspace-context.tsx", import.meta.url), "utf8");
const helpers = ["appPath", "appRoute"].map((name) => {
  const start = source.indexOf(`export function ${name}(`);
  assert.notEqual(start, -1, `${name} is missing`);
  return source.slice(start, source.indexOf("\n}", start) + 2);
}).join("\n");
const compiled = ts.transpileModule(helpers, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const { appPath, appRoute } = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString("base64")}`);

test("the address to open after login has the base path only once", () => {
  process.env.NEXT_PUBLIC_BERRYBRAIN_BASE_PATH = "/berrybrain";
  assert.equal(appPath(appRoute("/berrybrain/brain")), "/berrybrain/brain");
  assert.equal(appPath(appRoute("/brain?note=a.md")), "/berrybrain/brain?note=a.md");
  assert.equal(appPath(appRoute("/berrybrain")), "/berrybrain/");
  assert.equal(appRoute("/berrybrains/brain"), "/berrybrains/brain");
});

test("without a base path the address does not change", () => {
  process.env.NEXT_PUBLIC_BERRYBRAIN_BASE_PATH = "";
  assert.equal(appPath(appRoute("/berrybrain/brain")), "/berrybrain/brain");
  assert.equal(appPath(appRoute("/ask")), "/ask");
});
