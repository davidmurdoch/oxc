import ts from "typescript";
import { dirname, resolve } from "node:path";
import * as svelte from "svelte-eslint-parser";

// CLI session only. A program represents one immutable snapshot of a configured
// project. Do not retain one across editor requests or fix passes.
const projects = new Map();

function build(config, parserOptions) {
  const host = ts.createCompilerHost({});
  const read = ts.readConfigFile(config, ts.sys.readFile);
  if (read.error) throw new Error(ts.flattenDiagnosticMessageText(read.error.messageText, "\n"));
  const parsed = ts.parseJsonConfigFileContent(
    read.config,
    ts.sys,
    dirname(config),
    {},
    config,
    undefined,
    [{ extension: ".svelte", isMixedContent: true, scriptKind: ts.ScriptKind.Deferred }],
  );
  if (parsed.errors.length) throw new Error(ts.formatDiagnostics(parsed.errors, host));
  const options = { ...parsed.options, allowNonTsExtensions: true, noEmit: true };
  const compiler = ts.createCompilerHost(options, true);
  // Prepared components are single-use. Older parsers and rune modules
  // keep the existing full parse path. Every linted file must still match
  // the exact projection used to construct the TypeScript source file.
  const pending = new WeakMap();
  const original = compiler.getSourceFile;
  compiler.getSourceFile = (file, language, ...rest) => {
    if (!/\.svelte(?:\.[jt]s)?$/.test(file)) return original(file, language, ...rest);
    const text = compiler.readFile(file);
    if (text == null) return;
    // Use the parser's own projection, including runes and generated scopes.
    const settings = { ...parserOptions, filePath: file };
    const prepared = file.endsWith(".svelte") ? svelte.prepareForESLint?.(text, settings) : null;
    const code = prepared?.virtualCode ?? svelte.parseForESLint(text, settings)._virtualScriptCode;
    if (typeof code !== "string")
      throw new Error("Svelte parser returned no virtual script for " + file);
    const snapshot = ts.createSourceFile(
      file,
      code,
      language,
      true,
      file.endsWith(".js") ? ts.ScriptKind.JS : ts.ScriptKind.TS,
    );
    if (prepared) pending.set(snapshot, { text, prepared });
    return snapshot;
  };
  const program = ts.createProgram({
    rootNames: parsed.fileNames,
    options,
    host: compiler,
    projectReferences: parsed.projectReferences,
  });
  return { program, pending };
}

export function parseWithProgram(source, options, configPath) {
  const config = resolve(configPath);
  let project = projects.get(config);
  if (!project) {
    project = build(config, options);
    projects.set(config, project);
  }
  const { program, pending } = project;
  const snapshot = program.getSourceFile(options.filePath);
  if (!snapshot) throw new Error("File outside configured Svelte project: " + options.filePath);
  const entry = pending.get(snapshot);
  pending.delete(snapshot);
  if (entry && entry.text !== source) throw new Error("Stale Svelte source: " + options.filePath);
  const parsed = entry
    ? entry.prepared.finish([program])
    : svelte.parseForESLint(source, { ...options, programs: [program] });
  if (parsed._virtualScriptCode !== snapshot.text)
    throw new Error("Stale Svelte projection: " + options.filePath);
  return parsed;
}
