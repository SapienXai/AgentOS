import assert from "node:assert/strict";
import test from "node:test";

import { readOpenClawAuditReport } from "../scripts/lib/openclaw-runtime-audit";

test("production audit counts upstream advisories separately from propagated entries", () => {
  const result = readOpenClawAuditReport(JSON.stringify({
    auditReportVersion: 2,
    metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 2, critical: 0, total: 2 } },
    vulnerabilities: {
      openclaw: { severity: "high", via: ["ws"] },
      ws: { severity: "high", via: [{ source: 123, severity: "high" }] }
    }
  }), 1);
  assert.deepEqual(result.blockingPackages, ["openclaw", "ws"]);
  assert.equal(result.blockingAdvisoryCount, 1);
});

test("production audit rejects invalid or misleading reports and accepts an empty successful scan", () => {
  const clean = {
    auditReportVersion: 2,
    vulnerabilities: {},
    metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0 } }
  };
  assert.deepEqual(readOpenClawAuditReport(JSON.stringify(clean), 0).blockingPackages, []);
  assert.throws(() => readOpenClawAuditReport(JSON.stringify(clean), 1), /Inconsistent/);
  assert.throws(() => readOpenClawAuditReport(JSON.stringify({
    ...clean,
    vulnerabilities: { openclaw: { severity: "high", via: ["ws"] } }
  }), 0), /Unresolved/);
  assert.throws(() => readOpenClawAuditReport(JSON.stringify({ error: "registry unavailable" }), 1));
});
