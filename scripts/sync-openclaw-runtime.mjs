import { readFileSync, writeFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
const read = (file) => readFileSync(new URL(file, root), "utf8");
const json = (file) => JSON.parse(read(file));
const {
  targetVersion, tagObject, sourceCommit, buildId, packageIntegrity, gatewayClientIntegrity,
  gatewayProtocolIntegrity, imageDigest, gatewayProtocol, stateSchema, agentSchema
} = json("lib/openclaw/runtime-target.json");
const write = process.argv[2] === "--write";
if (process.argv.length !== (write ? 3 : 2)) throw new Error("Usage: sync-openclaw-runtime.mjs [--write]");
if (!/^\d{4}\.\d+\.\d+$/.test(targetVersion) || !/^sha256:[a-f0-9]{64}$/.test(imageDigest) ||
    ![tagObject, sourceCommit].every((value) => /^[a-f0-9]{40}$/.test(value)) ||
    typeof buildId !== "string" || !buildId.startsWith(`${targetVersion}-`) ||
    ![gatewayProtocol, stateSchema, agentSchema].every((value) => Number.isSafeInteger(value) && value > 0) ||
    ![packageIntegrity, gatewayClientIntegrity, gatewayProtocolIntegrity].every((value) => /^sha512-[A-Za-z0-9+/]{86}==$/.test(value))) {
  throw new Error("The OpenClaw target must be an exact stable release with verified artifact digests.");
}

const drift = [];
function sync(file, previous, expected) {
  if (previous === expected) return;
  if (write) writeFileSync(new URL(file, root), expected);
  else drift.push(file);
}

function syncJson(file, update) {
  const previous = read(file);
  const value = JSON.parse(previous);
  update(value);
  sync(file, previous, JSON.stringify(value, null, 2) + "\n");
}

syncJson("package.json", (value) => {
  value.dependencies["@openclaw/gateway-client"] = targetVersion;
  value.dependencies["@openclaw/gateway-protocol"] = targetVersion;
});

syncJson("packages/openclaw-agentos/package.json", (value) => {
  value.devDependencies.openclaw = targetVersion;
  value.peerDependencies.openclaw = targetVersion;
  value.openclaw.compat.pluginApi = targetVersion;
  value.openclaw.build.openclawVersion = targetVersion;
  value.openclaw.build.pluginSdkVersion = targetVersion;
});

syncJson("packages/openclaw-agentos/release.json", (value) => {
  value.openClawTestVersions = [targetVersion];
});

const dockerfile = "Dockerfile.railway";
const dockerText = read(dockerfile);
const openClawImage = /^FROM ghcr\.io\/openclaw\/openclaw:\S+$/gm;
if (Array.from(dockerText.matchAll(openClawImage)).length !== 1) {
  throw new Error("Dockerfile.railway must have exactly one pinned OpenClaw base image.");
}
sync(dockerfile, dockerText, dockerText.replace(openClawImage, `FROM ghcr.io/openclaw/openclaw:${targetVersion}@${imageDigest}`));

if (!write) {
  const lock = read("pnpm-lock.yaml");
  const importer = (name) => lock.split(`\n  ${name}:\n`)[1]?.split(/\n(?=\S| {2}\S)/)[0] ?? "";
  const exactPin = (name, dependency, integrity) => {
    const quoted = dependency.startsWith("@") ? `'${dependency}'` : dependency;
    const key = `${dependency}@${targetVersion}`;
    const locked = importer(name).match(new RegExp(`^ {6}${quoted}:\\n {8}specifier: ([^\\n]+)\\n {8}version: ([^\\n]+)$`, "m"));
    const packageEntry = `${dependency.startsWith("@") ? `'${key}'` : key}:\n    resolution: {integrity: ${integrity}}`;
    if (locked?.[1] !== targetVersion ||
        (locked[2] !== targetVersion && !locked[2].startsWith(`${targetVersion}(`)) ||
        !lock.includes(`\n  ${packageEntry}`)) drift.push(`pnpm-lock.yaml (${dependency})`);
  };
  exactPin(".", "@openclaw/gateway-client", gatewayClientIntegrity);
  exactPin(".", "@openclaw/gateway-protocol", gatewayProtocolIntegrity);
  exactPin("packages/openclaw-agentos", "openclaw", packageIntegrity);
  if (drift.length) throw new Error(`OpenClaw ${targetVersion} target alignment failed: ${drift.join(", ")}. Run pnpm openclaw:sync.`);
  console.log(`OpenClaw ${targetVersion} target alignment: PASS.`);
}
