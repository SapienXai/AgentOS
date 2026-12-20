import "server-only";

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readMissingBootstrapDefaults } from "@/lib/openclaw/client/local-gateway-probe";

// Before first start (or when token auth is lost) the Gateway cannot authorize config.patch.
// OpenClaw CLI owns validation, merge and persistence. Never put the token in argv or logs.
export async function writeLocalGatewayBootstrapConfig(token: string, run: (args: string[]) => Promise<boolean>) {
  const updates = [
    { path: "gateway.mode", value: "local" },
    { path: "gateway.auth.mode", value: "token" },
    { path: "gateway.auth.token", value: token },
    ...await readMissingBootstrapDefaults()
  ];
  const dir = await mkdtemp(join(tmpdir(), "agentos-bootstrap-"));
  try {
    const batch = join(dir, "config-set.json");
    await writeFile(batch, JSON.stringify(updates), { mode: 0o600, flag: "wx" });
    if (!await run(["config", "set", "--batch-file", batch])) {
      throw new Error("OpenClaw CLI could not confirm the local Gateway bootstrap. Check the config before retrying.");
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
