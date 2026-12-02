import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const { openClawTestVersions } = JSON.parse(readFileSync(path.join(root, "release.json")));
const reports = mkdtempSync(path.join(os.tmpdir(), "agentos-clawhub-inspector-"));
const source = path.resolve(process.argv[2] ?? root);

try {
  for (const version of openClawTestVersions) {
    const output = execFileSync("clawhub", [
      "package", "validate", source, "--openclaw-version", version, "--out", path.join(reports, version), "--json"
    ], { encoding: "utf8" });
    const { status, issues } = JSON.parse(output);
    console.log(JSON.stringify({ version, status, issues }));
    if (status !== "pass") throw new Error(`Plugin Inspector did not pass for OpenClaw ${version}`);
  }
} finally {
  rmSync(reports, { recursive: true, force: true });
}
