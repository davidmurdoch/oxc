import { createHash } from "node:crypto";
import { closeSync, openSync, readSync } from "node:fs";
import { parentPort, workerData } from "node:worker_threads";

const result = createHash("sha256");
const buffer = Buffer.allocUnsafe(256 * 1024);
for (const path of workerData) {
  const fd = openSync(path, "r");
  try {
    const content = createHash("sha256");
    for (;;) {
      const n = readSync(fd, buffer);
      if (n === 0) break;
      content.update(buffer.subarray(0, n));
    }
    result.update(content.digest());
  } finally {
    closeSync(fd);
  }
}
parentPort.postMessage(result.digest());
