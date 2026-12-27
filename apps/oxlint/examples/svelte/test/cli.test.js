import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../../../dist/cli.js", import.meta.url));
const root = fileURLToPath(new URL("../", import.meta.url));

function fixture(t, files, rules, typed = false) {
  const cwd = mkdtempSync(join(root, "test-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const put = (file, text) => writeFileSync(join(cwd, file), text);
  for (const [file, text] of Object.entries(files)) put(file, text);
  put(
    "tsconfig.json",
    JSON.stringify({
      compilerOptions: {
        strict: true,
        target: "esnext",
        module: "esnext",
        moduleResolution: "bundler",
        types: ["svelte"],
        skipLibCheck: true,
      },
      include: ["**/*.ts", "**/*.svelte"],
    }),
  );
  put(
    ".oxlintrc.json",
    JSON.stringify({
      languagePlugins: [{ name: "../index.js", options: { projectService: typed } }],
      jsPlugins: ["eslint-plugin-svelte", ...(typed ? ["../checks.js"] : [])],
      plugins: ["typescript"],
      categories: { correctness: "off" },
      rules,
    }),
  );
  return {
    read: (file) => readFileSync(join(cwd, file), "utf8"),
    run(...args) {
      const result = spawnSync(
        process.execPath,
        [cli, "--threads=1", "-f", "json", ...args, ...Object.keys(files)],
        { cwd, encoding: "utf8" },
      );
      assert.ok([0, 1].includes(result.status), result.stderr + result.stdout);
      const report = JSON.parse(result.stdout);
      assert.equal(report.number_of_files, Object.keys(files).length);
      return report.diagnostics;
    },
  };
}

test("native script and expression lint, template-only file, spans, suppression", (t) => {
  const source =
    '\uFEFF<script lang="ts">const unused=42;let n=$state(1);</script>\r\n🐢<input bind:value={n}/>\r\n<!-- eslint-disable-next-line svelte/no-at-html-tags -->\r\n{@html n}\r\n<button onclick={() => {debugger; n++}}>{n == 1}</button>';
  const f = fixture(
    t,
    { "A.svelte": source, "B.svelte": "🐢{@html raw}" },
    {
      "no-unused-vars": "error",
      "prefer-const": "error",
      eqeqeq: "error",
      "no-debugger": "error",
      "svelte/no-at-html-tags": "error",
    },
  );
  const reports = f.run();
  const found = reports.map((d) => {
    const { offset, length } = d.labels[0].span;
    return [
      d.code,
      Buffer.from(f.read(d.filename))
        .subarray(offset, offset + length)
        .toString(),
    ];
  });
  assert.deepEqual(
    found.sort(),
    [
      ["eslint(eqeqeq)", "=="],
      ["eslint(no-debugger)", "debugger;"],
      ["eslint(no-unused-vars)", "unused"],
      ["svelte(no-at-html-tags)", "{@html raw}"],
    ].sort(),
  );
});

test("safe framework fix is localized and idempotent", (t) => {
  const f = fixture(
    t,
    { "Fix.svelte": '<p>🐢{"ok"}</p>' },
    { "svelte/no-useless-mustaches": "error" },
  );
  assert.equal(f.run().length, 1);
  assert.deepEqual(f.run("--fix"), []);
  assert.equal(f.read("Fix.svelte"), "<p>🐢ok</p>");
  assert.deepEqual(f.run("--fix"), []);
});

test("typed components, import policy and reactive narrowing", (t) => {
  const files = {
    "Good.svelte": `<script lang="ts">
      import "#private/public";
      let { submit }: {submit:()=>Promise<void>} = $props();
      void submit();
    </script><button onclick={()=>void submit()}>Save</button>`,
    "Bad.svelte": `<script lang="ts">
      import "#private/bad";
      let { submit }: {submit:()=>Promise<void>} = $props();
      submit();
      const value: string = JSON.parse('""');
    </script><button onclick={()=>{submit()}}>{value}</button>`,
    "state.svelte.ts": `let open=$state(false);
      export const label=$derived(open ? "Close" : "Open");
      export function toggle(){open=!open}
      Promise.resolve(1);`,
  };
  const f = fixture(
    t,
    files,
    {
      "checks/no-floating-promises": "error",
      "checks/no-unsafe-assignment": "error",
      "checks/no-unnecessary-condition": "error",
      "checks/no-restricted-imports": ["error", { patterns: [{ regex: "^#private/(?!public$)" }] }],
    },
    true,
  );
  const reports = f.run();
  assert.deepEqual(
    reports.map((d) => d.filename + " " + d.code).sort(),
    [
      "Bad.svelte checks(no-floating-promises)",
      "Bad.svelte checks(no-floating-promises)",
      "Bad.svelte checks(no-restricted-imports)",
      "Bad.svelte checks(no-unsafe-assignment)",
      "state.svelte.ts checks(no-floating-promises)",
    ].sort(),
  );
});

test("block locals cannot consume a shadowed script binding", (t) => {
  const source = `<script module lang="ts">const mod = [1]</script>
<script lang="ts">const item = 1; let {items = mod}: {items?: number[]} = $props()</script>
{#each items as item (item)}<span title={item == 1 ? "one":"other"}>{item}</span>{/each}`;
  const f = fixture(
    t,
    { "App.svelte": source },
    { "no-unused-vars": "error", eqeqeq: "error", "prefer-const": "error" },
  );
  const reports = f.run();
  assert.deepEqual(reports.map((d) => d.code).sort(), ["eslint(eqeqeq)", "eslint(no-unused-vars)"]);
  assert.match(reports.find((d) => d.code === "eslint(no-unused-vars)").message, /item/);
});

test("markup directives cover template expressions without suppressing siblings", (t) => {
  const f = fixture(
    t,
    { "NoScript.svelte": "<!-- eslint-disable-next-line eqeqeq -->\n{a == 1}\n{b == 2}" },
    { eqeqeq: "error" },
  );
  const reports = f.run();
  assert.deepEqual(
    reports.map((d) => [d.code, d.labels[0].span.line]),
    [["eslint(eqeqeq)", 3]],
  );
});
