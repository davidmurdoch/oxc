import { dirname, resolve } from "node:path";
const [command, ...rest] = process.argv.slice(2);
// Check isolated sources against an existing project's policy and tools.
const explicit = command === "check" && rest[0] === "--config";
export const configPath = resolve(explicit ? rest[1] : "svelte-lint.config.ts");
export const root = dirname(configPath);
export const args = (explicit ? rest.slice(2) : rest).filter(
  (arg) => arg !== "--",
);
export { command };
