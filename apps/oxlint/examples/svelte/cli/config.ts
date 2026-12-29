/** All paths are relative to the checkout. Directory prefixes end in /. */
export interface Config {
  /** SvelteKit application with a tsconfig.json and src/ directory. */
  app: string;
  /** Additional tsconfig roots, including solution references. */
  projects?: string[];
  /** Directories or files to discover. Explicit paths remain checkable. */
  roots: string[];
  excludeFromDiscovery?: string[];
  /** Globs excluded even for explicit paths. */
  ignore?: string[];
  ownerOf?: (path: string) => string;
  /** Extra file-local rules. Type-aware rules are configured by the preset. */
  overrides?: { files: string[]; rules: Record<string, unknown> }[];
  /** JavaScript files requiring no-undef and no-unused-vars. */
  scripts?: string[];
  /** Name of the consuming project's formatting check. */
  format: string;
}

export function isLintFile({ roots }: Config, path: string) {
  return (
    /\.(?:m?js|jsx|svelte|tsx?)$/i.test(path) &&
    roots.some((root) =>
      root.endsWith("/") ? path.startsWith(root) : root === path,
    )
  );
}
