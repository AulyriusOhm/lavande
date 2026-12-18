import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { BackupInventory } from "@/lib/api";

const { runLocalToServerMigration } = vi.hoisted(() => ({
  runLocalToServerMigration: vi.fn(),
}));

vi.mock("@/lib/migration", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/migration")>();
  return {
    ...actual,
    runLocalToServerMigration,
  };
});

const { MigrationWizard } = await import("@/components/migration-wizard");

const LOCAL_INV: BackupInventory = {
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
  pgp_keys_count: 1,
  has_prefs: true,
  mail_cache_messages: 50,
  mail_cache_bytes: 512000,
};

const REMOTE_INV: BackupInventory = {
  ...LOCAL_INV,
  source_kind: "server",
  public_url: "https://lavande.int.lanro.eu",
  accounts: [LOCAL_INV.accounts[0]!],
  planning_tasks_count: 1,
  calendar_definitions_count: 0,
};

describe("MigrationWizard (#106)", () => {
  it("pré-décoche les comptes déjà sur le serveur, affiche la ré-auth Google et migre la sélection", async () => {
    runLocalToServerMigration.mockResolvedValue({
      accounts_imported: 1,
      accounts_updated: 0,
      accounts_skipped: 0,
      accounts_needing_reauth: [
        {
          id: "gmail",
          label: "Gmail",
          email: "roman@gmail.com",
          reason: "Client OAuth Google différent entre la source et le serveur",
        },
      ],
      llm_imported: true,
      decision_imported: true,
      calendar_sources_imported: 1,
      calendar_definitions_imported: 1,
      planning_tasks_imported: 3,
      planning_suggestions_imported: 0,
      planning_events_imported: 1,
      pgp_keys_imported: 1,
      prefs_imported: true,
      mail_cache_restored: false,
    });

    const onFinish = vi.fn().mockResolvedValue(undefined);
    render(
      <MigrationWizard
        serverUrl="https://lavande.int.lanro.eu"
        deviceToken="lvd_test"
        localInventory={LOCAL_INV}
        localClientData={{ prefs: { signatures: { perso: { html: "ok", enabled: true } } } }}
        remoteInventory={REMOTE_INV}
        onFinish={onFinish}
        onSkip={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    expect(screen.getByText("Serveur déjà peuplé")).toBeTruthy();
    expect(screen.getByText("Déjà sur le serveur")).toBeTruthy();
    expect(screen.getByText("Ré-auth requise")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Migrer la sélection/i }));

    await waitFor(() => expect(runLocalToServerMigration).toHaveBeenCalledTimes(1));
    expect(runLocalToServerMigration.mock.calls[0]?.[0].scope.account_ids).toEqual(["gmail"]);
    expect(runLocalToServerMigration.mock.calls[0]?.[0].strategy).toBe("merge");

    await screen.findByText("Migration vers le serveur terminée");
    expect(screen.getByText(/Ré-authentification OAuth à effectuer/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Terminer et redémarrer sur le serveur/i }));
    await waitFor(() => expect(onFinish).toHaveBeenCalledTimes(1));
  });

  it("permet de connecter sans migrer", async () => {
    const onSkip = vi.fn().mockResolvedValue(undefined);
    render(
      <MigrationWizard
        serverUrl="https://lavande.int.lanro.eu"
        deviceToken="lvd_test"
        localInventory={LOCAL_INV}
        localClientData={{}}
        remoteInventory={null}
        onFinish={vi.fn()}
        onSkip={onSkip}
        onCancel={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Connecter sans migrer/i }));
    await waitFor(() => expect(onSkip).toHaveBeenCalledTimes(1));
  });

  it("traite un inventaire distant illisible comme inconnu : badge neutre, avertissement, rien de présélectionné", () => {
    render(
      <MigrationWizard
        serverUrl="https://lavande.int.lanro.eu"
        deviceToken="lvd_test"
        localInventory={LOCAL_INV}
        localClientData={{}}
        remoteInventory={null}
        remoteInventoryError="serveur injoignable"
        onFinish={vi.fn()}
        onSkip={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    expect(screen.getByText("État du serveur inconnu")).toBeTruthy();
    expect(screen.queryByText("Serveur vierge")).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain("Inventaire du serveur illisible");
    expect(screen.getByRole("alert").textContent).toContain("serveur injoignable");
    for (const checkbox of screen.getAllByRole("checkbox").slice(0, 2)) {
      expect((checkbox as HTMLInputElement).checked).toBe(false);
    }
  });

  it("coche un compte et met à jour le périmètre des comptes", async () => {
    runLocalToServerMigration.mockReset();
    runLocalToServerMigration.mockResolvedValue({
      accounts_imported: 2,
      accounts_updated: 0,
      accounts_skipped: 0,
      accounts_needing_reauth: [],
      llm_imported: false,
      decision_imported: false,
      calendar_sources_imported: 0,
      calendar_definitions_imported: 0,
      planning_tasks_imported: 0,
      planning_suggestions_imported: 0,
      planning_events_imported: 0,
      pgp_keys_imported: 0,
      prefs_imported: false,
      mail_cache_restored: false,
    });
    render(
      <MigrationWizard
        serverUrl="https://lavande.int.lanro.eu"
        deviceToken="lvd_test"
        localInventory={LOCAL_INV}
        localClientData={{}}
        remoteInventory={null}
        onFinish={vi.fn()}
        onSkip={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    const [perso] = screen.getAllByRole("checkbox");
    fireEvent.click(perso!);
    expect((perso as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /Migrer la sélection/i }));

    await waitFor(() => expect(runLocalToServerMigration).toHaveBeenCalledTimes(1));
    expect(runLocalToServerMigration.mock.calls[0]?.[0].scope.account_ids).toEqual(["perso"]);
  });
});
