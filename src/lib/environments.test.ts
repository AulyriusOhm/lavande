import { describe, expect, it } from "vitest";
import {
  ALL_ENVIRONMENTS,
  DEFAULT_ENVIRONMENTS,
  accountInEnvironment,
  buildManualSelection,
  calendarInEnvironment,
  hasActiveSchedule,
  nextEnvironmentId,
  nextScheduleTransition,
  parseEnvironmentsConfig,
  resolveActiveEnvironment,
  scheduledEnvironmentAt,
  shouldNotifyAccountInEnvironment,
  shouldNotifyCalendarInEnvironment,
  suggestionInEnvironment,
  taskInEnvironment,
  type EnvironmentsConfig,
} from "@/lib/environments";

function makeConfig(patch: Partial<EnvironmentsConfig> = {}): EnvironmentsConfig {
  return {
    ...DEFAULT_ENVIRONMENTS,
    enabled: true,
    items: [
      { id: "perso", name: "Perso", tone: "emerald" },
      { id: "work", name: "Travail", tone: "sky" },
      { id: "asso", name: "Asso", tone: "amber" },
    ],
    accounts: {
      "acc-perso": ["perso"],
      "acc-work": ["work"],
      "acc-both": ["perso", "work"],
    },
    calendars: {
      "cal-perso": ["perso"],
      "cal-work": ["work"],
    },
    muteInactiveNotifications: true,
    schedule: {
      enabled: true,
      fallbackId: "perso",
      rules: [
        {
          id: "r1",
          environmentId: "work",
          days: [1, 2, 3, 4, 5],
          start: "08:30",
          end: "18:00",
          enabled: true,
        },
        {
          id: "r2",
          environmentId: "asso",
          days: [6],
          start: "10:00",
          end: "12:00",
          enabled: true,
        },
      ],
    },
    ...patch,
  };
}

describe("environments — planning & bascule automatique", () => {
  it("résout le créneau horaire selon le jour et l'heure", () => {
    const config = makeConfig();
    // Mercredi 2026-12-09 09:15 → Travail
    expect(scheduledEnvironmentAt(config, new Date(2026, 11, 9, 9, 15))).toBe("work");
    // Mercredi 2026-12-09 18:00 (borne de fin exclusive) → Perso (fallback)
    expect(scheduledEnvironmentAt(config, new Date(2026, 11, 9, 18, 0))).toBe("perso");
    // Samedi 2026-12-12 10:30 → Asso
    expect(scheduledEnvironmentAt(config, new Date(2026, 11, 12, 10, 30))).toBe("asso");
    // Dimanche 2026-12-13 11:00 → Perso
    expect(scheduledEnvironmentAt(config, new Date(2026, 11, 13, 11, 0))).toBe("perso");
  });

  it("gère les plages à cheval sur minuit (ex. 22:00 → 06:00)", () => {
    const config = makeConfig({
      schedule: {
        enabled: true,
        fallbackId: "perso",
        rules: [
          {
            id: "night",
            environmentId: "work",
            days: [1], // Lundi soir → mardi matin
            start: "22:00",
            end: "06:00",
            enabled: true,
          },
        ],
      },
    });
    // Lundi 2026-12-07 23:00 → Travail
    expect(scheduledEnvironmentAt(config, new Date(2026, 11, 7, 23, 0))).toBe("work");
    // Mardi 2026-12-08 04:30 → Travail
    expect(scheduledEnvironmentAt(config, new Date(2026, 11, 8, 4, 30))).toBe("work");
    // Mardi 2026-12-08 06:00 → Perso
    expect(scheduledEnvironmentAt(config, new Date(2026, 11, 8, 6, 0))).toBe("perso");
  });

  it("calcule la prochaine transition exacte, y compris à travers le week-end", () => {
    const config = makeConfig();
    // Mercredi 10:00 (work) → prochain changement mercredi 18:00 (perso)
    const wedMorning = new Date(2026, 11, 9, 10, 0);
    const nextWed = nextScheduleTransition(config, wedMorning);
    expect(nextWed).toBe(new Date(2026, 11, 9, 18, 0).getTime());

    // Vendredi 19:00 (perso) → prochain changement samedi 10:00 (asso)
    const friEvening = new Date(2026, 11, 11, 19, 0);
    const nextSat = nextScheduleTransition(config, friEvening);
    expect(nextSat).toBe(new Date(2026, 11, 12, 10, 0).getTime());

    // Samedi 13:00 (perso) → prochain changement lundi 08:30 (work)
    const satAfternoon = new Date(2026, 11, 12, 13, 0);
    const nextMon = nextScheduleTransition(config, satAfternoon);
    expect(nextMon).toBe(new Date(2026, 11, 14, 8, 30).getTime());
  });

  it("priorise un clic manuel jusqu'à la prochaine transition puis reprend la bascule auto", () => {
    const config = makeConfig();
    const wed10 = new Date(2026, 11, 9, 10, 0); // planning = work, transition à 18:00
    const manual = buildManualSelection(config, "perso", wed10);
    expect(manual.id).toBe("perso");
    expect(manual.overrideUntil).toBe(new Date(2026, 11, 9, 18, 0).getTime());

    // À 15:00, l'override manuel tient toujours
    const at15 = resolveActiveEnvironment(config, manual, new Date(2026, 11, 9, 15, 0));
    expect(at15.id).toBe("perso");
    expect(at15.auto).toBe(true);
    expect(at15.overridden).toBe(true);

    // À 18:00, la transition est passée : retour en mode auto pur (perso par planning)
    const at18 = resolveActiveEnvironment(config, manual, new Date(2026, 11, 9, 18, 0));
    expect(at18.id).toBe("perso");
    expect(at18.overridden).toBe(false);

    // Le lendemain à 09:00, bascule automatique sur Travail
    const nextMorning = resolveActiveEnvironment(config, manual, new Date(2026, 11, 10, 9, 0));
    expect(nextMorning.id).toBe("work");
    expect(nextMorning.overridden).toBe(false);

    // Cliquer de retour sur l'environnement prévu annule l'override
    const backToScheduled = buildManualSelection(config, "work", wed10);
    expect(backToScheduled.overrideUntil).toBeUndefined();
  });

  it("garde une bascule manuelle quand le planning ne change jamais d'environnement", () => {
    const config = makeConfig({
      schedule: {
        enabled: true,
        fallbackId: "work",
        rules: [
          {
            id: "always",
            environmentId: "work",
            days: [0, 1, 2, 3, 4, 5, 6],
            start: "00:00",
            end: "23:59",
            enabled: true,
          },
        ],
      },
    });
    const wed10 = new Date(2026, 11, 9, 10, 0);
    expect(hasActiveSchedule(config)).toBe(true);
    expect(nextScheduleTransition(config, wed10)).toBeNull();

    const manual = buildManualSelection(config, "perso", wed10);
    expect(manual.overrideUntil).toBeGreaterThan(wed10.getTime());

    const resolved = resolveActiveEnvironment(config, manual, wed10);
    expect(resolved.id).toBe("perso");
    expect(resolved.overridden).toBe(true);
  });

  it("n'indique pas de mode auto quand aucune plage active n'existe", () => {
    const config = makeConfig({
      schedule: { enabled: false, fallbackId: "perso", rules: [] },
    });
    expect(hasActiveSchedule(config)).toBe(false);
    const resolved = resolveActiveEnvironment(config, { id: "work" });
    expect(resolved.id).toBe("work");
    expect(resolved.auto).toBe(false);
    expect(resolved.overridden).toBe(false);
  });

  it("retourne ALL_ENVIRONMENTS quand la fonctionnalité est désactivée", () => {
    const config = makeConfig({ enabled: false });
    const resolved = resolveActiveEnvironment(config, { id: "work" });
    expect(resolved.id).toBe(ALL_ENVIRONMENTS);
    expect(resolved.auto).toBe(false);
  });
});

describe("environments — filtrage & notifications", () => {
  it("filtre comptes, calendriers (avec héritage compte), tâches et suggestions", () => {
    const config = makeConfig();

    // Comptes mail
    expect(accountInEnvironment(config, "work", "acc-work")).toBe(true);
    expect(accountInEnvironment(config, "work", "acc-perso")).toBe(false);
    expect(accountInEnvironment(config, "work", "acc-both")).toBe(true);
    expect(accountInEnvironment(config, "work", "acc-unassigned")).toBe(true); // commun
    expect(accountInEnvironment(config, ALL_ENVIRONMENTS, "acc-perso")).toBe(true);

    // Calendriers : explicite + héritage du compte lié + local commun
    expect(calendarInEnvironment(config, "work", "cal-work")).toBe(true);
    expect(calendarInEnvironment(config, "work", "cal-perso")).toBe(false);
    expect(calendarInEnvironment(config, "work", "cal-google-pro", "acc-work")).toBe(true);
    expect(calendarInEnvironment(config, "perso", "cal-google-pro", "acc-work")).toBe(false);
    expect(calendarInEnvironment(config, "perso", "cal-holidays")).toBe(true);

    // Tâches : sans environnement ou environnement supprimé = visibles partout
    expect(taskInEnvironment(config, "work", { environment: "work" })).toBe(true);
    expect(taskInEnvironment(config, "work", { environment: "perso" })).toBe(false);
    expect(taskInEnvironment(config, "work", {})).toBe(true);
    expect(taskInEnvironment(config, "work", { environment: "deleted-env" })).toBe(true);

    // Suggestions
    expect(suggestionInEnvironment(config, "work", { account: "acc-work" })).toBe(true);
    expect(suggestionInEnvironment(config, "work", { account: "acc-perso" })).toBe(false);
  });

  it("coupe ou laisse passer les notifications selon muteInactiveNotifications", () => {
    const muted = makeConfig({ muteInactiveNotifications: true });
    expect(shouldNotifyAccountInEnvironment(muted, "perso", "acc-work")).toBe(false);
    expect(shouldNotifyAccountInEnvironment(muted, "perso", "acc-perso")).toBe(true);
    expect(shouldNotifyAccountInEnvironment(muted, ALL_ENVIRONMENTS, "acc-work")).toBe(true);
    expect(shouldNotifyCalendarInEnvironment(muted, "perso", "cal-work")).toBe(false);
    expect(shouldNotifyCalendarInEnvironment(muted, "perso", "cal-g", "acc-work")).toBe(false);

    const unmuted = makeConfig({ muteInactiveNotifications: false });
    expect(shouldNotifyAccountInEnvironment(unmuted, "perso", "acc-work")).toBe(true);
    expect(shouldNotifyCalendarInEnvironment(unmuted, "perso", "cal-work")).toBe(true);
  });

  it("nettoie les données invalides et génère des IDs uniques", () => {
    const parsed = parseEnvironmentsConfig({
      enabled: true,
      items: [
        { id: "perso", name: "Perso", tone: "emerald" },
        { id: "all", name: "Interdit", tone: "sky" }, // réservé → ignoré
      ],
      accounts: { a1: ["perso", "inconnu"] },
    });
    expect(parsed.items.map((e) => e.id)).toEqual(["perso"]);
    expect(parsed.accounts.a1).toEqual(["perso"]);

    expect(nextEnvironmentId("Asso", parsed.items)).toBe("asso");
    expect(nextEnvironmentId("Perso", parsed.items)).toBe("perso-2");
  });
});
