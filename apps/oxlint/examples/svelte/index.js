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
    scripts.find((node) => node.range[0] <= start && end <= node.range[1]);
  const uses = [];
  // Template locals may shadow script names. Only emit references that
  // actually resolve to a variable defined inside a script.
  for (const variable of module?.variables ?? []) {
    const definition = variable.identifiers[0];
    if (!definition) continue;
    const owner = section(definition.range);
    if (!owner) continue;
    // A parent can update a non-bindable prop. This is a write, not a read.
    const init = variable.defs[0]?.node.init;
    if (init?.type === "CallExpression" && init.callee.name === "$props") {
      uses.push({ name: variable.name, kind: "write", range: definition.range });
    }
    for (const ref of variable.references) {
      const { range, name } = ref.identifier;
      // Preserve synthetic prop references, store subscriptions and instance
      // references to module declarations. Oxc already sees intra-script uses.
      if (!ref.sveltePropReference && name === variable.name && owner === section(range)) continue;
      const kind =
        ref.isTypeReference && !ref.isValueReference
          ? "type"
          : ref.isWrite()
            ? ref.isRead()
              ? "read-write"
              : "write"
            : "read";
      uses.push({ name: variable.name, kind, range });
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
    if (node.type === "VariableDeclarator") {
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

export default {
  meta: { name: "svelte" },
  defaultFiles: [".svelte", ".svelte.ts", ".svelte.js"],
  visitorKeys: { nodes },
  parse(filePath, sourceText, options) {
    return parseForESLint(sourceText, {
      filePath,
      parser,
      sourceType: "module",
      ecmaVersion: "latest",
      svelteFeatures: { runes: true },
      extraFileExtensions: [".svelte"],
      projectService: options?.projectService ?? false,
      tsconfigRootDir: process.cwd(),
      loc: true,
      range: true,
      tokens: true,
      comment: true,
    });
  },
  load(filePath, parsed) {
    const { ast, scopeManager, services } = parsed;
    const component = filePath.endsWith(".svelte");
    return {
      languageId: "svelte",
      isESTree: true,
      transform: null,
      ast,
      scopeManager,
      parserServices: services,
      markupReferences: component ? references(parsed) : undefined,
      expressionRanges: component ? expressions(ast) : [],
      markupComments: ast.tokens
        .filter((t) => t.type === "HTMLComment")
        .map(({ range, value }) => ({ range, text: value.slice(4, -3) })),
    };
  },
};
