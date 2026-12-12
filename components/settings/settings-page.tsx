"use client";

import { SettingsNavigation } from "@/components/settings/settings-navigation";
import { AdvancedSettings } from "@/components/settings/advanced-settings";
import { AccessSettings } from "@/components/settings/access-settings";
import { GeneralSettings } from "@/components/settings/general-settings";
import { RuntimeSettings } from "@/components/settings/runtime-settings";
import { SecuritySettings } from "@/components/settings/security-settings";
import { ToolsSettings } from "@/components/settings/tools-settings";
import { WorkspaceSettings } from "@/components/settings/workspace-settings";
import { PikoLoader } from "@/components/ui/piko-loader";
import { OperatorScopeFreshness, OperatorTruthBadge } from "@/components/operations/operator-truth-indicator";
import type { SettingsPageProps } from "@/components/settings/settings-types";
import { presentOperatorRuntime } from "@/lib/agentos/ui/operator-runtime-projection";
import { cn } from "@/lib/utils";

export function SettingsPage({
  sidebarOpen = false,
  activeSection,
  onSelectSection,
  onOpenAdvancedSection,
  surfaceTheme,
  connectionState,
  isSettingsOperationInProgress,
  settingsOperationTitle,
  settingsOperationDescription,
  ...props
}: SettingsPageProps) {
  const operatorRuntime = presentOperatorRuntime(props.snapshot, {
    connectionState,
    scope: { workspaceId: null, workspaceCount: props.snapshot.workspaces.length }
  });

  return (
    <>
      <PikoLoader open={isSettingsOperationInProgress} title={settingsOperationTitle} description={settingsOperationDescription} />
      <main className="relative z-10 min-h-screen text-foreground">
        <section className={cn("px-4 pb-[calc(2rem+env(safe-area-inset-bottom))] pt-[76px] lg:px-8 lg:pb-12 lg:pt-[92px]", sidebarOpen ? "lg:ml-[308px]" : "lg:ml-[72px]")}>
          <div className="mx-auto max-w-[1080px]">
            <header className="mb-3 lg:mb-6 lg:border-b lg:border-border/65 lg:pb-4">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="workforce-heading font-display font-semibold leading-tight max-lg:sr-only">Settings</h1>
                {activeSection === "runtime" && <OperatorTruthBadge projection={operatorRuntime} surfaceTheme={surfaceTheme} compact />}
              </div>
              <p className="mt-2 hidden text-sm text-muted-foreground lg:block">Manage your workspace, AI models and security.</p>
              {activeSection === "runtime" ? <OperatorScopeFreshness projection={operatorRuntime} className="mt-2" /> : null}
            </header>

            <div className="grid items-start gap-5 lg:grid-cols-[180px_minmax(0,680px)] lg:gap-8">
              <SettingsNavigation activeSection={activeSection} onSelect={onSelectSection} surfaceTheme={surfaceTheme} />
              <div className="min-w-0">
                {activeSection === "general" ? <GeneralSettings {...props} surfaceTheme={surfaceTheme} /> : null}
                {activeSection === "ai-tools" ? <ToolsSettings {...props} surfaceTheme={surfaceTheme} /> : null}
                {activeSection === "workspace" ? <WorkspaceSettings {...props} surfaceTheme={surfaceTheme} /> : null}
                {activeSection === "runtime" ? <RuntimeSettings {...props} surfaceTheme={surfaceTheme} /> : null}
                {activeSection === "security" ? <SecuritySettings /> : null}
                {activeSection === "access" ? <AccessSettings surfaceTheme={surfaceTheme} /> : null}
                {activeSection === "advanced" ? <AdvancedSettings surfaceTheme={surfaceTheme} onOpenAdvancedSection={onOpenAdvancedSection} /> : null}
              </div>
            </div>
          </div>
        </section>
      </main>
    </>
  );
}
