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

test("two jobs check all targets against the entire project and keep every finding", (t) => {
  const tmp = mkdtempSync(join(tmpdir(), "ox-jobs-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const cwd = join(tmp, "project");
  mkdirSync(cwd);
  const adapter = fileURLToPath(new URL("../", import.meta.url));
  const put = (name, text) => writeFileSync(join(cwd, name), text);
  put(
    "tsconfig.json",
    JSON.stringify({
      compilerOptions: {
        strict: true,
        target: "esnext",
        lib: ["esnext"],
        module: "esnext",
        types: [],
        skipLibCheck: true,
      },
      include: ["*.ts", "*.svelte"],
    }),
  );
  put(
    "lint.json",
    JSON.stringify({
      languagePlugins: [
        {
          name: join(adapter, "index.js"),
          options: { program: "tsconfig.json", reuseAnalysis: true },
        },
      ],
      jsPlugins: [join(adapter, "checks.js")],
      categories: { correctness: "off" },
      rules: { "checks/no-floating-promises": "error", "no-debugger": "error" },
    }),
  );
  put("dep.ts", "export const save = () => 1;");
  put("Child.svelte", '<script module lang="ts">export {save} from "./dep";</script>');
  put(
    "Page.svelte",
    '<script lang="ts">import {save} from "./Child.svelte"; save();</script><p>Hello</p>',
  );
  put("state.svelte.ts", "export const n=1;");
  const run = (jobs, status) => {
    const result = spawnSync(
      process.execPath,
      [
        join(adapter, "snapshot.js"),
        "-c",
        "lint.json",
        "--jobs",
        String(jobs),
        "--cache",
        join(tmp, "cache"),
        "--input",
        realpathSync(join(adapter, "node_modules")),
        "Page.svelte",
        "Child.svelte",
        "state.svelte.ts",
      ],
      { cwd, encoding: "utf8" },
    );
    assert.equal(result.status, status, result.stderr + result.stdout);
    const report = JSON.parse(result.stdout);
    assert.equal(report.number_of_files, 3);
    return report;
  };
  assert.equal(run(1, 0).cacheHit, undefined);
  assert.equal(run(2, 0).cacheHit, undefined);
  assert.equal(run(2, 0).cacheHit, true);
  put("dep.ts", "export const save = async () => 1;");
  put("state.svelte.ts", "debugger;");
  const issues = (report) =>
    report.diagnostics.map((d) => [d.filename, d.code, d.labels[0].span.offset]).sort();
  const actual = issues(run(2, 1));
  assert.equal(actual.length, 2);
  assert.deepEqual(actual, issues(run(1, 1)));
  assert.deepEqual(actual, issues(run(2, 1)));
});
