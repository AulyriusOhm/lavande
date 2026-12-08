import { describe, expect, it, vi } from "vitest";
import type { BackupInventory } from "@/lib/api";

const { remoteFetch, backupBundle } = vi.hoisted(() => ({
  remoteFetch: vi.fn(),
  backupBundle: vi.fn(),
}));

vi.mock("@/lib/fetch", () => ({ remoteFetch }));
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return {
    ...actual,
    mailApi: {
      ...actual.mailApi,
      backupBundle,
    },
  };
});

const { computeMigrationAccounts, fetchRemoteInventory, runLocalToServerMigration } = await import(
  "@/lib/migration"
);

const LOCAL_INVENTORY: BackupInventory = {
  source_kind: "local",
  public_url: "http://127.0.0.1:8790",
  oauth_providers: [],
  accounts: [
    {
      id: "perso",
      label: "Perso",
      email: "roman@lanro.eu",
      auth_kind: "password",
      needs_reauth: false,
    },
    {
      id: "gmail",
      label: "Gmail",
      email: "roman@gmail.com",
      auth_kind: "oauth2",
      oauth_provider: "google",
      client_id: "desktop.apps.googleusercontent.com",
      needs_reauth: false,
    },
    {
      id: "outlook",
      label: "Outlook",
      email: "roman@outlook.fr",
      auth_kind: "oauth2",
      oauth_provider: "microsoft",
      client_id: "9e5f94bc-e8a4-4e73-b8be-63364c29d753",
      needs_reauth: false,
    },
  ],
  has_llm: true,
  has_decision: true,
  custom_categories_count: 2,
  calendar_sources_count: 1,
  calendar_definitions_count: 1,
  planning_tasks_count: 3,
  planning_suggestions_count: 0,
  planning_events_count: 1,
  pgp_keys_count: 0,
  has_prefs: true,
  mail_cache_messages: 40,
  mail_cache_bytes: 102400,
};

const REMOTE_INVENTORY: BackupInventory = {
  ...LOCAL_INVENTORY,
  source_kind: "server",
  public_url: "https://lavande.int.lanro.eu",
  oauth_providers: ["google"],
  accounts: [
    {
      id: "perso",
      label: "Perso Serveur",
      email: "roman@lanro.eu",
      auth_kind: "password",
      needs_reauth: false,
    },
  ],
};

describe("migration local → serveur (#106)", () => {
  it("détecte les comptes existants et la ré-auth Google (mais pas Microsoft)", () => {
    const previews = computeMigrationAccounts(LOCAL_INVENTORY, REMOTE_INVENTORY);
    expect(previews).toHaveLength(3);

    expect(previews[0]?.alreadyOnServer).toBe(true);
    expect(previews[0]?.needsReauthOnServer).toBe(false);

    expect(previews[1]?.alreadyOnServer).toBe(false);
    expect(previews[1]?.needsReauthOnServer).toBe(true);
    expect(previews[1]?.reauthReason).toContain("Google");

    expect(previews[2]?.alreadyOnServer).toBe(false);
    expect(previews[2]?.needsReauthOnServer).toBe(false);
  });

  it("interroge l'inventaire distant avec le jeton d'appareil", async () => {
    remoteFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => REMOTE_INVENTORY,
    });
    const inv = await fetchRemoteInventory("https://lavande.int.lanro.eu/", "lvd_abc");
    expect(inv.source_kind).toBe("server");
    expect(remoteFetch).toHaveBeenCalledWith(
      "https://lavande.int.lanro.eu/api/backup/inventory",
      expect.objectContaining({
        headers: expect.objectContaining({ authorization: "Bearer lvd_abc" }),
      }),
    );
  });

  it("collecte le bundle local et l'envoie vers /api/backup/import-bundle", async () => {
    const bundle = {
      version: 1,
      created_at: "2026-12-08T09:00:00Z",
      app_version: "0.9.3",
      source_kind: "local" as const,
      sections: {},
    };
    backupBundle.mockResolvedValueOnce(bundle);
    remoteFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        accounts_imported: 1,
        accounts_updated: 0,
        accounts_skipped: 1,
        accounts_needing_reauth: [],
        llm_imported: true,
        decision_imported: true,
        calendar_sources_imported: 0,
        calendar_definitions_imported: 1,
        planning_tasks_imported: 3,
        planning_suggestions_imported: 0,
        planning_events_imported: 1,
        pgp_keys_imported: 0,
        prefs_imported: true,
        mail_cache_restored: false,
      }),
    });

    const report = await runLocalToServerMigration({
      serverUrl: "https://lavande.int.lanro.eu",
      deviceToken: "lvd_xyz",
      strategy: "merge",
      scope: {
        accounts: true,
        account_ids: ["gmail"],
        llm: true,
        decision: true,
        calendars: true,
        planning: true,
        pgp: false,
        prefs: true,
        mail_cache: false,
      },
      clientData: {},
    });

    expect(backupBundle).toHaveBeenCalledTimes(1);
    expect(report.accounts_imported).toBe(1);
    expect(report.planning_tasks_imported).toBe(3);
  });
});
