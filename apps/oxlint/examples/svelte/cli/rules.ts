import type { Config } from "./config.ts";
import { join } from "node:path";
import framework from "./runtime/framework.json";
const syntaxRules = [
  "no-var",
  "prefer-const",
  "prefer-rest-params",
  "prefer-spread",
  "typescript/ban-ts-comment",
  "no-array-constructor",
  "typescript/no-duplicate-enum-values",
  "typescript/no-empty-object-type",
  "typescript/no-explicit-any",
  "typescript/no-extra-non-null-assertion",
  "typescript/no-misused-new",
  "typescript/no-namespace",
  "typescript/no-non-null-asserted-optional-chain",
  "typescript/no-require-imports",
  "typescript/no-this-alias",
  "typescript/no-unnecessary-type-constraint",
  "typescript/no-unsafe-declaration-merging",
  "typescript/no-unsafe-function-type",
  "no-unused-expressions",
  "typescript/no-wrapper-object-types",
  "typescript/prefer-as-const",
  "typescript/prefer-namespace-keyword",
  "typescript/triple-slash-reference",
];
const typedRules = [
  "typescript/await-thenable",
  "typescript/no-array-delete",
  "typescript/no-base-to-string",
  "typescript/no-duplicate-type-constituents",
  "typescript/no-floating-promises",
  "typescript/no-for-in-array",
  "typescript/no-implied-eval",
  "typescript/no-misused-promises",
  "typescript/no-redundant-type-constituents",
  "typescript/no-unnecessary-type-assertion",
  "typescript/no-unsafe-argument",
  "typescript/no-unsafe-assignment",
  "typescript/no-unsafe-call",
  "typescript/no-unsafe-enum-comparison",
  "typescript/no-unsafe-member-access",
  "typescript/no-unsafe-return",
  "typescript/no-unsafe-unary-minus",
  "typescript/only-throw-error",
  "typescript/prefer-promise-reject-errors",
  "typescript/require-await",
  "typescript/restrict-plus-operands",
  "typescript/restrict-template-expressions",
  "typescript/unbound-method",
];
export type Pass = "syntax" | "all" | "framework" | "native";
export type SvelteProject = { targets?: string[]; cache?: string };

export function configuration(
  config: Config,
  tools: string,
  pass: Pass,
  project: SvelteProject,
) {
  const typed = pass !== "syntax";
  const common = {
    plugins: ["typescript"],
    categories: { correctness: "off" },
  };
  const sources = ["**/*.{ts,tsx,svelte}"];
  const native = Object.fromEntries(typedRules.map((name) => [name, "error"]));
  const components = ["**/*.svelte", "**/*.svelte.ts"];
  // A nested void must not hide a dropped rejection when a callback moves
  // between a component, a rune module and a regular web helper.
  const webPromises = {
    files: [...components, join(config.app, "**/*.{ts,tsx}")],
    rules: {
      "typescript/no-floating-promises": [
        "error",
        { ignoreVoid: false, checkNested: true, checkThenables: true },
      ],
    },
  };
  if (pass === "native")
    return {
      ...common,
      overrides: [{ files: sources, rules: native }, webPromises],
    };
  // A plain TS scope still runs all native typed and import rules. Avoid
  // loading the JS parser and its rules when no Svelte target can use them.
  const hasSvelte = project.targets?.length !== 0;
  const svelte = {
    name: join(tools, "svelte.mjs"),
    options: typed
      ? {
          mapperProject: join(tools, "package.json"),
          program: join(config.app, "tsconfig.json"),
          reuseAnalysis: true,
          ...project,
        }
      : {},
  };
  const componentRules = {
    files: components,
    rules: {
      ...Object.fromEntries(
        Object.entries(framework).map(([name, severity]) => [
          "svelte/" + name,
          severity,
        ]),
      ),
      "no-inner-declarations": "error",
      ...(!typed ? { "svelte/no-navigation-without-resolve": "off" } : {}),
    },
  };
  const unused = [
    "error",
    { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
  ];
  return {
    ...common,
    languagePlugins: hasSvelte ? [svelte] : [],
    jsPlugins: hasSvelte ? [join(tools, "framework.mjs")] : [],
    overrides: [
      {
        files: sources,
        rules: {
          ...Object.fromEntries(syntaxRules.map((name) => [name, "error"])),
          ...(pass === "all" ? native : {}),
          "no-unused-vars": unused,
        },
      },
      ...(config.scripts?.length
        ? [
            {
              files: config.scripts,
              rules: { "no-unused-vars": unused, "no-undef": "error" },
            },
          ]
        : []),
      ...(hasSvelte ? [componentRules] : []),
      ...(pass === "all" ? [webPromises] : []),
      {
        files: ["**/*.svelte"],
        rules: {
          "no-var": "off",
          "prefer-const": "off",
          "prefer-rest-params": "off",
          "prefer-spread": "off",
        },
      },
      ...(config.overrides ?? []).map((entry) => ({ ...entry })),
    ],
  };
}
