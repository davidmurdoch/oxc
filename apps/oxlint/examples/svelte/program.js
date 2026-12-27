import { analyze } from "@typescript-eslint/scope-manager";
import { parse } from "@typescript-eslint/typescript-estree";
import { visitorKeys } from "@typescript-eslint/visitor-keys";
import ts from "typescript";
import { dirname, resolve } from "node:path";
import * as svelte from "svelte-eslint-parser";

// CLI session only. A program represents one immutable snapshot of a configured
// project. Do not retain one across editor requests or fix passes.
const projects = new Map();

// Only the throwaway pass used to construct a TS projection can omit
// comments, tokens and node maps. The parser selects eligible scripts.
// Keep the same syntax and module scope as the final typescript-eslint pass.
const analysisParser = {
  parseForESLint(source, options) {
    const ast = parse(source, { ...options, tokens: false, comment: false });
    ast.sourceType = options.sourceType;
    return { ast, scopeManager: analyze(ast, { sourceType: ast.sourceType }), visitorKeys };
  },
};

// Optional single-use projections from the two-job launcher. A process
// owns only its own prepared trees. Both see the same TypeScript inputs.
export const projections = new Map();
export function prepare(file, text, parserOptions) {
  // Use the parser's own projection, including runes and generated scopes.
  const settings = { ...parserOptions, filePath: file };
  const prepared = file.endsWith(".svelte")
    ? svelte.prepareForESLint?.(text, settings, analysisParser)
    : null;
  const code = prepared?.virtualCode ?? svelte.parseForESLint(text, settings)._virtualScriptCode;
  if (typeof code !== "string")
    throw new Error("Svelte parser returned no virtual script for " + file);
  return { text, prepared, code, isJavaScript: prepared?.isJavaScript };
}

// Resolve ordinary TypeScript modules and explicit declarations first.
// For unresolved imports, let TS probe its arbitrary-extension declaration
// path. A fake .svelte.ts path could also match an import of .svelte.js.
// Reuse the real project SourceFile for the result, including self imports.
function resolveComponents(host, project) {
  const name = host.getCanonicalFileName;
  const components = new Map(
    project.fileNames
      .filter((f) => f.endsWith(".svelte"))
      .map((f) => [name(f.replace(/\.svelte$/, ".d.svelte.ts")), f]),
  );
  const cache = () =>
    ts.createModuleResolutionCache(host.getCurrentDirectory(), name, project.options);
  const normal = cache();
  const virtual = cache();
  const overlay = Object.create(host);
  overlay.fileExists = (path) => components.has(name(path)) || host.fileExists(path);
  host.getModuleResolutionCache = () => normal;
  host.resolveModuleNameLiterals = (literals, file, redirect, options, source) =>
    literals.map((literal) => {
      const mode = ts.getModeForUsageLocation(source, literal, options);
      const lookup = (fs, cache) =>
        ts.resolveModuleName(literal.text, file, options, fs, cache, redirect, mode);
      const real = lookup(host, normal);
      if (real.resolvedModule) return real;
      const probe = lookup(overlay, virtual);
      const target = probe.resolvedModule;
      const component = target && components.get(name(target.resolvedFileName));
      if (!component) return real;
      return {
        ...probe,
        resolvedModule: { ...target, resolvedFileName: component, extension: ts.Extension.Ts },
      };
    });
}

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
  // Let the compiler bind parents as it normally does. The checker is
  // initialized before typed parser services consume any source file.
  const compiler = ts.createCompilerHost(options);
  const allowJs = options.allowJs ?? options.checkJs;
  // Prepared components are single-use. Older parsers and rune modules
  // keep the existing full parse path. Every linted file must still match
  // the exact projection used to construct the TypeScript source file.
  const pending = new WeakMap();
  const original = compiler.getSourceFile;
  compiler.getSourceFile = (file, language, ...rest) => {
    if (!/\.svelte(?:\.[jt]s)?$/.test(file)) return original(file, language, ...rest);
    const text = compiler.readFile(file);
    if (text == null) return;
    const entry = projections.get(file) ?? prepare(file, text, parserOptions);
    projections.delete(file);
    if (entry.text !== text) throw new Error("Stale Svelte source: " + file);
    const { prepared, code, isJavaScript } = entry;
    const snapshot = ts.createSourceFile(
      file,
      code,
      language,
      false,
      (allowJs && isJavaScript) || file.endsWith(".js") ? ts.ScriptKind.JS : ts.ScriptKind.TS,
    );
    if (prepared) pending.set(snapshot, { text, prepared });
    return snapshot;
  };
  resolveComponents(compiler, parsed);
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
