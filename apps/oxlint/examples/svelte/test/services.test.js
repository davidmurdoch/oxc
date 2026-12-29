import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { traverseNodes } from "svelte-eslint-parser";
import plugin from "../index.js";
import { parseEmbeddedScript } from "../../../dist/language-plugins.js";
import { scriptServices } from "../estree.js";

test("binding the original syntax preserves authored scopes and returns only live nodes", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "svelte-binding-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const config = JSON.stringify({
    compilerOptions: {
      target: "esnext",
      module: "esnext",
      lib: ["esnext", "dom"],
      types: [],
      strict: true,
    },
    include: ["*.svelte", "*.ts"],
  });
  for (const name of ["fast.json", "ordinary.json"]) writeFileSync(join(cwd, name), config);
  const files = {
    "Lexical.svelte":
      '<script lang="ts">/* 🍏 */\r\nconst re = /[a-z]/u; // letters\r\n</script>\r\n<p>{re.test("🍏")}</p>',
    "Card.svelte": `<script lang="ts">
type Props = { class?: string, item?: { get(): { value: number } } };
const { class: label = "😀", item }: Props = $props();
let name = $derived(item?.get().value);
const url = import.meta.url;
</script>
<!-- note -->
{#if item}<a href={url}>{name}{item.get().value}{label}</a>{/if}`.replaceAll("\n", "\r\n"),
    "Types.svelte": `<script lang="ts">
type Props = { name?: string };
type RequiredProps = { [K in keyof Props]-?: Props[K] };
type State = typeof import("./State.svelte").val;
function check(input: unknown): asserts input { if (!input) throw Error(); }
const { name = "🥭" }: Props = $props();
check(name);
const big = 42n;
</script>
{#each [name] as item (item)}<span>{item}{big}</span>{/each}`,
    "Decorated.svelte": `<script lang="ts">
function tag() {}
class Example { call(@tag value: number = 1) { return value; } }
const example = new Example();
</script><strong>{example.call()}</strong>`,
    "Mixed.svelte":
      '<script module lang="ts">export const a = 1;</script><script lang="ts">let b=a;</script><p>{b}</p>',
    "State.svelte.ts":
      "export const val = $state<{name:string} | null>(null); console.log(val?.name.trim());",
    "Empty.svelte": "",
  };
  for (const [file, text] of Object.entries(files)) writeFileSync(join(cwd, file), text);
  function inspect(file, source, reuseAnalysis) {
    const program = join(cwd, reuseAnalysis ? "fast.json" : "ordinary.json");
    const result = plugin.parse(file, source, { program, reuseAnalysis });
    const { esTreeNodeToTSNodeMap: forward, tsNodeToESTreeNodeMap: reverse } = result.services;
    const tsFile = result.services.program.getSourceFile(file);
    const tree = [];
    traverseNodes(result.ast, {
      visitorKeys: result.visitorKeys,
      enterNode(node) {
        tree.push(node);
      },
      leaveNode() {},
    });
    const live = new Set(tree);
    const mapped = [];
    for (const node of tree) {
      const bound = forward.get(node);
      if (!bound) continue;
      assert.equal(bound.getSourceFile(), tsFile);
      if (reuseAnalysis) {
        const authored = reverse.get(bound);
        assert.ok(live.has(authored), node.type);
        assert.equal(forward.get(authored), bound);
        assert.ok(authored.range[1] <= source.length);
      }
      mapped.push([node.type, node.range, bound.kind, bound.pos, bound.end]);
    }
    if (source.length) assert.ok(mapped.length > 0);
    return {
      mapped,
      projection: result._virtualScriptCode,
      syntax: tree.map((n) => [n.type, n.range, n.loc, n.parent?.type]),
      tokens: result.ast.tokens,
      comments: result.ast.comments,
      scopes: result.scopeManager.scopes.map((s) => [
        s.type,
        s.variables.map((v) => [
          v.name,
          v.references.map((r) => [r.identifier.range, r.isRead(), r.isWrite()]),
        ]),
      ]),
    };
  }
  for (const [name, source] of Object.entries(files)) {
    const file = join(cwd, name);
    assert.deepEqual(inspect(file, source, true), inspect(file, source, false), name);
  }
});

test("embedded syntax keeps TypeScript-ESTree optional values and defers unsupported nodes", () => {
  function prepare(text) {
    const options = { filePath: "item.svelte", sourceType: "module", range: true, loc: true };
    const { ast } = parseEmbeddedScript(options.filePath, text, { lang: "ts", includeAst: true });
    return { services: scriptServices(ast, text, options), ast };
  }
  const { ast, services } = prepare(
    '  type A = import("./a").Item; function assert(x: unknown): asserts x {} let n;',
  );
  assert.ok(services);
  assert.deepEqual(ast.range, [0, ast.body.at(-1).range[1]]);
  assert.equal(ast.body[0].typeAnnotation.typeArguments, null);
  assert.equal(ast.body[0].typeParameters, undefined);
  assert.equal(ast.body[1].returnType.typeAnnotation.typeAnnotation, null);
  assert.equal(ast.body[2].declarations[0].id.typeAnnotation, undefined);
  assert.equal(ast.body[2].declarations[0].init, null);
  assert.equal(prepare("class C { f(@tag x = 1) {} }").services, undefined);
  assert.equal(prepare("let n: Array<!number>;").services, undefined);
  assert.equal(prepare("enum E { A, B = 2 }").services, undefined);
});
