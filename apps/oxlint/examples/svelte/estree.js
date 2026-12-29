import { parseAndGenerateServices } from "@typescript-eslint/typescript-estree";
import { visitorKeys } from "@typescript-eslint/visitor-keys";
import { traverseNodes } from "svelte-eslint-parser";
import ts from "typescript";

// TypeScript-ESTree's optional type fields use undefined. Import types
// and type predicates specifically use null. Do not change ordinary JS
// nulls such as missing initializers or a Literal's value.
function normalize(node) {
  if (node.typeAnnotation === null && node.type !== "TSTypePredicate") {
    node.typeAnnotation = undefined;
  }
  if (node.typeArguments === null && node.type !== "TSImportType") node.typeArguments = undefined;
  if (node.typeParameters === null) node.typeParameters = undefined;
  if (node.returnType === null) node.returnType = undefined;
  if (node.accessibility === null) node.accessibility = undefined;
  if (node.directive === null) node.directive = undefined;
  if (node.superTypeArguments === null) node.superTypeArguments = undefined;
  if (node.type === "TSTypeParameter") {
    if (node.constraint === null) node.constraint = undefined;
    if (node.default === null) node.default = undefined;
  }
  if (node.type === "RestElement" && node.value === null) node.value = undefined;
  if (node.type === "TSDeclareFunction" && node.body === null) node.body = undefined;
  if (node.type === "TSMappedType") {
    if (node.readonly === null) node.readonly = undefined;
    if (node.optional === null) node.optional = undefined;
  }
}

function visit(ast, enterNode) {
  traverseNodes(ast, { visitorKeys, enterNode, leaveNode() {} });
}

// Svelte's restore step moves nodes back into the component and rewrites
// their ranges. Remember the original script coordinates by node identity.
export function scriptServices(ast, text, options) {
  const source = ts.createSourceMapSource(options.filePath, text);
  const original = new Map();
  const position = (offset) => {
    const { line, character } = source.getLineAndCharacterOfPosition(offset);
    return { line: line + 1, column: character };
  };
  ast.range = [0, text.length];
  ast.hashbang = undefined;
  let supported = true;
  visit(ast, (node) => {
    // The host handles decorated parameters (different ranges), enums
    // (different member properties), and unknown nodes such as JSDoc types.
    if (
      !Object.hasOwn(visitorKeys, node.type) ||
      node.type === "Decorator" ||
      node.type === "TSEnumDeclaration"
    ) {
      supported = false;
      return;
    }
    const [start, end] = node.range;
    original.set(node, { type: node.type, start, end });
    node.start = node.end = undefined;
    node.loc = { start: position(start), end: position(end) };
    normalize(node);
  });
  if (!supported) return;

  // For ambiguous or non-expression mappings, use typescript-estree's own
  // choices, including its preferred reverse node. Validate the complete
  // correspondence before publishing a map. No nearest-position guesses.
  let maps;
  function canonical() {
    if (maps) return maps;
    const result = parseAndGenerateServices(text, {
      ...options,
      tokens: false,
      comment: false,
      preserveNodeMaps: true,
      errorOnTypeScriptSyntacticAndSemanticIssues: false,
    });
    const entries = original.entries();
    const forward = new WeakMap();
    const reverse = new WeakMap();
    const mismatch = () => {
      throw new Error("Inconsistent script syntax in " + options.filePath);
    };
    visit(result.ast, (syntax) => {
      const entry = entries.next();
      if (entry.done) mismatch();
      const [node, span] = entry.value;
      if (
        span.type !== syntax.type ||
        span.start !== syntax.range[0] ||
        span.end !== syntax.range[1]
      ) {
        mismatch();
      }
      const bound = result.services.esTreeNodeToTSNodeMap.get(syntax);
      if (!bound) return;
      forward.set(node, bound);
      if (result.services.tsNodeToESTreeNodeMap.get(bound) === syntax) reverse.set(bound, node);
    });
    if (!entries.next().done) mismatch();
    return (maps = { forward, reverse });
  }

  return {
    original,
    esTreeNodeToTSNodeMap: {
      get: (node) => (original.has(node) ? canonical().forward.get(node) : undefined),
    },
    tsNodeToESTreeNodeMap: { get: (node) => canonical().reverse.get(node) },
  };
}
