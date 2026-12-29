import { dependencies } from "./runtime/package.json";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";

const forks = [
  {
    name: "oxc",
    commit: "46aca6ec97cc17fce37f91a7f4be80f28b2daf62",
    tree: "9ecaa3e814324f74bf2d612af774f051d585fa2c",
  },
  {
    name: "svelte-eslint-parser",
    commit: "e3ffadc11f955d2dee5a5739ae49718704fc941c",
    tree: "10e105a701cf0d0a80d8053049f4ceed42b89739",
  },
  {
    name: "tsrs",
    commit: "b1a16be71e1be783038f69e04b78ce47822ffb88",
    tree: "0bdc70d71dfc39fa48bfa8e23aa771f6880bf587",
  },
];

export const tooling = join(import.meta.dir, "runtime");

// Only changes to the public forks or their build recipe require Rust.
export function inputs(files: string[], version = "") {
  const key = new Bun.SHA256().update(version);
  for (const file of files) key.update(Bun.SHA256.hash(readFileSync(file)));
  return key.digest("hex");
}
export const recipe = inputs([import.meta.path], dependencies.typescript);
export const parserPath = "examples/svelte/node_modules/svelte-eslint-parser";

function compile(cwd: string, node: string, name: string) {
  // bunfig's run.bun shim must not intercept pnpm or the Oxc bundler.
  const env = {
    ...process.env,
    PATH: dirname(node) + delimiter + process.env.PATH,
    CARGO_TARGET_DIR: join(cwd, "target"),
    pnpm_config_verify_deps_before_run: "false",
  };
  const run = (cmd: string, ...args: string[]) =>
    execFileSync(cmd, args, { cwd, env, stdio: "inherit" });
  if (name === "oxc") {
    const pnpm = (...args: string[]) =>
      run("npx", "--yes", "pnpm@12.7.0", ...args);
    pnpm(
      "--filter",
      "oxlint-app...",
      "install",
      "--ignore-scripts",
      "--frozen-lockfile",
    );
    run("cargo", "build", "--release", "--locked", "-p", "oxlint", "--lib");
    pnpm("--dir", "apps/oxlint", "run", "build-js");
  } else if (name === "tsrs") {
    run("cargo", "build", "--release", "--locked", "-p", "tsrs_cli");
  }
}

// Package only public fork code, binaries and notices. Keep application
// dependencies, configs, component mappings and reports out of shared caches.
export function buildArchive(
  archive: string,
  buildId: string,
  node: string,
  out: string,
  clones: string[],
) {
  writeFileSync(join(out, "BUILD_ID"), buildId);
  for (const [i, { name, commit, tree }] of forks.entries()) {
    using temp = mkdtempDisposableSync(join(tmpdir(), "oxlint-" + name + "-"));
    const cwd = clones[i] ? resolve(clones[i]) : temp.path;
    const git = (...args: string[]) => execFileSync("git", args, { cwd });
    if (!clones.length) {
      git("init", "--quiet");
      git(
        "fetch",
        "--quiet",
        "--depth=1",
        `https://github.com/davidmurdoch/${name}.git`,
        commit,
      );
      git("checkout", "--quiet", "--detach", commit);
    }
    if (
      git("write-tree").toString().trim() !== tree ||
      git("diff", "--name-only").length
    )
      throw new Error("Unexpected fork contents at " + cwd);
    if (!clones.length) compile(cwd, node, name);

    const extract = (dir: string, ...paths: string[]) => {
      const dest = join(out, dir);
      mkdirSync(dest, { recursive: true });
      execFileSync("tar", ["-xf", "-", "-C", dest], {
        input: git("archive", tree, ...paths),
      });
    };
    const licenses = "licenses/" + name;
    if (name === "oxc") {
      extract(licenses, "LICENSE", "THIRD-PARTY-LICENSE");
      const app = join(cwd, "apps/oxlint");
      mkdirSync(join(out, "dist"));
      for (const file of readdirSync(join(app, "dist"))) {
        if (file.endsWith(".js"))
          copyFileSync(join(app, "dist", file), join(out, "dist", file));
      }
      copyFileSync(
        join(cwd, "target/release/liboxlint.so"),
        join(out, "dist/oxlint.linux-x64-gnu.node"),
      );
      const adapter = "examples/svelte";
      mkdirSync(join(out, adapter), { recursive: true });
      for (const file of [
        "estree",
        "index",
        "mapper",
        "program",
        "jobs",
        "prepare-job",
        "services",
      ]) {
        copyFileSync(
          join(app, adapter, file + ".js"),
          join(out, adapter, file + ".js"),
        );
      }
    } else if (name === "tsrs") {
      extract(licenses, "LICENSE", "NOTICE", "licenses");
      copyFileSync(join(cwd, "target/release/tsrs"), join(out, "tsrs"));
    } else {
      extract(parserPath, "src", "package.json", "tsconfig.json", "LICENSE");
    }
  }
  // Emit the fork once with the locked tooling compiler, away from app
  // projects. Only this third-party parser is transpiled without checking.
  execFileSync(
    node,
    [
      "node_modules/typescript/bin/tsc",
      "-p",
      parserPath + "/tsconfig.json",
      "--types",
      "node",
      "--rootDir",
      parserPath + "/src",
      "--outDir",
      parserPath + "/lib",
      "--noCheck",
      "--declaration",
      "false",
    ],
    { cwd: out, stdio: "inherit" },
  );
  // Never include the tool install, project wrappers or other workspace
  // files. Normalize tar metadata for transfer between users and runners.
  execFileSync("tar", [
    "--sort=name",
    "--owner=0",
    "--group=0",
    "--numeric-owner",
    "--mtime=@0",
    "-czf",
    archive,
    "-C",
    out,
    "./BUILD_ID",
    "./dist",
    "./tsrs",
    "./examples",
    "./licenses",
  ]);
}
