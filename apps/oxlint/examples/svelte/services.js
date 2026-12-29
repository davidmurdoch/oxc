import { traverseNodes } from "svelte-eslint-parser";
import ts from "typescript";

// A component has two TypeScript trees. One describes the exact script
// that produced the ESTree, the other binds it inside the generated render
// function. Match both endpoints and syntax kind, never just the nearest
// identifier. A shorthand property and its identifier can share a range.
function correspondingNode(target, range) {
  let index;
  return (from, to, accepts, token = false) => {
    if (!index) {
      index = new Map();
      function visit(child) {
        const entries = index.get(child.end);
        if (entries) entries.push(child);
        else index.set(child.end, [child]);
        ts.forEachChild(child, visit);
      }
      visit(target);
    }
    const [start, end] = range(from, to);
    const match = (t) => accepts(t) && t.end === end && t.getStart(target) === start;
    const found = index.get(end)?.find(match);
    if (found) return found;
    // forEachChild omits some tokens, e.g. the keyword in import.meta.
    if (token) {
      const candidate = ts.getTokenAtPosition(target, start);
      if (match(candidate)) return candidate;
    }
  };
}

// For identifiers, expressions and declarators only an exact match in
// the bound script can bypass typescript-estree's full mapping pass.
function expressionKind(type) {
  if (type === "Identifier") return ts.isIdentifier;
  if (type === "VariableDeclarator") return ts.isVariableDeclaration;
  if (type.endsWith("Expression") || type === "Literal" || type === "TemplateLiteral") {
    return ts.isExpression;
  }
}

class NodeMap extends WeakMap {
  constructor(lookup) {
    super();
    this.lookup = lookup;
  }
  get(key) {
    if (super.has(key)) return super.get(key);
    const value = this.lookup(key);
    if (value) this.set(key, value);
    return value;
  }
  has(key) {
    return this.get(key) !== undefined;
  }
}

export function bindAnalysis(syntax, positions, snapshot, program) {
  const { ast, services } = syntax;
  const forward = services?.esTreeNodeToTSNodeMap;
  const reverse = services?.tsNodeToESTreeNodeMap;
  const original = services?.original;
  if (
    !reverse ||
    !forward ||
    (!original && !forward.get(ast)) ||
    snapshot.parseDiagnostics?.length
  ) {
    return;
  }
  const checker = program.getTypeChecker();
  const config = program.getCompilerOptions();
  const mapped = correspondingNode(snapshot, (a, b) => positions.getVirtualRange(a, b));
  const esTreeNodeToTSNodeMap = new NodeMap((node) => {
    if (original) {
      const span = original.get(node);
      if (!span) return;
      if (node === ast) return snapshot;
      const test = expressionKind(span.type);
      if (test) {
        const match = mapped(span.start, span.end, test);
        if (match) return match;
      }
    }
    const tsNode = forward.get(node);
    if (!tsNode) return;
    if (ts.isSourceFile(tsNode)) return snapshot;
    const result = mapped(
      tsNode.getStart(),
      tsNode.end,
      (n) => n.kind === tsNode.kind,
      tsNode.kind <= ts.SyntaxKind.LastToken,
    );
    if (!result) throw new Error("Unmapped TypeScript node in " + snapshot.fileName);
    return result;
  });
  const toTs = (node) => esTreeNodeToTSNodeMap.get(node);
  return {
    program,
    esTreeNodeToTSNodeMap,
    tsNodeToESTreeNodeMap: reverseNodes(syntax, snapshot, esTreeNodeToTSNodeMap),
    emitDecoratorMetadata: !!config.emitDecoratorMetadata,
    experimentalDecorators: !!config.experimentalDecorators,
    isolatedDeclarations: !!config.isolatedDeclarations,
    getContextualType: (node) => checker.getContextualType(toTs(node)),
    getResolvedSignature: (node) => checker.getResolvedSignature(toTs(node)),
    getSymbolAtLocation: (node) => checker.getSymbolAtLocation(toTs(node)),
    getTypeAtLocation: (node) => checker.getTypeAtLocation(toTs(node)),
    getTypeFromTypeNode: (node) => checker.getTypeFromTypeNode(toTs(node)),
    getTypeOfSymbolAtLocation: (symbol, node) =>
      checker.getTypeOfSymbolAtLocation(symbol, toTs(node)),
  };
}

export function reverseNodes(syntax, snapshot, projected) {
  const { esTreeNodeToTSNodeMap: forward, tsNodeToESTreeNodeMap: reverse } = syntax.services;
  if (reverse instanceof NodeMap) return reverse;
  // typescript-estree also keeps references to discarded intermediate
  // nodes (notably optional chains and default patterns). Only index the
  // final, restored component, and only for rules asking for a reverse map.
  let live;
  return new NodeMap((key) => {
    if (!live) {
      live = new WeakMap();
      live.set(snapshot, syntax.ast);
      traverseNodes(syntax.ast, {
        visitorKeys: syntax.visitorKeys,
        enterNode(node) {
          const bound = projected.get(node);
          if (bound && (!live.has(bound) || reverse.get(forward.get(node)) === node)) {
            live.set(bound, node);
          }
        },
        leaveNode() {},
      });
    }
    return live.get(key);
  });
}
