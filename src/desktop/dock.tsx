import { useMemo } from "react";
import { CalendarDays, CalendarPlus, ListChecks, Mail, Moon, Plus, Search, Settings, SquarePen, Sun } from "lucide-react";
import { BrandMark } from "@/components/brand-mark";
import { DButton, DIconButton, Kbd } from "@/desktop/ui";
import { DEFAULT_INBOX_PANES, usePrefs } from "@/lib/prefs";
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
  const { calendarEnabled, planningEnabled, inboxPanes, mailDensity } = usePrefs();
  const compact = mailDensity === "compact";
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
    <header
      data-density={mailDensity}
      className={cn(
        "flex shrink-0 bg-surface",
        compact ? "h-[40px]" : "h-[52px] max-[981px]:h-[48px]",
      )}
    >
      <div
        style={{ width: inboxPanes.rail === DEFAULT_INBOX_PANES.rail
          ? `min(${DEFAULT_INBOX_PANES.rail}px, calc(20vw - 2px))`
          : `clamp(160px, ${inboxPanes.rail}px, 480px)` }}
        className={cn(
          "flex shrink-0 items-center border-r border-b border-line bg-sidebar",
          compact ? "gap-2 pl-4" : "gap-2.5 pl-5",
          "max-[1100px]:max-w-[217px] max-[1100px]:pl-4 max-[981px]:max-w-14 max-[981px]:pl-3 max-[360px]:hidden",
          active === "inbox" && "group-has-[[data-tier=wide]]/desktop:border-b-0",
        )}
      >
        <BrandMark size={compact ? 22 : 26} className="shrink-0 rounded-md" />
        <strong
          className={cn(
            "truncate font-extrabold tracking-[-0.035em] max-[981px]:sr-only",
            compact ? "text-[15.5px]" : "text-[18px]",
          )}
        >
          {brand}
        </strong>
      </div>
      <div className="@container min-w-0 flex-1 border-b border-line">
        <div
          className={cn(
            "flex h-full items-center gap-1 px-1 @min-[590px]:gap-3 @min-[590px]:px-4",
            compact
              ? "@min-[960px]:gap-[clamp(14px,2vw,32px)] @min-[960px]:px-4"
              : "@min-[960px]:gap-[clamp(18px,2.5vw,40px)] @min-[960px]:px-[1.8vw]",
          )}
        >
          <nav
            aria-label="Navigation principale"
            className={cn(
              "flex h-full shrink-0",
              compact
                ? "@min-[590px]:gap-3 @min-[960px]:gap-[clamp(14px,1.6vw,28px)]"
                : "@min-[590px]:gap-4 @min-[960px]:gap-[clamp(18px,2vw,34px)]",
            )}
          >
            {tabs.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                title={label}
                onClick={() => onChange(id)}
                aria-current={active === id ? "page" : undefined}
                className={cn(
                  "focus-ring relative flex h-full items-center justify-center font-[650] transition-colors",
                  "focus-visible:outline-offset-[-3px]",
                  compact
                    ? "min-w-8 gap-1 text-[12px] @min-[960px]:gap-1.5"
                    : "min-w-9 gap-1.5 text-[13px] @min-[960px]:gap-2",
                  active === id
                    ? cn(
                        "text-accent after:absolute after:inset-x-0 after:-bottom-px after:rounded-full after:bg-accent dark:text-accent-ink",
                        compact ? "after:h-[2px]" : "after:h-[2.5px]",
                      )
                    : "text-ink-muted hover:text-accent-ink",
                )}
              >
                <Icon className={compact ? "size-[15px]" : "size-[17px]"} strokeWidth={1.8} />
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
              "focus-ring ml-auto flex items-center justify-center gap-2 rounded-lg text-ink-muted transition-colors hover:bg-surface-2 hover:text-ink",
              compact ? "h-7 min-w-7 px-1.5" : "h-8.5 min-w-8.5 px-2",
              "@min-[760px]:w-[25vw] @min-[760px]:justify-start @min-[760px]:border @min-[760px]:border-line @min-[760px]:bg-reader-canvas",
              "@min-[760px]:pr-2.5 @min-[760px]:pl-3 @min-[760px]:hover:border-accent-ring @min-[960px]:w-[min(28vw,460px)]",
            )}
          >
            <Search className={cn("shrink-0", compact ? "size-[14px]" : "size-[15px]")} strokeWidth={1.8} />
            <span className={cn("hidden truncate font-medium @min-[760px]:block", compact ? "text-[12px]" : "text-[12.5px]")}>
              Rechercher dans les mails
            </span>
            <span className="ml-auto hidden shrink-0 @min-[960px]:block"><Kbd>{searchKey}</Kbd></span>
          </button>
          <DIconButton
            label={dark ? "Passer en thème clair" : "Passer en thème sombre"}
            onClick={() => setDark(!dark)}
            className={compact ? "size-7 rounded-lg" : "size-8 rounded-lg"}
          >
            {dark ? <Sun className={compact ? "size-4" : "size-[17px]"} /> : <Moon className={compact ? "size-4" : "size-[17px]"} />}
          </DIconButton>
          {!readOnly && create && createRun && (
            <DButton
              variant="primary"
              aria-label={create.label}
              title={create.label}
              onClick={createRun}
              className={cn(
                compact ? "h-7 px-2 text-[12px] @min-[1160px]:px-2.5" : "h-8.5 px-2.5 text-[12.5px] @min-[1160px]:px-3",
                active === "inbox" && "group-has-[[data-tier=wide]]/desktop:hidden",
              )}
            >
              <create.icon className={compact ? "size-3.5" : "size-4"} />
              <span className="hidden @min-[1160px]:inline">{create.label}</span>
            </DButton>
          )}
        </div>
      </div>
    </header>
  );
}
