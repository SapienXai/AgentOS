import { OperationsPage } from "@/components/operations/operations-page";
import { getInitialControlPlaneSnapshot } from "@/lib/agentos/initial-snapshot";

export const metadata = { title: "Integrations · AgentOS" };

export const dynamic = "force-dynamic";

export default async function IntegrationsPage() {
  const snapshot = await getInitialControlPlaneSnapshot();
  return <OperationsPage initialSnapshot={snapshot} page="integrations" />;
}
