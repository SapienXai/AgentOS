import { OperationsPage } from "@/components/operations/operations-page";
import { getInitialControlPlaneSnapshot } from "@/lib/agentos/initial-snapshot";
import { resolveAgentOsVersion } from "@/lib/agentos/version";

export const metadata = { title: "Updates · AgentOS" };

export const dynamic = "force-dynamic";

export default async function UpdatesPage() {
  const [snapshot, version] = await Promise.all([getInitialControlPlaneSnapshot(), resolveAgentOsVersion()]);
  return <OperationsPage initialSnapshot={snapshot} page="updates" agentOsBuild={{ version, source: process.env.AGENTOS_BUILD_SOURCE || null }} />;
}
