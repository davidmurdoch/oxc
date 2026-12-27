import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// The project and the ambient helpers emitted by svelte2tsx resolve
// Svelte independently. A split can turn a typed snippet parameter into
// any even when the component type checks without errors.
export function mapperInputs(project) {
  const config = resolve(project);
  const fromProject = createRequire(config);
  const mapper = fromProject.resolve("@sveltejs/ts-content-mapper/package.json");
  const transform = createRequire(mapper).resolve("svelte2tsx/package.json");
  const app = fromProject.resolve("svelte/package.json");
  const helpers = createRequire(transform).resolve("svelte/package.json");
  const version = (path) => JSON.parse(readFileSync(path, "utf8")).version;
  const appVersion = version(app);
  const helperVersion = version(helpers);
  if (appVersion !== helperVersion) {
    throw new Error(
      `Svelte type versions differ. Project ${appVersion} (${app}), mapper helpers ${helperVersion} (${helpers}). Install the mapper with the project's Svelte version.`,
    );
  }
  return [config, mapper, transform, app, helpers];
}
