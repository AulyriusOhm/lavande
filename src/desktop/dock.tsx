import { useMemo } from "react";
import { CalendarDays, CalendarPlus, ListChecks, Mail, Moon, Plus, Search, Settings, SquarePen, Sun } from "lucide-react";
import { BrandMark } from "@/components/brand-mark";
import { DButton, DIconButton, Kbd } from "@/desktop/ui";
import { usePrefs } from "@/lib/prefs";
import { detectModKey } from "@/lib/shortcuts";
import { useMailStore } from "@/lib/store";
import { useTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";

export const DESKTOP_TABS = [
  { id: "inbox", label: "Courrier", icon: Mail },
  { id: "calendar", label: "Agenda", icon: CalendarDays },
  { id: "planning", label: "Planification", icon: ListChecks },
  { id: "settings", label: "Réglages", icon: Settings },
] as const;

export type DesktopView = (typeof DESKTOP_TABS)[number]["id"];

const CREATE_ACTIONS = {
  inbox: { icon: SquarePen, label: "Nouveau message" },
  calendar: { icon: CalendarPlus, label: "Nouveau rendez-vous" },
  planning: { icon: Plus, label: "Nouvelle tâche" },
  settings: null,
} as const;

export function DesktopDock({
  active,
  onChange,
  onCompose,
  onNewTask,
  onNewEvent,
  onSearch,
}: {
  active: DesktopView;
  onChange: (view: DesktopView) => void;
  onCompose: () => void;
  onNewTask: () => void;
  onNewEvent: () => void;
  onSearch: () => void;
}) {
  const { calendarEnabled, planningEnabled, inboxPanes } = usePrefs();
  const { folderStats, readOnly } = useMailStore();
  const { brand, dark, setDark } = useTheme();
  const unread = folderStats("inbox").unread;
  const searchKey = useMemo(() => (detectModKey() === "meta" ? "⌘K" : "Ctrl+K"), []);
  const tabs = DESKTOP_TABS.filter((tab) =>
    tab.id === "calendar" ? calendarEnabled : tab.id === "planning" ? planningEnabled : true,
  );
  const create = CREATE_ACTIONS[active];
  const createRun =
    active === "inbox" ? onCompose : active === "calendar" ? onNewEvent : active === "planning" ? onNewTask : undefined;

  return (
    <header className="flex h-[72px] shrink-0 bg-surface max-[981px]:h-[62px] [@media(max-height:820px)]:h-[63px]">
      <div
        style={{ width: `clamp(160px, ${inboxPanes.rail}px, 480px)` }}
        className={cn(
          "flex shrink-0 items-center gap-2.5 border-b border-line pl-[25px]",
          "max-[1100px]:max-w-[217px] max-[1100px]:pl-5 max-[981px]:max-w-16 max-[981px]:pl-3 max-[390px]:hidden",
          active === "inbox" &&
            "group-has-[[data-tier=wide]]/desktop:border-r group-has-[[data-tier=wide]]/desktop:border-b-0 group-has-[[data-tier=wide]]/desktop:bg-sidebar",
        )}
      >
        <BrandMark size={35} className="shrink-0 rounded-lg" />
        <strong className="truncate text-[23px] font-extrabold tracking-[-0.035em] max-[981px]:sr-only">{brand}</strong>
      </div>
      <div className="@container min-w-0 flex-1 border-b border-line">
        <div className="flex h-full items-center gap-1 px-1 @min-[590px]:gap-3 @min-[590px]:px-4 @min-[960px]:gap-[clamp(20px,3vw,52px)] @min-[960px]:px-[2.2vw]">
          <nav
            aria-label="Navigation principale"
            className="flex h-full shrink-0 @min-[590px]:gap-4 @min-[960px]:gap-[clamp(20px,2.25vw,42px)]"
          >
            {tabs.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                title={label}
                onClick={() => onChange(id)}
                aria-current={active === id ? "page" : undefined}
                className={cn(
                  "focus-ring relative flex h-full min-w-10 items-center justify-center gap-1.5 text-[13px] font-[650] transition-colors",
                  "focus-visible:outline-offset-[-3px] @min-[960px]:gap-2.5 @min-[960px]:text-sm",
                  active === id
                    ? "text-accent after:absolute after:inset-x-0 after:-bottom-px after:h-[3px] after:rounded-full after:bg-accent dark:text-accent-ink"
                    : "text-ink-muted hover:text-accent-ink",
                )}
              >
                <Icon className="size-[19px]" strokeWidth={1.8} />
                {id === "inbox" && <span className="sr-only">Boîte{unread > 0 && ` ${unread}`}</span>}
                <span aria-hidden={id === "inbox"} className="sr-only @min-[590px]:not-sr-only">{label}</span>
              </button>
            ))}
          </nav>
          <button
            type="button"
            onClick={onSearch}
            aria-label="Rechercher"
            aria-haspopup="dialog"
            title={`Rechercher (${searchKey})`}
            className={cn(
              "focus-ring ml-auto flex size-10 min-w-10 items-center justify-center gap-2.5 rounded-xl text-ink-muted transition-colors hover:bg-surface-2 hover:text-ink",
              "@min-[760px]:w-[25vw] @min-[760px]:justify-start @min-[760px]:border @min-[760px]:border-line @min-[760px]:bg-reader-canvas",
              "@min-[760px]:pr-3 @min-[760px]:pl-3.5 @min-[760px]:hover:border-accent-ring @min-[960px]:w-[min(28vw,500px)]",
            )}
          >
            <Search className="size-[17px] shrink-0" strokeWidth={1.8} />
            <span className="hidden truncate text-[13px] font-medium @min-[760px]:block">Rechercher dans les mails</span>
            <span className="ml-auto hidden shrink-0 @min-[960px]:block"><Kbd>{searchKey}</Kbd></span>
          </button>
          <DIconButton label={dark ? "Passer en thème clair" : "Passer en thème sombre"} onClick={() => setDark(!dark)}>
            {dark ? <Sun className="size-5" /> : <Moon className="size-5" />}
          </DIconButton>
          {!readOnly && create && createRun && (
            <DButton
              variant="primary"
              aria-label={create.label}
              title={create.label}
              onClick={createRun}
              className={cn("px-2.5 @min-[1160px]:px-3.5", active === "inbox" && "group-has-[[data-tier=wide]]/desktop:hidden")}
            >
              <create.icon className="size-5" />
              <span className="hidden @min-[1160px]:inline">{create.label}</span>
            </DButton>
          )}
        </div>
      </div>
    </header>
  );
}
