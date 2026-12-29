import { describe, expect, it } from "vitest";
import { parseEmbeddedScript } from "#oxlint/language-plugins";

describe("parseEmbeddedScript", () => {
  it("preserves comment text, regexes and UTF-16 coordinates across line endings", () => {
    const code = "/*🍏*/\r\nconst v: RegExp = /foo/u; // ok\u2028v;\rv;\nv;";
    const { tokens, comments } = parseEmbeddedScript("part.svelte", code, { lang: "ts" })!;
    expect(comments).toEqual([
      {
        type: "Block",
        value: "🍏",
        range: [0, 6],
        loc: { start: { line: 1, column: 0 }, end: { line: 1, column: 6 } },
      },
      {
        type: "Line",
        value: " ok",
        range: [code.indexOf("//"), code.indexOf("\u2028")],
        loc: { start: { line: 2, column: 26 }, end: { line: 2, column: 31 } },
      },
    ]);
    expect(tokens[0]).toMatchObject({ type: "Keyword", value: "const", range: [8, 13] });
    expect(tokens.find((token) => token.value === "/foo/u")?.regex).toEqual({
      pattern: "foo",
      flags: "u",
    });
    expect(
      tokens.filter((token) => token.value === "v").map((token) => token.loc!.start.line),
    ).toEqual([2, 3, 4, 5]);
    for (const token of tokens) expect(code.slice(...token.range)).toBe(token.value);
  });

  it("returns the same UTF-16 ranges for syntax and tokens, including literal values", () => {
    const text = "/*🍏*/ (42n); /a/u;";
    const result = parseEmbeddedScript("a.ts", text, { includeAst: true })!;
    expect(result.ast?.body).toMatchObject([
      { type: "ExpressionStatement", expression: { type: "Literal", range: [8, 11], value: 42n } },
      {
        type: "ExpressionStatement",
        expression: { type: "Literal", range: [14, 18], value: /a/u },
      },
    ]);
    expect(result.tokens.find((t) => t.value === "42n")?.range).toEqual([8, 11]);
    expect(result.tokens.find((t) => t.value === "/a/u")?.range).toEqual([14, 18]);
    expect(parseEmbeddedScript("a.ts", "", { includeAst: true })?.ast?.body).toEqual([]);
  });

  it("accepts empty input and hands invalid or lossy input back to the host", () => {
    expect(parseEmbeddedScript("empty.ts", "")).toEqual({ tokens: [], comments: [] });
    for (const code of ["let a =", "\ufefflet a", "'\ud800'"]) {
      expect(parseEmbeddedScript("test.ts", code)).toBeNull();
    }
  });
});
