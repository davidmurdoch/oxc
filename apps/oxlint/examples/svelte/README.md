# Svelte language plugin for Oxlint

This adapter targets Svelte 5.63.0 with runes. It requires the experimental
language plugin host in this series. The published Oxlint 1.99 CLI cannot
load it. Install the example's own dependencies in this directory. Keep
the Svelte compiler visible from the application, too.

The example returns the Svelte ESTree, scope manager, comments and parser
services to JS rules. Script references from the template are resolved by
the parser. Each block, snippet and await locals can shadow a script
variable without marking it used. Native rules resolve inter-script reads
by the declaration's source offset, so a module cannot read an
instance binding, and template uses of a shadowing instance declaration
do not consume the module binding. Runes and store subscriptions resolve
at the reference, leaving unknown names visible to no-undef. Binding writes and reads flow into
native script rules. The template expression pass takes source ranges
from the same AST and reuses the native TypeScript parser. Its rules are
listed in lint_expressions in crates/oxc_linter/src/language_file.rs.

## Configuration

In a project using the example via a local path, set both module paths
relative to the config. Install eslint-plugin-svelte in the project.
The following selects a small set of checks for illustration. Existing
projects should inventory their own rules and options before migrating.

```json
{
  "languagePlugins": [{ "name": "./svelte/index.js", "options": { "projectService": true } }],
  "jsPlugins": ["eslint-plugin-svelte", "./svelte/checks.js"],
  "rules": {
    "eqeqeq": "error",
    "svelte/no-at-html-tags": "error",
    "svelte/require-each-key": "error",
    "checks/no-unused-vars": "error",
    "checks/no-floating-promises": "error",
    "checks/no-unsafe-assignment": "error"
  }
}
```

The optional checks plugin exposes typescript-eslint and ESLint's
no-restricted-imports with ECMAScript regular expressions. It requires the
example's dev dependencies. A JS rule has its own name in the config and
directives. Resolve duplicate rule names explicitly when a native default
and a JS rule would both run. For type-aware JS rules set projectService
and include the file in a TypeScript project. Use the CLI from the project
root. These rules run on the Svelte AST and do not need --type-aware.
The cost includes building a TypeScript program.

## Content mappers

For a separate trial of native typed rules install tsrs and
@sveltejs/ts-content-mapper in the project, configure contentMappers
in tsconfig.json with the mapper package and the .svelte extension,
and run --type-aware --run-external-code with trusted dependencies.
This permits execution of project code. Do not assume a released
backend maps lint diagnostics just because type checking works.
The integration keeps no-unsafe-assignment enabled. Check output for
reports introduced by the generated props initializer. The published
tsrs 7.1.0 missed a component promise and incorrectly narrowed a rune
in a .svelte.ts file during development.

The TSRS development commit
4e41eb73ea829ccc69af899fa52b660dc48e3ae6 reports both authored
component promises. It still reports a spurious unsafe assignment at
typed $props() and a spurious unnecessary condition for mutable
$state in $derived. For the mixed profile use
typescript/no-floating-promises with --type-aware --run-external-code
and keep checks/no-unsafe-assignment and checks/no-unnecessary-condition
on projectService. Select one implementation of each rule. The JS rules
read the TypeScript 6 project. Only the native typed rules use the 7.1
mapper. The CLI flag --type-check additionally requests compiler
diagnostics and is outside this lint test.

To run the mapper test in addition to the normal tests, build the pinned
TSRS checkout with cargo build --release -p tsrs_cli. In this example
directory with the dev dependencies installed, run

    TSRS_BINARY=/absolute/path/to/tsrs/target/release/tsrs \
      OXLINT_TSGOLINT_PATH="$PWD/node_modules/.bin/tsrs-lint" npm test

The tsrs npm package supplies the launcher and the mapper's TypeScript
API. TSRS_BINARY selects the binary. The test intentionally fails if
the backend loses component lint diagnostics.

## Boundaries

- The native expression pass handles a defined set of local syntax checks.
  It does not resolve names across expressions. Use the full language tree
  for scope-sensitive JS rules. It does not run arbitrary native rules on
  generated code. Diagnostics on expressions are read only. Framework
  rules can provide direct source edits.
- The host and its JS visitor bridge are experimental. Do not assume
  ESLint processor behavior, arbitrary parser options or editor parity.
  In particular, the Svelte system and comment-directive rules rely on
  shared state from the ESLint processor. The host instead applies markup
  directives to both JS and native rules. Processor-specific ignoreWarnings
  and reporting of redundant directives are outside this adapter.
  JS rules see the parser's scope manager, which can merge like-named
  module and instance declarations. Native section resolution is separate.
- No legacy Svelte version support, embedded CSS linting or preprocessors
  are provided by this adapter.
- Tests exercise the compiled Node CLI, including a template-only file,
  module and instance reads, rune files, typed props, event handlers,
  import policy, directive scope, BOM, emoji, CRLF and repeated fixes.
  Run npm test here after building Oxlint.
