import { OperationsPage } from "@/components/operations/operations-page";
import { getInitialControlPlaneSnapshot } from "@/lib/agentos/initial-snapshot";

export const metadata = { title: "Team · AgentOS" };

export const dynamic = "force-dynamic";

export default async function AgentsPage({ searchParams }: { searchParams: Promise<{ workspaceId?: string | string[] }> }) {
  const [snapshot, { workspaceId }] = await Promise.all([getInitialControlPlaneSnapshot(), searchParams]);
  return <OperationsPage initialSnapshot={snapshot} page="agents" preferredWorkspaceId={typeof workspaceId === "string" ? workspaceId : null} />;
}
