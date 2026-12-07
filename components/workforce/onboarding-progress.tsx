import { Check } from "lucide-react";

import { cn } from "@/lib/utils";

const stages = ["OpenClaw", "Security", "AI connection", "Workspace"];

export function OnboardingProgress({ current, showSecurity }: { current: number; showSecurity: boolean }) {
  return (
    <ol aria-label="Onboarding progress" className="mx-auto grid w-full max-w-2xl auto-cols-fr grid-flow-col gap-2 sm:gap-3">
      {stages.map((stage, index) => (index !== 1 || showSecurity) && (
        <li key={stage} aria-current={current === index + 1 ? "step" : undefined} className={cn(
          "flex min-w-0 items-center justify-center gap-1 rounded-lg border px-1 py-2 text-center text-[11px] font-medium leading-4 sm:gap-2 sm:px-2 sm:text-xs",
          current === index + 1 ? "border-primary/25 bg-primary/10 font-semibold text-foreground" : "border-transparent text-muted-foreground"
        )}>
          {current > index + 1 ? <Check className="size-3 shrink-0 text-primary" aria-label="Complete" /> : null}
          {stage}
        </li>
      ))}
    </ol>
  );
}
