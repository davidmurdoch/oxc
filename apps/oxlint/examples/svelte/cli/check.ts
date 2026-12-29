import type { Config } from "./config.ts";
import { restoreScope, type LintResult } from "./cache.ts";
import { lintInputs } from "./inputs.ts";
import { lintRuntime, tools, parallel, together } from "./runtime.ts";
import {
  existsSync,
  globSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism } from "node:os";
import { join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { configuration, type Pass, type SvelteProject } from "./rules.ts";

type Report = {
  number_of_files: number;
  number_of_rules: number;
  diagnostics: {
    filename: string;
    code?: string;
    severity: string;
    message: string;
    help?: string;
    labels?: { span: { line: number; offset: number } }[];
  }[];
};

async function lintFiles(
  settings: Config,
  files: string[],
  project: SvelteProject,
  pass: Pass,
  fix: boolean,
  workspace: string,
  cache?: string,
) {
  const { node, env } = lintRuntime(cache);
  // TSRS sizes its own pool independently of Oxlint. During a split pass
  // leave capacity for two framework workers and concurrent V8 work.
  if (pass === "native")
    env.RAYON_NUM_THREADS ??= String(Math.max(1, availableParallelism() - 3));
  const config = join(workspace, pass + ".json");
  const options = configuration(settings, tools, pass, project);
  // Oxlint matches overrides relative to the configuration. It lives in tmp,
  // so make the project prefix explicit for the owner and import boundaries.
  const root = process.cwd().replace(/[\\*?[\]{}]/g, "\\$&");
  for (const override of options.overrides)
    override.files = override.files.map((pattern) => join(root, pattern));
  writeFileSync(config, JSON.stringify(options));
  const result = Bun.spawn(
    [
      node,
      // Bound V8's background work while the typed and JS passes overlap.
      ...(pass === "framework" || pass === "native"
        ? ["--v8-pool-size=1"]
        : []),
      "--max-old-space-size=5400",
      "--initial-old-space-size=4500",
      "--max-semi-space-size=128",
      ...(pass === "framework" ? [join(tools, "parallel.mjs")] : []),
      join(tools, "dist/cli.js"),
      "--threads=2",
      "--no-ignore",
      "--format=json",
      "-c",
      config,
      // Svelte comment directives are processed by the framework plugin.
      // Native unused-directive tracking cannot see those suppressions.
      ...(pass === "native" || pass === "all"
        ? ["--type-aware", "--run-external-code"]
        : []),
      ...(fix ? ["--fix"] : []),
      "--",
      ...files,
    ],
    { stdout: "pipe", stderr: "inherit", env },
  );
  const [output, status] = await Promise.all([
    new Response(result.stdout).text(),
    result.exited,
  ]);
  if (result.signalCode || (status !== 0 && status !== 1))
    throw new Error("Oxlint failed to run");
  const report = JSON.parse(output) as Report;
  if (
    report.number_of_files !== files.length ||
    !report.number_of_rules ||
    status !== Number(report.diagnostics.some((d) => d.severity === "error"))
  )
    throw new Error(
      `Incomplete Oxlint result (${report.number_of_files} of ${files.length} files, ${report.number_of_rules} rules, ${report.diagnostics.length} diagnostics, exit ${status})`,
    );
  return report;
}

export async function check(
  settings: Config,
  args: string[] = [],
  cache?: string,
): Promise<LintResult> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      syntax: { type: "boolean" },
      "no-cache": { type: "boolean" },
      jobs: { type: "string" },
      fix: { type: "boolean" },
      "exclude-owner": { type: "string", multiple: true },
    },
    allowPositionals: true,
  });
  if (values.jobs !== undefined && values.jobs !== "1" && values.jobs !== "2")
    throw new Error("Expected --jobs 1 or --jobs 2");
  const ignored =
    settings.ignore?.map((pattern) => new Bun.Glob(pattern)) ?? [];
  const candidates = positionals.length
    ? positionals.map((file) => relative(process.cwd(), resolve(file)))
    : lintInputs(process.cwd(), settings);
  const files = Array.from(new Set(candidates)).filter(
    (file) =>
      !values["exclude-owner"]?.includes(
        settings.ownerOf?.(file) ?? file.split("/")[0],
      ) && !ignored.some((pattern) => pattern.match(file)),
  );
  if (files.some((f) => f === ".." || f.startsWith("../") || !existsSync(f)))
    throw new Error("Expected existing files in this checkout");
  const typed = !values.syntax;
  if (!files.length) return { files, rules: 0, typed, findings: [] };
  mkdirSync("tmp", { recursive: true });
  using workspace = mkdtempDisposableSync(resolve("tmp/oxlint-"));
  // A list of every component is equivalent to discovery, even with a
  // saved receipt. Avoid serializing the full target list for each file.
  const components = new Set(files.filter((file) => file.endsWith(".svelte")));
  const full =
    !positionals.length ||
    (components.size > 1 &&
      globSync(join(settings.app, "src/**/*.svelte")).every((file) =>
        components.has(file),
      ));
  const targets = full
    ? undefined
    : files.filter((file) => /\.svelte(?:\.[jt]s)?$/.test(file));
  const restored =
    targets &&
    !cache &&
    typed &&
    !values.fix &&
    !values.jobs &&
    !values["no-cache"]
      ? await restoreScope(
          lintRuntime().node,
          workspace.path,
          files,
          targets,
          settings.app,
        )
      : undefined;
  if (restored?.result) {
    console.log("[check] Replaying diagnostics from a verified full run");
    return restored.result;
  }
  cache ??= restored?.cache;
  // Each worker reads the entire type graph. Don't build it twice on a small edit.
  const jobs = values.jobs ?? (full && parallel ? "2" : "1");
  const project = {
    targets: restored?.targets ?? targets,
    cache: values["no-cache"] ? undefined : cache,
  };
  // A type program is immutable for a pass. Apply syntax fixes before creating it.
  if (typed && values.fix)
    await lintFiles(settings, files, project, "syntax", true, workspace.path);
  // Build one TSRS program for native typed rules. Only the file-local
  // framework and syntax pass may split its workload between JS workers.
  const passes: Pass[] = !typed
    ? ["syntax"]
    : jobs === "2" && components.size > 1
      ? ["framework", "native"]
      : ["all"];
  const reports = await together(
    passes.map((pass) =>
      lintFiles(
        settings,
        files,
        project,
        pass,
        !!values.fix && !typed,
        workspace.path,
        cache,
      ),
    ),
  );
  const diagnostics = reports.flatMap((report) => report.diagnostics);
  const rules = reports.reduce(
    (sum, report) => sum + report.number_of_rules,
    0,
  );
  const findings = diagnostics.map((issue) => {
    const span = issue.labels?.[0]?.span;
    const prefix =
      span && readFileSync(issue.filename).subarray(0, span.offset);
    const column = prefix
      ? prefix.subarray(prefix.lastIndexOf(10) + 1).toString().length + 1
      : 1;
    const message = `${issue.filename}:${span?.line ?? 1}:${column} ${issue.severity} ${issue.code ?? "Oxlint"} ${issue.message}${issue.help ? " " + issue.help : ""}`;
    return {
      filename: issue.filename,
      error: issue.severity === "error",
      message,
    };
  });
  return { files, findings, rules, typed };
}

export function present({ files, rules, findings, typed }: LintResult) {
  if (!files.length) return;
  const messages = findings.map((issue) => issue.message).sort();
  messages.push(
    `[check] Oxlint${typed ? " + TSRS" : ""} ${files.length} files, ${rules} rules, ${findings.length} findings`,
  );
  console.log(messages.join("\n"));
  process.exitCode = Number(findings.some((issue) => issue.error));
}
