import { OperationsPage } from "@/components/operations/operations-page";
import { getInitialControlPlaneSnapshot } from "@/lib/agentos/initial-snapshot";

export const metadata = { title: "Resources · AgentOS" };

export const dynamic = "force-dynamic";

export default async function KnowledgePage({ searchParams }: { searchParams: Promise<{ workspaceId?: string | string[]; section?: string }> }) {
  const [snapshot, { workspaceId, section }] = await Promise.all([getInitialControlPlaneSnapshot(), searchParams]);
  const resourceSection = section === "accounts" || section === "channels" ? section : "knowledge";
  return <OperationsPage initialSnapshot={snapshot} page="knowledge" resourceSection={resourceSection} preferredWorkspaceId={typeof workspaceId === "string" ? workspaceId : null} />;
}
