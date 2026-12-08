import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { DesktopEnvironmentBar, MobileEnvironmentPill } from "@/components/environment-bar";
import { EnvironmentsSettings } from "@/components/environments-settings";
import { dueReminders } from "@/lib/calendar-reminders";
import { saveCalendars, useCalendars } from "@/lib/calendars";
import { ALL_ENVIRONMENTS, DEFAULT_ENVIRONMENTS } from "@/lib/environments";
import { PlanningProvider } from "@/lib/planning-store";
import { DEFAULT_NOTIFICATIONS, PrefsProvider, usePrefs } from "@/lib/prefs";
import { MailStoreProvider, useMailStore } from "@/lib/store";
import { createMemoryStorage } from "@/lib/sync/storage";

vi.stubEnv("VITE_MAIL_BACKEND", "demo");

function Wrapper({ children }: { children: ReactNode }) {
  return (
    <PrefsProvider>
      <PlanningProvider storage={createMemoryStorage()}>
        <MailStoreProvider>{children}</MailStoreProvider>
      </PlanningProvider>
    </PrefsProvider>
  );
}

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("Environnements (#91) — UI PC & Mobile", () => {
  it("n'affiche rien dans l'UI PC et Mobile tant que la fonctionnalité est désactivée", () => {
    render(
      <Wrapper>
        <DesktopEnvironmentBar />
        <MobileEnvironmentPill />
      </Wrapper>,
    );
    expect(screen.queryByTestId("desktop-environment-bar")).toBeNull();
    expect(screen.queryByTestId("mobile-environment-pill")).toBeNull();
  });

  it("n'affiche aucun indicateur Auto quand la bascule horaire est désactivée", () => {
    window.localStorage.setItem(
      "lavande.prefs",
      JSON.stringify({
        environments: {
          ...DEFAULT_ENVIRONMENTS,
          enabled: true,
          schedule: { enabled: false, fallbackId: "perso", rules: [] },
        },
        activeEnvironment: { id: "perso" },
      }),
    );

    render(
      <Wrapper>
        <DesktopEnvironmentBar />
      </Wrapper>,
    );

    expect(screen.getByTestId("desktop-environment-bar")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Perso" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "Travail" }).getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByRole("button", { name: "Tous" })).toBeTruthy();
    expect(screen.queryByTestId("env-auto-badge")).toBeNull();
    expect(screen.queryByTestId("env-override-badge")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Travail" }));
    expect(screen.getByRole("button", { name: "Travail" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("affiche le badge Auto puis bascule en Manuel jusqu'à la transition et permet de reprendre", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 9, 10, 0)); // Mercredi 10:00 → Travail

    window.localStorage.setItem(
      "lavande.prefs",
      JSON.stringify({
        environments: {
          ...DEFAULT_ENVIRONMENTS,
          enabled: true,
          schedule: {
            enabled: true,
            fallbackId: "perso",
            rules: [
              {
                id: "work-hours",
                environmentId: "work",
                days: [1, 2, 3, 4, 5],
                start: "08:30",
                end: "18:00",
                enabled: true,
              },
            ],
          },
        },
        activeEnvironment: { id: "perso" },
      }),
    );

    render(
      <Wrapper>
        <DesktopEnvironmentBar />
      </Wrapper>,
    );

    expect(screen.getByRole("button", { name: "Travail" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("env-auto-badge").textContent).toContain("Auto · 18:00");

    // Override manuel vers Perso
    fireEvent.click(screen.getByRole("button", { name: "Perso" }));
    expect(screen.getByRole("button", { name: "Perso" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("env-override-badge").textContent).toContain("Manuel · 18:00");

    // Clic sur le badge Manuel pour reprendre la bascule auto
    fireEvent.click(screen.getByTestId("env-override-badge"));
    expect(screen.getByRole("button", { name: "Travail" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("env-auto-badge")).toBeTruthy();
  });

  it("permet de créer un environnement personnalisé dans les réglages et de le choisir sur Mobile", () => {
    render(
      <Wrapper>
        <EnvironmentsSettings />
        <MobileEnvironmentPill />
      </Wrapper>,
    );

    expect(screen.queryByTestId("mobile-environment-pill")).toBeNull();

    // Active les environnements
    fireEvent.click(screen.getByRole("switch", { name: "Activer les environnements" }));
    expect(screen.getByTestId("mobile-environment-pill")).toBeTruthy();

    // Ajoute un 3e environnement personnalisé « Asso »
    fireEvent.change(screen.getByPlaceholderText(/Nouvel environnement/i), {
      target: { value: "Asso" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Ajouter" }));

    // Ouvre la pilule mobile et bascule sur Asso
    fireEvent.click(screen.getByTestId("mobile-environment-pill"));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Asso" }));
    expect(screen.getByTestId("mobile-environment-pill").textContent).toContain("Asso");
  });
});

describe("Environnements (#91) — filtrage BAL, Agenda, Planification & Rappels", () => {
  it("filtre à la volée les boîtes mail, calendriers, tâches et rappels selon l'environnement actif", () => {
    saveCalendars([
      { id: "pro", name: "Pro", tone: 0 },
      { id: "perso", name: "Perso", tone: 2 },
      { id: "commun", name: "Jours fériés", tone: 3 },
    ]);

    window.localStorage.setItem(
      "lavande.prefs",
      JSON.stringify({
        environments: {
          ...DEFAULT_ENVIRONMENTS,
          enabled: true,
          accounts: {
            perso: ["perso"],
            pro: ["work"],
            gmail: ["work"],
          },
          calendars: {
            perso: ["perso"],
            pro: ["work"],
          },
          muteInactiveNotifications: true,
          schedule: { enabled: false, fallbackId: "perso", rules: [] },
        },
        activeEnvironment: { id: "perso" },
      }),
    );

    const { result } = renderHook(
      () => ({
        prefs: usePrefs(),
        store: useMailStore(),
        calendars: useCalendars()[0],
      }),
      { wrapper: Wrapper },
    );

    // En Perso : seul le compte « perso » et les calendriers Perso + Jours fériés
    expect(result.current.store.mailAccounts.map((a) => a.id)).toEqual(["perso"]);
    expect(result.current.store.mails.every((m) => m.account === "perso")).toBe(true);
    expect(result.current.calendars.map((c) => c.id)).toEqual(["perso", "commun"]);

    // Ajoute une tâche Travail et une tâche Perso
    act(() => {
      result.current.store.setTasks((current) => [
        {
          id: "task-work",
          title: "Préparer la release",
          meta: "manuel",
          state: "todo",
          due: "demain",
          dueTone: "soon",
          environment: "work",
        },
        {
          id: "task-perso",
          title: "Réserver le train",
          meta: "manuel",
          state: "todo",
          due: "demain",
          dueTone: "soon",
          environment: "perso",
        },
        ...current,
      ]);
    });

    expect(result.current.store.tasks.some((t) => t.id === "task-perso")).toBe(true);
    expect(result.current.store.tasks.some((t) => t.id === "task-work")).toBe(false);

    // Rappels d'agenda : l'événement Pro est coupé en environnement Perso
    const now = new Date("2026-12-09T09:55:00").getTime();
    const events = [
      { id: "e-pro", date: "2026-12-09", start: "10:00", end: "11:00", title: "Point prod", calendar: "Pro" },
      { id: "e-perso", date: "2026-12-09", start: "10:00", end: "11:00", title: "Dentiste", calendar: "Perso" },
    ];
    const dueInPerso = dueReminders(events, DEFAULT_NOTIFICATIONS, {}, now, {
      environments: result.current.prefs.environments,
      activeEnvId: "perso",
      calendars: [
        { id: "pro", name: "Pro", tone: 0 },
        { id: "perso", name: "Perso", tone: 2 },
      ],
    });
    expect(dueInPerso.map((e) => e.id)).toEqual(["e-perso"]);

    // Bascule vers Travail : comptes pro+gmail, calendrier Pro+Jours fériés, tâche Travail visible
    act(() => result.current.prefs.selectEnvironment("work"));
    expect(result.current.store.mailAccounts.map((a) => a.id).sort()).toEqual(["gmail", "pro"]);
    expect(result.current.calendars.map((c) => c.id)).toEqual(["pro", "commun"]);
    expect(result.current.store.tasks.some((t) => t.id === "task-work")).toBe(true);
    expect(result.current.store.tasks.some((t) => t.id === "task-perso")).toBe(false);

    // Bascule sur Tous : tout redevient visible
    act(() => result.current.prefs.selectEnvironment(ALL_ENVIRONMENTS));
    expect(result.current.store.mailAccounts.length).toBeGreaterThanOrEqual(3);
    expect(result.current.store.tasks.some((t) => t.id === "task-work")).toBe(true);
    expect(result.current.store.tasks.some((t) => t.id === "task-perso")).toBe(true);
  });
});
