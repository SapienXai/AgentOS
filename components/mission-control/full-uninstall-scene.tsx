import { ArrowUpRight, Check, CircleAlert } from "lucide-react";

import type { ResetStreamPhase } from "@/lib/openclaw/types";
import styles from "./full-uninstall-scene.module.css";

export type UninstallSceneState = "review" | "running" | "ready" | "finishing" | "blocked" | "recovery";

const phaseScenes: Record<ResetStreamPhase, { step: number; heading: string }> = {
  planning: { step: 0, heading: "Checking your installation" },
  "openclaw-preflight": { step: 0, heading: "Checking your installation" },
  "openclaw-uninstall": { step: 1, heading: "Removing OpenClaw" },
  "agentos-workspaces": { step: 1, heading: "Clearing workspace data" },
  "agentos-state": { step: 1, heading: "Clearing AgentOS data" },
  "package-removal": { step: 2, heading: "Wrapping up" },
  refreshing: { step: 2, heading: "Wrapping up" },
  done: { step: 2, heading: "Wrapping up" }
};

export function FullUninstallScene({
  state,
  phase,
  checking,
  description
}: {
  state: UninstallSceneState;
  phase: ResetStreamPhase;
  checking: boolean;
  description: string | null;
}) {
  const { step, heading } = Object.hasOwn(phaseScenes, phase) ? phaseScenes[phase] : phaseScenes.planning;
  const artStep = state === "running" ? step : 0;
  const title = {
    review: checking ? "Checking your installation" : "Uninstall AgentOS?",
    running: heading,
    ready: "Ready for a fresh start",
    finishing: "Finishing uninstall",
    blocked: "Uninstall paused",
    recovery: "Uninstall needs attention"
  }[state];

  return (
    <div className={styles.scene} data-state={state} data-step={artStep}>
      <div className={styles.field} aria-hidden="true">
        <div className={styles.grid} />
        <div className={styles.halo} />
        <div className={styles.orbitOuter} />
        <div className={styles.orbitInner} />
        <div key={`${state}-${artStep}`} className={styles.wave} />
        <div className={styles.satellites}><i /><i /><i /></div>
        <div className={styles.mark}>
          {state === "ready" ? <Check className={styles.endMark} strokeWidth={1.45} />
            : state === "blocked" || state === "recovery" ? <CircleAlert className={styles.endMark} strokeWidth={1.35} />
            : state === "finishing" ? <ArrowUpRight className={styles.endMark} strokeWidth={1.45} />
            : <div className={styles.tiles}><i /><i /><i /><i /></div>}
        </div>
      </div>

      <div className={styles.copy} role={state === "blocked" || state === "recovery" ? "alert" : "status"}>
        <div key={title} className={styles.message}>
          <p className={styles.title}>{title}</p>
          {description ? <p className={styles.description}>{description}</p> : null}
        </div>
      </div>

      {state === "running" ? (
        <div className={styles.steps} aria-hidden="true">
          {[0, 1, 2].map((index) => <i key={index} data-status={index < step ? "complete" : index === step ? "current" : "pending"} />)}
        </div>
      ) : null}
    </div>
  );
}
