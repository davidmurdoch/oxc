import type { ParseResult } from "./index.js";

export function wrap(result: Omit<ParseResult, "program"> & { program: string }): ParseResult;
export function jsonParseAst(programJson: string): ParseResult["program"];
