import { preparedNode, tools } from "./install.ts";
import { lintEnvironment } from "./inputs.ts";
import { availableParallelism, totalmem } from "node:os";
import { delimiter, dirname, join } from "node:path";

export { tools };

const memory = process.constrainedMemory() || totalmem();
export const parallel = availableParallelism() >= 4 && memory >= 10 * 1024 ** 3;

// A failed process must not tear down the shared workspace while a sibling
// is still reading the config or writing out a component mapping.
export async function together<const T extends readonly unknown[]>(tasks: T) {
  try {
    return await Promise.all(tasks);
  } catch (error) {
    await Promise.allSettled(tasks);
    throw error;
  }
}

export function lintRuntime(cache?: string): {
  node: string;
  env: NodeJS.ProcessEnv;
} {
  const node = preparedNode();
  const tsrs = join(tools, "node_modules/tsrs");
  return {
    node,
    env: {
      ...lintEnvironment(),
      PATH: dirname(node) + delimiter + process.env.PATH,
      OXLINT_TSGOLINT_PATH: join(tsrs, "bin/tsrs-lint"),
      OXLINT_TSGOLINT_DANGEROUSLY_SUPPRESS_PROGRAM_DIAGNOSTICS: "false",
      TSRS_BINARY: join(tools, "tsrs"),
      SVELTE_CONTENT_MAPPER_TYPESCRIPT: tsrs,
      SVELTE_TS_CONTENT_MAPPER_CACHE: cache,
    },
  };
}
