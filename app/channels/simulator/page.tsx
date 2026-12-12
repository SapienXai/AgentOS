import { ChannelSimulator } from "@/components/operations/channels/channel-simulator";
import { getInitialControlPlaneSnapshot } from "@/lib/agentos/initial-snapshot";

export const metadata = { title: "Route simulator · AgentOS" };

export const dynamic = "force-dynamic";

export default async function ChannelSimulatorPage({
  searchParams
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [snapshot, query] = await Promise.all([getInitialControlPlaneSnapshot(), searchParams]);
  const read = (key: string) => {
    const value = query[key];
    return Array.isArray(value) ? value[0] : value;
  };

  return (
    <ChannelSimulator
      initialSnapshot={snapshot}
      initialQuery={{
        provider: read("provider"),
        account: read("account"),
        group: read("group"),
        topic: read("topic"),
        expectedAgentId: read("expectedAgentId")
      }}
    />
  );
}
