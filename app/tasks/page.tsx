import { OperationsPage } from "@/components/operations/operations-page";
import { getInitialControlPlaneSnapshot } from "@/lib/agentos/initial-snapshot";

export const metadata = { title: "Task diagnostics · AgentOS" };

export const dynamic = "force-dynamic";

export default async function TasksPage() {
  const snapshot = await getInitialControlPlaneSnapshot();
  return <OperationsPage initialSnapshot={snapshot} page="tasks" />;
}
