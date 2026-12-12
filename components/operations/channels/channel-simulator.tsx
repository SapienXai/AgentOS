"use client";

import type { MissionControlSnapshot } from "@/lib/agentos/contracts";
import { OperationsShell } from "../operations-shell";
import { RouteSimulatorPageContent } from "./route-simulator-page-content";

export function ChannelSimulator({ initialSnapshot, initialQuery }: {
  initialSnapshot: MissionControlSnapshot;
  initialQuery: Record<string, string | undefined>;
}) {
  return (
    <OperationsShell initialSnapshot={initialSnapshot}>
      {({ rootSnapshot }) => <RouteSimulatorPageContent rootSnapshot={rootSnapshot} initialQuery={initialQuery} />}
    </OperationsShell>
  );
}
