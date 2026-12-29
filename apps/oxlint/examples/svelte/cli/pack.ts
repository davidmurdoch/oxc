// Build a source-only npm tarball from two public git trees. Neither a working
// directory nor installed dependencies should be part of the release.
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempDisposableSync,
  writeFileSync,
  readFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";

const checker = "e20377bcdd2bb6d5e0dff038cfc0b39342198310";
const [tsrs, out = "."] = process.argv.slice(2);
if (!tsrs)
  throw new Error(
    "Usage: bun pack.ts <local tsrs checkout> [output directory]",
  );
using dir = mkdtempDisposableSync(join(tmpdir(), "oxlint-svelte-"));
const dest = join(dir.path, "package");
function copy(repo: string, rev: string, source: string, name: string) {
  const file = join(dest, name);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(
    file,
    execFileSync("git", ["-C", repo, "show", rev + ":" + source]),
    { mode: name === "cli.ts" ? 0o755 : 0o644 },
  );
}
const prefix = "apps/oxlint/examples/svelte/cli/";
for (const name of [
  "build.ts",
  "cache.ts",
  "check.ts",
  "checks.test.ts",
  "cli.ts",
  "config.ts",
  "inputs.ts",
  "install.ts",
  "lint.ts",
  "package.json",
  "paths.ts",
  "README.md",
  "rules.ts",
  "runtime.ts",
  "type-check.ts",
  "runtime/bun.lock",
  "runtime/framework.json",
  "runtime/framework.mjs",
  "runtime/package.json",
  "runtime/parallel.mjs",
  "runtime/svelte.mjs",
  "runtime/svelte2tsx.patch",
])
  copy(import.meta.dir, "HEAD", prefix + name, name);
copy(import.meta.dir, "HEAD", "LICENSE", "LICENSE");
copy(
  tsrs,
  checker,
  "tools/svelte/check-projects.ts",
  "runtime/check-projects.ts",
);
for (const name of ["NOTICE", "LICENSE"])
  copy(tsrs, checker, name, "runtime/" + name);
const { version } = JSON.parse(
  readFileSync(join(dest, "package.json"), "utf8"),
);
mkdirSync(out, { recursive: true });
const archive = resolve(out, `oxlint-svelte-${version}.tgz`);
execFileSync("tar", [
  "--sort=name",
  "--owner=0",
  "--group=0",
  "--numeric-owner",
  "--mtime=@0",
  "--mode=u+rwX,go+rX",
  "-czf",
  archive,
  "-C",
  dir.path,
  "package",
]);
console.log(Bun.SHA256.hash(readFileSync(archive), "hex"), archive);
