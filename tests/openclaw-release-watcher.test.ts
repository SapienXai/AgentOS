import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  assertValidOpenClawReleaseVersion,
  compareOpenClawReleaseVersions,
  discoverOfficialOpenClawReleases
} from "@/lib/openclaw/upstream/release-discovery";
import { verifyOfficialOpenClawRelease } from "@/lib/openclaw/upstream/release-identity";
import { buildOpenClawReleaseNotesEvidence } from "@/lib/openclaw/upstream/release-notes";
import {
  buildFixtureContractDiff,
  type OpenClawContractDiffSupplement
} from "@/lib/openclaw/upstream/contract-diff";
import {
  buildOpenClawCompatibilityIntake,
  renderOpenClawCompatibilityIssue
} from "@/lib/openclaw/upstream/compatibility-intake";
import {
  createGitHubIssueClient,
  syncOpenClawCompatibilityIssue,
  type GitHubIssueClient
} from "@/lib/openclaw/upstream/github-issue-client";
import { classifyOpenClawReleaseImpact } from "@/lib/openclaw/upstream/impact-classifier";
import {
  loadOpenClawCertifiedEvidence,
  reconcileOpenClawReleaseEvidence,
  runOpenClawReleaseWatch
} from "@/scripts/openclaw-release-watch";
import {
  getOpenClawFinalCertificationArtifactType,
  OPENCLAW_FINAL_CERTIFICATION_PHASE
} from "@/lib/openclaw/versions";
import {
  LOCAL_OPENCLAW_COMPATIBILITY_MANIFEST,
  resolveOpenClawUpdateDecision
} from "@/lib/openclaw/update-compatibility";
import type { OpenClawReleaseContractDiff, OpenClawReleaseIdentity } from "@/lib/openclaw/upstream/types";
import type { OpenClawCoreMethodSpec } from "@/lib/openclaw/application/update-contract-diff-service";

const releaseEndpoint = "https://api.github.com/repos/openclaw/openclaw/releases?per_page=50&page=1";
const npmDistTagsEndpoint = "https://registry.npmjs.org/-/package/openclaw/dist-tags";
const npmPackumentEndpoint = "https://registry.npmjs.org/openclaw";
const repositoryHead = gitCommit("HEAD");
const repositoryParent = gitCommit("HEAD^");

test("release-watch workflow uploads its generated intake directory", () => {
  const workflow = readFileSync(".github/workflows/openclaw-release-watch.yml", "utf8");
  assert.match(workflow, /OPENCLAW_WATCH_OUTPUT_DIR: \$\{\{ github\.workspace \}\}\/openclaw-release-intake/);
  assert.match(workflow, /path: openclaw-release-intake\/\*/);
  assert.doesNotMatch(workflow, /\.openclaw-release-intake/);
});

test("OpenClaw release versions use strict validation and numeric ordering", () => {
  assert.equal(compareOpenClawReleaseVersions("2026.9.10", "2026.9.2") > 0, true);
  assert.equal(compareOpenClawReleaseVersions("v2026.10.1", "2026.9.10") > 0, true);
  assert.equal(compareOpenClawReleaseVersions("2027.1.1", "2026.12.31") > 0, true);
  assert.equal(compareOpenClawReleaseVersions("2026.9.3", "2026.9.3-rc.1") > 0, true);
  assert.equal(assertValidOpenClawReleaseVersion("v2026.9.3"), "2026.9.3");
  assert.equal(assertValidOpenClawReleaseVersion("2027.1.1"), "2027.1.1");
  assert.throws(() => assertValidOpenClawReleaseVersion("2026.2.30"), /invalid/i);
  assert.throws(() => assertValidOpenClawReleaseVersion("2026.13.1"), /invalid/i);
  assert.throws(() => assertValidOpenClawReleaseVersion("../../foo"), /invalid/i);
  assert.throws(() => assertValidOpenClawReleaseVersion("2026.9.3; rm -rf /"), /invalid/i);
  assert.throws(() => assertValidOpenClawReleaseVersion("$(touch compromised)"), /invalid/i);
});

test("official discovery returns missed stable releases in ascending order and ignores prereleases", async () => {
  const fetchImpl = jsonFetch({
    [npmDistTagsEndpoint]: { latest: "2026.9.4", beta: "2026.9.5-beta.1" },
    [npmPackumentEndpoint]: {
      versions: {
        "2026.9.1": {},
        "2026.9.2": {},
        "2026.9.3": {},
        "2026.9.4": {},
        "2026.9.5-beta.1": {}
      },
      time: {
        "2026.9.3": "2026-09-03T00:00:00.000Z",
        "2026.9.4": "2026-09-04T00:00:00.000Z"
      }
    },
    [releaseEndpoint]: [
      releaseRecord("2026.9.4"),
      releaseRecord("2026.9.3"),
      releaseRecord("2026.9.5-beta.1")
    ]
  });

  const result = await discoverOfficialOpenClawReleases({
    currentRecommendedVersion: "2026.9.2",
    fetchImpl
  });

  assert.equal(result.status, "ok");
  assert.deepEqual(result.releases.map((release) => release.version), ["2026.9.3", "2026.9.4"]);
  assert.equal(result.latestStableVersion, "2026.9.4");
  assert.deepEqual(result.ignoredPrereleaseVersions, ["2026.9.5-beta.1"]);

  const exact = await discoverOfficialOpenClawReleases({
    currentRecommendedVersion: "2026.9.2",
    targetVersion: "2026.9.4",
    maxReleases: 1,
    fetchImpl
  });
  assert.deepEqual(exact.releases.map(({ version }) => version), ["2026.9.4"]);
  assert.equal(exact.truncated, false);

  const bounded = await discoverOfficialOpenClawReleases({
    currentRecommendedVersion: "2026.9.2",
    maxReleases: 1,
    fetchImpl
  });
  assert.deepEqual(bounded.releases.map(({ version }) => version), ["2026.9.4"]);
  assert.equal(bounded.remainingReleaseCount, 1);
});

test("scheduled discovery reviews only the latest stable published through both upstreams", async () => {
  const discovery = await discoverOfficialOpenClawReleases({
    currentRecommendedVersion: "2026.11.5",
    latestStableOnly: true,
    fetchImpl: jsonFetch({
      [npmDistTagsEndpoint]: { latest: "2026.11.8" },
      [npmPackumentEndpoint]: { versions: {
        "2026.11.6": {}, "2026.11.7": {}, "2026.11.8": {}
      } },
      [releaseEndpoint]: [
        releaseRecord("2026.11.6"), releaseRecord("2026.11.7"), releaseRecord("2026.11.10-beta.3")
      ]
    })
  });

  assert.equal(discovery.latestStableVersion, "2026.11.7");
  assert.equal(discovery.npmLatestVersion, "2026.11.8");
  assert.deepEqual(discovery.releases.map((release) => release.version), ["2026.11.7"]);
  assert.equal(discovery.remainingReleaseCount, 0);
});

test("discovery distinguishes upstream failure from no new release", async () => {
  const noRelease = await discoverOfficialOpenClawReleases({
    currentRecommendedVersion: "2026.9.2",
    fetchImpl: jsonFetch({
      [npmDistTagsEndpoint]: { latest: "2026.9.2" },
      [npmPackumentEndpoint]: { versions: { "2026.9.2": {} }, time: {} },
      [releaseEndpoint]: [releaseRecord("2026.9.2")]
    })
  });
  assert.equal(noRelease.status, "ok");
  assert.deepEqual(noRelease.releases, []);
  assert.equal(noRelease.latestStableVersion, "2026.9.2");

  const failed = await discoverOfficialOpenClawReleases({
    currentRecommendedVersion: "2026.9.2",
    fetchImpl: async () => {
      throw new Error("network unavailable");
    }
  });
  assert.equal(failed.status, "discovery-failed");
  assert.match(failed.error ?? "", /network unavailable/i);
});

test("explicit prerelease targets require explicit prerelease opt-in", async () => {
  await assert.rejects(
    discoverOfficialOpenClawReleases({
      currentRecommendedVersion: "2026.9.2",
      targetVersion: "2026.9.3-rc.1",
      fetchImpl: jsonFetch({
        [npmDistTagsEndpoint]: { latest: "2026.9.2" },
        [npmPackumentEndpoint]: { versions: { "2026.9.2": {} }, time: {} },
        [releaseEndpoint]: []
      })
    }),
    /include-prerelease/i
  );
});

test("official identity verification fails closed when npm and GitHub disagree", async () => {
  const verifiedFetch = identityFetch({ packageVersion: "2026.9.3" });
  const verified = await verifyOfficialOpenClawRelease({ version: "2026.9.3", fetchImpl: verifiedFetch });
  assert.equal(verified.identity.status, "verified");
  assert.equal(verified.identity.sourceCommit, repositoryHead);
  assert.equal(verified.releaseNotes.signals.includes("security"), true);

  const mismatch = await verifyOfficialOpenClawRelease({
    version: "2026.9.3",
    fetchImpl: identityFetch({ packageVersion: "2026.9.99", requestVersion: "2026.9.3" })
  });
  assert.equal(mismatch.identity.status, "identity-mismatch");
  assert.match(mismatch.identity.mismatches.join("\n"), /npm package version/i);

  const verifiedSource = identityFetch({ packageVersion: "2026.9.3" });
  const incomplete = await verifyOfficialOpenClawRelease({
    version: "2026.9.3",
    fetchImpl: async (input) => String(input) === "https://registry.npmjs.org/openclaw/2026.9.3"
      ? new Response(null, { status: 404 })
      : verifiedSource(input)
  });
  assert.equal(incomplete.identity.status, "incomplete");
  assert.equal(incomplete.identity.missingEvidence.includes("npm package version"), true);
});

test("official identity requires the same SDK version and integrity", async () => {
  const version = "2026.9.3";
  const fetchImpl = identityFetch({ packageVersion: version });
  const response = await verifyOfficialOpenClawRelease({
    version,
    fetchImpl: (input) => String(input).includes("gateway-client")
      ? Promise.resolve(Response.json({ version: "2026.9.2", dist: {} }))
      : fetchImpl(input)
  });

  assert.equal(response.identity.status, "identity-mismatch");
  assert.match(response.identity.mismatches.join(" "), /gateway-client version/);
  assert.ok(response.identity.missingEvidence.includes("@openclaw/gateway-client integrity"));
});

test("official identity verification prefers the immutable changelog for publication-wrapper releases", async () => {
  const version = "2026.10.5";
  const changelogUrl = `https://raw.githubusercontent.com/openclaw/openclaw/v${version}/CHANGELOG/${version}.md`;
  const releaseUrl = `https://api.github.com/repos/openclaw/openclaw/releases/tags/v${version}`;
  const baseFetch = identityFetch({ packageVersion: version });
  const fetchImpl = async (input: string | URL | Request) => {
    const url = String(input);
    if (url === releaseUrl) {
      return jsonResponse({
        tag_name: `v${version}`,
        html_url: `https://github.com/openclaw/openclaw/releases/tag/v${version}`,
        published_at: "2026-10-18T00:00:00.000Z",
        body: "<!-- openclaw-release-publication:docs-v1 -->\n\nThanks to all contributors."
      });
    }
    if (url === changelogUrl) {
      return new Response("# OpenClaw 2026.10.5\n\n## Tool approval hooks\nTrusted inline approvals now preserve their final parameters.", {
        status: 200,
        headers: { "content-type": "text/plain" }
      });
    }
    return baseFetch(input);
  };

  const verified = await verifyOfficialOpenClawRelease({ version, fetchImpl });

  assert.equal(verified.identity.status, "verified");
  assert.equal(verified.releaseNotes.sourceUrl, changelogUrl);
  assert.match(verified.releaseNotes.excerpt, /Tool approval hooks/i);
  assert.doesNotMatch(verified.releaseNotes.excerpt, /openclaw-release-publication/i);
});

test("release notes are bounded evidence and cannot inject workflow commands", () => {
  const notes = buildOpenClawReleaseNotesEvidence({
    body: "$(rm -rf /)\n::set-output name=x::bad\n<script>alert(1)</script>\nsecurity session update",
    sourceUrl: "https://github.com/openclaw/openclaw/releases/tag/v2026.9.3"
  });
  assert.doesNotMatch(notes.excerpt, /\$\(/);
  assert.doesNotMatch(notes.excerpt, /::set-output/);
  assert.doesNotMatch(notes.excerpt, /<script>/i);
  assert.equal(notes.signals.includes("security"), true);
  assert.equal(notes.signals.includes("sessions"), true);
  assert.equal(notes.signals.includes("updates"), true);
});

test("the historical 2026.9.1 to 2026.9.2 fixture detects security, behavior, and update capability changes", () => {
  const contractDiff = buildFixtureContractDiff({
    fromVersion: "2026.9.1",
    targetVersion: "2026.9.2",
    currentSpecs: [method("health"), method("update.status"), method("sessions.list")],
    targetSpecs: [
      method("health"),
      method("update.status"),
      method("sessions.list"),
      method("update.runs.get"),
      method("update.runs.list")
    ],
    supplement: historicalNineTwoSupplement()
  });
  const identity = identityFor("2026.9.2");
  const impact = classifyOpenClawReleaseImpact({
    identity,
    contractDiff,
    releaseNotes: buildOpenClawReleaseNotesEvidence({
      body: "Security hardening changes session visibility and adds durable update reports.",
      sourceUrl: null
    }),
    manifestStatus: "unknown"
  });

  assert.equal(contractDiff.source, "fixture");
  assert.equal(impact.classifications.includes("SECURITY_CRITICAL"), true);
  assert.equal(impact.classifications.includes("BEHAVIOR_CHANGE"), true);
  assert.equal(impact.classifications.includes("NEW_CAPABILITY"), true);
  assert.equal(impact.changedDomains.includes("sessions"), true);
  assert.equal(impact.changedDomains.includes("security"), true);
  assert.equal(impact.changedDomains.includes("updates"), true);
  assert.equal(impact.requiredChecks.some((check) => check.id === "session-security"), true);
  assert.equal(impact.requiredChecks.some((check) => check.id === "native-update-lifecycle"), true);
  assert.equal(
    impact.requiredChecks.find((check) => check.id === "shared-gateway-trust-review")?.commands[0],
    "docs/openclaw-2026.9.2-compatibility-audit.md"
  );
});

test("verified identity does not clear unavailable contract evidence", () => {
  const impact = classifyOpenClawReleaseImpact({
    ...impactInput(),
    contractDiff: contractDiffFixture({
      status: "unknown",
      source: "unavailable",
      evidenceGaps: ["Core Gateway method contract source is unavailable."]
    })
  });

  assert.equal(impact.classifications.includes("DISCOVERY_INCOMPLETE"), true);
  assert.equal(impact.severity, "unknown");
  assert.equal(impact.requiredChecks.some((check) => check.id === "evidence-completion"), true);
});

test("complete static evidence keeps unknown policies in runtime review instead of discovery incomplete", () => {
  const impact = classifyOpenClawReleaseImpact({
    ...impactInput(),
    contractDiff: contractDiffFixture({
      status: "unknown",
      source: "agentos-server-method-diff",
      evidenceGaps: []
    })
  });

  assert.equal(impact.classifications.includes("DISCOVERY_INCOMPLETE"), false);
  assert.equal(impact.classifications.includes("RUNTIME_REVIEW_REQUIRED"), true);
  assert.equal(impact.severity, "high");
  assert.equal(impact.requiredChecks.some((check) => check.id === "runtime-contract-review"), true);
  assert.equal(impact.requiredChecks.some((check) => check.id === "evidence-completion"), false);
});

test("verified identity does not override a contract evidence gap", () => {
  const impact = classifyOpenClawReleaseImpact({
    ...impactInput(),
    contractDiff: contractDiffFixture({
      status: "safe",
      evidenceGaps: ["target protocol descriptor unavailable"]
    })
  });

  assert.equal(impact.classifications.includes("DISCOVERY_INCOMPLETE"), true);
  assert.equal(impact.severity, "unknown");
  assert.equal(impact.requiredChecks.some((check) => check.id === "evidence-completion"), true);
});

test("complete evidence permits the normal low-risk or no-impact classification", () => {
  const impact = classifyOpenClawReleaseImpact(impactInput());

  assert.equal(impact.classifications.includes("DISCOVERY_INCOMPLETE"), false);
  assert.equal(impact.classifications.includes("LOW_RISK_ADDITIVE"), true);
  assert.equal(impact.classifications.includes("NO_KNOWN_AGENTOS_IMPACT"), true);
  assert.equal(impact.severity, "low");
});

test("protocol source file changes alone are reviewable but are not classified as breaking", () => {
  const changedProtocolFile = "packages/gateway-protocol/src/catalog.schema.ts";
  const impact = classifyOpenClawReleaseImpact({
    ...impactInput(),
    contractDiff: contractDiffFixture({
      status: "warning",
      protocolChanged: true,
      changedFiles: [changedProtocolFile],
      changedProtocolFiles: [changedProtocolFile],
      domainsChanged: ["protocol"]
    })
  });

  assert.equal(impact.classifications.includes("COMPATIBILITY_REVIEW"), true);
  assert.equal(impact.classifications.includes("BREAKING"), false);
});

test("identity incompleteness remains independent from complete contract evidence", () => {
  const impact = classifyOpenClawReleaseImpact({
    ...impactInput(),
    identity: {
      ...identityFor("2026.9.3"),
      status: "incomplete",
      missingEvidence: ["npm package integrity"]
    }
  });

  assert.equal(impact.classifications.includes("DISCOVERY_INCOMPLETE"), true);
  assert.equal(impact.severity, "unknown");
  assert.equal(impact.requiredChecks.some((check) => check.id === "evidence-completion"), true);
});

test("identity and contract incompleteness remain visible together", () => {
  const impact = classifyOpenClawReleaseImpact({
    ...impactInput(),
    identity: {
      ...identityFor("2026.9.3"),
      status: "incomplete",
      missingEvidence: ["npm package integrity"]
    },
    contractDiff: contractDiffFixture({
      status: "unknown",
      source: "unavailable",
      evidenceGaps: ["Core Gateway method contract source is unavailable."]
    })
  });

  assert.equal(impact.classifications.includes("DISCOVERY_INCOMPLETE"), true);
  assert.equal(impact.severity, "unknown");
  assert.equal(impact.rationale.some((value) => /identity/i.test(value)), true);
  assert.equal(impact.rationale.some((value) => /contract evidence/i.test(value)), true);
});

test("identity mismatch remains a distinct critical fail-closed classification", () => {
  const impact = classifyOpenClawReleaseImpact({
    ...impactInput(),
    identity: {
      ...identityFor("2026.9.3"),
      status: "identity-mismatch",
      mismatches: ["npm package version is 2026.9.99, expected 2026.9.3."]
    }
  });

  assert.equal(impact.classifications.includes("IDENTITY_MISMATCH"), true);
  assert.equal(impact.classifications.includes("DISCOVERY_INCOMPLETE"), false);
  assert.equal(impact.severity, "critical");
});

test("incomplete evidence cannot be made low risk by release-note reassurance", () => {
  const impact = classifyOpenClawReleaseImpact({
    ...impactInput(),
    contractDiff: contractDiffFixture({
      status: "unknown",
      source: "unavailable",
      evidenceGaps: ["Core Gateway method contract source is unavailable."]
    }),
    releaseNotes: buildOpenClawReleaseNotesEvidence({
      body: "No breaking changes are expected.",
      sourceUrl: "https://github.com/openclaw/openclaw/releases/tag/v2026.9.3"
    })
  });

  assert.equal(impact.classifications.includes("DISCOVERY_INCOMPLETE"), true);
  assert.equal(impact.classifications.includes("LOW_RISK_ADDITIVE"), false);
  assert.equal(impact.classifications.includes("NO_KNOWN_AGENTOS_IMPACT"), false);
  assert.equal(impact.severity, "unknown");
});

test("security-critical evidence remains critical when contract evidence is incomplete", () => {
  const impact = classifyOpenClawReleaseImpact({
    ...impactInput(),
    contractDiff: contractDiffFixture({
      status: "unknown",
      source: "unavailable",
      evidenceGaps: ["Core Gateway method contract source is unavailable."],
      securitySensitiveChanges: ["session visibility default changed"],
      domainsChanged: ["security"]
    })
  });

  assert.equal(impact.classifications.includes("DISCOVERY_INCOMPLETE"), true);
  assert.equal(impact.classifications.includes("SECURITY_CRITICAL"), true);
  assert.equal(impact.severity, "critical");
});

test("intake JSON and issue output agree when identity is verified but contract evidence is incomplete", () => {
  const intake = buildOpenClawCompatibilityIntake({
    ...intakeInput(),
    contractDiff: contractDiffFixture({
      status: "unknown",
      source: "unavailable",
      evidenceGaps: ["Core Gateway method contract source is unavailable."]
    })
  });
  const issue = renderOpenClawCompatibilityIssue(intake);

  assert.equal(intake.identity.status, "verified");
  assert.equal(intake.contractDiff.status, "unknown");
  assert.equal(intake.impact.classifications.includes("DISCOVERY_INCOMPLETE"), true);
  assert.equal(intake.certification.status, "not-certified");
  assert.equal(intake.certification.normalUpdateAllowed, false);
  assert.equal(intake.compatibilityExpectation.source, "version-default");
  assert.equal(intake.compatibilityExpectation.epistemicStatus, "unverified");
  assert.equal(intake.compatibilityExpectation.nativeCallObserved, false);
  assert.equal(intake.compatibilityExpectation.capabilityMetadataObserved, false);
  assert.equal(intake.versionRoles.supportedMinimum.status, "policy");
  assert.equal(intake.versionRoles.recommended.status, "policy");
  assert.equal(intake.versionRoles.nativeContract.status, "policy");
  assert.equal(intake.versionRoles.liveRuntime.status, "not-tested");
  assert.match(issue, /NOT CERTIFIED/);
  assert.match(issue, /Static evidence incomplete.*certification blocked/i);
  assert.equal(intake.certification.requiredChecks.some((check) => check.id === "evidence-completion"), true);
  assert.equal(intake.lifecycle.currentStage, "certification");
  assert.equal(intake.lifecycle.nonMutating, true);
  assert.deepEqual(
    intake.lifecycle.stages.map((stage) => stage.id),
    [
      "discovered",
      "intake",
      "audit",
      "certification",
      "promotion",
      "intake-certified-closed",
      "version-policy-updated",
      "production-pin-consistency"
    ]
  );
  assert.equal(intake.lifecycle.stages.find((stage) => stage.id === "certification")?.status, "blocked");
  assert.match(issue, /Release-watch lifecycle/);
});

const passingRuntimeAudit = async (identity: OpenClawReleaseIdentity) => ({
    status: "no-high-or-critical-findings" as const,
    packageIntegrity: identity.packageIntegrity!,
    lockSha256: "a".repeat(64),
    auditedAt: new Date().toISOString(),
    platform: "linux/x64",
    counts: { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0 },
    blockingPackages: [],
    blockingAdvisoryCount: 0
  });

test("runner returns intake-blocked and writes incomplete evidence for an authoritative contract failure", async () => {
  const outputDir = await mkdtemp(join(tmpdir(), "agentos-openclaw-watch-"));
  const result = await runOpenClawReleaseWatch({
    auditRuntime: passingRuntimeAudit,
    mode: "manual",
    targetVersion: "2026.9.5",
    dryRun: true,
    forceRefresh: true,
    outputDir,
    agentosCommit: repositoryHead,
    agentosVersion: "0.8.0",
    fetchImpl: releaseWatchIncompleteContractFetch("2026.9.5")
  });

  assert.equal(result.status, "intake-blocked");
  assert.equal(result.intakes.length, 1);
  const intake = JSON.parse(readFileSync(result.intakes[0].intakePath!, "utf8")) as ReturnType<typeof buildOpenClawCompatibilityIntake>;
  assert.equal(intake.identity.status, "verified");
  assert.equal(intake.contractDiff.status, "unknown");
  assert.equal(intake.impact.classifications.includes("DISCOVERY_INCOMPLETE"), true);
  assert.equal(intake.certification.status, "not-certified");
  assert.equal(intake.certification.normalUpdateAllowed, false);
});

test("runner keeps fully parsed unknown policies reviewable and not certified", async () => {
  const outputDir = await mkdtemp(join(tmpdir(), "agentos-openclaw-watch-runtime-review-"));
  const result = await runOpenClawReleaseWatch({
    auditRuntime: passingRuntimeAudit,
    mode: "manual",
    targetVersion: "2026.9.5",
    developmentTarget: "2026.9.3",
    dryRun: true,
    forceRefresh: true,
    outputDir,
    agentosCommit: repositoryHead,
    agentosVersion: "0.8.0",
    fetchImpl: releaseWatchUnknownPolicyFetch("2026.9.5")
  });

  assert.equal(result.status, "intake-generated");
  assert.equal(result.intakes.length, 1);
  const intake = JSON.parse(readFileSync(result.intakes[0].intakePath!, "utf8")) as ReturnType<typeof buildOpenClawCompatibilityIntake>;
  assert.equal(intake.contractDiff.status, "unknown");
  assert.equal(intake.contractDiff.source, "agentos-server-method-diff");
  assert.deepEqual(intake.contractDiff.evidenceGaps, []);
  assert.equal(intake.impact.classifications.includes("DISCOVERY_INCOMPLETE"), false);
  assert.equal(intake.impact.classifications.includes("RUNTIME_REVIEW_REQUIRED"), true);
  assert.equal(intake.certification.status, "not-certified");
  assert.equal(intake.lifecycle.stages.find((stage) => stage.id === "certification")?.status, "pending");
});

test("watcher blocks a vulnerable, missing, or wrong-package runtime audit", async (context) => {
  for (const variant of ["blocked", "unavailable", "wrong-package"] as const) {
    await context.test(variant, async () => {
      const outputDir = await mkdtemp(join(tmpdir(), "agentos-openclaw-watch-security-"));
      const result = await runOpenClawReleaseWatch({
        targetVersion: "2026.9.5",
        developmentTarget: "2026.9.3",
        forceRefresh: true,
        compatibilityManifest: {
          ...LOCAL_OPENCLAW_COMPATIBILITY_MANIFEST,
          recommendedVersion: "2026.9.5",
          versions: [{ version: "2026.9.5", status: "certified" }]
        },
        dryRun: true,
        outputDir,
        agentosCommit: repositoryHead,
        agentosVersion: "0.8.0",
        fetchImpl: releaseWatchUnknownPolicyFetch("2026.9.5"),
        auditRuntime: async (identity) => {
          if (variant === "unavailable") return { status: variant, reason: "No scanner evidence." };
          return {
            status: variant === "blocked" ? variant : "no-high-or-critical-findings",
            packageIntegrity: variant === "wrong-package" ? "sha512-wrong" : identity.packageIntegrity!,
            lockSha256: "b".repeat(64),
            auditedAt: new Date().toISOString(),
            platform: "linux/x64",
            counts: { info: 0, low: 0, moderate: 0, high: 1, critical: 0, total: 1 },
            blockingPackages: ["ws"],
            blockingAdvisoryCount: 1
          };
        }
      });

      assert.equal(result.status, "intake-blocked");
      assert.equal(result.intakes[0].lifecycleStatus, "blocked");
      const intake = JSON.parse(readFileSync(result.intakes[0].intakePath!, "utf8"));
      assert.equal(intake.runtimeAudit.status, variant === "wrong-package" ? "unavailable" : variant);
      assert.equal(intake.certification.normalUpdateAllowed, false);
    });
  }
});

test("release watcher can replay intake selection with an explicit historical manifest", async () => {
  const outputDir = await mkdtemp(join(tmpdir(), "agentos-openclaw-watch-historical-manifest-"));
  const historicalManifest = {
    ...LOCAL_OPENCLAW_COMPATIBILITY_MANIFEST,
    recommendedVersion: "2026.9.3",
    versions: [
      { version: "2026.9.3", status: "certified" as const },
      { version: "2026.9.5", status: "certified" as const }
    ]
  };
  const result = await runOpenClawReleaseWatch({
    auditRuntime: passingRuntimeAudit,
    mode: "manual",
    targetVersion: "2026.9.5",
    developmentTarget: "2026.9.3",
    compatibilityManifest: historicalManifest,
    dryRun: true,
    outputDir,
    agentosCommit: repositoryHead,
    agentosVersion: "0.8.0",
    fetchImpl: releaseWatchUnknownPolicyFetch("2026.9.5")
  });

  assert.equal(result.status, "intake-generated");
  assert.equal(result.intakes[0].version, "2026.9.5");
});

test("release-watch dry-run reconciles certified evidence and repository pin without mutating issue state", async () => {
  const outputDir = await mkdtemp(join(tmpdir(), "agentos-openclaw-watch-reconcile-"));
  const evidenceDir = await mkdtemp(join(tmpdir(), "agentos-openclaw-evidence-"));
  await writeFile(join(evidenceDir, "openclaw-2026.9.5-pre-merge-final-certification.json"), `${JSON.stringify({
    schemaVersion: 2,
    artifactType: getOpenClawFinalCertificationArtifactType("2026.9.5"),
    phase: OPENCLAW_FINAL_CERTIFICATION_PHASE,
    success: true,
    tests: {
      status: "PASS",
      requiredArtifactCount: 1,
      passedArtifactCount: 1,
      failedArtifactCount: 0,
      unknownOutcomeCount: 0
    },
    provenance: {
      certifiedCodeHead: repositoryHead,
      evidenceCommit: repositoryParent,
      openClaw: {
        version: "2026.9.5",
        sourceCommit: repositoryParent,
        buildId: "build-2026.9.5",
        packageHash: "e".repeat(64),
        gatewayClientVersion: "2026.9.5",
        gatewayProtocolVersion: "2026.9.5",
        stateSchema: 17,
        agentSchema: 19
      }
    }
  }, null, 2)}\n`, "utf8");
  let issueCalls = 0;
  const issueClient: GitHubIssueClient = {
    listIssues: async () => { issueCalls += 1; throw new Error("dry-run must not inspect GitHub after identity mismatch"); },
    createIssue: async () => { issueCalls += 1; throw new Error("dry-run must not create GitHub issues"); },
    updateIssue: async () => { issueCalls += 1; throw new Error("dry-run must not update GitHub issues"); }
  };

  const result = await runOpenClawReleaseWatch({
    auditRuntime: passingRuntimeAudit,
    mode: "manual",
    targetVersion: "2026.9.5",
    dryRun: true,
    forceRefresh: true,
    outputDir,
    certifiedEvidenceDir: evidenceDir,
    productionConfigText: "FROM ghcr.io/openclaw/openclaw:2026.9.4@sha256:" + "e".repeat(64),
    issueClient,
    agentosCommit: repositoryHead,
    agentosVersion: "0.8.0",
    fetchImpl: releaseWatchIncompleteContractFetch("2026.9.5")
  });

  assert.equal(result.status, "intake-blocked");
  assert.equal(result.productionConfig.status, "found");
  assert.equal(result.intakes[0]?.certifiedEvidenceStatus, "found");
  assert.equal(result.intakes[0]?.identityStatus, "mismatch");
  assert.equal(result.intakes[0]?.productionConfigStatus, "mismatch");
  assert.equal(result.intakes[0]?.reconciliationStatus, "blocked");
  assert.equal(result.intakes[0]?.issueAction, "identity-mismatch");
  assert.equal(result.intakes[0]?.issueMetadataStatus, "identity-mismatch");
  assert.equal(issueCalls, 0);
});

test("release-watch promotes fresh final evidence and keeps historical evidence non-promotable", async () => {
  const freshLookup = await loadOpenClawCertifiedEvidence({ version: "2026.9.4" });

  assert.equal(freshLookup.status, "found");
  assert.equal(freshLookup.evidence?.artifactType, "openclaw-2026.9.4-pre-merge-final-certification");

  const historicalEvidenceDir = await mkdtemp(join(tmpdir(), "agentos-openclaw-historical-evidence-"));
  await writeFile(
    join(historicalEvidenceDir, "openclaw-2026.9.4-phase-1-release-contract-alignment-historical.json"),
    readFileSync("docs/evidence/openclaw-2026.9.4-phase-1-release-contract-alignment-historical.json", "utf8"),
    "utf8"
  );
  const historicalLookup = await loadOpenClawCertifiedEvidence({ version: "2026.9.4", evidenceDir: historicalEvidenceDir });

  assert.equal(historicalLookup.status, "missing");
  assert.equal(historicalLookup.evidence, null);
  assert.match(historicalLookup.reason, /historical|not promotable/i);
});

test("release-watch rejects a mismatched pre-merge final artifact identity", async () => {
  const evidenceDir = await mkdtemp(join(tmpdir(), "agentos-openclaw-evidence-identity-"));
  await writeCertifiedEvidence(evidenceDir, { artifactType: "openclaw-2026.9.5-final-certification" });

  const lookup = await loadOpenClawCertifiedEvidence({ version: "2026.9.5", evidenceDir });

  assert.equal(lookup.status, "invalid");
  assert.match(lookup.reason, /artifactType/i);
});

test("release-watch rejects missing or unsuccessful certification assessment", async () => {
  for (const [label, overrides] of [
    ["success", { success: undefined }],
    ["unsuccessful", { success: false }],
    ["tests", { tests: undefined }]
  ] as const) {
    const evidenceDir = await mkdtemp(join(tmpdir(), `agentos-openclaw-evidence-${label}-`));
    await writeCertifiedEvidence(evidenceDir, overrides);

    const lookup = await loadOpenClawCertifiedEvidence({ version: "2026.9.5", evidenceDir });

    assert.equal(lookup.status, "invalid");
    assert.match(lookup.reason, /success|tests/i);
  }
});

test("release-watch rejects invalid code or evidence commit bindings", async () => {
  for (const overrides of [
    { provenance: { certifiedCodeHead: "not-a-commit" } },
    { provenance: { certifiedCodeHead: "a".repeat(40) } },
    { provenance: { evidenceCommit: "b".repeat(40) } },
    { provenance: { certifiedCodeHead: repositoryHead, evidenceCommit: repositoryHead } }
  ]) {
    const evidenceDir = await mkdtemp(join(tmpdir(), "agentos-openclaw-evidence-commit-"));
    await writeCertifiedEvidence(evidenceDir, overrides);

    const lookup = await loadOpenClawCertifiedEvidence({ version: "2026.9.5", evidenceDir });

    assert.equal(lookup.status, "invalid");
    assert.match(lookup.reason, /commit/i);
  }
});

test("release-watch accepts a complete pre-merge final evidence record", async () => {
  const evidenceDir = await mkdtemp(join(tmpdir(), "agentos-openclaw-evidence-valid-"));
  await writeCertifiedEvidence(evidenceDir);

  const lookup = await loadOpenClawCertifiedEvidence({ version: "2026.9.5", evidenceDir });

  assert.equal(lookup.status, "found");
  assert.equal(lookup.evidence?.artifactType, getOpenClawFinalCertificationArtifactType("2026.9.5"));
  assert.equal(lookup.evidence?.phase, OPENCLAW_FINAL_CERTIFICATION_PHASE);
  assert.equal(lookup.evidence?.tests?.status, "PASS");
  assert.equal(lookup.evidence?.version, "2026.9.5");
});

test("release-watch keeps missing certification reviewable only after a passing runtime audit", async () => {
  const input = intakeInput();
  const intake = buildOpenClawCompatibilityIntake({ ...input, generatedAt: undefined, runtimeAudit: await passingRuntimeAudit(input.identity) });
  const productionConfig = {
    status: "missing" as const,
    path: null,
    version: null,
    image: null,
    digest: null,
    reason: "No repository deployment configuration was supplied."
  };
  const missing = reconcileOpenClawReleaseEvidence({
    intake,
    certifiedEvidence: {
      status: "missing",
      path: null,
      evidence: null,
      reason: "No final evidence has been generated yet."
    },
    productionConfig
  });
  const invalid = reconcileOpenClawReleaseEvidence({
    intake,
    certifiedEvidence: {
      status: "invalid",
      path: "/tmp/certification.json",
      evidence: null,
      reason: "The final evidence record is partial."
    },
    productionConfig
  });

  assert.equal(missing.status, "reviewable");
  assert.equal(missing.identityStatus, "unavailable");
  assert.equal(missing.certifiedEvidenceStatus, "missing");
  assert.equal(invalid.status, "blocked");
  assert.equal(invalid.identityStatus, "unavailable");
  assert.equal(invalid.certifiedEvidenceStatus, "invalid");
});

test("intake fingerprint excludes volatile generation time and leaves the manifest untouched", () => {
  const manifestBefore = structuredClone(LOCAL_OPENCLAW_COMPATIBILITY_MANIFEST);
  const input = intakeInput({ generatedAt: "2026-09-06T00:00:00.000Z" });
  const first = buildOpenClawCompatibilityIntake(input);
  const second = buildOpenClawCompatibilityIntake({ ...input, generatedAt: "2026-09-06T01:00:00.000Z" });

  assert.equal(first.intakeHash, second.intakeHash);
  assert.equal(first.certification.status, "not-certified");
  assert.equal(first.certification.normalUpdateAllowed, false);
  assert.deepEqual(LOCAL_OPENCLAW_COMPATIBILITY_MANIFEST, manifestBefore);
});

test("issue sync links upstream release notes without publishing copied mentions", async () => {
  const input = intakeInput();
  const intake = buildOpenClawCompatibilityIntake({
    ...input,
    releaseNotes: buildOpenClawReleaseNotesEvidence({
      body: "Gateway fix by @example-contributor in openclaw/openclaw#123. Thanks @example-org/example-team.",
      sourceUrl: input.identity.releaseUrl
    })
  });
  const releaseLine = `- Upstream release notes: ${input.identity.releaseUrl}`;
  const cleanBody = renderOpenClawCompatibilityIssue(intake);
  assert.ok(intake.releaseNotes.excerpt.includes("@example-contributor"));
  assert.ok(cleanBody.includes(releaseLine));
  assert.match(cleanBody, /Signals: .*gateway-lifecycle/);
  assert.match(cleanBody, /NOT CERTIFIED/);
  assert.doesNotMatch(cleanBody, /@example-|openclaw\/openclaw#123/);

  const legacy = [
    "<details>",
    "<summary>Bounded upstream release-note excerpt</summary>",
    "",
    `> ${intake.releaseNotes.excerpt}`,
    "",
    "</details>"
  ].join("\n");
  // A similarly formatted manual section outside the generated markers remains untouched.
  const manualSuffix = `\n\n## Manual review\nKeep these notes verbatim.\n${legacy}\n`;
  const reviewedBody = cleanBody.replace("- [ ] ", "- [x] ");
  assert.notEqual(reviewedBody, cleanBody);
  const issue = {
    number: 42,
    html_url: "https://github.com/SapienXai/AgentOS/issues/42",
    title: "review",
    body: reviewedBody.replace(releaseLine, legacy) + manualSuffix,
    state: "closed" as const
  };
  let updateCount = 0;
  const client: GitHubIssueClient = {
    listIssues: async () => [issue],
    createIssue: async () => { throw new Error("create should not run"); },
    updateIssue: async (number, update) => {
      assert.equal(number, issue.number);
      updateCount += 1;
      issue.body = update.body;
      return issue;
    }
  };

  assert.equal((await syncOpenClawCompatibilityIssue({ intake, client, dryRun: true })).action, "would-update");
  assert.equal(updateCount, 0);
  assert.equal((await syncOpenClawCompatibilityIssue({ intake, client })).action, "updated");
  assert.equal(issue.body, reviewedBody + manualSuffix);
  assert.equal(issue.state, "closed");
  assert.equal((await syncOpenClawCompatibilityIssue({ intake, client })).action, "unchanged");
  assert.equal(updateCount, 1);

  const created = await syncOpenClawCompatibilityIssue({
    intake,
    client: {
      ...client,
      listIssues: async () => [],
      createIssue: async ({ title, body }) => {
        assert.equal(body, cleanBody);
        return { ...issue, title, body, state: "open" };
      }
    }
  });
  assert.equal(created.action, "created");
});

test("issue rendering is deduplicated across open and closed issues and surfaces identity drift", async () => {
  const intake = buildOpenClawCompatibilityIntake(intakeInput());
  const body = renderOpenClawCompatibilityIssue(intake);
  const issue = { number: 42, html_url: "https://github.com/SapienXai/AgentOS/issues/42", title: "review", body, state: "closed" as const };
  let updateCount = 0;
  const client: GitHubIssueClient = {
    listIssues: async () => [issue],
    createIssue: async () => { throw new Error("create should not run"); },
    updateIssue: async (number, update) => {
      updateCount += 1;
      return { ...issue, number, body: update.body, state: "closed" };
    }
  };

  const unchanged = await syncOpenClawCompatibilityIssue({ intake, client });
  assert.equal(unchanged.action, "unchanged");
  assert.equal(unchanged.metadataStatus, "current");
  assert.equal(updateCount, 0);

  const staleIssue = { ...issue, body: body.replace(intake.intakeHash, "stale-intake-hash") };
  const stale = await syncOpenClawCompatibilityIssue({
    intake,
    client: { ...client, listIssues: async () => [staleIssue] },
    dryRun: true
  });
  assert.equal(stale.action, "would-update");
  assert.equal(stale.metadataStatus, "stale");
  assert.match(stale.message, /stale/i);

  const driftIdentity = { ...intake.identity, sourceCommit: repositoryParent, identityHash: "different-identity" };
  const driftIntake = buildOpenClawCompatibilityIntake({
    ...intakeInput(),
    identity: driftIdentity
  });
  const drift = await syncOpenClawCompatibilityIssue({ intake: driftIntake, client, dryRun: true });
  assert.equal(drift.action, "identity-drift");
  assert.equal(updateCount, 0);
  assert.match(renderOpenClawCompatibilityIssue(driftIntake, { identityDrift: true }), /IDENTITY_DRIFT/);
});

test("release review issue retains read-sharing policy identities for runtime review", () => {
  const intake = buildOpenClawCompatibilityIntake({
    ...intakeInput(),
    identity: identityFor("2026.10.5"),
    contractDiff: contractDiffFixture({
      status: "unknown",
      methodChanges: [{
        method: "models.list",
        kind: "policy-changed",
        status: "unknown",
        authorizationEvidence: "runtime-required",
        currentScope: "operator.read",
        targetScope: "operator.read",
        currentReadSharing: null,
        targetReadSharing: {
          shareKey: "modelsListShareKey",
          shareMaxAgeMs: 12_000,
          shareInvalidationEvents: ["models.changed"]
        },
        affectedOperations: [],
        message: "Caller cache isolation requires live runtime verification."
      }]
    })
  });
  const issue = renderOpenClawCompatibilityIssue(intake);

  assert.match(issue, /Method-level contract changes/);
  assert.match(issue, /`models\.list` \(policy-changed, unknown\)/);
  assert.match(issue, /read sharing: key=modelsListShareKey, max age=12000 ms/);
  assert.match(issue, /invalidation events=`models\.changed`/);
});

test("unmanifested releases remain unverified in compatibility evidence and watcher has no mutation path", () => {
  const decision = resolveOpenClawUpdateDecision({
    targetVersion: "2026.11.6",
    agentOsVersion: "0.9.0",
    manifest: LOCAL_OPENCLAW_COMPATIBILITY_MANIFEST,
    mode: "recommended"
  });
  assert.equal(decision.status, "unknown");
  assert.equal(decision.allowed, false);
  assert.match(decision.reason, /Native update eligibility is evaluated separately/i);

  const watcherSource = [
    readFileSync("scripts/openclaw-release-watch.ts", "utf8"),
    readFileSync("lib/openclaw/upstream/compatibility-intake.ts", "utf8"),
    readFileSync("lib/openclaw/upstream/github-issue-client.ts", "utf8")
  ].join("\n");
  assert.doesNotMatch(watcherSource, /update\.run|\/api\/update|spawn\(|isitstable\.iclaw\.digital|getOpenClawStabilitySnapshot/);
});

test("GitHub issue client validates repository identity and sends only read/issue operations", async () => {
  const calls: Array<{ url: string; method: string }> = [];
  const client = createGitHubIssueClient({
    repository: "SapienXai/AgentOS",
    token: "test-token",
    fetchImpl: async (input, init) => {
      calls.push({ url: String(input), method: init?.method ?? "GET" });
      return jsonResponse([]);
    }
  });
  assert.deepEqual(await client.listIssues(), []);
  assert.equal(calls[0]?.method, "GET");
  assert.match(calls[0]?.url ?? "", /state=all/);
  assert.throws(() => createGitHubIssueClient({ repository: "not-a-repository", token: "test" }), /owner\/name/);
});

function historicalNineTwoSupplement(): OpenClawContractDiffSupplement {
  const evidence = JSON.parse(readFileSync("docs/evidence/openclaw-2026.9.1-to-2026.9.2-contract-diff.json", "utf8")) as {
    schemaChanges: Array<{ type?: string; method?: string; field?: string; event?: string }>;
    securityBehaviorChanges: Array<Record<string, unknown>>;
  };
  return {
    eventsAdded: evidence.schemaChanges
      .filter((change) => change.type === "event-added" && change.event)
      .map((change) => change.event as string),
    requiredFieldsAdded: evidence.schemaChanges
      .filter((change) => change.type === "response-field-added" && change.method && change.field)
      .map((change) => `${change.method}.${change.field}`),
    configDefaultsChanged: evidence.securityBehaviorChanges
      .map((change) => typeof change.setting === "string" ? change.setting : null)
      .filter((setting): setting is string => Boolean(setting)),
    securitySensitiveChanges: evidence.securityBehaviorChanges.map((change) =>
      `Historical 9.2 security behavior: ${typeof change.setting === "string" ? change.setting : typeof change.behavior === "string" ? change.behavior : "unspecified"}`
    ),
    requestSchemasChanged: evidence.schemaChanges
      .filter((change) => change.type === "request-field-added" && change.method && change.field)
      .map((change) => `${change.method}.${change.field}`),
    responseSchemasChanged: evidence.schemaChanges
      .filter((change) => change.type === "response-field-added" && change.method && change.field)
      .map((change) => `${change.method}.${change.field}`)
  };
}

function intakeInput(overrides: { generatedAt?: string } = {}) {
  return {
    generatedAt: overrides.generatedAt ?? "2026-09-06T00:00:00.000Z",
    intakeMode: "manual" as const,
    agentosCommit: repositoryHead,
    agentosVersion: "0.8.0",
    recommendedOpenClaw: "2026.9.2",
    supportedBaselineOpenClaw: "2026.9.1",
    nativeContractOpenClaw: "2026.9.2",
    identity: identityFor("2026.9.3"),
    contractDiff: buildFixtureContractDiff({
      fromVersion: "2026.9.2",
      targetVersion: "2026.9.3",
      currentSpecs: [method("health")],
      targetSpecs: [method("health"), method("models.list")]
    }),
    releaseNotes: buildOpenClawReleaseNotesEvidence({
      body: "A bounded compatibility review is required.",
      sourceUrl: "https://github.com/openclaw/openclaw/releases/tag/v2026.9.3"
    }),
    manifest: LOCAL_OPENCLAW_COMPATIBILITY_MANIFEST
  };
}

function impactInput(overrides: {
  identity?: OpenClawReleaseIdentity;
  contractDiff?: OpenClawReleaseContractDiff;
} = {}) {
  return {
    identity: overrides.identity ?? identityFor("2026.9.3"),
    contractDiff: overrides.contractDiff ?? contractDiffFixture(),
    releaseNotes: buildOpenClawReleaseNotesEvidence({ body: "", sourceUrl: null })
  };
}

function contractDiffFixture(overrides: Partial<OpenClawReleaseContractDiff> = {}): OpenClawReleaseContractDiff {
  return {
    ...buildFixtureContractDiff({
      fromVersion: "2026.9.2",
      targetVersion: "2026.9.3",
      currentSpecs: [method("health")],
      targetSpecs: [method("health")]
    }),
    ...overrides
  };
}

function identityFor(version: string): OpenClawReleaseIdentity {
  return {
    status: "verified",
    version,
    tag: `v${version}`,
    sourceCommit: repositoryHead,
    buildId: `build-${version}`,
    packageVersion: version,
    packageIntegrity: "sha512-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    gatewayProtocolPackage: { packageName: "@openclaw/gateway-protocol", version, integrity: null },
    gatewayClientPackage: { packageName: "@openclaw/gateway-client", version, integrity: null },
    publishedAt: "2026-09-03T00:00:00.000Z",
    releaseUrl: `https://github.com/openclaw/openclaw/releases/tag/v${version}`,
    tagUrl: `https://github.com/openclaw/openclaw/releases/tag/v${version}`,
    identityHash: `identity-${version}`,
    mismatches: [],
    missingEvidence: []
  };
}

function method(name: string, scope = "operator.read"): OpenClawCoreMethodSpec {
  return {
    name,
    family: null,
    scope,
    since: null,
    advertise: true,
    startup: false,
    controlPlaneWrite: false,
    compatibilityRestored: false,
    description: null
  };
}

function releaseRecord(version: string) {
  return {
    tag_name: `v${version}`,
    html_url: `https://github.com/openclaw/openclaw/releases/tag/v${version}`,
    published_at: `2026-09-${version.endsWith(".4") ? "04" : "03"}T00:00:00.000Z`,
    body: `OpenClaw ${version}`,
    draft: false
  };
}

function jsonFetch(records: Record<string, unknown>) {
  return async (input: string | URL | Request) => {
    const url = String(input);
    if (!(url in records)) throw new Error(`Unexpected fixture URL: ${url}`);
    return jsonResponse(records[url]);
  };
}

function identityFetch(input: { packageVersion: string; requestVersion?: string }) {
  const version = input.requestVersion ?? input.packageVersion;
  const sourceCommit = repositoryHead;
  const integrity = "sha512-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  return jsonFetch({
    [`https://registry.npmjs.org/openclaw/${version}`]: {
      version: input.packageVersion,
      dist: { integrity },
      time: { [version]: "2026-09-03T00:00:00.000Z" }
    },
    [`https://registry.npmjs.org/%40openclaw%2Fgateway-protocol/${version}`]: { version, dist: { integrity } },
    [`https://registry.npmjs.org/%40openclaw%2Fgateway-client/${version}`]: { version, dist: { integrity } },
    [`https://api.github.com/repos/openclaw/openclaw/releases/tags/v${version}`]: {
      tag_name: `v${version}`,
      html_url: `https://github.com/openclaw/openclaw/releases/tag/v${version}`,
      published_at: "2026-09-03T00:00:00.000Z",
      body: "Security session update changes."
    },
    [`https://api.github.com/repos/openclaw/openclaw/git/ref/tags/v${version}`]: {
      object: { sha: sourceCommit, type: "commit" }
    },
    [`https://raw.githubusercontent.com/openclaw/openclaw/v${version}/dist/build-info.json`]: {
      buildId: `build-${version}`,
      version,
      commit: sourceCommit
    }
  });
}

function releaseWatchIncompleteContractFetch(version: string) {
  const verifiedSource = identityFetch({ packageVersion: version });
  return async (input: string | URL | Request) => {
    const url = String(input);
    if (url === npmDistTagsEndpoint) {
      return jsonResponse({ latest: version });
    }
    if (url === npmPackumentEndpoint) {
      return jsonResponse({
        versions: { "2026.9.2": {}, [version]: {} },
        time: { [version]: "2026-09-03T00:00:00.000Z" }
      });
    }
    if (url === releaseEndpoint) {
      return jsonResponse([releaseRecord(version)]);
    }
    if (url.includes("/src/gateway/methods/core-descriptors.ts") || url.includes(`/compare/v2026.9.3...v${version}`)) {
      return new Response(null, { status: 404 });
    }
    return verifiedSource(input);
  };
}

function releaseWatchUnknownPolicyFetch(version: string) {
  const verifiedSource = identityFetch({ packageVersion: version });
  const currentDescriptor = `const CORE_GATEWAY_METHOD_SPECS = [
    ["models.list", "models", "operator.read", "<=2026.7"],
  ] as const;`;
  const targetDescriptor = `const CORE_GATEWAY_METHOD_SPECS = [
    ["models.list", "models", "operator.read", "<=2026.7", {
      shareKey: modelsListShareKey,
      shareMaxAgeMs: 1_000,
      shareInvalidationEvents: ["models.changed"],
    }],
  ] as const;`;
  return async (input: string | URL | Request) => {
    const url = String(input);
    if (url === npmDistTagsEndpoint) return jsonResponse({ latest: version });
    if (url === npmPackumentEndpoint) {
      return jsonResponse({
        versions: { "2026.9.2": {}, [version]: {} },
        time: { [version]: "2026-09-03T00:00:00.000Z" }
      });
    }
    if (url === releaseEndpoint) return jsonResponse([releaseRecord(version)]);
    if (url.includes("/src/gateway/methods/core-descriptors.ts")) {
      return new Response(url.includes(`/v${version}/`) ? targetDescriptor : currentDescriptor, { status: 200 });
    }
    if (url.includes("/compare/v2026.9.3...v")) return jsonResponse({ files: [] });
    return verifiedSource(input);
  };
}

async function writeCertifiedEvidence(evidenceDir: string, overrides: Record<string, unknown> = {}) {
  const baseProvenance = {
    certifiedCodeHead: repositoryHead,
    evidenceCommit: repositoryParent,
    openClaw: {
      version: "2026.9.5",
      sourceCommit: repositoryParent,
      buildId: "build-2026.9.5",
      packageHash: "e".repeat(64),
      gatewayClientVersion: "2026.9.5",
      gatewayProtocolVersion: "2026.9.5",
      stateSchema: 17,
      agentSchema: 19
    }
  };
  const base = {
    schemaVersion: 2,
    artifactType: getOpenClawFinalCertificationArtifactType("2026.9.5"),
    phase: OPENCLAW_FINAL_CERTIFICATION_PHASE,
    success: true,
    tests: {
      status: "PASS",
      requiredArtifactCount: 1,
      passedArtifactCount: 1,
      failedArtifactCount: 0,
      unknownOutcomeCount: 0
    },
    ...overrides,
    provenance: {
      ...baseProvenance,
      ...(overrides.provenance && typeof overrides.provenance === "object" ? overrides.provenance : {})
    }
  };
  await writeFile(join(evidenceDir, "openclaw-2026.9.5-pre-merge-final-certification.json"), `${JSON.stringify(base, null, 2)}\n`, "utf8");
}

function jsonResponse(value: unknown) {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { "content-type": "application/json" }
  });
}

function gitCommit(ref: string) {
  return execFileSync("git", ["rev-parse", ref], { encoding: "utf8" }).trim();
}
