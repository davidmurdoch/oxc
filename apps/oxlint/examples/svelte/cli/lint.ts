import type { Config } from "./config.ts";
import { check, present } from "./check.ts";
import { syncKit, typeCheck } from "./type-check.ts";
import {
  fingerprint,
  previous,
  restoreComponents,
  saveResult,
} from "./cache.ts";
import { lintEnvironment } from "./inputs.ts";
import { lintRuntime, parallel, together } from "./runtime.ts";
import { mkdirSync, mkdtempDisposableSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";

export async function lint(config: Config, args: string[]) {
  const { values } = parseArgs({
    args,
    options: { "no-cache": { type: "boolean" } },
  });
  const { node } = lintRuntime();
  const root = resolve(".");
  const before = values["no-cache"]
    ? undefined
    : await fingerprint(root, node, config.app);
  const saved = before && previous();
  if (before && saved?.key === before.key) {
    console.log("[lint] Replaying diagnostics for unchanged inputs");
    present(saved);
  } else {
    mkdirSync(".cache/lint-fast", { recursive: true });
    using mappings = mkdtempDisposableSync(
      resolve(".cache/lint-fast/mappings-"),
    );
    if (before) restoreComponents(mappings.path, before, saved);
    const lint = () => check(config, args, mappings.path);
    syncKit(config);
    // Both readers now see the same generated types. Mapper writes use
    // atomic renames, so a race can only cause a duplicate transformation.
    const [status, linted] = await together([
      typeCheck(config, mappings.path),
      parallel ? lint() : undefined,
    ]);
    if (status) process.exitCode = status;
    else {
      const format = Bun.spawnSync([process.execPath, "run", config.format], {
        env: lintEnvironment(),
        stdout: "inherit",
        stderr: "inherit",
      });
      if (!format.success) throw new Error("Formatting check failed");
      const result = linted ?? (await lint());
      if (before) {
        const after = await fingerprint(root, node, config.app);
        if (before.inputs !== after.inputs)
          throw new Error(
            "Lint inputs changed during verification. Run again.",
          );
        saveResult(mappings.path, result, after);
      }
      present(result);
    }
  }
}
