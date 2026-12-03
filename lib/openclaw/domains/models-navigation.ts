export function modelsHref(provider?: string | null, agentId?: string | null) {
  const params = new URLSearchParams();
  if (provider) params.set("connect", provider);
  else params.set("view", "all");
  if (agentId) params.set("agent", agentId);
  return `/models?${params.toString()}`;
}
