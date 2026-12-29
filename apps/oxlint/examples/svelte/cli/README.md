# Oxlint and TSRS for SvelteKit

This experimental Bun CLI runs native typed lint, Svelte language and framework checks, SvelteKit project checks, Svelte and CSS diagnostics, and the consumer's formatting check. The only published native target is Linux x64 with glibc 2.39 and Node 24. Use Bun 1.5 and Git. The framework rules run inside Oxlint without an ESLint engine.

Install the versioned CLI tarball as a dev dependency and commit the lockfile. The checkout needs a .gitignore, SvelteKit, Svelte, svelte-check and TypeScript. Ignore .cache/ and tmp/. For an application in the repository root, create `svelte-lint.config.ts` with the following settings.

```ts
import type { Config } from "@davidmurdoch/oxlint-svelte/config";

export default {
  app: ".",
  roots: ["src/"],
  format: "format",
} satisfies Config;
```

Define a read-only `format` script. In the app's tsconfig, include all components and configure the TSRS content mapper relative to that tsconfig. For nested projects adjust the path to the checkout's .cache. The checker expects the default SvelteKit layout with src/ and the usual hooks and params paths.

```json
{
  "extends": "$app/tsconfig",
  "contentMappers": [
    {
      "package": "./.cache/oxlint/node_modules/@sveltejs/ts-content-mapper",
      "extensions": [".svelte"],
      "include": ["src/**/*"]
    }
  ],
  "include": ["src/**/*.ts", "src/**/*.svelte"]
}
```

Run `bun run oxlint-svelte prepare` after installing or changing versions. The CLI authenticates a pinned native archive, installs its locked runtime without lifecycle scripts, and checks both binaries. Set OXLINT_SVELTE_CACHE to a trusted local archive directory to share builds across checkouts. CI verifies the SHA-256 on cache hits.

- `oxlint-svelte lint` runs all checks. Pass `--no-cache` to bypass saved results. Reuse assumes a closed checkout with dependencies in the repository, fixed environment and no source inputs in tmp/ or unrelated .cache/ directories.
- `oxlint-svelte check [files...]` runs typed lint. Use `--syntax` for just syntax, `--jobs 1` or `--jobs 2` to control parallelism and `--fix` for syntax fixes followed by verification.
- `oxlint-svelte type-check` runs sync, project checking, and Svelte and CSS diagnostics.
- `oxlint-svelte prepare --key` prints the native cache key. `prepare --from archive sha256` imports trusted bytes. `prepare --build` builds the pinned trees using Cargo, Git, npx, CMake, a C/C++ toolchain and installed Node declarations.

## Release

Bump the version, pin the TSRS checker commit in pack.ts and commit the public sources. Run `bun pack.ts /path/to/tsrs /path/to/output` from this directory using a checkout with the pinned commit available. The tarball is assembled from a file allowlist at Git HEAD and the pinned TSRS tree. It includes the project checker and notices. The native recipe and archive are versioned separately so a CLI change needs no native rebuild. A change to the build inputs requires a fresh native archive and matching recipe, build ID, URL and SHA-256 in install.ts.

Install the resulting tarball in a clean SvelteKit project, prepare the tools, then run `bun test ./node_modules/@davidmurdoch/oxlint-svelte/checks.test.ts` and the full lint command. Publish the verified tarball and its SHA-256 as a prerelease on the fork.
