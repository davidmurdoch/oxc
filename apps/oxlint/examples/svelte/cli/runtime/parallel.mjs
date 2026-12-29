import { lint } from "./examples/svelte/jobs.js";

const split = process.argv.indexOf("--");
if (split < 0) throw new Error("An explicit file list is required");
const result = await lint(
  process.argv[2],
  process.argv.slice(3, split),
  process.argv.slice(split + 1),
  true,
);
process.stdout.write(result.stdout);
process.exitCode = result.status;
