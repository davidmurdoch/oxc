import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mapperInputs } from "../mapper.js";

test("check the version seen by mapper helpers, including nested installations", (t) => {
  const root = mkdtempSync(join(tmpdir(), "svelte-resolution-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const config = join(root, "tsconfig.json");
  writeFileSync(config, "{}");
  function mockPackage(base, name, version) {
    const dir = join(base, "node_modules", name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name, version }));
    return dir;
  }
  mockPackage(root, "svelte", "5.63.0");
  const mapper = mockPackage(root, "@sveltejs/ts-content-mapper", "0.2.2");
  mockPackage(mapper, "svelte2tsx", "0.7.68");
  assert.doesNotThrow(() => mapperInputs(config));
  const nested = join(root, "transitive");
  const fileName = join(nested, "node_modules", "svelte", "types", "index.d.ts");
  const program = { getSourceFiles: () => [{ fileName }] };
  mockPackage(nested, "svelte", "5.62.0");
  assert.doesNotThrow(() => mapperInputs(config));
  assert.throws(() => mapperInputs(config, program), /Svelte type versions differ/);
  mockPackage(nested, "svelte", "5.63.0");
  assert.doesNotThrow(() => mapperInputs(config, program));
  // Resolve a fresh project path to avoid the Node package resolution cache.
  const other = join(root, "other");
  mockPackage(other, "svelte", "5.62.0");
  const local = mockPackage(other, "@sveltejs/ts-content-mapper", "0.2.2");
  const copy = mockPackage(local, "svelte2tsx", "0.7.68");
  mockPackage(copy, "svelte", "5.63.0");
  assert.throws(() => mapperInputs(join(other, "tsconfig.json")), /Svelte type versions differ/);
});
