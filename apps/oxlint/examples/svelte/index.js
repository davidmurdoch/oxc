import { mapperInputs } from "./mapper.js";
import { parseWithProgram } from "./program.js";
import parser from "@typescript-eslint/parser";
import { parseForESLint, VisitorKeys } from "svelte-eslint-parser";

// Oxlint provides ESTree and TypeScript keys. Use the parser's own child
// fields for language-specific nodes, including new declaration tags.
const nodes = Object.fromEntries(
  Object.entries(VisitorKeys)
    .filter(([name]) => name.startsWith("Svelte"))
    .map(([name, fields]) => [name, Object.fromEntries(fields.map((key) => [key, "Node"]))]),
);

function references({ ast, scopeManager }) {
  const module = scopeManager.scopes.find((scope) => scope.type === "module");
  const scripts = ast.body.filter((n) => n.type === "SvelteScriptElement");
  const section = ([start, end]) =>
    scripts.find((node) => node.startTag.range[1] <= start && end <= node.range[1]);
  const moduleScript = scripts.find((node) =>
    node.startTag.attributes.some((attr) => attr.key?.name === "module"),
  );
  const uses = [];
  // Runes are implicit globals declared by the Svelte parser. Keep the
  // resolution local to the exact identifier, including in rune modules.
  for (const variable of scopeManager.globalScope.variables) {
    if (!variable.name.startsWith("$") || variable.defs.length !== 0) continue;
    for (const ref of variable.references) {
      uses.push({
        name: variable.name,
        kind: "read",
        range: ref.identifier.range,
        declaration: null,
      });
    }
  }
  if (!scripts.length) return uses;
  for (const variable of module?.variables ?? []) {
    // The parser merges module and instance bindings of the same name.
    // Instance code and markup see the nearer instance declaration.
    const definitions = new Map();
    for (const definition of variable.defs) {
      const owner = section(definition.name.range);
      if (!owner) continue;
      const declaration = definition.name.range[0];
      definitions.set(owner, declaration);
      const init = definition.node.init;
      if (init?.type === "CallExpression" && init.callee.name === "$props") {
        uses.push({
          name: variable.name,
          kind: "write",
          range: definition.name.range,
          declaration,
        });
      }
    }
    if (!definitions.size) continue;
    const instance = scripts.find((script) => script !== moduleScript && definitions.has(script));
    for (const ref of variable.references) {
      const { range, name } = ref.identifier;
      const from = section(range);
      const owner =
        moduleScript && from === moduleScript ? moduleScript : (instance ?? moduleScript);
      const declaration = definitions.get(owner);
      if (declaration === undefined) continue;
      if (!ref.sveltePropReference && name === variable.name && owner === from) continue;
      const kind =
        ref.isTypeReference && !ref.isValueReference
          ? "type"
          : ref.isWrite()
            ? ref.isRead()
              ? "read-write"
              : "write"
            : "read";
      uses.push({ name: variable.name, kind, range, declaration });
    }
  }
  return uses;
}

// Emit only outermost expression roots. The native parser handles nested
// expressions and arrow function bodies. Binding patterns are not values.
function expressions(ast) {
  const ranges = [];
  function visit(node) {
    if (!node || node.type === "SvelteScriptElement" || node.type === "SvelteStyleElement") return;
    // Computed keys and defaults in each, await, snippet and const
    // patterns evaluate in the template even when the pattern binds names.
    if (node.type === "ObjectPattern") return node.properties.forEach(visit);
    if (node.type === "ArrayPattern") return node.elements.forEach(visit);
    if (node.type === "RestElement") return visit(node.argument);
    if (node.type === "Property") {
      if (node.computed) ranges.push(node.key.range);
      return visit(node.value);
    }
    if (node.type === "AssignmentPattern") {
      visit(node.left);
      ranges.push(node.right.range);
      return;
    }
    if (node.type === "VariableDeclarator") {
      visit(node.id);
      if (node.init) ranges.push(node.init.range);
      return;
    }
    if (node.type === "VariableDeclaration") {
      node.declarations.forEach(visit);
      return;
    }
    if (!node.type.startsWith("Svelte")) return;
    for (const key of VisitorKeys[node.type]) {
      const child = node[key];
      if (!child) continue;
      if ((key === "expression" || key === "argument") && !child.type.startsWith("Svelte")) {
        ranges.push(child.range);
      } else if (key === "key" && node.type === "SvelteEachBlock") {
        ranges.push(child.range);
      } else if (node.type === "SvelteFunctionBindingsExpression") {
        ranges.push(...child.map((expr) => expr.range));
      } else if (Array.isArray(child)) child.forEach(visit);
      else visit(child);
    }
  }
  ast.body.forEach(visit);
  return ranges.sort(([a], [b]) => a - b);
}

const verifiedProjects = new Set();

export function parserOptions(filePath) {
  return {
    filePath,
    parser,
    sourceType: "module",
    ecmaVersion: "latest",
    svelteFeatures: { runes: true },
    extraFileExtensions: [".svelte"],
    tsconfigRootDir: process.cwd(),
    loc: true,
    range: true,
    tokens: true,
    comment: true,
  };
}

export default {
  meta: { name: "svelte" },
  defaultFiles: [".svelte", ".svelte.ts", ".svelte.js"],
  visitorKeys: { nodes },
  parse(filePath, sourceText, options) {
    const settings = parserOptions(filePath);
    const parsed = options?.program
      ? parseWithProgram(sourceText, settings, options.program)
      : parseForESLint(sourceText, {
          ...settings,
          projectService: options?.projectService ?? false,
        });
    const project = options?.mapperProject;
    if (project && !verifiedProjects.has(project)) {
      mapperInputs(project, parsed.services?.program);
      verifiedProjects.add(project);
    }
    return parsed;
  },
  load(filePath, parsed) {
    const { ast, scopeManager, services } = parsed;
    const component = filePath.endsWith(".svelte");
    return {
      languageId: "svelte",
      diagnosticProcessor: component ? "svelte" : undefined,
      isESTree: true,
      transform: null,
      ast,
      scopeManager,
      parserServices: services,
      resolvedScriptReferences: true,
      markupReferences: references(parsed),
      expressionRanges: component ? expressions(ast) : [],
      markupComments: ast.tokens
        .filter((t) => t.type === "HTMLComment")
        .map(({ range, value }) => ({ range, text: value.slice(4, -3) })),
    };
  },
};
