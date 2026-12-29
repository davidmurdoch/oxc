import { scriptServices } from "./estree.js";
import { bindAnalysis, reverseNodes } from "./services.js";
import { analyze } from "@typescript-eslint/scope-manager";
import { parse } from "@typescript-eslint/typescript-estree";
import parser from "@typescript-eslint/parser";
import { parseEmbeddedScript } from "../../dist/language-plugins.js";
import { visitorKeys } from "@typescript-eslint/visitor-keys";
import ts from "typescript";
import { dirname, resolve } from "node:path";
import * as svelte from "svelte-eslint-parser";

// CLI session only. A program represents one immutable snapshot of a configured
// project. Do not retain one across editor requests or fix passes.
const projects = new Map();

// One native parse supplies syntax, tokens and comments. Use the usual
// TypeScript parser when the language or node ranges differ.
const serviceParser = {
  parseForESLint(source, options) {
    const { sourceType, lib, filePath } = options;
    const script = parseEmbeddedScript(filePath, source, {
      lang: "ts",
      sourceType,
      includeAst: true,
    });
    const ast = script?.ast;
    const services = ast && scriptServices(ast, source, options);
    if (!services) return parser.parseForESLint(source, options);
    ast.sourceType = sourceType;
    ast.tokens = script.tokens;
    ast.comments = script.comments;
    return { ast, services, scopeManager: analyze(ast, { sourceType, lib }), visitorKeys };
  },
};

// A throwaway projection pass only needs syntax and scope analysis.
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
export function prepare(file, text, parserOptions, lib) {
  // Use the parser's own projection, including runes and generated scopes.
  const settings = { ...parserOptions, filePath: file, ...(lib && { lib }) };
  const prepared = file.endsWith(".svelte")
    ? svelte.prepareForESLint?.(text, settings, lib ? serviceParser : analysisParser)
    : null;
  const code = prepared?.virtualCode ?? svelte.parseForESLint(text, settings)._virtualScriptCode;
  if (typeof code !== "string") {
    throw new Error("Svelte parser returned no virtual script for " + file);
  }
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

const configs = new Map();
function readProject(config) {
  if (configs.has(config)) return configs.get(config);
  const host = ts.createCompilerHost({});
  const read = ts.readConfigFile(config, ts.sys.readFile.bind(ts.sys));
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
  configs.set(config, parsed);
  return parsed;
}

// Scope analysis uses the compiler's lib list. With inferred or JSX-specific
// settings leave that choice to the full typescript-eslint pass.
export function analysisLib(options) {
  if (!options?.reuseAnalysis || !options.program) return;
  const { lib, jsxFactory, jsxFragmentFactory } = readProject(resolve(options.program)).options;
  if (!lib || jsxFactory || jsxFragmentFactory) return;
  return lib.map((name) => /lib\.(.+)\.d\.[cm]?ts$/.exec(name.toLowerCase())?.[1]).filter(Boolean);
}

function build(config, parserOptions, settings) {
  const lib = analysisLib(settings);
  // A CLI may know its complete target set. Dependencies still need their
  // exact virtual code, but can discard the temporary tree after projection.
  const targets = settings.targets && new Set(settings.targets.map((file) => resolve(file)));
  const parsed = readProject(config);
  const options = { ...parsed.options, allowNonTsExtensions: true, noEmit: true };
  // Let the compiler bind parents as it normally does. The checker is
  // initialized before typed parser services consume any source file.
  const compiler = ts.createCompilerHost(options);
  compiler.useSourceOfProjectReferenceRedirect = () => true;
  const allowJs = options.allowJs ?? options.checkJs;
  // Prepared components are single-use. Older parsers and rune modules
  // keep the existing full parse path. Every linted file must still match
  // the exact projection used to construct the TypeScript source file.
  const pending = new WeakMap();
  const original = compiler.getSourceFile.bind(compiler);
  compiler.getSourceFile = (file, language, ...rest) => {
    if (!/\.svelte(?:\.[jt]s)?$/.test(file)) return original(file, language, ...rest);
    const text = compiler.readFile(file);
    if (text == null) return;
    const selected = !targets || targets.has(file);
    // Use identical parsing options for targets and dependencies. Only the
    // targets keep their trees after the virtual script has been extracted.
    const entry = projections.get(file) ?? prepare(file, text, parserOptions, lib);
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
    if (selected && prepared) pending.set(snapshot, { text, prepared });
    return snapshot;
  };
  resolveComponents(compiler, parsed);
  // An embedding host may supply a project factory that uses this exact
  // compiler host, including its in-memory Svelte projections.
  const program = (settings.createProgram ?? ts.createProgram)({
    rootNames: parsed.fileNames,
    options,
    host: compiler,
    projectReferences: parsed.projectReferences,
  });
  return { program, pending };
}

export function parseWithProgram(source, options, settings) {
  const config = resolve(settings.program);
  let project = projects.get(config);
  if (!project) {
    project = build(config, options, settings);
    projects.set(config, project);
  }
  const { program, pending } = project;
  const snapshot = program.getSourceFile(options.filePath);
  if (!snapshot) throw new Error("File outside configured Svelte project: " + options.filePath);
  const entry = pending.get(snapshot);
  pending.delete(snapshot);
  if (entry && entry.text !== source) throw new Error("Stale Svelte source: " + options.filePath);
  const parsed = entry
    ? entry.prepared.finish([program], (syntax, positions) =>
        bindAnalysis(syntax, positions, snapshot, program),
      )
    : svelte.parseForESLint(source, { ...options, programs: [program] });
  if (parsed._virtualScriptCode !== snapshot.text) {
    throw new Error("Stale Svelte projection: " + options.filePath);
  }
  if (settings.reuseAnalysis) {
    const { services } = parsed;
    services.tsNodeToESTreeNodeMap = reverseNodes(parsed, snapshot, services.esTreeNodeToTSNodeMap);
  }
  return parsed;
}
