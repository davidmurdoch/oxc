import { hash } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import ts from "typescript";
import svelte from "./examples/svelte/index.js";
import { projections } from "./examples/svelte/program.js";

// A module can affect unrelated files via ambient declarations, UMD
// exports or additional libraries. JSON modules never declare globals.
function needsRoot(file) {
  if (file.fileName.endsWith(".json")) return false;
  return (
    !ts.isExternalModule(file) ||
    file.hasNoDefaultLib ||
    file.typeReferenceDirectives.length ||
    file.referencedFiles.length ||
    file.libReferenceDirectives.length ||
    file.statements.some(
      (st) =>
        ts.isNamespaceExportDeclaration(st) ||
        (ts.isModuleDeclaration(st) &&
          (ts.isStringLiteral(st.name) || st.name.text === "global")),
    )
  );
}

// A dependency loads after its importer and finishes before it. Use this
// to retain entry points for global declarations. Verify their order on reuse.
function record(inputs, path) {
  const loaded = new Set();
  const host = Object.create(inputs.host);
  host.getSourceFile = (...args) => {
    const source = inputs.host.getSourceFile(...args);
    if (source) loaded.add(source);
    return source;
  };
  const program = ts.createProgram({ ...inputs, host });
  // Both the single and split launchers construct the same project. In
  // a split run the other worker may have already saved this snapshot.
  if (existsSync(path)) return program;
  const sources = program.getSourceFiles();
  const order = new Map(sources.map((f, index) => [f.fileName, index]));
  const roots = new Set(inputs.rootNames);
  const retain = new Set();
  const globals = sources.filter(needsRoot).map((f) => f.fileName);
  const ambient = new Set(globals);
  let entry;
  for (const source of loaded) {
    const file = source.fileName;
    if (roots.has(file) && (!entry || order.get(file) > order.get(entry)))
      entry = file;
    if (
      entry &&
      ambient.has(file) &&
      !program.isSourceFileDefaultLibrary(source)
    )
      retain.add(entry);
  }
  const components = sources
    .filter((file) => file.fileName.endsWith(".svelte"))
    .map(({ fileName, text, scriptKind }) => [
      fileName,
      hash("sha256", inputs.host.readFile(fileName)),
      text,
      scriptKind === ts.ScriptKind.JS,
    ]);
  const temp = path + "." + process.pid;
  writeFileSync(
    temp,
    JSON.stringify({ roots: [...retain], globals, components }),
  );
  renameSync(temp, path);
  return program;
}

function open(inputs, targets, cache) {
  const path = join(cache, "project.json");
  if (!targets) return record(inputs, path);
  if (!existsSync(path)) return ts.createProgram(inputs);
  const { roots, globals, components } = JSON.parse(readFileSync(path, "utf8"));
  const required = new Set(targets.map((file) => resolve(file)));
  for (const [file, digest, code, isJavaScript] of components) {
    if (required.has(file)) continue;
    const text = ts.sys.readFile(file);
    if (text != null && hash("sha256", text) === digest)
      projections.set(file, { text, code, isJavaScript });
    else required.add(file);
  }
  for (const file of roots) required.add(file);
  const rootNames = inputs.rootNames.filter((file) => required.has(file));
  // If a changed dependency is only reached through imports, let TypeScript
  // follow the complete project. Promoting it to a root can change semantics.
  if (rootNames.length !== required.size) return ts.createProgram(inputs);
  const program = ts.createProgram({ ...inputs, rootNames });
  const current = program.getSourceFiles().filter(needsRoot);
  if (
    current.length !== globals.length ||
    current.some((f, i) => f.fileName !== globals[i])
  )
    return ts.createProgram(inputs);
  return program;
}

export default {
  ...svelte,
  parse(file, source, settings) {
    if (!settings?.cache || !settings.program)
      return svelte.parse(file, source, settings);
    return svelte.parse(file, source, {
      ...settings,
      createProgram: (inputs) => open(inputs, settings.targets, settings.cache),
    });
  },
};
