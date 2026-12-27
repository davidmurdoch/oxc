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
Set the language plugin option "mapperProject" to the tsconfig path
relative to the CLI working directory for this single-project profile.
For example, use {"mapperProject":"src/web/tsconfig.json"}.
This verifies that the application and the svelte2tsx helper declarations
resolve the same version of Svelte. Different versions can silently
change a contextual snippet parameter from string to any. Install the
mapper in the target workspace with the same Svelte peer as the app.
The check follows Node resolution for the standard mapper. When the
parser provides a TypeScript program it also checks the Svelte declaration
files in that initial program for a mismatched transitive peer. Without
parser services only the direct resolutions are checked. It cannot
account for arbitrary aliases, custom mappers or separate configs in
other workspaces. Run each configured project separately. A JS-only
setup does not need this option.
This permits execution of project code. Do not assume a released
backend maps lint diagnostics just because type checking works.
The integration keeps no-unsafe-assignment enabled. Check output for
reports introduced by the generated props initializer. The published
tsrs 7.1.0 missed a component promise and incorrectly narrowed a rune
in a .svelte.ts file during development.

Native rune tests require the companion patch on TSRS commit
4e41eb73ea829ccc69af899fa52b660dc48e3ae6. It recognizes typed object bindings and
destructuring from the actual Svelte $props declaration. Unsafe
defaults, unrelated assignments and locally defined functions remain
subject to no-unsafe-assignment. For mutable $state and $state.raw
identifiers it considers the declared type when checking the first
condition of a $derived expression that can be reevaluated after a
write. It preserves ordinary flow checks outside that expression.
This is a rule-specific treatment of those rune patterns. It treats a mapped statement beginning at a key operand as an
identity use, and labels unsafe attribute values using their authored
expression where the mapper generated a quoted property key. The mapper
continues to supply source coordinates. The CLI flag --type-check
additionally requests compiler diagnostics.

To run the mapper test in addition to the normal tests, build the pinned
TSRS checkout with cargo build --release -p tsrs_cli. In this example
directory with the dev dependencies installed, run

    TSRS_BINARY=/absolute/path/to/tsrs/target/release/tsrs \
      OXLINT_TSGOLINT_PATH="$PWD/node_modules/.bin/tsrs-lint" npm test

The tsrs npm package supplies the launcher and the mapper's TypeScript
API. TSRS_BINARY selects the binary. The test intentionally fails if
the backend loses component lint diagnostics.

## One-shot typed lint

For JS type-aware rules the language plugin also accepts a program option
in place of projectService, for example {"program":"src/web/tsconfig.json"}.
Use a fresh CLI process from the project root with one complete, immutable
TypeScript project. The adapter builds one TypeScript 6 program from the
parser's virtual scripts. It checks every requested projection against
the program before returning parser services. This depends on the pinned
parser's internal _virtualScriptCode field. A missing projection or a
file outside the project is an error. Use projectService for editing,
fixes or multiple projects. Select only one implementation of each rule.

A parser with the prepareForESLint API can build the projection and use
it once with the completed program. For a single TypeScript script the
projection needs syntax and scope information. The adapter uses the same
typescript-eslint release for that work. JavaScript, inserted separators
and reactive declarations retain the ordinary preliminary parse as needed.
The final lint parse always supplies the configured typed parser, including
comments, tokens and both node maps. With allowJs, JavaScript components
use JavaScript source files from the start, including scriptless templates.

The program resolves ordinary modules and declarations first. For
unresolved imports it follows TypeScript's arbitrary extension probes
for X.d.svelte.ts back to the actual X.svelte source in the program. This
preserves typed module exports and contextual prop types in consumers.
Ambient wildcard declarations alone can otherwise turn these into any.
Only components included in the selected project are candidates.

For a closed project the optional snapshot.js launcher reuses a successful
clean report. Run from the project root, passing every lint target by
name and a JSON config with no extends. For example

    node /path/to/svelte/snapshot.js -c config.json --cache ../clean.json \
      --input /external/plugin-deps A.svelte counter.svelte.ts

It runs the local dist/cli.js with two threads and JSON output.
Up to four workers hash file contents on each scan. Their deterministic
placement in the manifest keeps each digest tied to its path.
It hashes the working tree including installed dependencies, the adapter,
CLI distribution, runtime, arguments, environment, declared external roots
and pinned TSRS executables. Keep the cache and redirected output outside
these inputs. Changes invalidate the entire result. Errors, warnings,
partial runs and inputs changing between the two scans are never saved.
A hit returns the clean file/rule counts and cacheHit. Extra inputs may be
declared with repeated --input. For --type-aware set TSRS_BINARY and
OXLINT_TSGOLINT_PATH and include their dependencies and mapper packages.

The default is one CLI process. Add --jobs 2 only for file-local rules
on a single immutable program. Each child checks half of the explicit
Svelte and rune files and builds the complete project. Before the CLI
starts the two workers exchange component projections through Node IPC.
Each keeps its own prepared trees. A missing projection falls back to
parsing and mismatched source text fails. No project text is saved by
the exchange. Budget memory for two TypeScript programs. The merged report retains all diagnostics. Their
order can change. The launcher rejects native typed lint and external
content mappers in this mode. Keep one job for rules that aggregate over
files, inspect a lint target graph or depend on shared mutable state.
The caller must verify that custom plugins satisfy these constraints.

Use this only with deterministic plugins and a complete stable set of
inputs. Declare all external dependencies including any other TS projects,
configuration or files read by plugins. There is no sandbox for plugin
I/O. Do not enable caching if inputs are dynamic, depend on external
services or can be modified during the run. Use a trusted private cache.
This is an example for explicit files, without watch mode or fixes.

## Boundaries

- The native expression pass handles a defined set of local syntax checks.
  It does not resolve names across expressions. Use the full language tree
  for scope-sensitive JS rules. It does not run arbitrary native rules on
  generated code. Diagnostics on expressions are read only. Framework
  rules can provide direct source edits.
- The host and its JS visitor bridge are experimental. Do not assume
  ESLint processor behavior, arbitrary parser options or editor parity.
  With the svelte plugin name, system and comment-directive share state
  through the plugin's processor. Only single-block, source-preserving
  processors that filter existing JS messages are supported. Native rules
  use the host's independent markup directives. A native report cannot
  mark a directive as used in the JS processor.
  JS rules see the parser's scope manager, which can merge like-named
  module and instance declarations. Native section resolution is separate.
- No legacy Svelte version support, embedded CSS linting or preprocessors
  are provided by this adapter.
- Tests exercise the compiled Node CLI, including a template-only file,
  module and instance reads, rune files, typed props, event handlers,
  import policy, directive scope, BOM, emoji, CRLF and repeated fixes.
  Run npm test here after building Oxlint.

## Prepared component parsing

When the installed Svelte parser exposes prepareForESLint, the program
host prepares each component's virtual source once. The first typed parse
finishes that component with the actual Program. The prepared state is
consumed once, and source text and final projection must match. Older
parsers, rune modules and repeat parses use the original full parse path.
This can trade a larger live set at startup for less parsing. It does not
share mutable ASTs across invocations or change the set of active rules.
