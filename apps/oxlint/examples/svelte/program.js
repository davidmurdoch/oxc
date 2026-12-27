import ts from "typescript";
import { dirname, resolve } from "node:path";
import { parseForESLint } from "svelte-eslint-parser";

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
  const original = compiler.getSourceFile;
  compiler.getSourceFile = (file, language, ...rest) => {
    if (!/\.svelte(?:\.[jt]s)?$/.test(file)) return original(file, language, ...rest);
    const text = compiler.readFile(file);
    if (text == null) return;
    // Use the parser's own projection, including runes and generated scopes.
    const result = parseForESLint(text, { ...parserOptions, filePath: file });
    if (typeof result._virtualScriptCode !== "string")
      throw new Error("Svelte parser returned no virtual script for " + file);
    return ts.createSourceFile(
      file,
      result._virtualScriptCode,
      language,
      true,
      file.endsWith(".js") ? ts.ScriptKind.JS : ts.ScriptKind.TS,
    );
  };
  return ts.createProgram({
    rootNames: parsed.fileNames,
    options,
    host: compiler,
    projectReferences: parsed.projectReferences,
  });
}

export function parseWithProgram(source, options, configPath) {
  const config = resolve(configPath);
  let program = projects.get(config);
  if (!program) {
    program = build(config, options);
    projects.set(config, program);
  }
  const snapshot = program.getSourceFile(options.filePath);
  if (!snapshot) throw new Error("File outside configured Svelte project: " + options.filePath);
  const parsed = parseForESLint(source, { ...options, programs: [program] });
  if (parsed._virtualScriptCode !== snapshot.text)
    throw new Error("Stale Svelte projection: " + options.filePath);
  return parsed;
}
