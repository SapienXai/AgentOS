import {
  BookOpen,
  CalendarClock,
  Gauge,
  ListChecks,
  Settings2,
  Users,
  type LucideIcon
} from "lucide-react";

export type NavigationSectionId = "operate" | "system";

export type NavigationItem = {
  id: string;
  label: string;
  href: string;
  icon: LucideIcon;
  aliases?: readonly string[];
  mobileLabel?: string;
  section: NavigationSectionId;
  badge?: number;
};

export const navigationSections = [
  { id: "operate", label: "Workspace" },
  { id: "system", label: "Settings" }
] as const;

export const navigationItems: readonly NavigationItem[] = [
  { id: "mission-control", label: "Mission Control", mobileLabel: "Canvas", href: "/", aliases: ["/mission-control", "/dashboard"], icon: Gauge, section: "operate" },
  { id: "missions", label: "Tasks", mobileLabel: "Tasks", href: "/missions", aliases: ["/human-control", "/tasks"], icon: ListChecks, section: "operate" },
  { id: "agents", label: "Team", mobileLabel: "Team", href: "/team", aliases: ["/agents", "/chat"], icon: Users, section: "operate" },
  { id: "files", label: "Resources", mobileLabel: "Resources", href: "/knowledge", aliases: ["/files", "/integrations", "/accounts", "/channels"], icon: BookOpen, section: "operate" },
  { id: "automations", label: "Automations", href: "/operations", icon: CalendarClock, section: "operate" },
  { id: "settings", label: "Settings", href: "/settings", aliases: ["/models", "/updates", "/operator-access"], icon: Settings2, section: "system" }
];

export const collapsedNavigationItems = navigationItems;

export function isNavigationItemActive(item: NavigationItem, pathname: string) {
  return [item.href, ...(item.aliases ?? [])].some(
    (route) => route === pathname || (route !== "/" && pathname.startsWith(`${route}/`))
  );
}
