import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

// The project and the ambient helpers emitted by svelte2tsx resolve
// Svelte independently. A split can turn a typed snippet parameter into
// any even when the component type checks without errors.
export function mapperInputs(project, program) {
  const config = resolve(project);
  const fromProject = createRequire(config);
  const mapper = fromProject.resolve("@sveltejs/ts-content-mapper/package.json");
  const transform = createRequire(mapper).resolve("svelte2tsx/package.json");
  const app = fromProject.resolve("svelte/package.json");
  const helpers = createRequire(transform).resolve("svelte/package.json");
  const version = (path) => JSON.parse(readFileSync(path, "utf8")).version;
  const appVersion = version(app);
  // A framework dependency can add an older ambient declaration even
  // when both direct resolutions agree. Check only declarations loaded
  // in this program. Unused versions elsewhere in a monorepo are fine.
  const manifests = new Set([helpers]);
  for (const { fileName } of program?.getSourceFiles() ?? []) {
    if (fileName.replaceAll("\\", "/").endsWith("/svelte/types/index.d.ts"))
      manifests.add(resolve(dirname(fileName), "../package.json"));
  }
  for (const path of manifests) {
    const other = version(path);
    if (appVersion !== other) {
      throw new Error(
        `Svelte type versions differ. Project ${appVersion} (${app}), loaded ${other} (${path}). Align the mapper and transitive Svelte dependencies with the project.`,
      );
    }
  }
  return [config, mapper, transform, app, ...manifests];
}
