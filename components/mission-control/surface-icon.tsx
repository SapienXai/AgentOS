"use client";

import * as simpleIcons from "simple-icons";
import Image from "next/image";

import { getSurfaceCatalogEntry } from "@/lib/openclaw/surface-catalog";
import type { MissionControlSurfaceProvider } from "@/lib/agentos/contracts";
import { cn } from "@/lib/utils";

type SimpleIconData = {
  title: string;
  hex: string;
  path: string;
};

const simpleIconMap = simpleIcons as Record<string, SimpleIconData | undefined>;

export function SurfaceIcon({
  provider,
  className
}: {
  provider: MissionControlSurfaceProvider;
  className?: string;
}) {
  const catalogEntry = getSurfaceCatalogEntry(provider);
  const icon = catalogEntry.iconKey ? simpleIconMap[catalogEntry.iconKey] : undefined;
  const iconColor = catalogEntry.accentColor || `#${icon?.hex ?? "000000"}`;

  return (
    <div
      className={cn(
        "flex items-center justify-center rounded-full border border-white/[0.12] bg-slate-950/[0.72] text-white shadow-[0_8px_18px_rgba(0,0,0,0.28)] backdrop-blur-xl",
        className
      )}
      aria-hidden="true"
    >
      {provider === "slack" ? (
        <Image src="/assets/app-logos/slack.png" alt="" width={64} height={64} unoptimized className="size-[64%] rounded-md object-contain" />
      ) : icon ? (
        <svg
          viewBox="0 0 24 24"
          className="h-[58%] w-[58%] select-none text-foreground"
          fill={iconColor === "#000000" ? "currentColor" : iconColor}
        >
          <path d={icon.path} />
        </svg>
      ) : (
        <span className="text-[10px] font-semibold uppercase tracking-[0.16em] text-white/[0.88]">
          {catalogEntry.label.slice(0, 1)}
        </span>
      )}
    </div>
  );
}
