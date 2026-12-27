// Optional companion for projects requiring TypeScript parser services or
// ECMAScript regular expressions in their import policy.
import plugin from "@typescript-eslint/eslint-plugin";
import { builtinRules } from "eslint/use-at-your-own-risk";
export default {
  meta: { name: "checks" },
  rules: { ...plugin.rules, "no-restricted-imports": builtinRules.get("no-restricted-imports") },
};
