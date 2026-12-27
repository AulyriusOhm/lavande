import { StrictMode, useState, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { DesktopCalendar, NewEventDialog } from "@/desktop/calendar";
import { EventTasks } from "@/components/event-tasks";
import { MailStoreProvider, useMailStore } from "@/lib/store";
import { PlanningProvider } from "@/lib/planning-store";
import { PrefsProvider } from "@/lib/prefs";
import { ThemeProvider } from "@/lib/theme";
import { createMemoryStorage } from "@/lib/sync/storage";
import {
  CURRENT_MONTH,
  CURRENT_YEAR,
  EVENTS,
  TODAY_ISO,
  isoInDays,
  monthLabel,
  type CalendarEvent,
} from "@/lib/calendar";

vi.stubEnv("VITE_MAIL_BACKEND", "demo");

type ChangeListener = (event: { matches: boolean; media: string }) => void;

const ORIGINAL_MATCH_MEDIA = window.matchMedia;
const CTA = "Nouveau rendez-vous";
const NEXT_MONTH_LABEL = `${monthLabel((CURRENT_MONTH + 1) % 12)} ${CURRENT_YEAR + (CURRENT_MONTH === 11 ? 1 : 0)}`;

function installViewport(width: number) {
  let current = width;
  const listeners = new Map<string, Set<ChangeListener>>();

  const matches = (media: string) => {
    const max = /max-width:\s*(\d+)px/.exec(media);
    if (max) return current <= Number(max[1]);
    const min = /min-width:\s*(\d+)px/.exec(media);
    if (min) return current >= Number(min[1]);
    return false;
  };

  const mediaQueryList = (media: string) => ({
    media,
    get matches() {
      return matches(media);
    },
    onchange: null,
    addEventListener: (type: string, listener: ChangeListener) => {
      if (type !== "change") return;
      const registered = listeners.get(media) ?? new Set<ChangeListener>();
      registered.add(listener);
      listeners.set(media, registered);
    },
    removeEventListener: (type: string, listener: ChangeListener) => {
      if (type !== "change") return;
      listeners.get(media)?.delete(listener);
    },
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  });

  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (media: string) => mediaQueryList(media),
  });

  return {
    resize(next: number) {
      current = next;
      act(() => {
        for (const [media, registered] of listeners) {
          for (const listener of registered) listener({ matches: matches(media), media });
        }
      });
    },
  };
}

function Providers({ children }: { children: ReactNode }) {
  return (
    <PrefsProvider>
      <ThemeProvider>
        <PlanningProvider storage={createMemoryStorage()}>
          <MailStoreProvider>{children}</MailStoreProvider>
        </PlanningProvider>
      </ThemeProvider>
    </PrefsProvider>
  );
}

function mount(width: number) {
  const viewport = installViewport(width);
  const onNewEvent = vi.fn();
  const onEditEvent = vi.fn();
  render(<DesktopCalendar onNewEvent={onNewEvent} onEditEvent={onEditEvent} />, { wrapper: Providers });
  return { viewport, onNewEvent, onEditEvent };
}

function Probe() {
  const { events } = useMailStore();
  return (
    <ul data-testid="probe">
      {events.map((event) => (
        <li key={event.id} data-id={event.id}>
          {`${event.title} | ${event.date} | ${event.start} | ${event.end} | ${event.calendar ?? ""}`}
        </li>
      ))}
    </ul>
  );
}

function mountDialog(event: CalendarEvent | null, initialDate?: string) {
  installViewport(1440);
  const onClose = vi.fn();
  render(
    <>
      <Probe />
      <NewEventDialog open event={event} initialDate={initialDate} onClose={onClose} />
    </>,
    { wrapper: Providers },
  );
  return { onClose };
}

const calendarButtons = () => screen.queryAllByRole("button", { name: CTA });
const layout = () => screen.getByTestId("calendar-layout");
const dayPanel = () => screen.getByTestId("day-panel");
const monthGrid = () => screen.getByTestId("month-grid");
const periodLabel = () => screen.getByTestId("period-label").textContent;
const todayButton = () => screen.getByRole("button", { name: "Aujourd'hui" }) as HTMLButtonElement;
const groupToggle = (label: string) => screen.getByRole("button", { name: new RegExp(`^${label}`) });
const probeTitles = () =>
  Array.from(screen.getByTestId("probe").querySelectorAll("li")).map((item) => item.textContent ?? "");
const countOf = (label: string) =>
  Number(((screen.getByLabelText(label).closest("label")?.textContent ?? "").match(/\d+/g) ?? []).join(""));
const groupCount = (label: string) => Number((groupToggle(label).textContent ?? "").replace(/\D/g, ""));
const seedEvents = (events: CalendarEvent[]) =>
  window.localStorage.setItem("lavande.events.v1", JSON.stringify(events));

afterEach(() => {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: ORIGINAL_MATCH_MEDIA,
  });
  window.localStorage.clear();
});

describe("Agenda PC · pas de doublon de création avec le dock", () => {
  it("n'expose aucun bouton « Nouveau rendez-vous » en fenêtre large", () => {
    mount(1440);

    expect(calendarButtons()).toHaveLength(0);
  });

  it("n'expose aucun bouton « Nouveau rendez-vous » en fenêtre étroite", () => {
    mount(860);

    expect(calendarButtons()).toHaveLength(0);
  });

  it("reste sans doublon à chaque redimensionnement successif", () => {
    const { viewport } = mount(1440);
    expect(calendarButtons()).toHaveLength(0);

    for (const width of [1180, 1024, 900, 760, 1024, 1320, 640]) {
      viewport.resize(width);
      expect(calendarButtons(), `largeur ${width}px`).toHaveLength(0);
      expect(dayPanel(), `largeur ${width}px`).toBeTruthy();
      expect(monthGrid(), `largeur ${width}px`).toBeTruthy();
    }
  });

  it("déclenche la création depuis le « + » contextuel d'une case", () => {
    const { onNewEvent } = mount(1280);
    const target = isoInDays(2);

    fireEvent.click(screen.getByRole("button", { name: `Ajouter un rendez-vous le ${target}` }));

    expect(onNewEvent).toHaveBeenCalledTimes(1);
    expect(onNewEvent).toHaveBeenCalledWith(target);
  });
});

describe("Agenda PC · bouton Aujourd'hui", () => {
  it("est désactivé sur la période courante", () => {
    mount(1440);

    expect(todayButton().disabled).toBe(true);
    expect(todayButton().getAttribute("title")).toBe("Vous êtes déjà sur aujourd'hui");
  });

  it("se réactive hors période, ramène sur aujourd'hui puis se redésactive", async () => {
    mount(1440);

    fireEvent.click(screen.getByTestId("view-day"));
    await waitFor(() => expect(screen.getByTestId("day-view")).toBeTruthy());
    expect(todayButton().disabled).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Période suivante" }));

    const shifted = periodLabel();
    expect(todayButton().disabled).toBe(false);
    expect(todayButton().getAttribute("title")).toBe("Revenir à aujourd'hui");

    fireEvent.click(todayButton());

    expect(todayButton().disabled).toBe(true);
    expect(periodLabel()).not.toBe(shifted);
  });
});

describe("Agenda PC · layout responsive", () => {
  it("place la journée à droite et garde l'en-tête complet en large", () => {
    mount(1440);

    expect(layout().className).toContain("flex-row");
    expect(layout().className).not.toContain("flex-col");
    expect(dayPanel().className).toContain("w-[clamp(275px,25vw,405px)]");
    expect(within(screen.getByTestId("calendar-header")).queryByText(/sur \d+ événements?/)).toBeNull();
    expect(groupToggle("Mes calendriers").textContent).toMatch(/\d+ événements? ce mois-ci/);
    expect(periodLabel()).toBe(`${monthLabel(CURRENT_MONTH)} ${CURRENT_YEAR}`);
  });

  it("empile la journée sous la grille en étroit", () => {
    mount(820);

    expect(layout().className).toContain("flex-col");
    expect(layout().className).toContain("overflow-y-auto");
    expect(dayPanel().className).toContain("w-full");
    expect(dayPanel().className).toContain("border-t");
    expect(periodLabel()).toBe(`${monthLabel(CURRENT_MONTH)} ${CURRENT_YEAR}`);
  });

  it("conserve 7 colonnes, 42 cases et une grille défilante à toute largeur", () => {
    const { viewport } = mount(1440);

    for (const width of [1440, 1024, 780]) {
      viewport.resize(width);
      expect(monthGrid().className, `largeur ${width}px`).toContain("grid-cols-7");
      expect(monthGrid().children, `largeur ${width}px`).toHaveLength(42);
      expect(screen.getByTestId("grid-viewport").className, `largeur ${width}px`).toContain("overflow-auto");
    }
  });

  it("mémorise la préparation du rendez-vous en rouvrant le détail", () => {
    mount(1440);
    const open = () => fireEvent.click(within(dayPanel()).getByText("Point maquettes v3"));
    open();
    fireEvent.click(screen.getByRole("button", { name: /^Préparer · aujourd'hui$/ }));
    fireEvent.click(screen.getByRole("button", { name: "Retour à la journée" }));
    open();
    expect(screen.getByRole("button", { name: "Préparer · déjà ajouté" })).toHaveProperty("disabled", true);
  });

  it("garde la journée lisible en étroit", () => {
    mount(820);

    const panel = dayPanel();
    expect(within(panel).getByText("Journée")).toBeTruthy();
    expect(screen.getByTestId("day-heading").className).toContain("truncate");
    expect(within(panel).getByText("Point maquettes v3")).toBeTruthy();
  });
});

describe("Agenda PC · vue mois", () => {
  it("adapte les pastilles à la hauteur et ouvre la liste complète au clavier", async () => {
    let resize: (height: number) => void;
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: (entries: { contentRect: { height: number } }[]) => void) {
        resize = (height) => callback([{ contentRect: { height } }]);
      }
      observe() {}
      disconnect() {}
    });
    mount(1100);
    const cell = monthGrid().querySelector<HTMLElement>(`[data-date="${TODAY_ISO}"]`)!;
    const pills = () => cell.querySelectorAll("button[title]");
    act(() => resize(65));
    expect(pills()).toHaveLength(2);
    fireEvent.click(pills()[0]);
    expect(screen.getByTestId("event-detail")).toBeTruthy();
    fireEvent.click(within(cell).getByRole("button", { name: /^\+ 1 autre · Voir la journée/ }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("day-heading")));
    expect(screen.getAllByTestId("day-event")).toHaveLength(3);
    act(() => resize(38));
    expect(pills()).toHaveLength(0);
    expect(within(cell).getByText("+ 3 autres")).toBeTruthy();
    act(() => resize(66));
    expect(pills()).toHaveLength(3);
    expect(within(cell).queryByText(/autre/)).toBeNull();
  });

  it("remplace les titres par des repères à 380 px sans perdre la quatrième entrée ni son détail", () => {
    seedEvents(Array.from({ length: 4 }, (_, index) => ({
      id: `rdv-${index}`, date: TODAY_ISO, start: `${10 + index}:00`, end: `${10 + index}:30`, title: `Rendez-vous ${index}`,
    })));
    const { viewport } = mount(380);
    const cell = monthGrid().querySelector<HTMLElement>(`[data-date="${TODAY_ISO}"]`)!;
    const day = within(cell).getByRole("button", { name: / — 4 événements$/ });
    expect(day.getAttribute("aria-label")).toContain(new Intl.DateTimeFormat("fr-FR", { month: "long" }).format(new Date()));
    expect(cell.textContent).not.toContain("Rendez-vous");
    expect(cell.textContent).toContain("+1");
    expect(screen.getByTestId("day-heading").textContent).toContain("4 rendez-vous");
    expect(screen.getAllByTestId("day-event")).toHaveLength(4);
    fireEvent.click(within(dayPanel()).getByText("Rendez-vous 3"));
    expect(screen.getByTestId("event-detail").textContent).toContain("Rendez-vous 3");
    fireEvent.click(day);
    expect(screen.getAllByTestId("day-event")).toHaveLength(4);
    viewport.resize(1100);
    expect(cell.textContent).toContain("Rendez-vous 0");
  });

  it("sélectionne le jour depuis la case entière", () => {
    mount(1440);

    const target = isoInDays(1);
    const cell = monthGrid().querySelector(`[data-date="${target}"]`);
    expect(cell).toBeTruthy();

    fireEvent.click(cell!);

    expect(within(dayPanel()).getByText("Daily équipe mobile")).toBeTruthy();
    expect(within(dayPanel()).queryByText("Point maquettes v3")).toBeNull();
  });

  it("crée un rendez-vous depuis le « + » d'une case", () => {
    const { onNewEvent } = mount(1440);

    const target = isoInDays(2);
    fireEvent.click(screen.getByRole("button", { name: `Ajouter un rendez-vous le ${target}` }));

    expect(onNewEvent).toHaveBeenCalledTimes(1);
  });
});

describe("Agenda PC · navigation entre les vues", () => {
  it("bascule mois → semaine → jour → liste → mois", async () => {
    mount(1440);

    fireEvent.click(screen.getByTestId("view-week"));
    await waitFor(() => expect(screen.getByTestId("week-view")).toBeTruthy());
    expect(screen.queryByTestId("month-grid")).toBeNull();
    expect(screen.getByTestId("week-grid")).toBeTruthy();
    expect(screen.getByTestId("mini-month")).toBeTruthy();

    fireEvent.click(screen.getByTestId("view-day"));
    await waitFor(() => expect(screen.getByTestId("day-view")).toBeTruthy());
    expect(screen.queryByTestId("week-view")).toBeNull();

    fireEvent.click(screen.getByTestId("view-list"));
    await waitFor(() => expect(screen.getByTestId("list-view")).toBeTruthy());

    fireEvent.click(screen.getByTestId("view-month"));
    await waitFor(() => expect(screen.getByTestId("month-grid")).toBeTruthy());
    expect(screen.queryByTestId("list-view")).toBeNull();
    expect(screen.queryByTestId("mini-month")).toBeNull();
  });

  it("garde une seule vue montée et dans le flux pendant la transition", async () => {
    mount(1440);

    const viewport = screen.getByTestId("grid-viewport");
    const frame = () => viewport.firstElementChild as HTMLElement;
    expect(frame().className).toContain("h-full");
    expect(frame().className).not.toContain("absolute");

    fireEvent.click(screen.getByTestId("view-week"));

    expect(viewport.children).toHaveLength(1);
    await waitFor(() => expect(screen.getByTestId("week-view")).toBeTruthy());
    expect(viewport.children).toHaveLength(1);
    expect(screen.queryByTestId("month-grid")).toBeNull();
  });

  it("avance d'un mois avec la flèche suivante", () => {
    mount(1440);

    expect(periodLabel()).toBe(`${monthLabel(CURRENT_MONTH)} ${CURRENT_YEAR}`);

    fireEvent.click(screen.getByRole("button", { name: "Période suivante" }));

    expect(periodLabel()).toBe(NEXT_MONTH_LABEL);
  });

  it("affiche le jour complet sans couper le libellé", async () => {
    mount(1440);

    fireEvent.click(screen.getByTestId("view-day"));
    await waitFor(() => expect(screen.getByTestId("day-view")).toBeTruthy());

    const label = screen.getByTestId("period-label");
    const text = label.textContent ?? "";
    expect(label.className).not.toContain("leading-none");
    expect(label.className).toContain("leading-tight");
    expect(text.toLowerCase()).toContain(new Intl.DateTimeFormat("fr-FR", { weekday: "long" }).format(new Date()));
    expect(text).toContain(monthLabel(CURRENT_MONTH).toLowerCase());
    expect(text).toContain(String(CURRENT_YEAR));
  });
});

describe("Agenda PC · repère de l'heure courante", () => {
  it("suit l'heure sans re-rendu extérieur", async () => {
    const now = new Date();
    const at = (minute: number) =>
      new Date(now.getFullYear(), now.getMonth(), now.getDate(), 10, minute, 0, 0);
    vi.useFakeTimers({
      toFake: ["setInterval", "clearInterval", "Date"],
      now: at(7),
      shouldAdvanceTime: true,
    });
    mount(1440);
    fireEvent.click(screen.getByTestId("view-week"));
    await waitFor(() => expect(screen.getByTestId("week-grid")).toBeTruthy());

    const repere = () => screen.getByTestId("timeline-now").textContent;

    expect(repere()).toBe("10:07");
    const gutter = screen.getByTestId("week-grid").firstElementChild!;
    expect(gutter.contains(screen.getByTestId("timeline-now"))).toBe(true);
    expect(gutter.textContent).not.toContain("10:00");
    expect(gutter.textContent).toContain("11:00");
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(repere()).toBe("10:08");
    act(() => vi.advanceTimersByTime(15 * 60_000));
    expect(gutter.textContent).toContain("10:00");
    vi.useRealTimers();
  });
});

describe("Agenda PC · événements sans calendrier", () => {
  it("masque puis réaffiche les événements sans calendrier", () => {
    seedEvents([
      { id: "orphan", date: TODAY_ISO, start: "09:00", end: "09:30", title: "Sans agenda" },
      { id: "pro", date: TODAY_ISO, start: "11:00", end: "11:30", title: "Avec agenda", calendar: "Pro" },
    ]);
    mount(1440);

    const filters = screen.getByTestId("calendar-filters");
    expect(within(dayPanel()).getByText("Sans agenda")).toBeTruthy();
    expect(groupCount("Mes calendriers")).toBe(2);
    expect(countOf("Sans calendrier")).toBe(1);

    fireEvent.click(within(filters).getByLabelText("Sans calendrier"));

    expect(within(dayPanel()).queryByText("Sans agenda")).toBeNull();
    expect(within(dayPanel()).getByText("Avec agenda")).toBeTruthy();
    expect(countOf("Sans calendrier")).toBe(0);

    fireEvent.click(within(filters).getByLabelText("Sans calendrier"));

    expect(within(dayPanel()).getByText("Sans agenda")).toBeTruthy();
  });

  it("cache la case quand la période n'a aucun orphelin", () => {
    mount(1440);

    expect(screen.queryByLabelText("Sans calendrier")).toBeNull();
  });

  it("compte les orphelins affichés quand une recherche est active", () => {
    seedEvents([
      { id: "orphan", date: TODAY_ISO, start: "09:00", end: "09:30", title: "Sans agenda" },
      { id: "pro", date: TODAY_ISO, start: "11:00", end: "11:30", title: "Avec agenda", calendar: "Pro" },
    ]);
    mount(1440);

    fireEvent.change(screen.getByLabelText("Filtrer les événements"), { target: { value: "Avec" } });

    expect(countOf("Sans calendrier")).toBe(0);
    fireEvent.change(screen.getByLabelText("Filtrer les événements"), { target: { value: "" } });
    expect(countOf("Sans calendrier")).toBe(1);
  });
});

describe("Agenda PC · compteurs de filtres", () => {
  it("partitionne les cases : leur somme égale l'en-tête", () => {
    seedEvents([
      {
        id: "mail",
        date: TODAY_ISO,
        start: "10:00",
        end: "11:00",
        title: "Depuis un mail",
        fromMail: true,
        attendees: ["Camille"],
        calendar: "Pro",
      },
      { id: "conflit", date: TODAY_ISO, start: "10:30", end: "11:30", title: "En conflit", attendees: ["Léa"], calendar: "Pro" },
      { id: "invites", date: TODAY_ISO, start: "14:00", end: "15:00", title: "Avec invités", attendees: ["Marie"], calendar: "Pro" },
    ]);
    mount(1440);

    expect(countOf("Depuis un mail")).toBe(1);
    expect(countOf("Conflits")).toBe(2);
    expect(countOf("Avec invités")).toBe(3);
    expect(groupCount("Filtres")).toBe(3);
  });
});

describe("Agenda PC · filtres", () => {
  it("distingue la semaine du total filtré et rend le focus au champ après effacement", () => {
    seedEvents([
      { id: "a", title: "Atelier", date: TODAY_ISO, start: "10:00", end: "11:00" },
      { id: "b", title: "Atelier", date: isoInDays(9), start: "10:00", end: "11:00" },
      { id: "c", title: "Cours", date: TODAY_ISO, start: "12:00", end: "13:00" },
    ]);
    mount(380);
    fireEvent.click(screen.getByTestId("view-week"));
    const header = within(screen.getByTestId("calendar-header"));
    const filter = header.getByRole("searchbox", { name: "Filtrer les événements" });
    expect(filter.getAttribute("placeholder")).toBe("Filtrer…");
    expect(header.queryByRole("status")).toBeNull();
    fireEvent.click(screen.getByText("Calendriers et filtres"));
    expect(groupToggle("Mes calendriers").textContent).toContain("2 événements cette semaine");
    fireEvent.change(filter, { target: { value: "Atelier" } });
    expect(header.getByRole("status").textContent).toContain("2 sur 3 événements");
    expect(groupToggle("Mes calendriers").textContent).toContain("1 événement cette semaine");
    fireEvent.click(header.getByRole("button", { name: "Effacer le filtre" }));
    expect(document.activeElement).toBe(filter);
    expect(header.queryByRole("status")).toBeNull();
  });

  it("masque un calendrier décoché", () => {
    mount(1440);

    expect(within(dayPanel()).getByText("Point maquettes v3")).toBeTruthy();

    const filters = screen.getByTestId("calendar-filters");
    fireEvent.click(within(filters).getByLabelText("Pro"));

    expect(within(dayPanel()).queryByText("Point maquettes v3")).toBeNull();
    expect(within(dayPanel()).getByText("Déjeuner — café des Lilas")).toBeTruthy();
  });

  it("filtre la recherche en direct", () => {
    mount(1440);

    fireEvent.change(screen.getByLabelText("Filtrer les événements"), { target: { value: "déjeuner" } });

    expect(within(dayPanel()).getByText("Déjeuner — café des Lilas")).toBeTruthy();
    expect(within(dayPanel()).queryByText("Point maquettes v3")).toBeNull();
  });
});

describe("Agenda PC · groupes de filtres repliables", () => {
  it("présente les deux groupes dépliés par défaut", () => {
    mount(1440);

    expect(groupToggle("Mes calendriers").getAttribute("aria-expanded")).toBe("true");
    expect(groupToggle("Filtres").getAttribute("aria-expanded")).toBe("true");
    expect(within(screen.getByTestId("calendar-filters")).getByLabelText("Pro")).toBeTruthy();
    expect(screen.getByLabelText("Conflits")).toBeTruthy();
  });

  it("replie puis déplie chaque groupe au clic", () => {
    mount(1440);

    fireEvent.click(groupToggle("Mes calendriers"));
    expect(groupToggle("Mes calendriers").getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByTestId("calendar-filters")).toBeNull();

    fireEvent.click(groupToggle("Mes calendriers"));
    expect(groupToggle("Mes calendriers").getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByTestId("calendar-filters")).toBeTruthy();

    fireEvent.click(groupToggle("Filtres"));
    expect(groupToggle("Filtres").getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByLabelText("Conflits")).toBeNull();

    fireEvent.click(groupToggle("Filtres"));
    expect(groupToggle("Filtres").getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByLabelText("Conflits")).toBeTruthy();
  });

  it("filtre toujours après un repli puis dépli", () => {
    mount(1440);

    expect(within(dayPanel()).getByText("Point maquettes v3")).toBeTruthy();

    fireEvent.click(groupToggle("Mes calendriers"));
    fireEvent.click(groupToggle("Mes calendriers"));
    fireEvent.click(within(screen.getByTestId("calendar-filters")).getByLabelText("Pro"));

    expect(within(dayPanel()).queryByText("Point maquettes v3")).toBeNull();
    expect(within(dayPanel()).getByText("Déjeuner — café des Lilas")).toBeTruthy();
  });
});

function FollowUpProbe() {
  const { events, tasks } = useMailStore();
  const saved = events.find((event) => event.mailId === "mail-test");
  return (
    <>
      <output data-testid="follow-up">{JSON.stringify(tasks.filter((task) => task.mailId === "mail-test"))}</output>
      {saved && <EventTasks event={saved} />}
    </>
  );
}

function mountMailDialog() {
  installViewport(1440);
  const onClose = vi.fn();
  render(
    <>
      <FollowUpProbe />
      <NewEventDialog open event={null} draft={{ mailId: "mail-test", title: "Revue", date: "2099-01-09" }} onClose={onClose} />
    </>,
    { wrapper: Providers },
  );
  return onClose;
}

describe("Agenda PC · dialogue de rendez-vous", () => {
  it("ajoute le suivi uniquement sur choix explicite et déduplique avec le détail", async () => {
    const close = mountMailDialog();
    const option = screen.getByRole("checkbox", { name: /tâche de suivi/ });
    expect(option).toHaveProperty("checked", false);
    fireEvent.click(option);
    expect(screen.getByTestId("follow-up").textContent).toBe("[]");
    fireEvent.click(screen.getByRole("button", { name: "Créer le rendez-vous" }));
    await waitFor(() => expect(close).toHaveBeenCalledOnce());
    expect(JSON.parse(screen.getByTestId("follow-up").textContent!)).toEqual([
      expect.objectContaining({ title: "Faire le suivi : Revue", dueDate: "2099-01-12", mailId: "mail-test" }),
    ]);
    expect(screen.getByRole("button", { name: "Faire le suivi · déjà ajouté" })).toHaveProperty("disabled", true);
  });

  it("ne crée aucune tâche si l’option reste décochée", () => {
    mountMailDialog();
    fireEvent.click(screen.getByRole("button", { name: "Créer le rendez-vous" }));
    expect(screen.getByTestId("follow-up").textContent).toBe("[]");
    expect(screen.getByRole("button", { name: /^Faire le suivi ·/ })).toHaveProperty("disabled", false);
  });

  it("masque le suivi du formulaire et les actions du détail si Planification est désactivée", () => {
    window.localStorage.setItem("lavande.prefs", JSON.stringify({ planningEnabled: false }));
    mountMailDialog();
    expect(screen.queryByRole("checkbox", { name: /tâche de suivi/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Créer le rendez-vous" }));
    expect(screen.queryByRole("region", { name: "Tâches du rendez-vous" })).toBeNull();
    expect(screen.getByTestId("follow-up").textContent).toBe("[]");
  });

  it("confine Tab et Maj+Tab selon l'état de Créer et restaure le déclencheur sur Échap", () => {
    function Launcher() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button onClick={() => setOpen(true)}>{CTA}</button>
          <NewEventDialog open={open} event={null} onClose={() => setOpen(false)} />
        </>
      );
    }
    installViewport(380);
    render(<StrictMode><Launcher /></StrictMode>, { wrapper: Providers });
    const trigger = screen.getByRole("button", { name: CTA });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = within(screen.getByRole("dialog"));
    const title = dialog.getByLabelText("Titre");
    const close = dialog.getByRole("button", { name: "Fermer" });
    const cancel = dialog.getByRole("button", { name: "Annuler" });
    const create = dialog.getByRole("button", { name: "Créer le rendez-vous" });
    expect(document.activeElement).toBe(title);
    expect(create).toHaveProperty("disabled", true);
    close.focus();
    fireEvent.keyDown(close, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(cancel);
    fireEvent.keyDown(cancel, { key: "Tab" });
    expect(document.activeElement).toBe(close);
    fireEvent.change(title, { target: { value: "Test" } });
    fireEvent.keyDown(close, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(create);
    fireEvent.keyDown(create, { key: "Tab" });
    expect(document.activeElement).toBe(close);
    fireEvent.keyDown(close, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("crée un rendez-vous et ferme le dialogue", () => {
    const { onClose } = mountDialog(null);

    expect(screen.getByTestId("event-dialog")).toBeTruthy();
    fireEvent.change(screen.getByTestId("event-title-input"), { target: { value: "Nouveau test" } });
    fireEvent.click(screen.getByRole("button", { name: "Créer le rendez-vous" }));

    expect(onClose).toHaveBeenCalledTimes(1);
    const created = probeTitles().filter((line) => line.startsWith("Nouveau test"));
    expect(created).toHaveLength(1);
    expect(created[0]).toContain(TODAY_ISO);
    expect(created[0]).toContain("Pro");
  });

  it("préremplit la date depuis initialDate", () => {
    mountDialog(null, isoInDays(3));

    expect((screen.getByTestId("event-date-input") as HTMLInputElement).value).toBe(isoInDays(3));
  });

  it("préremplit date et heure depuis un créneau cliqué (YYYY-MM-DDTHH:MM)", () => {
    mountDialog(null, `${isoInDays(2)}T09:30`);

    expect((screen.getByTestId("event-date-input") as HTMLInputElement).value).toBe(isoInDays(2));
    expect((screen.getByTestId("event-start-input") as HTMLInputElement).value).toBe("09:30");
    expect((screen.getByTestId("event-end-input") as HTMLInputElement).value).toBe("10:30");
  });

  it("ferme sur Échap", () => {
    const { onClose } = mountDialog(null);

    fireEvent.keyDown(window, { key: "Escape" });

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("alerte sur un chevauchement sans bloquer la création", () => {
    mountDialog(null);

    fireEvent.change(screen.getByTestId("event-title-input"), { target: { value: "Doublon" } });
    fireEvent.change(screen.getByTestId("event-start-input"), { target: { value: "10:00" } });

    expect(screen.getByRole("alert").textContent).toContain("Chevauchement");
    expect(screen.getByTestId("event-end-input")).toHaveProperty("value", "11:00");
    expect((screen.getByRole("button", { name: "Créer le rendez-vous" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("préremplit et enregistre une modification", () => {
    const { onClose } = mountDialog(EVENTS[0]!);

    expect((screen.getByTestId("event-title-input") as HTMLInputElement).value).toBe("Point maquettes v3");
    expect((screen.getByTestId("event-date-input") as HTMLInputElement).value).toBe(TODAY_ISO);
    expect((screen.getByTestId("event-start-input") as HTMLInputElement).value).toBe("10:00");

    fireEvent.change(screen.getByTestId("event-title-input"), { target: { value: "Point maquettes v4" } });
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer" }));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(probeTitles()).toHaveLength(EVENTS.length);
    expect(probeTitles().filter((line) => line.startsWith("Point maquettes v4"))).toHaveLength(1);
  });

  it("supprime le rendez-vous édité", () => {
    const { onClose } = mountDialog(EVENTS[0]!);

    fireEvent.click(screen.getByRole("button", { name: "Supprimer" }));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(probeTitles()).toHaveLength(EVENTS.length - 1);
    expect(probeTitles().some((line) => line.startsWith("Point maquettes v3"))).toBe(false);
  });

  it("désactive la création sans titre", () => {
    mountDialog(null);

    expect((screen.getByRole("button", { name: "Créer le rendez-vous" }) as HTMLButtonElement).disabled).toBe(true);
  });
});
