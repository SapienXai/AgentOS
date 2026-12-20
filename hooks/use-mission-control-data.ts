"use client";

import { createContext, useContext, startTransition, useCallback, useEffect, useState, type SetStateAction } from "react";

import type { ControlPlaneSnapshot } from "@/lib/agentos/contracts";
import { applyDashboardSnapshotDelta, type DashboardSnapshotDelta } from "@/lib/agentos/dashboard-snapshot-delta";

type ConnectionState = "connecting" | "live" | "retrying";

const snapshotCollectionKeys = [
  "presence",
  "channelAccounts",
  "workspaces",
  "agents",
  "models",
  "runtimes",
  "tasks",
  "agentInbox",
  "relationships",
  "missionPresets"
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function preserveMissionControlSnapshotCollections(
  currentSnapshot: ControlPlaneSnapshot,
  nextSnapshot: unknown
) {
  if (!isRecord(nextSnapshot)) {
    return currentSnapshot;
  }

  let safeSnapshot = nextSnapshot as unknown as ControlPlaneSnapshot;
  const currentRecord = currentSnapshot as unknown as Record<string, unknown>;

  for (const key of snapshotCollectionKeys) {
    if (Array.isArray(nextSnapshot[key])) {
      continue;
    }

    safeSnapshot = {
      ...safeSnapshot,
      [key]: Array.isArray(currentRecord[key]) ? currentRecord[key] : []
    };
  }

  return safeSnapshot;
}

export function preserveConfirmedStatus(current: boolean | null, next: boolean | null) {
  return current === true ? true : next;
}

export function isNewerSnapshot(nextSnapshot: ControlPlaneSnapshot, currentSnapshot: ControlPlaneSnapshot) {
  const nextRevision = nextSnapshot.revision ?? 0;
  const currentRevision = currentSnapshot.revision ?? 0;

  if (nextRevision !== currentRevision) {
    return nextRevision > currentRevision;
  }

  if (currentSnapshot.mode === "live" && nextSnapshot.mode === "fallback") {
    return false;
  }

  if (currentSnapshot.mode === "fallback" && nextSnapshot.mode === "live") {
    return true;
  }

  const nextGeneratedAt = Date.parse(nextSnapshot.generatedAt);
  const currentGeneratedAt = Date.parse(currentSnapshot.generatedAt);

  if (Number.isNaN(nextGeneratedAt) || Number.isNaN(currentGeneratedAt)) {
    return true;
  }

  return nextGeneratedAt >= currentGeneratedAt;
}

// One stream per authenticated layout. Only the server's data is replayed,
// never an individual page's optimistic edits. The API streams all workspaces.
type StreamListener = {
  snapshot: (value: ControlPlaneSnapshot, resync?: boolean) => void;
  status: (event: MessageEvent) => void;
  attention: (event: MessageEvent) => void;
  connection: (state: ConnectionState) => void;
};

export function createDashboardStream() {
  let source: EventSource | undefined;
  let streamSnapshot: ControlPlaneSnapshot | undefined;
  let lastStatus: MessageEvent | undefined;
  let connection: ConnectionState = "connecting";
  const listeners = new Set<StreamListener>();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let backoff = 500;
  let resync = false;

  function recover() {
    if (retry || !listeners.size) return;
    source?.close();
    source = undefined;
    resync = true;
    connection = "retrying";
    listeners.forEach(listener => listener.connection(connection));
    retry = setTimeout(() => {
      retry = undefined;
      if (listeners.size && !source) connect();
    }, backoff);
    backoff = Math.min(backoff * 2, 10_000);
  }

  function close() {
    clearTimeout(timeout);
    clearTimeout(retry);
    retry = undefined;
    resync = false;
    backoff = 500;
    source?.close();
    source = undefined;
    streamSnapshot = undefined;
    lastStatus = undefined;
    connection = "connecting";
  }

  function receiveSnapshot(value: ControlPlaneSnapshot) {
    streamSnapshot = value;
    connection = "live";
    listeners.forEach(listener => listener.snapshot(value, resync));
    resync = false;
    backoff = 500;
  }

  function connect() {
    const current = source = new EventSource("/api/stream?delta=1");
    source.addEventListener("snapshot", (event) => {
      if (current !== source) return;
      try {
        receiveSnapshot(JSON.parse(event.data) as ControlPlaneSnapshot);
      } catch { recover(); }
    });

    source.addEventListener("snapshot-delta", (event) => {
      if (current !== source) return;
      if (!streamSnapshot || resync) return recover();
      try {
        const next = applyDashboardSnapshotDelta(streamSnapshot, JSON.parse(event.data) as DashboardSnapshotDelta);
        if (next) receiveSnapshot(next);
        else recover();
      } catch { recover(); }
    });

    source.addEventListener("attention", event => {
      if (current === source) listeners.forEach(listener => listener.attention(event));
    });
    source.addEventListener("system-status", event => {
      if (current !== source) return;
      lastStatus = event;
      listeners.forEach(listener => listener.status(event));
    });
    source.addEventListener("ready", () => {
      if (resync || current !== source) return;
      connection = "live";
      listeners.forEach(listener => listener.connection(connection));
    });
    source.onerror = () => {
      if (current !== source) return;
      if (current.readyState === EventSource.CLOSED) return recover();
      resync = true;
      connection = "retrying";
      listeners.forEach(listener => listener.connection(connection));
    };
  }

  function subscribe(listener: StreamListener) {
    clearTimeout(timeout);
    listeners.add(listener);
    if (!source && !retry) connect();
    if (streamSnapshot) listener.snapshot(streamSnapshot);
    if (lastStatus) listener.status(lastStatus);
    listener.connection(connection);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) timeout = setTimeout(close, 1500);
    };
  }

  return { subscribe, close };
}

export const DashboardStreamContext = createContext<ReturnType<typeof createDashboardStream> | null>(null);

export function useMissionControlData(initialSnapshot: ControlPlaneSnapshot) {
  const stream = useContext(DashboardStreamContext);
  if (!stream) throw new Error("Missing dashboard stream provider");
  const [snapshot, setSnapshot] = useState(() =>
    preserveMissionControlSnapshotCollections(initialSnapshot, initialSnapshot)
  );
  const setSafeSnapshot = useCallback((nextSnapshot: SetStateAction<ControlPlaneSnapshot>) => {
    setSnapshot((currentSnapshot) => {
      const resolvedSnapshot = typeof nextSnapshot === "function"
        ? nextSnapshot(currentSnapshot)
        : nextSnapshot;

      return preserveMissionControlSnapshotCollections(currentSnapshot, resolvedSnapshot);
    });
  }, []);
  const [connectionState, setConnectionState] = useState<ConnectionState>("connecting");
  const [attentionRefreshGeneration, setAttentionRefreshGeneration] = useState(0);
  const [hasReceivedLiveSnapshot, setHasReceivedLiveSnapshot] = useState(false);
  const [gatewayReachable, setGatewayReachable] = useState<boolean | null>(null);
  const [gatewayRegistered, setGatewayRegistered] = useState<boolean | null>(null);
  const [gatewayConfigured, setGatewayConfigured] = useState<boolean | null>(null);
  const [gatewayReady, setGatewayReady] = useState<boolean | null>(null);
  const [runtimeWritable, setRuntimeWritable] = useState<boolean | null>(null);
  const [localModelStatus, setLocalModelStatus] = useState<{
    checked: boolean;
    defaultModelId: string | null;
    modelIds: string[];
  }>({
    checked: false,
    defaultModelId: null,
    modelIds: []
  });
  const [cliInstalled, setCliInstalled] = useState<boolean | null>(null);

  useEffect(() => {
    const receiveSnapshot = (nextSnapshot: ControlPlaneSnapshot, resync = false) => {
      if (resync) setAttentionRefreshGeneration(current => current + 1);
      startTransition(() => {
        setSafeSnapshot((currentSnapshot) =>
          (resync && nextSnapshot.mode === "live" && Date.parse(nextSnapshot.generatedAt) >= Date.parse(currentSnapshot.generatedAt)) ||
            isNewerSnapshot(nextSnapshot, currentSnapshot) ? nextSnapshot : currentSnapshot
        );
        setHasReceivedLiveSnapshot(true);
        setConnectionState("live");
      });
    };

    const attention = (event: MessageEvent) => {
      const payload = JSON.parse(event.data) as { revision?: number };
      setAttentionRefreshGeneration((current) =>
        typeof payload.revision === "number" && Number.isFinite(payload.revision)
          ? Math.max(current + 1, payload.revision)
          : current + 1
      );
    };

    let previousReady: boolean | undefined;
    const status = (event: MessageEvent) => {
      const status = JSON.parse(event.data) as {
        gatewayReachable?: boolean;
        gatewayReady?: boolean;
        gatewayRegistered?: boolean | null;
        gatewayConfigured?: boolean | null;
        cliInstalled?: boolean;
        runtimeWritable?: boolean | null;
        modelStatus?: { checked?: boolean; defaultModelId?: string | null; modelIds?: string[] };
      };
      const ready = status.gatewayReady ?? status.gatewayReachable;
      if (ready !== undefined && previousReady !== ready) {
        if (previousReady !== undefined || !ready) setAttentionRefreshGeneration(current => current + 1);
        previousReady = ready;
      }
      setGatewayReachable(status.gatewayReachable === true);
      setGatewayRegistered((current) => preserveConfirmedStatus(current, status.gatewayRegistered ?? null));
      setGatewayConfigured((current) => preserveConfirmedStatus(current, status.gatewayConfigured ?? null));
      setGatewayReady((current) => preserveConfirmedStatus(current, status.gatewayReady === true));
      setCliInstalled(status.cliInstalled === true);
      setRuntimeWritable((current) => preserveConfirmedStatus(current, status.runtimeWritable ?? null));
      if (status.modelStatus?.checked) {
        const modelIds = Array.isArray(status.modelStatus.modelIds) ? status.modelStatus.modelIds : [];
        const defaultModelId = status.modelStatus.defaultModelId ?? null;
        setLocalModelStatus(current => (
          current.checked && current.defaultModelId === defaultModelId &&
          current.modelIds.length === modelIds.length && current.modelIds.every((id, index) => id === modelIds[index])
            ? current
            : { checked: true, defaultModelId, modelIds }
        ));
      }
    };

    return stream.subscribe({
      snapshot: receiveSnapshot, attention, status,
      connection: value => startTransition(() => setConnectionState(value))
    });
  }, [setSafeSnapshot, stream]);

  const refreshSnapshot = useCallback(async (options: { force?: boolean; signal?: AbortSignal } = {}) => {
    const url = options.force ? "/api/snapshot?force=true" : "/api/snapshot";
    const response = await fetch(url, {
      cache: "no-store",
      signal: options.signal
    });
    if (!response.ok) throw new Error("The AgentOS dashboard snapshot is unavailable.");
    const nextSnapshot = (await response.json()) as ControlPlaneSnapshot;
    const snapshotPending = response.headers.get("X-AgentOS-Snapshot-Pending") === "true";

    startTransition(() => {
      setSafeSnapshot((currentSnapshot) =>
        isNewerSnapshot(nextSnapshot, currentSnapshot) ? nextSnapshot : currentSnapshot
      );
      if (!snapshotPending) {
        setHasReceivedLiveSnapshot(true);
        setConnectionState("live");
      } else {
        setConnectionState("connecting");
      }
    });

    return nextSnapshot;
  }, [setSafeSnapshot]);

  const refresh = useCallback(async () => {
    await refreshSnapshot();
  }, [refreshSnapshot]);

  return {
    snapshot,
    connectionState,
    attentionRefreshGeneration,
    hasReceivedLiveSnapshot,
    gatewayReachable,
    gatewayRegistered,
    gatewayConfigured,
    gatewayReady,
    runtimeWritable,
    localModelStatus,
    cliInstalled,
    refresh,
    refreshSnapshot,
    setSnapshot: setSafeSnapshot
  };
}
