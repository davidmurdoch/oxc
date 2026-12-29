import type { Config } from "./config.ts";
import { createRequire } from "node:module";
import { tools, lintRuntime, together } from "./runtime.ts";
import { join, dirname, resolve } from "node:path";

export function syncKit({ app }: Config) {
  const { env } = lintRuntime();
  const sync = Bun.spawnSync(
    [process.execPath, "--cwd=" + app, "run", "svelte-kit", "sync"],
    { env, stdout: "inherit", stderr: "inherit" },
  );
  if (!sync.success) throw new Error("SvelteKit sync failed");
}

export async function typeCheck(
  { app, projects: roots = [] }: Config,
  cache?: string,
) {
  const { node, env } = lintRuntime(cache);
  async function run(...cmd: string[]) {
    const proc = Bun.spawn(cmd, { env, stdout: "inherit", stderr: "inherit" });
    return (await proc.exited) || (proc.signalCode ? 1 : 0);
  }
  const [projects, components] = await together([
    run(node, join(tools, "check-projects.ts"), app, ...roots),
    run(
      node,
      join(
        dirname(
          createRequire(resolve(app, "package.json")).resolve(
            "svelte-check/package.json",
          ),
        ),
        "bin/svelte-check",
      ),
      "--workspace",
      app,
      "--no-tsconfig",
      "--diagnostic-sources",
      "svelte,css",
      "--ignore",
      ".svelte-kit,dist,static",
    ),
  ]);
  return projects || components;
}
