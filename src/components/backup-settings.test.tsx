import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { BackupInventory, BundleInspection, PublicBackupSchedule } from "@/lib/api";

const {
  backupInventory,
  backupScheduleGet,
  backupSchedulePut,
  backupFiles,
  backupExport,
  backupInspect,
  backupImport,
  backupRun,
  backupDeleteFile,
  backupPutClientSnapshot,
  saveBlob,
} = vi.hoisted(() => ({
  backupInventory: vi.fn(),
  backupScheduleGet: vi.fn(),
  backupSchedulePut: vi.fn(),
  backupFiles: vi.fn(),
  backupExport: vi.fn(),
  backupInspect: vi.fn(),
  backupImport: vi.fn(),
  backupRun: vi.fn(),
  backupDeleteFile: vi.fn(),
  backupPutClientSnapshot: vi.fn(),
  saveBlob: vi.fn(),
}));

vi.mock("@/lib/mail-backend", () => ({
  demoReadOnly: false,
  mailMode: () => "api",
}));

vi.mock("@/lib/connection", () => ({
  connectionMode: () => "server",
  connectionReady: Promise.resolve(),
  isRemote: () => true,
  inTauriShell: () => true,
  remoteServerUrl: () => "https://lavande.int.lanro.eu",
  subscribeConnection: () => () => {},
}));

vi.mock("@/lib/download", () => ({ saveBackupBlob: saveBlob, saveBlob }));

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return {
    ...actual,
    mailApi: {
      ...actual.mailApi,
      backupInventory,
      backupScheduleGet,
      backupSchedulePut,
      backupFiles,
      backupExport,
      backupInspect,
      backupImport,
      backupRun,
      backupDeleteFile,
      backupPutClientSnapshot,
    },
  };
});

const { BackupSettings } = await import("@/components/backup-settings");

const INVENTORY: BackupInventory = {
  source_kind: "server",
  public_url: "https://lavande.int.lanro.eu",
  oauth_providers: ["google"],
  accounts: [
    {
      id: "perso",
      label: "Perso",
      email: "roman@lanro.eu",
      auth_kind: "password",
      needs_reauth: false,
    },
  ],
  has_llm: true,
  llm_provider: "openai",
  has_decision: true,
  custom_categories_count: 3,
  calendar_sources_count: 1,
  calendar_definitions_count: 2,
  planning_tasks_count: 4,
  planning_suggestions_count: 1,
  planning_events_count: 2,
  pgp_keys_count: 1,
  has_prefs: true,
  mail_cache_messages: 120,
  mail_cache_bytes: 2 * 1024 * 1024,
};

const SCHEDULE: PublicBackupSchedule = {
  config: {
    enabled: false,
    interval_hours: 24,
    retention: 7,
    directory: null,
    scope: {
      accounts: true,
      llm: true,
      decision: true,
      calendars: true,
      planning: true,
      pgp: true,
      prefs: true,
      mail_cache: false,
    },
    last_run_at: null,
    last_error: null,
  },
  has_passphrase: true,
  resolved_directory: "/var/lib/lavande/backups",
};

beforeEach(() => {
  vi.clearAllMocks();
  backupInventory.mockResolvedValue(INVENTORY);
  backupScheduleGet.mockResolvedValue(SCHEDULE);
  backupFiles.mockResolvedValue({
    directory: "/var/lib/lavande/backups",
    files: [
      {
        filename: "lavande-auto-20261208-080000.lavande",
        size_bytes: 4096,
        created_at: "2026-12-08T08:00:00Z",
      },
    ],
  });
});

describe("BackupSettings (#107)", () => {
  it("exporte une archive chiffrée après saisie et confirmation du mot de passe", async () => {
    backupExport.mockResolvedValue(new Blob([new Uint8Array([0x4c, 0x56, 0x42, 0x4b])]));
    saveBlob.mockResolvedValue("/home/roman/Downloads/lavande-backup.lavande");

    render(<BackupSettings variant="desktop" />);
    await screen.findByText(/Comptes mail \(1\)/);

    fireEvent.change(screen.getByLabelText("Mot de passe de l'archive"), {
      target: { value: "mot-de-passe-solide" },
    });
    fireEvent.change(screen.getByLabelText("Confirmer le mot de passe"), {
      target: { value: "mot-de-passe-solide" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Exporter l'archive/i }));

    await waitFor(() => expect(backupExport).toHaveBeenCalledTimes(1));
    expect(backupExport.mock.calls[0]?.[0]).toBe("mot-de-passe-solide");
    await screen.findByText(/Sauvegarde chiffrée enregistrée/);
  });

  it("réinitialise le champ fichier après sélection pour permettre de réimporter le même fichier", async () => {
    render(<BackupSettings variant="desktop" />);
    await screen.findByText(/Comptes mail \(1\)/);

    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(["archive"], "sauvegarde.lavande", { type: "application/octet-stream" });
    fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() => expect(input.value).toBe(""));
    await screen.findByText("sauvegarde.lavande");
  });

  it("analyse une archive stockée puis restaure la sélection et affiche les alertes OAuth", async () => {
    const inspected: BundleInspection = {
      version: 1,
      created_at: "2026-12-08T08:00:00Z",
      app_version: "0.9.3",
      source_kind: "local",
      accounts: [
        {
          id: "gmail",
          label: "Gmail",
          email: "roman@gmail.com",
          auth_kind: "oauth2",
          oauth_provider: "google",
          already_exists: false,
          needs_reauth_on_target: true,
          reauth_reason: "Client OAuth Google différent",
        },
      ],
      has_llm: true,
      has_decision: true,
      custom_categories_count: 2,
      calendar_sources_count: 0,
      calendar_definitions_count: 1,
      planning_tasks_count: 2,
      planning_suggestions_count: 0,
      planning_events_count: 0,
      pgp_keys_count: 0,
      has_prefs: true,
      has_mail_cache: false,
      mail_cache_messages: 0,
      mail_cache_bytes: 0,
    };
    backupInspect.mockResolvedValue(inspected);
    backupImport.mockResolvedValue({
      accounts_imported: 1,
      accounts_updated: 0,
      accounts_skipped: 0,
      accounts_needing_reauth: [
        {
          id: "gmail",
          label: "Gmail",
          email: "roman@gmail.com",
          reason: "Client OAuth Google différent",
        },
      ],
      llm_imported: true,
      decision_imported: true,
      calendar_sources_imported: 0,
      calendar_definitions_imported: 1,
      planning_tasks_imported: 2,
      planning_suggestions_imported: 0,
      planning_events_imported: 0,
      pgp_keys_imported: 0,
      prefs_imported: true,
      mail_cache_restored: false,
    });

    render(<BackupSettings variant="desktop" />);
    await screen.findByText("lavande-auto-20261208-080000.lavande");

    fireEvent.click(screen.getByRole("button", { name: /^Restaurer$/i }));
    fireEvent.change(screen.getByLabelText("Mot de passe de déchiffrement"), {
      target: { value: "mot-de-passe-solide" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Analyser l'archive/i }));

    await screen.findByText("Ré-auth requise");
    fireEvent.click(screen.getByRole("button", { name: /Restaurer la sélection/i }));

    await screen.findByText("Restauration terminée");
    expect(screen.getByText(/Ré-authentification requise/)).toBeTruthy();
  });

  it("enregistre la planification automatique et lance une sauvegarde immédiate", async () => {
    backupSchedulePut.mockResolvedValue({
      ...SCHEDULE,
      config: { ...SCHEDULE.config, enabled: true },
    });
    backupRun.mockResolvedValue({
      file: {
        filename: "lavande-auto-20261208-093000.lavande",
        size_bytes: 8192,
        created_at: "2026-12-08T09:30:00Z",
      },
      path: "/var/lib/lavande/backups/lavande-auto-20261208-093000.lavande",
    });

    render(<BackupSettings variant="desktop" />);
    await screen.findByText("Sauvegarde automatique planifiée");

    fireEvent.click(screen.getByRole("button", { name: /^Enregistrer$/i }));
    await waitFor(() => expect(backupSchedulePut).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole("button", { name: /Sauvegarder maintenant/i }));
    await screen.findByText(/lavande-auto-20261208-093000\.lavande/);
  });
});
