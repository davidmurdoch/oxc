import { root } from "./paths.ts";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { buildArchive, inputs, parserPath, recipe, tooling } from "./build.ts";

export const tools = join(root, ".cache/oxlint");
const cache = resolve(
  process.env.OXLINT_SVELTE_CACHE || join(root, ".cache/lint-forks"),
);
// Pin the published bytes to the recipe that reproduces their source trees.
// The release predates the direct fork pins and keeps its original build ID.
const release = {
  recipe: "eddb16d8dc406276f337e801beb1dfc4a4571021e5d12d617eb18c7bfc19d9f1",
  buildId:
    "linux-x64-gnu-fe442917126a7f4bbf9940329d843af5ffeac53d8c88f7d87350ae6086257312",
  url: "https://github.com/davidmurdoch/oxc/releases/download/svelte-lint-fe442917126a/tools-linux-x64.tar.gz",
  sha256: "301476ed3071ba620d57233ee951e3ec23687c104f388fcebc376ec827353215",
};
const buildId =
  recipe === release.recipe ? release.buildId : "linux-x64-gnu-" + recipe;
const archive = join(cache, buildId + ".tar.gz");
const wrappers = [
  "package.json",
  "bun.lock",
  "framework.mjs",
  "parallel.mjs",
  "svelte.mjs",
  "check-projects.ts",
  "framework.json",
  "svelte2tsx.patch",
];

function nodeRuntime() {
  if (
    process.platform !== "linux" ||
    process.arch !== "x64" ||
    !existsSync("/lib64/ld-linux-x86-64.so.2")
  )
    throw new Error(
      "The pinned lint forks currently require Linux x64 with glibc",
    );
  // bunfig's run.bun shim points "node" back at Bun.
  const node = Bun.which("node", {
    PATH: process.env.PATH?.split(delimiter)
      .filter((path) => path !== process.env.npm_node_execpath)
      .join(delimiter),
  });
  if (!node || realpathSync(node) === realpathSync(process.execPath))
    throw new Error("Install Node 24 for Oxlint");
  return node;
}

function digest(file: string) {
  return Bun.SHA256.hash(readFileSync(file), "hex");
}

const installId = inputs(
  [import.meta.path, ...wrappers.map((file) => join(tooling, file))],
  JSON.stringify([buildId, Bun.revision]),
);
const marker = "INSTALL_ID";

// Check the installed fork outputs too. An old binary copied over a
// current install must not silently change which rules are running.
function installedId(dir: string) {
  const files = [
    ...wrappers,
    "tsrs",
    "dist/oxlint.linux-x64-gnu.node",
    "node_modules/tsrs/bin/tsrs-lint",
    parserPath + "/package.json",
    ...[
      ...new Bun.Glob("{dist,examples}/**/*.js").scanSync({ cwd: dir }),
    ].sort(),
  ];
  const paths = files.map((file) => join(dir, file));
  if (!paths.every((path) => existsSync(path))) return;
  return inputs(paths, JSON.stringify([installId, files]));
}

function current() {
  const file = join(tools, marker);
  return existsSync(file) && readFileSync(file, "utf8") === installedId(tools);
}

function install(file: string, node: string, buildFrom?: string[]) {
  if (!buildFrom) {
    // The build ID identifies the source inputs. Only a separately trusted
    // SHA-256 can authenticate an archive received from another machine.
    const id = execFileSync(
      "tar",
      ["--occurrence", "-xOzf", file, "./BUILD_ID"],
      {
        encoding: "utf8",
      },
    );
    if (id !== buildId)
      throw new Error("This lint archive is for a different build");
  }
  mkdirSync(join(root, ".cache"), { recursive: true });
  using stage = mkdtempDisposableSync(join(root, ".cache/prepare-"));
  const cwd = join(stage.path, "tools");
  mkdirSync(cwd);
  for (const name of wrappers)
    copyFileSync(join(tooling, name), join(cwd, name));
  const run = (cmd: string, ...args: string[]) =>
    execFileSync(cmd, args, { cwd, stdio: "inherit" });
  run(
    process.execPath,
    "install",
    "--frozen-lockfile",
    "--ignore-scripts",
    "--omit",
    "peer",
    "--omit",
    "optional",
  );
  if (buildFrom) buildArchive(file, buildId, node, cwd, buildFrom);
  else run("tar", "-xzf", file, "--no-same-owner");
  if (existsSync(join(cwd, "node_modules/eslint")))
    throw new Error("Unexpected ESLint installation");

  // Fail before replacing a working installation, including on incompatible glibc.
  run(node, "dist/cli.js", "--version");
  run(join(cwd, "tsrs"), "--version");
  run(node, "-e", `require("./${parserPath}").parseForESLint("<p>{1+1}</p>")`);
  const id = installedId(cwd);
  if (!id) throw new Error("Incomplete lint tool installation");
  writeFileSync(join(cwd, marker), id);
  const previous = join(stage.path, "previous");
  if (existsSync(tools)) renameSync(tools, previous);
  try {
    renameSync(cwd, tools);
  } catch (error) {
    if (existsSync(previous) && !existsSync(tools)) renameSync(previous, tools);
    throw error;
  }
}

// Normal lint commands can restore a trusted local build but never start
// a Rust build or fetch source from GitHub implicitly.
let ready: string | undefined;
export function preparedNode() {
  if (ready) return ready;
  const node = nodeRuntime();
  // CI only accepts the published archive, even on an Actions cache hit.
  // Local caches can hold intentional rebuilds.
  if (process.env.CI && existsSync(archive)) verify(archive, release.sha256);
  if (!current()) {
    if (!existsSync(archive))
      throw new Error(
        "Missing or outdated lint tools. Run oxlint-svelte prepare",
      );
    install(archive, node);
  }
  ready = node;
  return node;
}

function verify(file: string, expected: string) {
  if (digest(file) !== expected)
    throw new Error("Lint archive SHA-256 mismatch");
}

function buildSources(args: string[]) {
  if (!args.length || (args.length === 3 && args[0] === "--from")) return;
  const build = args.length === 1 && args[0] === "--build";
  if (!build && (args.length !== 3 || args[0].startsWith("--")))
    throw new Error(
      "Use oxlint-svelte prepare with no arguments, --build, --from <archive> <sha256>, or <oxc> <parser> <tsrs>",
    );

  const missing = build
    ? ["git", "npx", "cargo", process.env.CMAKE || "cmake"].filter(
        (command) => !Bun.which(command),
      )
    : [];
  if (!existsSync(join(root, "node_modules/@types/node/package.json")))
    missing.push("root @types/node from bun install --frozen-lockfile");
  if (missing.length)
    throw new Error(
      `Missing lint build prerequisites (${missing.join(", ")}). Install them or use oxlint-svelte prepare --from <archive> <sha256>.`,
    );
  return build ? [] : args;
}

async function download(file: string) {
  if (recipe !== release.recipe)
    throw new Error(
      "No release for this recipe. Run oxlint-svelte prepare --build",
    );
  const response = await fetch(release.url, {
    signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok)
    throw new Error(`Lint archive download failed (HTTP ${response.status})`);
  await Bun.write(file, response);
  verify(file, release.sha256);
}

export async function prepare(args: string[]) {
  if (args.length === 1 && args[0] === "--key") {
    console.log(buildId);
    return;
  }
  if (!args.length && existsSync(archive)) {
    preparedNode();
  } else {
    const sources = buildSources(args);
    const node = nodeRuntime();
    mkdirSync(cache, { recursive: true });
    using stage = mkdtempDisposableSync(join(cache, "build-"));
    const file = join(stage.path, "bundle.tar.gz");
    if (!args.length) await download(file);
    else if (args[0] === "--from") {
      copyFileSync(args[1], file);
      verify(file, args[2]);
    }
    install(file, node, sources);
    renameSync(file, archive);
  }
  console.log(digest(archive), archive);
}
