import { readFileSync } from "node:fs";
// Loaded only by the two-job launcher, before the CLI starts.
import { once } from "node:events";
import { resolve } from "node:path";
import ts from "typescript";
import { parserOptions } from "./index.js";
import { analysisLib, prepare, projections } from "./program.js";

if (process.send) {
  const config = process.argv.indexOf("-c");
  if (config < 0) throw new Error("Expected an explicit config");
  const { languagePlugins } = JSON.parse(readFileSync(process.argv[config + 1], "utf8"));
  const lib = analysisLib(languagePlugins[0].options);
  const records = [];
  const start = process.argv.indexOf("--");
  if (start < 0) throw new Error("Expected explicit targets");
  for (const target of process.argv.slice(start + 1)) {
    if (!target.endsWith(".svelte")) continue;
    const file = resolve(target);
    const text = ts.sys.readFile(file);
    if (text == null) throw new Error("Cannot read component: " + file);
    let entry;
    try {
      entry = prepare(file, text, parserOptions(file), lib);
    } catch {
      // Let normal parsing report errors through the actual CLI.
      continue;
    }
    projections.set(file, entry);
    records.push([file, text, entry.code, entry.isJavaScript]);
  }
  const abort = () => {
    throw new Error("Projection partner disconnected");
  };
  process.once("disconnect", abort);
  const received = once(process, "message");
  process.send(records);
  const [batch] = await received;
  for (const [file, text, code, isJavaScript] of batch) {
    if (projections.has(file)) throw new Error("Duplicate component: " + file);
    projections.set(file, { text, code, isJavaScript });
  }
  process.off("disconnect", abort);
  process.disconnect();
}
