export function buildConnectAppsHref(workspaceId?: string | null, agentId?: string | null, app?: string | null) {
  const query = new URLSearchParams({ connectApp: app ?? "" });
  if (workspaceId) query.set("connectWorkspace", workspaceId);
  if (agentId) query.set("connectAgent", agentId);
  return `/?${query.toString()}`;
}
