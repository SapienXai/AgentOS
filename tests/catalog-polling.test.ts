import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import { invalidateModelCatalogCache, useModelCatalog } from "@/hooks/use-model-catalog";
import type { MissionControlSnapshot } from "@/lib/agentos/contracts";

for (const hidden of [true, false]) {
  test(hidden ? "hidden catalogs pause and resume once" : "automatic catalog reads share one pending request", async t => {
    const page = Object.assign(new EventTarget(), { hidden });
    const intervals = new Set<() => void>();
    const cleanup: Array<() => void> = [];
    Object.assign(globalThis, {
      document: page,
      window: {
        setInterval(fn: () => void) { intervals.add(fn); return fn; },
        clearInterval(fn: () => void) { intervals.delete(fn); }
      }
    });
    t.after(() => {
      cleanup.forEach(fn => fn());
      Reflect.deleteProperty(globalThis, "document");
      Reflect.deleteProperty(globalThis, "window");
      invalidateModelCatalogCache();
    });
    const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ models: [], checkedAt: new Date().toISOString() }));
    t.mock.method(React, "useEffect", (fn: () => () => void) => cleanup.push(fn()));
    t.mock.method(React, "useEffectEvent", (fn: unknown) => fn);
    t.mock.method(React, "useRef", (current: unknown) => ({ current }));
    t.mock.method(React, "useMemo", (fn: () => unknown) => fn());
    t.mock.method(React, "useState", () => [null, () => {}]);
    t.mock.method(React, "useSyncExternalStore", () => null);
    const snapshot = { diagnostics: { modelReadiness: {} } } as MissionControlSnapshot;
    function useConsumers() {
      useModelCatalog({ enabled: true, agentId: "worker", snapshot });
      useModelCatalog({ enabled: true, agentId: "worker", snapshot });
    }
    useConsumers();
    intervals.forEach(fn => fn());
    assert.equal(fetch.mock.callCount(), hidden ? 0 : 1);
    page.hidden = false;
    page.dispatchEvent(new Event("visibilitychange"));
    assert.equal(fetch.mock.callCount(), 1);
    page.hidden = true;
    page.dispatchEvent(new Event("visibilitychange"));
    assert.equal(intervals.size, 0);
  });
}
