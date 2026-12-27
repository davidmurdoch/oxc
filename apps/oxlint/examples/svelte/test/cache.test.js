import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
  statSync,
  utimesSync,
} from "node:fs";
import test from "node:test";

test("only reuse a clean, complete project with unchanged content", (t) => {
  const tmp = mkdtempSync(join(tmpdir(), "ox-snapshot-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const cwd = join(tmp, "src");
  mkdirSync(cwd);
  const adapter = fileURLToPath(new URL("../", import.meta.url));
  const config = {
    languagePlugins: [{ name: join(adapter, "index.js") }],
    categories: { correctness: "off" },
    rules: { "no-debugger": "error" },
  };
  const inputs = {
    "A.svelte.ts": "export const x=1;",
    "project.json": JSON.stringify(config),
    // A same-size edit beyond the first read buffer must invalidate the key.
    "dep.d.ts": " ".repeat(300_000) + "declare const a:1;",
    "plugin.js": "export default {};",
    "mapper.js": "export default {};",
  };
  for (const [file, text] of Object.entries(inputs)) writeFileSync(join(cwd, file), text);
  const run = (status = 0) => {
    const result = spawnSync(
      process.execPath,
      [
        join(adapter, "snapshot.js"),
        "--cache",
        join(tmp, "cache"),
        "--input",
        realpathSync(join(adapter, "node_modules")),
        "-c",
        "project.json",
        "A.svelte.ts",
      ],
      { cwd, encoding: "utf8" },
    );
    assert.equal(result.status, status, result.stderr + result.stdout);
    return JSON.parse(result.stdout);
  };
  assert.equal(run().cacheHit, undefined);
  assert.equal(run().cacheHit, true);
  for (const [file, text] of Object.entries(inputs)) {
    const path = join(cwd, file);
    const before = statSync(path);
    writeFileSync(path, file === "dep.d.ts" ? text.replace("1", "2") : text + " ");
    utimesSync(path, before.atime, before.mtime);
    assert.equal(run().cacheHit, undefined, file);
  }
  assert.equal(run().cacheHit, true);
  writeFileSync(join(cwd, "A.svelte.ts"), "debugger;");
  for (let i = 0; i < 2; i++) assert.equal(run(1).diagnostics[0].code, "eslint(no-debugger)");
});
