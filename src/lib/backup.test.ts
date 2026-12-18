import { beforeEach, describe, expect, it } from "vitest";
import {
  applyClientRestore,
  collectLocalClientData,
  formatBytes,
  hasLocalDataToMigrate,
} from "@/lib/backup";
import type { BackupInventory } from "@/lib/api";
import { decodeHlc } from "@/lib/sync/clock";

const EMPTY_INVENTORY: BackupInventory = {
  source_kind: "local",
  public_url: "http://127.0.0.1:8790",
  oauth_providers: [],
  accounts: [],
  has_llm: false,
  has_decision: false,
  custom_categories_count: 0,
  calendar_sources_count: 0,
  calendar_definitions_count: 0,
  planning_tasks_count: 0,
  planning_suggestions_count: 0,
  planning_events_count: 0,
  pgp_keys_count: 0,
  has_prefs: false,
  mail_cache_messages: 0,
  mail_cache_bytes: 0,
};

beforeEach(() => {
  window.localStorage.clear();
});

describe("backup client helpers", () => {
  it("collecte prefs, thème, LLM, agendas et planification depuis localStorage", () => {
    window.localStorage.setItem(
      "lavande.prefs",
      JSON.stringify({
        signatures: { perso: { html: "<p>Roman</p>", enabled: true } },
        llm: {
          provider: "openai",
          endpoint: "https://api.openai.com/v1",
          model: "gpt-4o-mini",
          apiKey: "sk-local-secret",
        },
      }),
    );
    window.localStorage.setItem(
      "lavande.theme",
      JSON.stringify({ accent: "lavande", mode: "dark" }),
    );
    window.localStorage.setItem(
      "lavande.calendars.v1",
      JSON.stringify([{ id: "cal-pro", name: "Pro", tone: 1 }]),
    );
    window.localStorage.setItem(
      "lavande.sync.v1",
      JSON.stringify({
        proto: 1,
        docs: {
          "task:ts:1": {
            id: "ts:1",
            kind: "task",
            v: 1,
            raw: { title: "Tester backup", state: "todo" },
            fields: {},
            readOnly: false,
            updatedAt: "2026-12-08T09:00:00Z",
          },
        },
      }),
    );

    const data = collectLocalClientData();
    expect(data.prefs?._theme).toEqual({ accent: "lavande", mode: "dark" });
    expect(data.llm?.config.model).toBe("gpt-4o-mini");
    expect(data.llm?.api_key).toBe("sk-local-secret");
    expect(data.calendar_definitions).toHaveLength(1);
    expect(data.planning?.tasks).toHaveLength(1);
    expect(data.planning?.tasks[0]?.id).toBe("ts:1");
  });

  it("fusionne sans écraser en mode merge puis écrase en mode replace", () => {
    window.localStorage.setItem(
      "lavande.prefs",
      JSON.stringify({
        signatures: { existant: { html: "<p>Garder</p>", enabled: true } },
      }),
    );
    window.localStorage.setItem(
      "lavande.calendars.v1",
      JSON.stringify([{ id: "cal-1", name: "Existant", tone: 0 }]),
    );

    applyClientRestore(
      {
        prefs: {
          signatures: {
            existant: { html: "<p>Nouveau</p>", enabled: true },
            ajoute: { html: "<p>Ajouté</p>", enabled: true },
          },
          _theme: { accent: "orchidee", mode: "dark" },
        },
        calendar_definitions: [
          { id: "cal-1", name: "Remplacé", tone: 2 },
          { id: "cal-2", name: "Nouveau", tone: 3 },
        ],
        planning: {
          tasks: [{ id: "ts:imported", title: "Tâche importée", state: "doing" }],
          suggestions: [],
          events: [{ id: "evt:1", title: "RDV", date: "2026-12-10", start: "10:00", end: "11:00" }],
        },
      },
      "merge",
    );

    const mergedPrefs = JSON.parse(window.localStorage.getItem("lavande.prefs") ?? "{}");
    expect(mergedPrefs.signatures.existant.html).toBe("<p>Garder</p>");
    expect(mergedPrefs.signatures.ajoute.html).toBe("<p>Ajouté</p>");
    expect(mergedPrefs._theme).toBeUndefined();
    expect(JSON.parse(window.localStorage.getItem("lavande.theme") ?? "{}")).toEqual({
      accent: "orchidee",
      mode: "dark",
    });

    const mergedCals = JSON.parse(window.localStorage.getItem("lavande.calendars.v1") ?? "[]");
    expect(mergedCals).toHaveLength(2);
    expect(mergedCals[0].name).toBe("Existant");

    const planning = JSON.parse(window.localStorage.getItem("lavande.sync.v1") ?? "{}");
    expect(planning.docs["task:ts:imported"].raw.title).toBe("Tâche importée");
    expect(planning.docs["event:evt:1"].raw.title).toBe("RDV");

    // En mode replace, l'existant est remplacé.
    applyClientRestore(
      {
        calendar_definitions: [{ id: "cal-only", name: "Unique", tone: 4 }],
      },
      "replace",
    );
    const replacedCals = JSON.parse(window.localStorage.getItem("lavande.calendars.v1") ?? "[]");
    expect(replacedCals).toEqual([{ id: "cal-only", name: "Unique", tone: 4 }]);
  });

  it("détecte s'il existe des données locales à migrer", () => {
    expect(hasLocalDataToMigrate(EMPTY_INVENTORY, {})).toBe(false);
    expect(
      hasLocalDataToMigrate(
        {
          ...EMPTY_INVENTORY,
          accounts: [
            {
              id: "perso",
              label: "Perso",
              email: "a@b.c",
              auth_kind: "password",
              needs_reauth: false,
            },
          ],
        },
        {},
      ),
    ).toBe(true);
    expect(
      hasLocalDataToMigrate(EMPTY_INVENTORY, {
        planning: { tasks: [{ id: "ts:1" }], suggestions: [], events: [] },
      }),
    ).toBe(true);
  });

  it("formate les tailles de fichiers", () => {
    expect(formatBytes(0)).toBe("0 o");
    expect(formatBytes(512)).toBe("512 o");
    expect(formatBytes(2048)).toBe("2.0 Ko");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.0 Mo");
  });

  it("restaure la planification avec un HLC valide et un appareil de synchro", () => {
    applyClientRestore(
      {
        planning: {
          tasks: [{ id: "ts:1", title: "Tâche restaurée", state: "todo" }],
          suggestions: [],
          events: [],
        },
      },
      "replace",
    );

    const state = JSON.parse(window.localStorage.getItem("lavande.sync.v1") ?? "{}");
    expect(state.device.id).toBeTruthy();
    expect(state.device.pubKey).toBeTruthy();
    expect(state.refs).toEqual({});
    const hlc = state.docs["task:ts:1"].fields.title as string;
    expect(hlc).toMatch(/^\d{15}-\d{5}-[A-Za-z0-9]{0,6}$/);
    expect(decodeHlc(hlc).device).toBe("restor");
  });
});
