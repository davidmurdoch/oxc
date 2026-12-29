// Import the selected rules and processor directly. The plugin barrel imports
// ESLint's Linter for two wrappers. Oxlint provides those checks natively.
import * as processor from "./node_modules/eslint-plugin-svelte/lib/processor/index.js";
import profile from "./framework.json" with { type: "json" };

const rules = {};
for (const name of Object.keys(profile)) {
  const rule = await import(
    `./node_modules/eslint-plugin-svelte/lib/rules/${name}.js`
  );
  rules[name] = rule.default;
}
export default {
  meta: { name: "svelte" },
  rules,
  processors: { svelte: processor, ".svelte": processor },
};
