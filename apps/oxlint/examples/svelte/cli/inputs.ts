import { type Config, isLintFile } from "./config.ts";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

export function gitFiles(root: string) {
  return execFileSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-from=.gitignore", "-z"],
    { cwd: root, env: lintEnvironment(), maxBuffer: 16 * 1024 * 1024 },
  );
}

export function lintInputs(root: string, config: Config) {
  return gitFiles(root)
    .toString("utf8")
    .split("\0")
    .filter(
      (file) =>
        isLintFile(config, file) &&
        !config.excludeFromDiscovery?.some((prefix) =>
          file.startsWith(prefix),
        ) &&
        existsSync(join(root, file)),
    )
    .sort();
}

// Give every check and the cache key the same environment. Shell depth,
// per-call IDs and Bun script metadata vary with the launcher.
export function lintEnvironment() {
  const env = { ...process.env };
  delete env.CODEX_TOOL_CALL_ID;
  delete env.SHLVL;
  // Bun sets _ to the launcher, which differs for bin and script entry points.
  delete env._;
  delete env.npm_lifecycle_event;
  delete env.npm_lifecycle_script;
  delete env.BUN_INTERNAL_SCRIPTS_OF_COMMANDS;
  // An ambient N-API override would load a different Oxlint binding.
  delete env.NAPI_RS_NATIVE_LIBRARY_PATH;
  return env;
}
