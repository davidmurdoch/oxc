export { defineLanguagePlugin } from "./package/language_plugin.ts";

export type {
  LanguageComment,
  LanguageLocation,
  LanguageMapping,
  LanguageNode,
  LanguagePlugin,
  LanguagePosition,
  LanguageRange,
  LanguageToken,
  LoadedLanguageFile,
  MarkupComment,
  MarkupReference,
  TransformResult,
  VisitorKeysSchema,
} from "./package/language_plugin.ts";

import { jsonParseAst } from "../../../napi/parser/src-js/wrap.js";
import { scriptTokens } from "./bindings.js";
import type { Program } from "@oxc-project/types";
import type { ParserOptions } from "./bindings.js";
import type { LanguageToken, LanguageComment } from "./package/language_plugin.ts";

type ScriptToken = LanguageToken & { regex?: { pattern: string; flags: string } };
type OffsetToken = Pick<ScriptToken, "type" | "value" | "regex"> & { start: number; end: number };

/**
 * Get tokens, comments and optionally the ESTree of an embedded script
 * in one parse. Offsets are UTF-16 code units relative to the script.
 * Returns null when the host should use its own parser.
 */
export function parseEmbeddedScript(
  filename: string,
  text: string,
  options?: Pick<ParserOptions, "lang" | "sourceType"> & { includeAst?: boolean },
): { ast?: Program; tokens: ScriptToken[]; comments: LanguageComment[] } | null {
  // N-API converts strings to UTF-8 and replaces unpaired surrogates.
  if (!text.isWellFormed()) return null;
  const result = scriptTokens(filename, text, options, options?.includeAst);
  if (!result) return null;
  return {
    ...(result.program && { ast: jsonParseAst(result.program) }),
    tokens: locate(text, JSON.parse(result.tokens)),
    comments: locate(text, result.comments),
  };
}

// Each stream is source-ordered. Advance once per newline instead of
// looking up the line of every endpoint independently.
function locate(text: string, entries: OffsetToken[]): ScriptToken[] {
  const breaks = /\r\n|[\r\n\u2028\u2029]/gu;
  let line = 1,
    lineStart = 0,
    next = breaks.exec(text);
  function position(offset: number) {
    while (next && breaks.lastIndex <= offset) {
      line++;
      lineStart = breaks.lastIndex;
      next = breaks.exec(text);
    }
    return { line, column: offset - lineStart };
  }
  return entries.map(({ type, value, start, end, regex }) => {
    const token: ScriptToken = {
      type,
      value,
      range: [start, end],
      loc: { start: position(start), end: position(end) },
    };
    if (regex) token.regex = regex;
    return token;
  });
}
