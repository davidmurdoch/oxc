import { mapperInputs } from "./mapper.js";
// A single successful CLI invocation is the unit of reuse. No per-file
// hits: changing one exported type can invalidate any consumer.
import { createHash, randomUUID } from "node:crypto";
import {
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  statSync,
  writeFileSync,
  mkdirSync,
  renameSync,
} from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { availableParallelism, homedir } from "node:os";
import { Worker } from "node:worker_threads";
import { parseArgs } from "node:util";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";

const adapter = dirname(fileURLToPath(import.meta.url));
const dist = resolve(adapter, "../../dist");
const cli = join(dist, "cli.js");
const cwd = process.cwd();
const { values, positionals: files } = parseArgs({
  allowPositionals: true,
  options: {
    config: { type: "string", short: "c" },
    input: { type: "string", multiple: true, default: [] },
    "type-aware": { type: "boolean" },
    "run-external-code": { type: "boolean" },
    cache: { type: "string" },
    jobs: { type: "string", default: "1" },
  },
});
if (
  !values.config ||
  !files.length ||
  files.some((file) => file.startsWith("-") || !statSync(file).isFile())
)
  throw new Error("Pass -c CONFIG and an explicit list of files");
const flags = ["--threads=2", "-c", values.config, "-f", "json"];
for (const flag of ["type-aware", "run-external-code"]) if (values[flag]) flags.push("--" + flag);
if (!["1", "2"].includes(values.jobs)) throw new Error("Use --jobs 1 or --jobs 2");
const parallel = values.jobs === "2" && files.length > 1;
const env = Object.entries(process.env).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
const invocation = JSON.stringify([
  process.version,
  process.platform,
  process.arch,
  process.execArgv,
  cwd,
  [cli, ...flags, "--", ...files],
  values.jobs,
  env,
]);
const roots = [cwd, adapter, dist, process.execPath, values.config, ...values.input];
for (const key of ["TSRS_BINARY", "OXLINT_TSGOLINT_PATH"])
  if (process.env[key]) roots.push(process.env[key]);
const cache = resolve(
  values.cache ??
    join(homedir(), ".cache", "oxlint-svelte", createHash("sha256").update(cwd).digest("hex")),
);
const within = (root, file) => root === file || file.startsWith(root + sep);
const canon = roots.map((root) => realpathSync(root));
if (canon.some((root) => within(root, cache)))
  throw new Error("Store the result cache outside input trees");
if (files.some((f) => !canon.some((root) => within(root, realpathSync(f)))))
  throw new Error("Input file outside the project and declared roots");

// The manifest records each canonical file once, in deterministic order.
// Workers hash only contents. Bind the shard count and order to the key
// so no path can be confused with another, even on a different machine.
function hashFiles(paths) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./hash-files.js", import.meta.url), { workerData: paths });
    let digest;
    worker.once("message", (value) => {
      digest = value;
    });
    worker.once("error", reject);
    worker.once("exit", (code) => {
      if (code || !digest) reject(new Error("Snapshot worker failed"));
      else resolve(digest);
    });
  });
}

async function fingerprint() {
  const hash = createHash("sha256").update(invocation);
  const seen = new Set();
  const shards = Array.from({ length: Math.min(4, availableParallelism()) }, () => []);
  let count = 0;
  function visit(path, kind) {
    if (seen.has(path)) return;
    seen.add(path);
    hash.update(JSON.stringify(path));
    if (kind.isSymbolicLink()) {
      hash.update("L" + JSON.stringify(readlinkSync(path)));
      let target;
      try {
        target = realpathSync.native(path);
      } catch (error) {
        if (error.code === "ENOENT") return;
        throw error;
      }
      if (!canon.some((root) => within(root, target)))
        throw new Error("Declare external symlink destination with --input: " + target);
      return;
    }
    if (kind.isDirectory()) {
      hash.update("D");
      const children = readdirSync(path, { withFileTypes: true }).sort((a, b) =>
        a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
      );
      for (const child of children) visit(join(path, child.name), child);
      return;
    }
    if (!kind.isFile()) throw new Error("Non-file in snapshot: " + path);
    hash.update("F");
    shards[count++ % shards.length].push(path);
  }
  for (const root of canon) visit(root, statSync(root));
  hash.update("contents:" + shards.length);
  for (const digest of await Promise.all(shards.map(hashFiles))) hash.update(digest);
  return hash.digest("hex");
}

// Cache only closed, explicit projects. Static plugin paths must be covered
// even if they point outside the project and have no link inside it.
const config = JSON.parse(readFileSync(values.config, "utf8"));
if (config.extends?.length) throw new Error("Flatten the config before caching");
for (const plugin of [...(config.jsPlugins ?? []), ...(config.languagePlugins ?? [])]) {
  const path = typeof plugin === "string" ? plugin : plugin.name;
  if (path.startsWith(".") || path.startsWith("/")) {
    const resolved = realpathSync(resolve(dirname(values.config), path));
    if (!canon.some((root) => within(root, resolved)))
      throw new Error("Declare external plugin with --input: " + resolved);
  } else if (
    !canon.some((root) =>
      within(root, realpathSync(resolve(dirname(values.config), "node_modules", path))),
    )
  ) {
    throw new Error("Undeclared plugin package: " + path);
  }
  const { program, mapperProject } = plugin.options ?? {};
  const projects = mapperProject ? mapperInputs(mapperProject) : [];
  if (program) projects.push(program);
  for (const input of projects) {
    const path = realpathSync(input);
    if (!canon.some((root) => within(root, path)))
      throw new Error("Undeclared project input: " + path);
  }
}
if (values["type-aware"] && (!process.env.TSRS_BINARY || !process.env.OXLINT_TSGOLINT_PATH))
  throw new Error("Pin TSRS_BINARY and OXLINT_TSGOLINT_PATH before caching typed lint");
// Only split file-local rules. Both processes still load the complete
// immutable project. The caller must check custom rule behavior.
if (
  parallel &&
  (values["type-aware"] ||
    values["run-external-code"] ||
    config.languagePlugins?.length !== 1 ||
    !config.languagePlugins[0].options?.program ||
    config.languagePlugins[0].options.mapperProject ||
    files.some((file) => !/\.svelte(?:\.[jt]s)?$/.test(file)))
)
  throw new Error("Two jobs require a single JS typed Svelte project");

function run(paths) {
  const args = [...process.execArgv, cli, ...flags, "--", ...paths];
  return new Promise((resolve, reject) => {
    execFile(process.execPath, args, { maxBuffer: 128 * 1024 * 1024 }, (error, stdout, stderr) => {
      process.stderr.write(stderr);
      if (error && error.code !== 1) return reject(error);
      resolve({ stdout, stderr, status: error?.code ?? 0 });
    });
  });
}

async function lint() {
  if (!parallel) return run(files);
  const start = performance.now();
  // Alternate in descending size order, balancing file count and bytes.
  const groups = [[], []];
  const entries = files.map((file) => ({ file, size: statSync(file).size }));
  entries.sort((a, b) => b.size - a.size);
  entries.forEach(({ file }, i) => groups[i % 2].push(file));
  const results = await Promise.all(groups.map(run));
  const reports = results.map(({ stdout }) => JSON.parse(stdout));
  if (
    reports.some(
      (r, i) =>
        r.number_of_files !== groups[i].length ||
        r.number_of_rules !== reports[0].number_of_rules ||
        !Array.isArray(r.diagnostics),
    )
  ) {
    throw new Error("Inconsistent Oxlint reports, retry with one job");
  }
  return {
    status: Math.max(...results.map((r) => r.status)),
    stderr: results.some((r) => r.stderr),
    stdout:
      JSON.stringify({
        diagnostics: reports.flatMap((r) => r.diagnostics),
        number_of_files: files.length,
        number_of_rules: reports[0].number_of_rules,
        threads_count: reports[0].threads_count + reports[1].threads_count,
        start_time: (performance.now() - start) / 1000,
      }) + "\n",
  };
}

const before = await fingerprint();
let saved;
try {
  saved = JSON.parse(readFileSync(cache, "utf8"));
} catch (error) {
  if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
}
if (
  saved?.key === before &&
  saved.report?.number_of_files === files.length &&
  saved.report?.diagnostics?.length === 0
) {
  console.log(JSON.stringify({ ...saved.report, cacheHit: true }));
} else {
  const result = await lint();
  process.stdout.write(result.stdout);
  process.exitCode = result.status ?? 1;
  if (result.status === 0 && !result.stderr) {
    const report = JSON.parse(result.stdout);
    if (
      report.number_of_files === files.length &&
      report.diagnostics.length === 0 &&
      before === (await fingerprint())
    ) {
      mkdirSync(dirname(cache), { recursive: true, mode: 0o700 });
      const temp = cache + "." + randomUUID();
      writeFileSync(
        temp,
        JSON.stringify({
          key: before,
          report: {
            number_of_files: report.number_of_files,
            number_of_rules: report.number_of_rules,
            diagnostics: [],
          },
        }),
        { flag: "wx", mode: 0o600 },
      );
      renameSync(temp, cache);
    }
  }
}
