import { fingerprint, selectFiles } from "./cache.ts";
import { lintRuntime, tools } from "./runtime.ts";
import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  readFileSync,
  renameSync,
  statSync,
  utimesSync,
  mkdirSync,
  writeFileSync,
  mkdtempDisposableSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const root = import.meta.dir;
function check(cwd: string, ...args: string[]) {
  return Bun.spawnSync(
    [
      process.execPath,
      join(root, "cli.ts"),
      "check",
      "--config",
      join(cwd, "../settings.ts"),
      ...args,
    ],
    { cwd },
  );
}
function put(cwd: string, file: string, source: string) {
  const path = join(cwd, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, source);
}

function webProject(cwd: string, references: { path: string }[] = []) {
  mkdirSync(join(cwd, "app/node_modules"), { recursive: true });
  // The Svelte rules resolve TypeScript from the consumer before they
  // can consult parser services. Make this fixture exercise that boundary.
  for (const dependency of ["svelte", "typescript"])
    symlinkSync(
      join(tools, "node_modules", dependency),
      join(cwd, "app/node_modules", dependency),
      "dir",
    );
  put(
    cwd,
    "app/tsconfig.json",
    JSON.stringify({
      contentMappers: [
        {
          package: join(tools, "node_modules/@sveltejs/ts-content-mapper"),
          include: ["src/**/*"],
          extensions: [".svelte"],
        },
      ],
      compilerOptions: {
        strict: true,
        lib: ["ESNext", "DOM", "DOM.Iterable"],
        skipLibCheck: true,
        types: ["svelte"],
        target: "esnext",
        module: "esnext",
        moduleResolution: "bundler",
      },
      include: ["src/**/*.svelte", "src/**/*.ts"],
      exclude: ["src/service-worker/**"],
      references,
    }),
  );
}

test("native project checks use source types, including mapped Kit and Svelte diagnostics", () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "oxlint-check-"));
  const cwd = temp.path;
  webProject(cwd, [{ path: "../shared" }]);
  put(
    cwd,
    "shared/tsconfig.json",
    JSON.stringify({
      compilerOptions: {
        composite: true,
        module: "esnext",
        moduleResolution: "bundler",
        outDir: "dist",
      },
      include: ["lib.ts"],
    }),
  );
  put(cwd, "shared/lib.ts", "export const value=42;");
  const stale = "shared/dist/lib.d.ts";
  const previous = "export declare const value:string;";
  put(cwd, stale, previous);
  const src = "app/src/";
  put(cwd, src + "types.ts", "export type Foo = string;");
  put(
    cwd,
    src + "Child.svelte",
    `<script lang="ts">
 export type {Foo} from "./types";
 let {age}: {age:number}=$props();
</script>
<p>{age.toFixed()}</p>`,
  );
  put(cwd, src + "Empty.svelte", "");
  put(
    cwd,
    src + "Consumer.svelte",
    `<script lang="ts">
 import Missing from "./Missing.svelte";
 import Child from "./Child.svelte";
 import {value} from "../../shared/lib";
 const invalid:string=value;
</script>
🙃<Child age="bad" />
<Missing/>`,
  );
  put(
    cwd,
    src + "Missing.ts",
    'import X from "./Missing.svelte"; console.log(X);',
  );
  put(
    cwd,
    src + "Runes.svelte.ts",
    "let n=$state(1); export const label:string=n;",
  );
  put(
    cwd,
    src + "routes/+page.ts",
    'export const ssr = 42; export const bad: number = "hi";',
  );
  const { node, env } = lintRuntime();
  const result = Bun.spawnSync(
    [node, join(tools, "check-projects.ts"), "app"],
    { cwd, env },
  );
  const errors = result.stderr.toString();
  expect(result.exitCode, errors).toBe(1);
  expect(
    errors
      .split("\n")
      .filter(Boolean)
      .map((line) => line.split(": error ")[0]),
  ).toEqual([
    src + "Consumer.svelte(2,22)",
    src + "Consumer.svelte(5,8)",
    src + "Consumer.svelte(7,10)",
    src + "Missing.ts(1,15)",
    src + "Runes.svelte.ts(1,31)",
    src + "routes/+page.ts(1,14)",
    src + "routes/+page.ts(1,37)",
  ]);
  expect(readFileSync(join(cwd, stale), "utf8")).toBe(previous);
}, 30000);

function lintProject(parent: string) {
  const cwd = join(parent, "checkout");
  const settings = join(parent, "settings.ts");
  put(
    parent,
    "settings.ts",
    'export default {app:"app",roots:["app/"],format:"format"};',
  );
  mkdirSync(join(parent, ".cache"));
  symlinkSync(tools, join(parent, ".cache/oxlint"), "dir");
  webProject(cwd);
  return { cwd, settings };
}
test("typed lint catches a changed producer, template callbacks and independent unsafe assignments", () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "oxlint-types-"));
  const { cwd } = lintProject(temp.path);
  const consumer = "app/src/Consumer.svelte";
  const producer = "app/src/producer.ts";
  const story = "app/.storybook/main.ts";
  put(cwd, story, "Promise.resolve();");
  put(cwd, producer, "export function save() {}");
  put(
    cwd,
    consumer,
    `<script lang="ts">
 import type {Component} from "svelte";
 import {save} from "./producer";
 let {name,Button}: {name:string; Button:Component<{onClick:()=>void}>}=$props();
</script>
😀 <Button onClick={save} />{name}`,
  );
  const initial = check(cwd, consumer);
  expect(
    initial.exitCode,
    initial.stdout.toString() + initial.stderr.toString(),
  ).toBe(0);
  put(cwd, producer, "export function save() {return Promise.resolve()}");
  const events = "app/src/Events.svelte";
  const runes = "app/src/actions.svelte.ts";
  const helper = "app/src/helper.ts";
  put(
    cwd,
    "app/src/Service.svelte",
    '<script module lang="ts">export {save} from "./producer";</script>',
  );
  put(
    cwd,
    helper,
    `import { save } from "./Service.svelte";
export const discard = () => void save();
export function forget(work: PromiseLike<void>) { void work; }
export const handled = () => save().catch(reportError);`,
  );
  put(
    cwd,
    events,
    `<script lang="ts">
 import type {Component} from "svelte";
 import {save} from "./producer";
 let {Button,Receiver}: {Button:Component<{onClick:()=>void}>; Receiver:Component<{onClick:()=>Promise<void>}>}=$props();
 const attrs = {onClick: save};
 function handled() { save().catch(reportError); }
</script>
😀 <button onclick={save}>Save</button>
<button onclick={() => { return void save(); }}>Discard</button>
<Button {...attrs} />
<Button {...attrs} onClick={handled} />
<Receiver {...attrs} />
<button onclick={handled}>Handled</button>`,
  );
  put(
    cwd,
    runes,
    `import { save } from "./producer";
const api = $state<{save: typeof save} | undefined>(undefined);
export function start() { return [1, void save(), 2]; }
export function stop() { return void api?.save().catch(reportError); }`,
  );
  put(
    cwd,
    "app/src/Bad.svelte",
    '<script lang="ts">let {name}:{name:string; unused:number}=$props(); const value:string=JSON.parse(name)</script>{@html value}',
  );
  const files = [
    "./" + consumer,
    events,
    runes,
    helper,
    resolve(cwd, story),
    "app/src/Bad.svelte",
  ];
  const result = check(cwd, "--jobs", "1", ...files);
  const output = result.stdout.toString();
  expect(result.exitCode, result.stderr.toString()).toBe(1);
  const parallel = check(cwd, "--jobs", "2", ...files);
  expect(parallel.exitCode, parallel.stderr.toString()).toBe(1);
  expect(parallel.stdout.toString()).toBe(output);
  expect(output).toContain(
    consumer + ":6:21 error typescript(no-misused-promises)",
  );
  const problems = (file: string, rule: string) =>
    output
      .split("\n")
      .filter(
        (line) =>
          line.startsWith(file + ":") && line.includes(`typescript(${rule})`),
      )
      .map((line) => line.slice(file.length + 1).split(" ")[0])
      .toSorted((a, b) => a.localeCompare(b, "en", { numeric: true }));
  expect(problems(events, "no-misused-promises")).toEqual(["8:21", "10:13"]);
  expect(problems(events, "no-floating-promises")).toEqual(["9:38"]);
  expect(problems(runes, "no-floating-promises")).toEqual(["3:43"]);
  expect(problems(helper, "no-floating-promises")).toEqual(["2:35", "3:56"]);
  // A TS-only check skips the framework plugin. It must still follow
  // Svelte imports and flag the same dropped promises.
  const plain = check(cwd, helper);
  expect(plain.exitCode, plain.stderr.toString()).toBe(1);
  const helperFindings = (text: string) =>
    text.split("\n").filter((line) => line.startsWith(helper + ":"));
  expect(helperFindings(plain.stdout.toString())).toEqual(
    helperFindings(output),
  );
  expect(problems(story, "no-floating-promises")).toHaveLength(1);
  expect(output).toContain("svelte(no-at-html-tags)");
  expect(output).toContain("svelte(no-unused-props) 'unused'");
  expect(
    output.match(/typescript\(no-unsafe-assignment\)/g),
    output,
  ).toHaveLength(1);
}, 60000);

test("a scoped check sees new globals in unselected components, runes and TS modules", () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "oxlint-scope-"));
  const { cwd, settings } = lintProject(temp.path);
  // Resolve the fixture's shared dependencies from its parent. The checkout
  // itself must have no external symlinks for diagnostic replay.
  renameSync(join(cwd, "app/node_modules"), join(temp.path, "node_modules"));
  execFileSync("git", ["init", "--quiet", cwd]);
  put(cwd, ".gitignore", ".cache/\ntmp/\n");
  mkdirSync(join(cwd, ".cache/oxlint"), { recursive: true });
  const cache = join(cwd, ".cache/lint-fast");
  mkdirSync(cache);
  const consumer = "app/src/Consumer.svelte";
  const modules = [
    "app/src/Side.svelte",
    "app/src/Extra.svelte.ts",
    "app/src/service-worker/Imported.svelte.ts",
    "app/src/Other.ts",
  ];
  put(
    cwd,
    "app/src/Ambient.ts",
    "export {}; declare global { interface AppContract { visible: string; } }",
  );
  put(
    cwd,
    consumer,
    `<script lang="ts">
 type Props = "extra" extends keyof AppContract ? {visible: string; unused: number} : {visible: string};
 let {visible}: Props = $props();
</script>{visible}`,
  );
  put(
    cwd,
    "app/src/Importer.ts",
    'import "./service-worker/Imported.svelte.js";',
  );
  const writeModule = (file: string, text: string) =>
    put(
      cwd,
      file,
      file.endsWith(".svelte")
        ? `<script module lang="ts">${text}</script>`
        : text,
    );
  const initial = "export const marker=42;";
  for (const file of modules) writeModule(file, initial);
  put(
    cwd,
    "seed.ts",
    `import {check, present} from ${JSON.stringify(join(root, "check.ts"))};
import {fingerprint, saveResult} from ${JSON.stringify(join(root, "cache.ts"))};
import {lintRuntime} from ${JSON.stringify(join(root, "runtime.ts"))};
const cache = ${JSON.stringify(cache)};
const result = await check((await import(${JSON.stringify(settings)})).default,["--jobs", "1"], cache);
saveResult(cache, result, await fingerprint(process.cwd(), lintRuntime().node,"app"));
present(result);`,
  );
  const full = Bun.spawnSync(
    [process.execPath, "seed.ts", "check", "--config", settings],
    { cwd },
  );
  expect(full.exitCode, full.stdout.toString() + full.stderr.toString()).toBe(
    0,
  );
  const unchanged = check(cwd, consumer);
  expect(unchanged.exitCode, unchanged.stderr.toString()).toBe(0);
  expect(unchanged.stdout.toString()).toContain("Replaying diagnostics");
  // Edit one file at a time. A full rebuild for the imported dependency
  // could otherwise mask a missed change to a project root.
  const extra =
    "declare global { interface AppContract { extra: string; } } " + initial;
  let expected: string | undefined;
  for (const file of modules) {
    writeModule(file, extra);
    const changed = check(cwd, consumer);
    expect(changed.exitCode, changed.stderr.toString() || file).toBe(1);
    expected ??= check(cwd, "--no-cache", consumer).stdout.toString();
    expect(changed.stdout.toString(), file).toBe(expected);
    writeModule(file, initial);
  }
  expect(expected).toContain("svelte(no-unused-props)");
}, 120000);

test("scoped replay returns only known owners and never reuses an incomplete result", () => {
  const finding = { filename: "a.svelte", error: true, message: "error" };
  const warning = { filename: "b.ts", error: false, message: "warning" };
  const result = {
    files: ["a.svelte", "b.ts", "empty.ts"],
    findings: [finding, warning, finding],
    typed: true,
    rules: 85,
  };
  expect(selectFiles(result, ["a.svelte"])?.findings).toEqual([
    finding,
    finding,
  ]);
  expect(selectFiles(result, ["b.ts", "empty.ts"])?.findings).toEqual([
    warning,
  ]);
  expect(selectFiles(result, ["empty.ts"])?.findings).toEqual([]);
  expect(selectFiles(result, ["unknown.ts"])).toBeUndefined();
  expect(selectFiles({ ...result, typed: false }, ["b.ts"])).toBeUndefined();
  expect(
    selectFiles({ ...result, files: ["a.svelte"] }, ["a.svelte"]),
  ).toBeUndefined();
});

test("replay validates contents, generated types and symlink targets", async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "lint-cache-"));
  const cwd = temp.path;
  expect(Bun.spawnSync(["git", "init", "--quiet", cwd]).exitCode).toBe(0);
  put(cwd, ".gitignore", "node_modules/\n.svelte-kit/\n.cache/\ntmp/\n");
  const vendor = "app/node_modules/vendor/pkg.js";
  const dependencies = [
    "src/app.ts",
    "tsconfig.json",
    vendor,
    ".cache/oxlint/examples/svelte/plugin.js",
    ".cache/oxlint/node_modules/svelte2tsx/index.js",
  ];
  const hash = () => fingerprint(cwd, lintRuntime().node, "app");
  const sources = [
    "app/src/Example.svelte",
    "app/src/Example.svelte.ts",
    "app/src/dependency.ts",
  ];
  const files = [...sources, ...dependencies];
  // The vendor edit straddles a read boundary and keeps the same file size.
  const writeInput = (file: string, value: string) =>
    put(cwd, file, file === vendor ? value.padStart(1024 * 1024 + 1) : value);
  for (const file of files) writeInput(file, "before");
  const baseline = await hash();
  const original = {
    CODEX_TOOL_CALL_ID: process.env.CODEX_TOOL_CALL_ID,
    SHLVL: process.env.SHLVL,
    _: process.env._,
    NODE_ENV: process.env.NODE_ENV,
  };
  try {
    process.env.CODEX_TOOL_CALL_ID = "another-lint-invocation";
    process.env.SHLVL = original.SHLVL === "2" ? "1" : "2";
    process.env._ = "another-launcher";
    expect(await hash()).toEqual(baseline);
    const { env } = lintRuntime();
    expect(env.CODEX_TOOL_CALL_ID).toBeUndefined();
    expect(env.SHLVL).toBeUndefined();
    expect(env._).toBeUndefined();
    process.env.NODE_ENV =
      original.NODE_ENV === "production" ? "development" : "production";
    const changed = await hash();
    expect(changed.key).not.toBe(baseline.key);
    expect(changed.project).not.toBe(baseline.project);
  } finally {
    for (const [name, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
  for (const file of files) {
    const path = join(cwd, file);
    const before = statSync(path);
    writeInput(file, "after!");
    utimesSync(path, before.atime, before.mtime);
    const changed = await hash();
    if (sources.includes(file)) {
      expect(changed.project, file).toBe(baseline.project);
      expect(changed.web[file], file).not.toBe(baseline.web[file]);
    } else expect(changed.project, file).not.toBe(baseline.project);
    expect(changed.key, file).not.toBe(baseline.key);
    writeInput(file, "before");
  }
  put(cwd, "tmp/other.ts", "unrelated");
  put(cwd, ".cache/lint-fast/report.json", "{}");
  expect(await hash()).toEqual(baseline);
  put(cwd, "app/node_modules/$app/types/index.d.ts", "initial");
  put(cwd, "app/.svelte-kit/types/routes.d.ts", "generated");
  const generated = await hash();
  expect(generated.inputs).toBe(baseline.inputs);
  expect(generated.project).not.toBe(baseline.project);
  expect(generated.key).not.toBe(baseline.key);
  put(cwd, "app/node_modules/$app/types/index.d.ts", "rebuilt");
  expect((await hash()).key).not.toBe(generated.key);
  symlinkSync("../tmp/other.ts", join(cwd, "src/escape.ts"));
  await expect(hash()).rejects.toThrow("Unchecked link");
}, 30000);

function lintCheckout(dir: string, env: NodeJS.ProcessEnv = {}) {
  const setup = "install.ts";
  for (const file of [setup, "build.ts", "paths.ts"])
    copyFileSync(join(root, file), join(dir, file));
  cpSync(join(root, "runtime"), join(dir, "runtime"), {
    recursive: true,
  });
  const run = (...args: string[]) =>
    Bun.spawnSync([process.execPath, "--no-env-file", ...args], {
      cwd: dir,
      env: { ...process.env, ...env, OXLINT_SVELTE_CACHE: join(dir, "cache") },
    });
  return {
    prepare: (...args: string[]) =>
      run(
        "-e",
        `import {prepare} from "./${setup}"; await prepare(${JSON.stringify(args)})`,
      ),
    runtime: () =>
      run("-e", `import {preparedNode} from "./${setup}"; preparedNode()`),
  };
}

test("only fork changes rebuild native tools and changed adapters invalidate installed tools", () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "lint-checkout-"));
  const cwd = temp.path;
  const { prepare, runtime } = lintCheckout(cwd);
  mkdirSync(join(cwd, ".cache"));
  symlinkSync(tools, join(cwd, ".cache/oxlint"), "dir");
  const key = () => {
    const run = prepare("--key");
    expect(run.exitCode, run.stderr.toString()).toBe(0);
    return run.stdout.toString();
  };
  const original = key();
  put(cwd, "package.json", '{"private":true}');
  put(cwd, "bun.lock", "{}");
  expect(runtime().exitCode).toBe(0);
  put(cwd, "runtime/framework.mjs", "export default {};");
  expect(key()).toBe(original);
  expect(runtime().stderr.toString()).toContain("oxlint-svelte prepare");
  put(
    cwd,
    "runtime/package.json",
    JSON.stringify({ dependencies: { typescript: "0.0.0" } }),
  );
  expect(key()).not.toBe(original);
}, 30000);

test("missing build prerequisites are reported together with the archive option", () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "lint-prereqs-"));
  const { prepare } = lintCheckout(temp.path, { PATH: "", CMAKE: "cmake" });
  const run = prepare("--build");
  expect(run.exitCode).not.toBe(0);
  expect(run.stderr.toString()).toContain("cmake");
  expect(run.stderr.toString()).toContain("bun install --frozen-lockfile");
  expect(run.stderr.toString()).toContain("--from");
});

test("an unverified or incompatible archive cannot replace a working installation", () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "lint-import-"));
  const cwd = temp.path;
  const { prepare } = lintCheckout(cwd);
  put(cwd, ".cache/oxlint/tsrs", "working");
  put(cwd, "BUILD_ID", "different build");
  const file = join(cwd, "bundle.tar.gz");
  execFileSync("tar", ["-czf", file, "./BUILD_ID"], { cwd });
  const digest = Bun.SHA256.hash(readFileSync(file), "hex");
  for (const [sha, reason] of [
    ["0".repeat(64), "SHA-256"],
    [digest, "different build"],
  ]) {
    const run = prepare("--from", file, sha);
    expect(run.exitCode).not.toBe(0);
    expect(run.stderr.toString()).toContain(reason);
    expect(readFileSync(join(cwd, ".cache/oxlint/tsrs"), "utf8")).toBe(
      "working",
    );
  }
}, 30000);

test("CI authenticates restored lint archives before extracting them", () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "lint-ci-"));
  const { prepare, runtime } = lintCheckout(temp.path, { CI: "true" });
  const key = prepare("--key").stdout.toString().trim();
  put(temp.path, `cache/${key}.tar.gz`, "corrupt download");
  const run = prepare();
  expect(run.exitCode).not.toBe(0);
  expect(run.stderr.toString()).toContain("SHA-256");
  expect(runtime().stderr.toString()).toContain("SHA-256");
});
