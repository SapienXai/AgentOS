import { OperationsPage } from "@/components/operations/operations-page";
import { getInitialControlPlaneSnapshot } from "@/lib/agentos/initial-snapshot";

export const metadata = { title: "Automations · AgentOS" };

export const dynamic = "force-dynamic";
export default async function OperationsRoute({ searchParams }: { searchParams: Promise<{ workspaceId?: string }> }) {
  const [initialSnapshot, { workspaceId }] = await Promise.all([getInitialControlPlaneSnapshot(), searchParams]);
  return <OperationsPage initialSnapshot={initialSnapshot} page="operations" preferredWorkspaceId={workspaceId} />;
}
