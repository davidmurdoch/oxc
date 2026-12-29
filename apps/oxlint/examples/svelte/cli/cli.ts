#!/usr/bin/env bun
import { pathToFileURL } from "node:url";
import { command, args, configPath } from "./paths.ts";
import type { Config } from "./config.ts";
import { prepare } from "./install.ts";
import { check, present } from "./check.ts";
import { syncKit, typeCheck } from "./type-check.ts";
import { lint } from "./lint.ts";

if (command === "prepare") await prepare(args);
else if (
  command === "check" ||
  command === "lint" ||
  command === "type-check"
) {
  const config: Config = (await import(pathToFileURL(configPath).href)).default;
  if (command === "check") present(await check(config, args));
  else if (command === "lint") await lint(config, args);
  else {
    if (args.length) throw new Error("Unexpected type-check arguments");
    syncKit(config);
    process.exitCode = await typeCheck(config);
  }
} else
  throw new Error(
    "Usage: oxlint-svelte <prepare|check|type-check|lint> [--config file] [options]",
  );
