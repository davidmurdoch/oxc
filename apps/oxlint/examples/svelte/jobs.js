import { fork } from "node:child_process";
import { statSync } from "node:fs";

// The caller owns the config and verified file list. Two jobs are for
// file-local rules that can use the same immutable TypeScript project.
export async function lint(cli, flags, files, parallel, onPrepared) {
  function launch(paths) {
    const execArgv = [...process.execArgv];
    if (parallel) execArgv.push("--import", new URL("./prepare-job.js", import.meta.url).href);
    const child = fork(cli, [...flags, "--", ...paths], {
      execArgv,
      silent: true,
      serialization: "advanced",
    });
    child.stdin.end();
    let stdout = "";
    let stderr = false;
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      stdout += chunk;
      if (stdout.length > 128 * 1024 * 1024) child.kill();
    });
    child.stderr.on("data", (chunk) => {
      stderr = true;
      process.stderr.write(chunk);
    });
    const report = new Promise((resolve, reject) => {
      child.on("error", reject);
      child.on("close", (status, signal) => {
        if (status !== 0 && status !== 1) {
          return reject(new Error("Oxlint failed: " + (signal ?? status)));
        }
        resolve({ stdout, stderr, status });
      });
    });
    return { child, report };
  }

  if (!parallel) return launch(files).report;
  const start = performance.now();
  // Alternate in descending size order, balancing file count and bytes.
  const groups = [[], []];
  const entries = files.map((file) => ({
    file,
    size: file.endsWith(".svelte") ? statSync(file).size : 0,
  }));
  entries.sort((a, b) => b.size - a.size);
  entries.forEach(({ file }, i) => groups[i % 2].push(file));
  const jobs = groups.map(launch);
  // Relay each immutable projection batch once, without putting sources
  // on disk. A failed child must never strand the other waiting on IPC.
  const batches = [];
  for (const [i, { child }] of jobs.entries()) {
    child.once("message", (batch) => {
      batches[i] = batch;
      if (batches[0] && batches[1]) {
        for (const [j, worker] of jobs.entries()) worker.child.send(batches[1 - j]);
        onPrepared?.(batches.flat());
        batches.length = 0;
      }
    });
    child.once("exit", () => {
      const peer = jobs[1 - i].child;
      if (peer.connected) peer.disconnect();
    });
  }
  const results = await Promise.all(jobs.map((job) => job.report));
  const reports = results.map(({ stdout }) => JSON.parse(stdout));
  if (
    reports.some(
      (r, i) =>
        r.number_of_files !== groups[i].length ||
        r.number_of_rules !== reports[0].number_of_rules ||
        !Array.isArray(r.diagnostics),
    )
  ) {
    throw new Error("Inconsistent Oxlint reports, retry with one job");
  }
  return {
    status: Math.max(...results.map((r) => r.status)),
    stderr: results.some((r) => r.stderr),
    stdout:
      JSON.stringify({
        diagnostics: reports.flatMap((r) => r.diagnostics),
        number_of_files: files.length,
        number_of_rules: reports[0].number_of_rules,
        threads_count: reports[0].threads_count + reports[1].threads_count,
        start_time: (performance.now() - start) / 1000,
      }) + "\n",
  };
}
