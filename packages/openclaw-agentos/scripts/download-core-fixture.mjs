import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const destination = path.resolve(process.argv[2]);
const { default: { agentOsSmokeVersion: version } } = await import("../release.json", { with: { type: "json" } });
assert.match(version, /^\d+\.\d+\.\d+$/);
const filename = `agentos-${process.platform}-${process.arch}.tgz`;
const base = `https://github.com/SapienXai/AgentOS/releases/download/agentos-v${version}/${filename}`;
async function download(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  assert.ok(response.ok, `AgentOS ${version} fixture unavailable (HTTP ${response.status})`);
  return Buffer.from(await response.arrayBuffer());
}
const [archive, checksum] = await Promise.all([download(base), download(`${base}.sha256`)]);
assert.equal(createHash("sha256").update(archive).digest("hex"), checksum.toString().split(/\s+/)[0]);
mkdirSync(destination, { recursive: true });
const filenameOnDisk = path.join(destination, filename);
writeFileSync(filenameOnDisk, archive);
execFileSync("tar", ["-xzf", filenameOnDisk, "-C", destination]);
console.log(`PASS: checksum verified for AgentOS ${version} ${process.platform}/${process.arch} acceptance fixture`);
