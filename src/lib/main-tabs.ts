import { CalendarDays, ListChecks, Mail, Settings, type LucideIcon } from "lucide-react";
import { panelIcons } from "@/extensions/panel-icons";
import type { Installed } from "@/extensions/store";

const inbox = { id: "inbox", label: "Boîte", title: "Courrier", icon: Mail } as const;
const calendar = { id: "calendar", label: "Agenda", title: "Agenda", icon: CalendarDays } as const;
const planning = { id: "planning", label: "Planif.", title: "Planification", icon: ListChecks } as const;
const settings = { id: "settings", label: "Réglages", title: "Réglages", icon: Settings } as const;

export type TabId = "inbox" | "calendar" | "planning" | "extension" | "settings";

export function isTabId(id: string): id is TabId {
  return id === "extension" || [inbox, calendar, planning, settings].some((tab) => tab.id === id);
}

export function enabledTabs(calendarEnabled: boolean, planningEnabled: boolean, extension?: Installed | null) {
  const tabs: { id: TabId; label: string; title: string; icon: LucideIcon }[] = [inbox];
  if (calendarEnabled) tabs.push(calendar);
  if (planningEnabled) tabs.push(planning);
  if (extension) {
    const { name, panel } = extension.manifest;
    tabs.push({ id: "extension", title: name, label: name, icon: panelIcons[panel.kind] });
  }
  tabs.push(settings);
  return tabs;
}
