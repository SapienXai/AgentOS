import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { lstatSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const skillPath = "skills/agentos";
const skillFiles = ["SKILL.md", "references/recovery.md"];
const packedFiles = [
  "CHANGELOG.md", "README.md", "package.json", "openclaw.plugin.json",
  "dist/index.js", "dist/index.d.ts", "dist/launcher.js", "dist/launcher.d.ts",
  ...skillFiles.map((file) => `${skillPath}/${file}`)
];
const local = (file) => readFileSync(path.join(root, file));
const pkg = JSON.parse(local("package.json"));
const manifest = JSON.parse(local("openclaw.plugin.json"));
const release = JSON.parse(local("release.json"));

assert.equal(manifest.id, "agentos");
assert.equal(manifest.version, pkg.version);
assert.equal(pkg.name, "@sapienx/openclaw-agentos");
assert.equal(pkg.openclaw.build.openclawVersion, pkg.devDependencies.openclaw);
assert.equal(pkg.openclaw.build.pluginSdkVersion, pkg.devDependencies.openclaw);
assert.equal(release.openClawTestVersions.at(-1), pkg.devDependencies.openclaw);
assert.equal(pkg.openclaw.compat.pluginApi, release.openClawTestVersions.length === 1 ? pkg.devDependencies.openclaw : `>=${release.openClawTestVersions[0]} <=${pkg.devDependencies.openclaw}`);
assert.equal(pkg.peerDependencies.openclaw, release.openClawTestVersions.join(" || "));
assert.match(release.agentOsSmokeVersion, /^\d+\.\d+\.\d+$/);
assert.deepEqual(manifest.activation, { onStartup: false, onCommands: ["agentos"] });
assert.deepEqual(manifest.skills, [skillPath]);
assert.match(local("CHANGELOG.md").toString(), new RegExp(`^## ${pkg.version.replaceAll(".", "\\.")}$`, "m"));
const readme = local("README.md").toString();
for (const version of release.openClawTestVersions) assert.ok(readme.includes(version), `README is missing ${version}`);
for (const key of ["dependencies", "optionalDependencies", "bundledDependencies", "bundleDependencies"]) {
  assert.equal(pkg[key], undefined, `${key} would expand the shipped runtime boundary`);
}
assert.ok(!Object.keys(pkg.scripts).some((name) => /^(preinstall|install|postinstall|prepare)$/.test(name)));

assert.match(release.skill.version, /^\d+\.\d+\.\d+$/);
assert.equal(release.skill.name, "AgentOS Skill");
assert.ok(release.skill.changelog);
const foundFiles = readdirSync(path.join(root, skillPath), { recursive: true })
  .map((file) => file.split(path.sep).join("/"))
  .filter((file) => file !== "references").sort();
assert.deepEqual(foundFiles, [...skillFiles].sort());
for (const file of skillFiles) {
  assert.ok(lstatSync(path.join(root, skillPath, file)).isFile(), `Expected a regular skill file: ${file}`);
}
const skill = local(`${skillPath}/SKILL.md`).toString();
const frontmatter = /^---\nname: agentos\ndescription: ([^\n]+)\nuser-invocable: true\nmetadata: ([^\n]+)\n---\n/.exec(skill);
assert.ok(frontmatter, "Keep the canonical skill metadata valid and on single lines");
assert.ok(frontmatter[1].length <= 160);
assert.equal(JSON.parse(frontmatter[2]).openclaw.homepage, pkg.homepage);
assert.ok(skill.includes("(references/recovery.md)"));
assert.ok(skill.length < 6000, "Keep the primary skill compact");

const [, , artifact, extractTo] = process.argv;
if (artifact) {
  const tar = (...args) => execFileSync("tar", args, { maxBuffer: 3 * 1024 * 1024 });
  const entries = tar("-tzf", artifact).toString().trim().split(/\r?\n/).sort();
  assert.deepEqual(entries, packedFiles.map((file) => `package/${file}`).sort());
  const attributes = tar("-tvzf", artifact).toString().trim().split(/\r?\n/);
  assert.ok(attributes.every((line) => line.startsWith("-")), "Artifact must contain only regular files");
  for (const file of packedFiles) {
    assert.deepEqual(tar("-xOzf", artifact, `package/${file}`), local(file), `Packed file differs: ${file}`);
  }
  if (extractTo) {
    mkdirSync(extractTo, { recursive: true });
    tar("-xzf", artifact, "-C", extractTo);
  }
  console.log(`PASS: accepted artifact files, package boundary, and bundled/standalone skill parity (${entries.length} files)`);
} else {
  console.log("PASS: package, manifest, documentation, and canonical skill format");
}
