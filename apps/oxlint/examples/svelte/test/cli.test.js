import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../../../dist/cli.js", import.meta.url));
const root = fileURLToPath(new URL("../", import.meta.url));

function fixture(t, files, rules, typed = false, mapped = false, settings = {}) {
  const cwd = mkdtempSync(join(root, "test-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const put = (file, text) => writeFileSync(join(cwd, file), text);
  for (const [file, text] of Object.entries(files)) put(file, text);
  put(
    "tsconfig.json",
    JSON.stringify({
      compilerOptions: {
        strict: true,
        allowJs: typed === "program",
        checkJs: typed === "program",
        target: "esnext",
        module: "esnext",
        moduleResolution: "bundler",
        types: ["svelte"],
        skipLibCheck: true,
      },
      include: ["**/*.ts", "**/*.svelte"],
      contentMappers: mapped
        ? [{ package: "@sveltejs/ts-content-mapper", extensions: [".svelte"] }]
        : undefined,
    }),
  );
  put(
    ".oxlintrc.json",
    JSON.stringify({
      languagePlugins: [
        {
          name: "../index.js",
          options:
            typed === "program"
              ? { program: "tsconfig.json" }
              : { projectService: typed, mapperProject: mapped ? "tsconfig.json" : undefined },
        },
      ],
      jsPlugins: ["eslint-plugin-svelte", ...(typed ? ["../checks.js"] : [])],
      plugins: ["typescript"],
      categories: { correctness: "off" },
      settings,
      rules,
    }),
  );
  return {
    put,
    read: (file) => readFileSync(join(cwd, file), "utf8"),
    run(...args) {
      const result = spawnSync(
        process.execPath,
        [cli, "--threads=1", "-f", "json", ...args, ...Object.keys(files)],
        { cwd, encoding: "utf8" },
      );
      assert.ok([0, 1].includes(result.status), result.stderr + result.stdout);
      const report = JSON.parse(result.stdout);
      assert.equal(report.number_of_files, Object.keys(files).length);
      return report.diagnostics;
    },
  };
}

test("native script and expression lint, template-only file, spans, suppression", (t) => {
  const source =
    '\uFEFF<script lang="ts">const unused=42;let n=$state(1);</script>\r\n🐢<input bind:value={n}/>\r\n<!-- eslint-disable-next-line svelte/no-at-html-tags -->\r\n{@html n}\r\n<button onclick={() => {debugger; n++}}>{n == 1}</button>';
  const f = fixture(
    t,
    { "A.svelte": source, "B.svelte": "🐢{@html raw}" },
    {
      "no-unused-vars": "error",
      "prefer-const": "error",
      eqeqeq: "error",
      "no-debugger": "error",
      "svelte/no-at-html-tags": "error",
    },
  );
  const reports = f.run();
  const found = reports.map((d) => {
    const { offset, length } = d.labels[0].span;
    return [
      d.code,
      Buffer.from(f.read(d.filename))
        .subarray(offset, offset + length)
        .toString(),
    ];
  });
  assert.deepEqual(
    found.sort(),
    [
      ["eslint(eqeqeq)", "=="],
      ["eslint(no-debugger)", "debugger;"],
      ["eslint(no-unused-vars)", "unused"],
      ["svelte(no-at-html-tags)", "{@html raw}"],
    ].sort(),
  );
});

test("safe framework fix is localized and idempotent", (t) => {
  const f = fixture(
    t,
    { "Fix.svelte": '<p>🐢{"ok"}</p>' },
    { "svelte/no-useless-mustaches": "error" },
  );
  assert.equal(f.run().length, 1);
  assert.deepEqual(f.run("--fix"), []);
  assert.equal(f.read("Fix.svelte"), "<p>🐢ok</p>");
  assert.deepEqual(f.run("--fix"), []);
});

test("typed components, import policy and reactive narrowing", (t) => {
  const files = {
    "Good.svelte": `<script lang="ts">
      import "#private/public";
      let { submit }: {submit:()=>Promise<void>} = $props();
      void submit();
    </script><button onclick={()=>void submit()}>Save</button>`,
    "Bad.svelte": `<script lang="ts">
      import "#private/bad";
      let { submit }: {submit:()=>Promise<void>} = $props();
      submit();
      const value: string = JSON.parse('""');
    </script><button onclick={()=>{submit()}}>{value}</button>`,
    "state.svelte.ts": `let open=$state(false);
      export const label=$derived(open ? "Close" : "Open");
      export function toggle(){open=!open}
      Promise.resolve(1);`,
  };
  const f = fixture(
    t,
    files,
    {
      "checks/no-floating-promises": "error",
      "checks/no-unsafe-assignment": "error",
      "checks/no-unnecessary-condition": "error",
      "checks/no-restricted-imports": ["error", { patterns: [{ regex: "^#private/(?!public$)" }] }],
    },
    true,
  );
  const reports = f.run();
  assert.deepEqual(
    reports.map((d) => d.filename + " " + d.code).sort(),
    [
      "Bad.svelte checks(no-floating-promises)",
      "Bad.svelte checks(no-floating-promises)",
      "Bad.svelte checks(no-restricted-imports)",
      "Bad.svelte checks(no-unsafe-assignment)",
      "state.svelte.ts checks(no-floating-promises)",
    ].sort(),
  );
});

test("block locals cannot consume a shadowed script binding", (t) => {
  const source = `<script module lang="ts">const mod = [1]</script>
<script lang="ts">const item = 1; let {items = mod}: {items?: number[]} = $props()</script>
{#each items as item (item)}<span title={item == 1 ? "one":"other"}>{item}</span>{/each}`;
  const f = fixture(
    t,
    { "App.svelte": source },
    { "no-unused-vars": "error", eqeqeq: "error", "prefer-const": "error" },
  );
  const reports = f.run();
  assert.deepEqual(reports.map((d) => d.code).sort(), ["eslint(eqeqeq)", "eslint(no-unused-vars)"]);
  assert.match(reports.find((d) => d.code === "eslint(no-unused-vars)").message, /item/);
});

test("markup directives cover template expressions without suppressing siblings", (t) => {
  const f = fixture(
    t,
    { "NoScript.svelte": "<!-- eslint-disable-next-line eqeqeq -->\n{a == 1}\n{b == 2}" },
    { eqeqeq: "error" },
  );
  const reports = f.run();
  assert.deepEqual(
    reports.map((d) => [d.code, d.labels[0].span.line]),
    [["eslint(eqeqeq)", 3]],
  );
});

test("module scripts cannot consume instance variables or shadowed module names", (t) => {
  const source = `🐢<script module lang="ts">
const shared = 1;
export const fromModule = instanceOnly;
</script>
<script lang="ts">
const shared = 2;
const instanceOnly = 3;
</script>
{shared}`;
  const f = fixture(t, { "App.svelte": source }, { "no-unused-vars": "error" });
  assert.deepEqual(
    f
      .run()
      .map((d) => [d.code, d.labels[0].span.line])
      .sort(),
    [
      ["eslint(no-unused-vars)", 2],
      ["eslint(no-unused-vars)", 7],
    ],
  );
});

test("typed props stay clean and unsafe assignment spans survive Unicode", (t) => {
  const source = `<script lang="ts">
let { value }: { value: string } = $props();
/* 🐢 */ const unsafe: string = JSON.parse(value);
</script>
{unsafe}`;
  const f = fixture(
    t,
    { "Unicode.svelte": source, "Markup.svelte": "🐢{@html untrusted}", "Empty.svelte": "" },
    { "checks/no-unsafe-assignment": "error", "svelte/no-at-html-tags": "error" },
    true,
  );
  const diagnostics = f.run();
  assert.deepEqual(diagnostics.map((d) => [d.filename, d.code]).sort(), [
    ["Markup.svelte", "svelte(no-at-html-tags)"],
    ["Unicode.svelte", "checks(no-unsafe-assignment)"],
  ]);
  for (const diagnostic of diagnostics) {
    const { offset, length } = diagnostic.labels[0].span;
    const input = Buffer.from(f.read(diagnostic.filename));
    assert.equal(
      input.subarray(offset, offset + length).toString(),
      diagnostic.filename === "Markup.svelte"
        ? "{@html untrusted}"
        : "unsafe: string = JSON.parse(value)",
    );
  }
});

test("runes, subscriptions and module imports resolve without hiding misspellings", (t) => {
  const f = fixture(
    t,
    {
      "App.svelte": `<script module>const mod = 2;</script>
<script>
let count = $state(mod);
const store = createStore();
$effect(() => { count += $store });
</script>
{count}`,
      "counter.svelte.ts": "export const count = $state(1); $typo(count);",
    },
    { "no-undef": "error" },
  );
  const reports = f.run();
  assert.deepEqual(reports.map((d) => d.message).sort(), [
    "'$typo' is not defined.",
    "'createStore' is not defined.",
  ]);
});

test("modern declarations, function bindings, snippet and await clauses preserve source offsets", (t) => {
  const source = `<script lang="ts">let value = $state(1); const promise = Promise.resolve(value);</script>
{const visible = value == 1}
{#snippet card(n: number)}{n == 2}{/snippet}
{#await promise then data}
  {@render card(data == 3 ? data : value)}
{:catch reason}
  {reason == 4}
{/await}
<input bind:value={() => value == 5, (v) => {value = v}} />
{visible}`;
  const f = fixture(t, { "Modern.svelte": source }, { eqeqeq: "error", "no-unused-vars": "error" });
  assert.deepEqual(
    f
      .run()
      .map((d) => [d.code, d.labels[0].span.offset])
      .sort((a, b) => a[1] - b[1]),
    Array.from(source.matchAll(/==/g), (m) => ["eslint(eqeqeq)", m.index]),
  );
});

test(
  "TS 7.1 mapper and JS rules share components without duplicate diagnostics",
  { skip: !process.env.OXLINT_TSGOLINT_PATH },
  (t) => {
    const files = {
      "App.svelte": `<script lang="ts">
let { submit }: {submit:()=>Promise<void>} = $props();
/* 🐢 */ submit();
const unsafe: string = JSON.parse('""');
</script>
<button onclick={()=>{submit()}}>{unsafe}</button>`,
      "Empty.svelte": "",
      "Markup.svelte": "🐢{@html raw}",
      "counter.svelte.ts": `let open=$state(false);
export const label=$derived(open ? "Close" : "Open");
export function toggle(){open=!open}
Promise.resolve(1);`,
    };
    const f = fixture(
      t,
      files,
      {
        "typescript/no-floating-promises": "error",
        "checks/no-unsafe-assignment": "error",
        "checks/no-unnecessary-condition": "error",
        "svelte/no-at-html-tags": "error",
      },
      true,
      true,
    );
    const diagnostics = f.run("--type-aware", "--run-external-code");
    assert.deepEqual(
      diagnostics
        .map((d) => {
          const { offset, length, line } = d.labels[0].span;
          return [
            d.filename,
            d.code,
            line,
            Buffer.from(files[d.filename])
              .subarray(offset, offset + length)
              .toString(),
          ];
        })
        .sort(),
      [
        ["App.svelte", "typescript(no-floating-promises)", 3, "submit()"],
        ["App.svelte", "typescript(no-floating-promises)", 6, "submit()"],
        ["App.svelte", "checks(no-unsafe-assignment)", 4, `unsafe: string = JSON.parse('""')`],
        ["Markup.svelte", "svelte(no-at-html-tags)", 1, "{@html raw}"],
        ["counter.svelte.ts", "typescript(no-floating-promises)", 4, "Promise.resolve(1)"],
      ].sort(),
    );
  },
);

test("Svelte processor tracks used directives, reports stale ones and honors ignoreWarnings", (t) => {
  const f = fixture(
    t,
    {
      "Used.svelte":
        "<!-- eslint-disable-next-line svelte/no-at-html-tags -->\n{@html x}\n{@html y}",
      "Stale.svelte": "<!-- eslint-disable-next-line svelte/no-at-html-tags -->\n<p>{value}</p>",
      "Other.svelte": "{@debug item}",
    },
    {
      "svelte/system": "error",
      "svelte/comment-directive": ["error", { reportUnusedDisableDirectives: true }],
      "svelte/no-at-html-tags": "error",
      "svelte/no-at-debug-tags": "warn",
    },
    false,
    false,
    { svelte: { ignoreWarnings: ["svelte/no-at-debug-tags"] } },
  );
  assert.deepEqual(
    f
      .run()
      .map((d) => [d.filename, d.code, d.labels[0]?.span.line])
      .sort(),
    [
      ["Stale.svelte", "svelte(comment-directive)", 1],
      ["Used.svelte", "svelte(no-at-html-tags)", 3],
    ],
  );
});
test(
  "native typed Svelte contracts preserve real unsafety and real constant conditions",
  { skip: !process.env.OXLINT_TSGOLINT_PATH },
  (t) => {
    const files = {
      "App.svelte": `<script lang="ts">
let { value }: { value: string } = $props();
/* 🐢 */ const unsafe: string = JSON.parse(value);
</script>{unsafe}`,
      "Mutable.svelte.ts": `let open = $state(false);
 export const label = $derived(open ? "Close":"Open");
 export const immediate = open ? 1:0;
 export function toggle(){open=!open}
 const locked=false;
 export const constant=$derived(locked?1:0);`,
      "Shadow.svelte.ts": `function $props(): any { return {}; }
 export const {danger}: {danger:string} = $props();`,
      "Bad.svelte": `<script lang="ts">
 let { name = JSON.parse("null") }: {name?:string}=$props();
 </script>{name}`,
      "Empty.svelte": "",
      "Markup.svelte": "🐢{@html raw}",
    };
    const f = fixture(
      t,
      files,
      {
        "typescript/no-unsafe-assignment": "error",
        "typescript/no-unnecessary-condition": "error",
        "svelte/no-at-html-tags": "error",
      },
      false,
      true,
    );
    const reports = f.run("--type-aware", "--run-external-code");
    assert.deepEqual(
      reports
        .map((d) => {
          const { offset, length, line } = d.labels[0].span;
          return [
            d.filename,
            d.code,
            line,
            Buffer.from(files[d.filename])
              .subarray(offset, offset + length)
              .toString(),
          ];
        })
        .sort(),
      [
        ["App.svelte", "typescript(no-unsafe-assignment)", 3, "unsafe: string = JSON.parse(value)"],
        ["Bad.svelte", "typescript(no-unsafe-assignment)", 2, 'name = JSON.parse("null")'],
        ["Markup.svelte", "svelte(no-at-html-tags)", 1, "{@html raw}"],
        ["Mutable.svelte.ts", "typescript(no-unnecessary-condition)", 3, "open"],
        ["Mutable.svelte.ts", "typescript(no-unnecessary-condition)", 6, "locked"],
        [
          "Shadow.svelte.ts",
          "typescript(no-unsafe-assignment)",
          2,
          "{danger}: {danger:string} = $props()",
        ],
      ].sort(),
    );
  },
);

test("native expression checks visit template binding defaults and keys", (t) => {
  const f = fixture(
    t,
    {
      "Pattern.svelte": `{#snippet show({a = x == 1})}{a}{/snippet}
{#each rows as {b = y == 2} (b)}{b}{/each}
{#await data then [v = z == 3]}{v}{/await}
{#if ok}{@const {[k == 4]: n = w == 5} = value}{n}{/if}`,
    },
    { eqeqeq: "error" },
  );
  assert.deepEqual(
    f
      .run()
      .map((d) => [d.code, d.labels[0].span.line])
      .sort(),
    [1, 2, 3, 4, 4].map((line) => ["eslint(eqeqeq)", line]),
  );
});

test(
  "native mapped props objects, promise keys and authored unsafe attributes",
  { skip: !process.env.OXLINT_TSGOLINT_PATH },
  (t) => {
    const files = {
      "Key.svelte": `<script lang="ts">
let props: { text:string }=$props();
const request=Promise.resolve(props.text);
const raw: any = 1;
request;
</script>
🐢{#key request}<input title={raw}/>{/key}
{#key Promise.resolve(1)}<button onclick={()=>{Promise.resolve(2)}}>ok</button>{/key}
{#await request then name}{name}{/await}`,
    };
    const f = fixture(
      t,
      files,
      { "typescript/no-floating-promises": "error", "typescript/no-unsafe-assignment": "error" },
      false,
      true,
    );
    const reports = f.run("--type-aware", "--run-external-code");
    assert.deepEqual(
      reports
        .map((d) => {
          const { offset, length, line } = d.labels[0].span;
          return [
            d.code,
            line,
            Buffer.from(files[d.filename])
              .subarray(offset, offset + length)
              .toString(),
          ];
        })
        .sort(),
      [
        ["typescript(no-floating-promises)", 5, "request"],
        ["typescript(no-floating-promises)", 8, "Promise.resolve(2)"],
        ["typescript(no-unsafe-assignment)", 7, "raw"],
      ].sort(),
    );
  },
);

test(
  "mapped snippet contextual types and explicit any stay distinct",
  { skip: !process.env.OXLINT_TSGOLINT_PATH },
  (t) => {
    const files = {
      "Frame.svelte": `<script lang="ts">
 import type {Snippet} from "svelte";
 let {children}: {children:Snippet<[label:string]>}=$props();
 </script>{@render children("ready")}`,
      "Text.svelte": `<script lang="ts">let {label}: {label:string}=$props();</script>{label}`,
      "Consumer.svelte": `<script lang="ts">
 import Frame from './Frame.svelte';
 import Text from './Text.svelte';
 let {unsafe}: {unsafe:any}=$props();
 </script>
 <Frame>{#snippet children(label)}<Text {label}/>{/snippet}</Frame>
 🐢<Text label={unsafe}/>`,
    };
    const f = fixture(t, files, { "typescript/no-unsafe-assignment": "error" }, false, true);
    const reports = f.run("--type-aware", "--run-external-code");
    assert.deepEqual(
      reports.map((d) => [
        d.filename,
        d.code,
        d.labels[0].span.line,
        d.labels[0].span.offset,
        d.labels[0].span.length,
      ]),
      [
        [
          "Consumer.svelte",
          "typescript(no-unsafe-assignment)",
          7,
          Buffer.from(files["Consumer.svelte"]).lastIndexOf("unsafe"),
          6,
        ],
      ],
    );
  },
);

test("shared project retains JSDoc, template-only promises and typed script spans", (t) => {
  const files = {
    "JS.svelte":
      "<script>/** @type {() => Promise<void>} */ let submit = () => Promise.resolve();</script>🐢<button onclick={() => {submit();}}>Run</button>",
    "Bare.svelte": "😀<button onclick={() => {Promise.resolve(1);}}>Run</button>",
    "Good.svelte":
      '<script lang="ts">let {run}: {run:()=>Promise<void>} = $props();</script><button onclick={()=>void run()}>ok</button>',
    "Mixed.svelte":
      '<script module lang="ts">export const api=Promise.resolve</script>\r\n<script lang="ts">const value: number = JSON.parse("1");</script>{value}',
  };
  const f = fixture(
    t,
    files,
    {
      "checks/no-floating-promises": "error",
      "checks/no-unsafe-assignment": "error",
    },
    "program",
  );
  const reports = f.run();
  assert.deepEqual(
    reports
      .map((d) => {
        const { offset, length } = d.labels[0].span;
        return [
          d.filename,
          d.code,
          Buffer.from(files[d.filename])
            .subarray(offset, offset + length)
            .toString(),
        ];
      })
      .sort(),
    [
      ["Bare.svelte", "checks(no-floating-promises)", "Promise.resolve(1);"],
      ["JS.svelte", "checks(no-floating-promises)", "submit();"],
      ["Mixed.svelte", "checks(no-unsafe-assignment)", 'value: number = JSON.parse("1")'],
    ],
  );
});

test("component imports supply callable exports and contextual props", (t) => {
  const files = {
    "Child.svelte":
      '<script module lang="ts">export const save = async () => 1;</script>\n' +
      '<script lang="ts">let {action, format}: {action:{run:()=>void}, format:(value:string)=>string} = $props();</script>{format("ok")}',
    "JS.svelte":
      '<script module>/** @type {(input: string) => Promise<number>} */ export const launch = JSON.parse("null");</script>',
    "Use.svelte":
      '<script lang="ts">\n' +
      'import Child, { save } from "./Child.svelte";\n' +
      'import { launch } from "./JS.svelte";\n' +
      "const maybe = (): void | Promise<number> => Math.random() ? save() : undefined;\n" +
      'save(); launch("1");\n' +
      "</script>😀\n" +
      "<Child action={{ run: () => save() }} format={value => value as string}/>\n" +
      "<Child action={{ run: maybe }} format={value => value}/>\n" +
      "<Child action={{ run: () => void save() }} format={value => value.toUpperCase()}/>",
  };
  const f = fixture(
    t,
    files,
    {
      "checks/no-floating-promises": "error",
      "checks/no-misused-promises": "error",
      "checks/no-unnecessary-type-assertion": "error",
    },
    "program",
  );
  const reports = f.run();
  assert.deepEqual(
    reports
      .map((d) => {
        const { offset, length, line } = d.labels[0].span;
        return [
          d.filename,
          d.code,
          line,
          Buffer.from(files[d.filename])
            .subarray(offset, offset + length)
            .toString(),
        ];
      })
      .sort(),
    [
      ["Use.svelte", "checks(no-floating-promises)", 5, "save();"],
      ["Use.svelte", "checks(no-floating-promises)", 5, 'launch("1");'],
      ["Use.svelte", "checks(no-misused-promises)", 7, "run: "],
      ["Use.svelte", "checks(no-misused-promises)", 8, "maybe"],
      ["Use.svelte", "checks(no-unnecessary-type-assertion)", 7, "value as string"],
    ].sort(),
  );
});

test("declarations and real rune modules take precedence over components", (t) => {
  const f = fixture(
    t,
    {
      "Child.svelte": '<script module lang="ts">export const save = async () => 1;</script>',
      "Use.svelte": '<script lang="ts">import { save } from "./Child.svelte"; save();</script>',
    },
    { "checks/no-floating-promises": "error" },
    "program",
  );
  const floating = () => f.run().map((d) => [d.filename, d.code]);
  assert.deepEqual(floating(), [["Use.svelte", "checks(no-floating-promises)"]]);
  f.put("Child.svelte.d.ts", "export declare function save(): number;");
  assert.deepEqual(floating(), []);
  f.put("Child.svelte.ts", "export const save = async () => 1;");
  assert.deepEqual(floating(), [["Use.svelte", "checks(no-floating-promises)"]]);
});

test("package aliases resolve Svelte components without capturing .svelte.js", (t) => {
  const f = fixture(
    t,
    {
      "Child.svelte": '<script module lang="ts">export const save = async () => 1;</script>',
      "Use.svelte":
        '<script lang="ts">import { save } from "#child"; import { save as other } from "./Child.svelte.js"; save(); other();</script>',
    },
    { "checks/no-floating-promises": "error" },
    "program",
  );
  f.put("package.json", JSON.stringify({ imports: { "#child": "./Child.svelte" } }));
  const issues = f.run();
  assert.equal(issues.length, 1);
  assert.equal(issues[0].code, "checks(no-floating-promises)");
  assert.equal(issues[0].labels[0].span.offset, f.read("Use.svelte").indexOf("save();"));
});

test("template expressions allow await and lint its operand", (t) => {
  const f = fixture(
    t,
    {
      "Await.svelte":
        '<script lang="ts">const promise = Promise.resolve(1)</script>\n{const value = $derived(await promise == 1)}\n{value}',
    },
    { eqeqeq: "error" },
  );
  const reports = f.run();
  assert.deepEqual(
    reports.map((d) => d.code),
    ["eslint(eqeqeq)"],
  );
  const { offset, length } = reports[0].labels[0].span;
  assert.equal(f.read("Await.svelte").slice(offset, offset + length), "==");
});

test("script generics count as external type references to imports", (t) => {
  const f = fixture(
    t,
    {
      "Generic.svelte":
        '<script lang="ts" generics="T extends Base">import type { Base, Other } from "./types"; let { value }: { value: T } = $props();</script>{value}',
    },
    { "no-unused-vars": "error" },
  );
  const reports = f.run();
  assert.deepEqual(
    reports.map((d) => d.code),
    ["eslint(no-unused-vars)"],
  );
  assert.match(reports[0].message, /Other/);
});
