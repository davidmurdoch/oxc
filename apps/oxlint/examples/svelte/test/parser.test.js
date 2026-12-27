import assert from "node:assert/strict";
import test from "node:test";
import plugin from "../index.js";

function load(source, path = "App.svelte") {
  return plugin.load(path, plugin.parse(path, source), source);
}

test("module reads, local shadowing, writes and props", () => {
  const source = `<script module lang="ts">const mod = 1;</script>
<script lang="ts">
  let x = $state(0);
  let { value = $bindable() }: { value?: string } = $props();
  const item = 0;
  const items = [mod];
</script>
{#each items as item (item)}<input bind:value={x}/>{item}{/each}
<button onclick={() => x = 1}>go</button>`;
  const file = load(source);
  const uses = file.markupReferences.map((r) => r.name + ":" + r.kind);
  for (const use of ["mod:read", "items:read", "x:read-write", "x:write", "value:read-write"]) {
    assert.ok(uses.includes(use), JSON.stringify(uses));
  }
  assert.ok(!uses.includes("item:read"));
  assert.deepEqual(
    file.expressionRanges.map((r) => source.slice(...r)),
    ["items", "item", "x", "item", "() => x = 1"],
  );
});

test("real template scopes and UTF-16 comment ranges", () => {
  const text = `<script lang="ts"></script>😀\r\n<!-- eslint-disable-next-line svelte/no-at-html-tags -->
{#snippet card(item: string)}{@html item}{/snippet}
{#await request then data}{@render card(data)}{:catch error}{error.message}{/await}`;
  const file = load(text);
  assert.ok(file.parserServices.isSvelte);
  assert.ok(file.scopeManager.scopes.some((scope) => scope.set.has("data")));
  assert.equal(
    file.markupComments[0].text.trim(),
    "eslint-disable-next-line svelte/no-at-html-tags",
  );
  assert.equal(file.markupComments[0].range[0], text.indexOf("<!--"));
  assert.deepEqual(
    file.expressionRanges.map((r) => text.slice(...r)),
    ["item", "request", "card(data)", "error.message"],
  );
});

test("runes in a TypeScript module remain script nodes", () => {
  const file = load("export const count = $state.deep({ n: 0 });", "state.svelte.ts");
  assert.equal(file.ast.body[0].type, "ExportNamedDeclaration");
  assert.equal(file.parserServices.isSvelteScript, true);
});
