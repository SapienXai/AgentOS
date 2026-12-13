import { readFileSync, writeFileSync } from "node:fs";
import { strict as assert } from "node:assert";

const read = file => readFileSync(file, "utf8").replaceAll("\r\n", "\n");
const core = "packages/agentos/package.json";
const plugin = "packages/openclaw-agentos";
const current = JSON.parse(read(core)).version;
const version = process.argv[2] ?? current;
assert.match(version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
const changes = new Map();
function update(file, transform) {
  const original = read(file);
  const result = transform(original);
  if (original !== result) changes.set(file, result);
}
for (const file of [core, plugin + "/package.json", plugin + "/openclaw.plugin.json", "apps/desktop/src-tauri/tauri.conf.json"]) {
  update(file, text => {
    assert.ok(JSON.parse(text).version);
    const next = text.replace(/"version"\s*:\s*"[^"]+"/, '"version": "' + version + '"');
    assert.equal(JSON.parse(next).version, version, file);
    return next;
  });
}
update(plugin + "/release.json", text => {
  const release = JSON.parse(text);
  if (version !== current) {
    const previous = JSON.parse(read(plugin + "/package.json"));
    release.previousPluginVersion = previous.version;
    release.previousOpenClawVersion = previous.openclaw.build.openclawVersion;
  }
  release.skill.version = release.agentOsSmokeVersion = version;
  return JSON.stringify(release, null, 2) + "\n";
});
for (const file of ["Cargo.toml", "Cargo.lock"]) {
  update("apps/desktop/src-tauri/" + file, text => {
    const pattern = /(name = "agentos-desktop"\nversion = ")[^"]+"/;
    assert.match(text, pattern);
    return text.replace(pattern, (_, prefix) => prefix + version + '"');
  });
}
if (process.argv[2]) {
  for (const file of ["README.md", "packages/agentos/README.md", plugin + "/README.md"]) {
    update(file, text => text.replaceAll(current, version));
  }
  for (const [file, content] of changes) {
    const crlf = readFileSync(file, "utf8").includes("\r\n");
    writeFileSync(file, crlf ? content.replaceAll("\n", "\r\n") : content);
  }
} else {
  assert.equal(changes.size, 0, "Version drift in " + [...changes.keys()].join(", "));
  assert.ok(read(plugin + "/CHANGELOG.md").includes("## " + version + "\n"));
  assert.ok(read("docs/release-notes-agentos-" + version + ".md").startsWith("# AgentOS " + version + "\n"));
}
console.log("AgentOS " + version);
