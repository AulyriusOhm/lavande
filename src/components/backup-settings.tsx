import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Archive,
  Check,
  Clock,
  Download,
  FolderOpen,
  HardDrive,
  Loader2,
  Lock,
  Play,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Upload,
} from "lucide-react";
import {
  errorText,
  mailApi,
  type BackupFileInfo,
  type BackupImportReport,
  type BackupInventory,
  type BackupScheduleConfig,
  type BackupScope,
  type BundleInspection,
  type MergeStrategy,
  type PublicBackupSchedule,
} from "@/lib/api";
import {
  BACKUP_INTERVAL_OPTIONS,
  DEFAULT_BACKUP_SCOPE,
  applyClientRestore,
  collectLocalClientData,
  formatBackupDate,
  formatBytes,
  readFileAsBase64,
} from "@/lib/backup";
import { connectionMode } from "@/lib/connection";
import { saveBackupBlob } from "@/lib/download";
import { demoReadOnly, mailMode } from "@/lib/mail-backend";
import { cn } from "@/lib/utils";
import { Switch } from "@/components/ui/primitives";
import { Badge, DButton, SectionLabel, Surface, TextInput } from "@/desktop/ui";

const MIN_PASSPHRASE_LEN = 8;

type ScopeItemKey = Exclude<keyof BackupScope, "account_ids">;

function ScopeCheckbox({
  checked,
  disabled,
  label,
  detail,
  onChange,
}: {
  checked: boolean;
  disabled?: boolean;
  label: string;
  detail?: string;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label
      className={cn(
        "flex items-start gap-2.5 rounded-xl border border-line/60 px-2.5 py-2 text-[12px] transition",
        disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer hover:bg-surface-2/70",
      )}
    >
      <input
        type="checkbox"
        className="mt-0.5 size-4 accent-[var(--accent)]"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className="min-w-0 flex-1">
        <span className="block font-semibold text-ink">{label}</span>
        {detail ? <span className="block text-[11px] font-medium text-ink-muted">{detail}</span> : null}
      </span>
    </label>
  );
}

function ImportReportSummary({ report }: { report: BackupImportReport }) {
  const parts: string[] = [];
  if (report.accounts_imported > 0) parts.push(`${report.accounts_imported} compte(s) importé(s)`);
  if (report.accounts_updated > 0) parts.push(`${report.accounts_updated} compte(s) mis à jour`);
  if (report.accounts_skipped > 0) parts.push(`${report.accounts_skipped} compte(s) déjà présent(s)`);
  if (report.llm_imported) parts.push("config LLM");
  if (report.decision_imported) parts.push("triage & catégories");
  if (report.calendar_sources_imported > 0 || report.calendar_definitions_imported > 0) {
    parts.push(
      `agendas (${report.calendar_sources_imported + report.calendar_definitions_imported})`,
    );
  }
  if (
    report.planning_tasks_imported > 0 ||
    report.planning_suggestions_imported > 0 ||
    report.planning_events_imported > 0
  ) {
    parts.push(
      `planification (${report.planning_tasks_imported} tâche(s), ${report.planning_events_imported} RDV)`,
    );
  }
  if (report.pgp_keys_imported > 0) parts.push(`${report.pgp_keys_imported} clé(s) PGP`);
  if (report.prefs_imported) parts.push("préférences");
  if (report.mail_cache_restored) parts.push("cache mails");

  return (
    <div className="space-y-2 rounded-xl border border-emerald-500/30 bg-emerald-500/8 p-3 text-[12px]">
      <div className="flex items-center gap-1.5 font-semibold text-emerald-700 dark:text-emerald-300">
        <Check className="size-4 shrink-0" />
        Restauration terminée
      </div>
      <p className="text-[11.5px] font-medium text-ink-muted">
        {parts.length > 0 ? parts.join(" · ") : "Aucun élément nouveau à appliquer."}
      </p>
      {report.accounts_needing_reauth.length > 0 ? (
        <div className="space-y-1 rounded-lg bg-amber-500/12 px-2.5 py-2 text-[11.5px] text-amber-800 dark:text-amber-300">
          <p className="font-semibold">Ré-authentification requise (Réglages → Comptes) :</p>
          <ul className="list-disc space-y-0.5 pl-4 font-medium">
            {report.accounts_needing_reauth.map((notice) => (
              <li key={notice.id}>
                <strong>{notice.label}</strong> ({notice.email}) — {notice.reason}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

export function BackupSettings({ variant = "desktop" }: { variant?: "mobile" | "desktop" }) {
  const mobile = variant === "mobile";
  const isDemo = demoReadOnly || mailMode() === "demo";
  const mode = connectionMode();
  const isLocalMode = mode === "local";

  const [inventory, setInventory] = useState<BackupInventory | null>(null);
  const [scheduleState, setScheduleState] = useState<PublicBackupSchedule | null>(null);
  const [files, setFiles] = useState<BackupFileInfo[]>([]);
  const [filesDir, setFilesDir] = useState<string>("");
  const [loading, setLoading] = useState(!isDemo);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Export manuel
  const [exportScope, setExportScope] = useState<BackupScope>(DEFAULT_BACKUP_SCOPE);
  const [exportAccountIds, setExportAccountIds] = useState<string[] | null>(null);
  const [exportPass, setExportPass] = useState("");
  const [exportConfirm, setExportConfirm] = useState("");
  const [exportBusy, setExportBusy] = useState(false);
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  // Import / restauration
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [importSource, setImportSource] = useState<
    { kind: "file"; name: string; base64: string } | { kind: "stored"; filename: string } | null
  >(null);
  const [importPass, setImportPass] = useState("");
  const [inspection, setInspection] = useState<BundleInspection | null>(null);
  const [importScope, setImportScope] = useState<BackupScope>(DEFAULT_BACKUP_SCOPE);
  const [importAccountIds, setImportAccountIds] = useState<string[] | null>(null);
  const [importStrategy, setImportStrategy] = useState<MergeStrategy>("merge");
  const [importBusy, setImportBusy] = useState<"inspect" | "import" | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [importReport, setImportReport] = useState<BackupImportReport | null>(null);

  // Sauvegarde automatique planifiée
  const [scheduleDraft, setScheduleDraft] = useState<BackupScheduleConfig | null>(null);
  const [schedulePass, setSchedulePass] = useState("");
  const [scheduleBusy, setScheduleBusy] = useState<"save" | "run" | null>(null);
  const [scheduleNotice, setScheduleNotice] = useState<string | null>(null);
  const [scheduleError, setScheduleError] = useState<string | null>(null);
  const [fileActionBusy, setFileActionBusy] = useState<string | null>(null);

  const localClientData = useMemo(() => (isLocalMode ? collectLocalClientData() : null), [isLocalMode, inventory]);

  const reload = useCallback(async () => {
    if (isDemo) return;
    setLoading(true);
    setLoadError(null);
    try {
      const [inv, sched, list] = await Promise.all([
        mailApi.backupInventory(),
        mailApi.backupScheduleGet(),
        mailApi.backupFiles(),
      ]);
      setInventory(inv);
      setScheduleState(sched);
      setScheduleDraft(sched.config);
      setFiles(list.files);
      setFilesDir(list.directory);
    } catch (failure) {
      setLoadError(errorText(failure));
    } finally {
      setLoading(false);
    }
  }, [isDemo]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const effectiveCounts = useMemo(() => {
    const tasks = isLocalMode
      ? Math.max(inventory?.planning_tasks_count ?? 0, localClientData?.planning?.tasks.length ?? 0)
      : (inventory?.planning_tasks_count ?? 0);
    const events = isLocalMode
      ? Math.max(inventory?.planning_events_count ?? 0, localClientData?.planning?.events.length ?? 0)
      : (inventory?.planning_events_count ?? 0);
    const calDefs = isLocalMode
      ? Math.max(
          inventory?.calendar_definitions_count ?? 0,
          localClientData?.calendar_definitions?.length ?? 0,
        )
      : (inventory?.calendar_definitions_count ?? 0);
    const hasLlm = Boolean(inventory?.has_llm || localClientData?.llm);
    return { tasks, events, calDefs, hasLlm };
  }, [inventory, isLocalMode, localClientData]);

  const toggleExportField = (key: ScopeItemKey, value: boolean) => {
    setExportScope((prev) => ({ ...prev, [key]: value }));
  };

  const toggleExportAccount = (id: string, checked: boolean) => {
    const allIds = (inventory?.accounts ?? []).map((a) => a.id);
    const current = exportAccountIds ?? allIds;
    const next = checked
      ? Array.from(new Set([...current, id]))
      : current.filter((entry) => entry !== id);
    setExportAccountIds(next.length === allIds.length ? null : next);
  };

  const handleExport = async () => {
    setExportError(null);
    setExportNotice(null);
    if (exportPass.length < MIN_PASSPHRASE_LEN) {
      setExportError(`Le mot de passe doit contenir au moins ${MIN_PASSPHRASE_LEN} caractères.`);
      return;
    }
    if (exportPass !== exportConfirm) {
      setExportError("Les deux mots de passe ne correspondent pas.");
      return;
    }
    setExportBusy(true);
    try {
      const scope: BackupScope = {
        ...exportScope,
        account_ids: exportScope.accounts ? exportAccountIds : null,
      };
      const clientData = collectLocalClientData();
      const blob = await mailApi.backupExport(exportPass, scope, clientData);
      const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
      const filename = `lavande-backup-${stamp}.lavande`;
      const savedPath = await saveBackupBlob(blob, filename);
      setExportPass("");
      setExportConfirm("");
      setExportNotice(
        savedPath
          ? `Sauvegarde chiffrée enregistrée : ${savedPath}`
          : `Sauvegarde chiffrée téléchargée (${filename}).`,
      );
    } catch (failure) {
      setExportError(errorText(failure));
    } finally {
      setExportBusy(false);
    }
  };

  const handleSelectFile = async (file: File | null) => {
    setImportError(null);
    setInspection(null);
    setImportReport(null);
    if (!file) {
      setImportSource(null);
      return;
    }
    try {
      const base64 = await readFileAsBase64(file);
      setImportSource({ kind: "file", name: file.name, base64 });
    } catch (failure) {
      setImportError(errorText(failure));
    }
  };

  const handleInspect = async (overrideSource?: { kind: "stored"; filename: string }) => {
    const source = overrideSource ?? importSource;
    if (!source) return;
    setImportError(null);
    setImportReport(null);
    if (!importPass) {
      setImportError("Saisis le mot de passe de cette sauvegarde.");
      return;
    }
    setImportBusy("inspect");
    try {
      const inspected = await mailApi.backupInspect(
        source.kind === "file"
          ? { passphrase: importPass, archive_base64: source.base64 }
          : { passphrase: importPass, filename: source.filename },
      );
      setInspection(inspected);
      setImportScope({
        accounts: inspected.accounts.length > 0,
        account_ids: null,
        llm: inspected.has_llm,
        decision: inspected.has_decision,
        calendars: inspected.calendar_sources_count > 0 || inspected.calendar_definitions_count > 0,
        planning:
          inspected.planning_tasks_count > 0 ||
          inspected.planning_suggestions_count > 0 ||
          inspected.planning_events_count > 0,
        pgp: inspected.pgp_keys_count > 0,
        prefs: inspected.has_prefs,
        mail_cache: inspected.has_mail_cache,
      });
      setImportAccountIds(null);
    } catch (failure) {
      setImportError(errorText(failure));
    } finally {
      setImportBusy(null);
    }
  };

  const toggleImportAccount = (id: string, checked: boolean) => {
    const allIds = (inspection?.accounts ?? []).map((a) => a.id);
    const current = importAccountIds ?? allIds;
    const next = checked
      ? Array.from(new Set([...current, id]))
      : current.filter((entry) => entry !== id);
    setImportAccountIds(next.length === allIds.length ? null : next);
  };

  const handleImport = async () => {
    if (!importSource || !inspection) return;
    setImportError(null);
    setImportBusy("import");
    try {
      const scope: BackupScope = {
        ...importScope,
        account_ids: importScope.accounts ? importAccountIds : null,
      };
      const report = await mailApi.backupImport({
        passphrase: importPass,
        ...(importSource.kind === "file"
          ? { archive_base64: importSource.base64 }
          : { filename: importSource.filename }),
        scope,
        strategy: importStrategy,
      });
      if (report.client_restore) {
        applyClientRestore(report.client_restore, importStrategy);
      }
      setImportReport(report);
      setInspection(null);
      setImportPass("");
      await reload();
    } catch (failure) {
      setImportError(errorText(failure));
    } finally {
      setImportBusy(null);
    }
  };

  const handleSaveSchedule = async () => {
    if (!scheduleDraft) return;
    setScheduleError(null);
    setScheduleNotice(null);
    if (schedulePass && schedulePass.length < MIN_PASSPHRASE_LEN) {
      setScheduleError(
        `Le mot de passe automatique doit contenir au moins ${MIN_PASSPHRASE_LEN} caractères.`,
      );
      return;
    }
    setScheduleBusy("save");
    try {
      if (isLocalMode) {
        await mailApi.backupPutClientSnapshot(collectLocalClientData()).catch(() => undefined);
      }
      const saved = await mailApi.backupSchedulePut({
        config: scheduleDraft,
        ...(schedulePass ? { passphrase: schedulePass } : {}),
      });
      setScheduleState(saved);
      setScheduleDraft(saved.config);
      setSchedulePass("");
      setScheduleNotice(
        saved.config.enabled
          ? "Sauvegarde automatique enregistrée et activée."
          : "Planification enregistrée.",
      );
      const list = await mailApi.backupFiles();
      setFiles(list.files);
      setFilesDir(list.directory);
    } catch (failure) {
      setScheduleError(errorText(failure));
    } finally {
      setScheduleBusy(null);
    }
  };

  const handleRunNow = async () => {
    setScheduleError(null);
    setScheduleNotice(null);
    setScheduleBusy("run");
    try {
      const result = await mailApi.backupRun(isLocalMode ? collectLocalClientData() : undefined);
      setScheduleNotice(
        `Sauvegarde créée : ${result.file.filename} (${formatBytes(result.file.size_bytes)})`,
      );
      await reload();
    } catch (failure) {
      setScheduleError(errorText(failure));
    } finally {
      setScheduleBusy(null);
    }
  };

  const handleDownloadStored = async (filename: string) => {
    setFileActionBusy(filename);
    setScheduleError(null);
    try {
      const blob = await mailApi.backupDownloadFile(filename);
      const savedPath = await saveBackupBlob(blob, filename);
      setScheduleNotice(
        savedPath ? `Archive téléchargée : ${savedPath}` : `Archive téléchargée (${filename}).`,
      );
    } catch (failure) {
      setScheduleError(errorText(failure));
    } finally {
      setFileActionBusy(null);
    }
  };

  const [confirmDeleteFile, setConfirmDeleteFile] = useState<string | null>(null);

  const handleDeleteStored = async (filename: string) => {
    setFileActionBusy(filename);
    setScheduleError(null);
    try {
      await mailApi.backupDeleteFile(filename);
      setFiles((prev) => prev.filter((f) => f.filename !== filename));
      setConfirmDeleteFile(null);
    } catch (failure) {
      setScheduleError(errorText(failure));
    } finally {
      setFileActionBusy(null);
    }
  };

  const selectStoredForRestore = (filename: string) => {
    setImportSource({ kind: "stored", filename });
    setInspection(null);
    setImportReport(null);
    setImportError(null);
  };

  const hint = "text-[12px] leading-relaxed font-medium text-ink-muted";
  const fieldClass = mobile ? "min-h-11" : "";

  if (isDemo) {
    return (
      <Surface className="p-3.5">
        <div className="flex items-center gap-1.5">
          <Archive className="size-3.5 text-ink-muted" />
          <SectionLabel>Sauvegarde & restauration</SectionLabel>
        </div>
        <p className={cn("mt-2", hint)}>
          La sauvegarde chiffrée et le backup automatique sont disponibles dans l'application Lavande
          (mode local ou serveur), pas dans l'aperçu de démonstration.
        </p>
      </Surface>
    );
  }

  return (
    <div className="space-y-3">
      {loadError ? (
        <p className="flex items-start gap-1.5 rounded-xl bg-rose-500/10 px-3 py-2 text-[12px] font-semibold text-rose-700 dark:text-rose-300">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          {loadError}
        </p>
      ) : null}

      {/* 1. Export manuel chiffré */}
      <Surface className="space-y-3 p-3.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Download className="size-3.5 text-ink-muted" />
            <SectionLabel>Exporter une sauvegarde chiffrée</SectionLabel>
          </div>
          <Badge tone="neutral">
            <Lock className="mr-1 size-3" />
            Argon2id + XChaCha20
          </Badge>
        </div>

        <p className={hint}>
          Exporte tes données dans une archive <code className="font-mono">.lavande</code> protégée
          par mot de passe (identifiants, jetons OAuth, clés API et clés PGP chiffrés de bout en
          bout). Réimportable aussi bien en local que sur un serveur Lavande.
        </p>

        {loading ? (
          <p className="flex items-center gap-1.5 text-[12px] font-medium text-ink-muted">
            <Loader2 className="size-3.5 animate-spin" />
            Lecture de l'inventaire…
          </p>
        ) : (
          <div className="grid gap-1.5 sm:grid-cols-2">
            <ScopeCheckbox
              checked={exportScope.accounts}
              label={`Comptes mail (${inventory?.accounts.length ?? 0})`}
              detail="Serveurs IMAP/SMTP, identifiants et jetons OAuth"
              onChange={(checked) => toggleExportField("accounts", checked)}
            />
            <ScopeCheckbox
              checked={exportScope.llm}
              label="Configuration IA (LLM)"
              detail={
                effectiveCounts.hasLlm
                  ? `Fournisseur ${inventory?.llm_provider ?? "configuré"}, clé API et Copilot`
                  : "Aucun modèle configuré"
              }
              onChange={(checked) => toggleExportField("llm", checked)}
            />
            <ScopeCheckbox
              checked={exportScope.decision}
              label={`Triage, catégories (${inventory?.custom_categories_count ?? 0}) & anti-spam`}
              detail="Catégories personnalisées, listes de confiance, Rspamd"
              onChange={(checked) => toggleExportField("decision", checked)}
            />
            <ScopeCheckbox
              checked={exportScope.calendars}
              label={`Agendas (${(inventory?.calendar_sources_count ?? 0) + effectiveCounts.calDefs})`}
              detail="Définitions, abonnements ICS et sources CalDAV"
              onChange={(checked) => toggleExportField("calendars", checked)}
            />
            <ScopeCheckbox
              checked={exportScope.planning}
              label="Planification & Kanban"
              detail={`${effectiveCounts.tasks} tâche(s) · ${effectiveCounts.events} rendez-vous`}
              onChange={(checked) => toggleExportField("planning", checked)}
            />
            <ScopeCheckbox
              checked={exportScope.pgp}
              label={`Clés PGP (${inventory?.pgp_keys_count ?? 0})`}
              detail="Clés publiques et clés privées chiffrées dans l'archive"
              onChange={(checked) => toggleExportField("pgp", checked)}
            />
            <ScopeCheckbox
              checked={exportScope.prefs}
              label="Préférences"
              detail="Signatures, contexte équipe, périmètres, dossiers, notifications"
              onChange={(checked) => toggleExportField("prefs", checked)}
            />
            <ScopeCheckbox
              checked={exportScope.mail_cache}
              label="Cache des mails (optionnel)"
              detail={`${inventory?.mail_cache_messages ?? 0} message(s) · ${formatBytes(inventory?.mail_cache_bytes ?? 0)}`}
              onChange={(checked) => toggleExportField("mail_cache", checked)}
            />
          </div>
        )}

        {exportScope.accounts && (inventory?.accounts.length ?? 0) > 1 ? (
          <div className="space-y-1.5 rounded-xl bg-surface-2/60 p-2.5">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
              Comptes à inclure
            </p>
            <div className="flex flex-wrap gap-1.5">
              {(inventory?.accounts ?? []).map((acc) => {
                const selected = exportAccountIds === null || exportAccountIds.includes(acc.id);
                return (
                  <label
                    key={acc.id}
                    className="flex cursor-pointer items-center gap-1.5 rounded-lg border border-line/70 bg-surface px-2 py-1 text-[11.5px] font-semibold text-ink"
                  >
                    <input
                      type="checkbox"
                      className="size-3.5 accent-[var(--accent)]"
                      checked={selected}
                      onChange={(event) => toggleExportAccount(acc.id, event.target.checked)}
                    />
                    <span>{acc.label}</span>
                    <span className="font-normal text-ink-muted">({acc.email})</span>
                  </label>
                );
              })}
            </div>
          </div>
        ) : null}

        <div className="grid gap-2 sm:grid-cols-2">
          <TextInput
            type="password"
            aria-label="Mot de passe de l'archive"
            className={fieldClass}
            placeholder="Mot de passe (8 caractères min.)"
            autoComplete="new-password"
            value={exportPass}
            onChange={(event) => setExportPass(event.target.value)}
          />
          <TextInput
            type="password"
            aria-label="Confirmer le mot de passe"
            className={fieldClass}
            placeholder="Confirmer le mot de passe"
            autoComplete="new-password"
            value={exportConfirm}
            onChange={(event) => setExportConfirm(event.target.value)}
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <DButton
            variant="primary"
            disabled={exportBusy || exportPass.length < MIN_PASSPHRASE_LEN || exportConfirm === ""}
            onClick={() => void handleExport()}
          >
            {exportBusy ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <Download className="size-3.5" />
            )}
            Exporter l'archive (.lavande)
          </DButton>
        </div>

        {exportError ? (
          <p className="flex items-start gap-1.5 rounded-xl bg-rose-500/10 px-2.5 py-2 text-[11.5px] font-semibold text-rose-700 dark:text-rose-300">
            <AlertTriangle className="mt-px size-3.5 shrink-0" />
            {exportError}
          </p>
        ) : null}
        {exportNotice ? (
          <p className="rounded-xl bg-accent-soft px-2.5 py-2 text-[11.5px] font-semibold text-accent-ink">
            {exportNotice}
          </p>
        ) : null}
      </Surface>

      {/* 2. Import / restauration sélective */}
      <Surface className="space-y-3 p-3.5">
        <div className="flex items-center gap-1.5">
          <Upload className="size-3.5 text-ink-muted" />
          <SectionLabel>Importer ou restaurer une sauvegarde</SectionLabel>
        </div>
        <p className={hint}>
          Choisis un fichier <code className="font-mono">.lavande</code> (ou clique « Restaurer »
          sur une sauvegarde automatique ci-dessous), déchiffre-le puis coche précisément ce que tu
          veux restaurer.
        </p>

        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept=".lavande,application/octet-stream"
            className="hidden"
            onChange={(event) => void handleSelectFile(event.target.files?.[0] ?? null)}
          />
          <DButton variant="soft" onClick={() => fileInputRef.current?.click()}>
            <FolderOpen className="size-3.5" />
            Choisir un fichier .lavande
          </DButton>
          {importSource ? (
            <Badge tone="neutral">
              {importSource.kind === "file" ? importSource.name : importSource.filename}
            </Badge>
          ) : null}
        </div>

        {importSource ? (
          <div className="flex flex-wrap items-center gap-2">
            <TextInput
              type="password"
              aria-label="Mot de passe de déchiffrement"
              className={cn(fieldClass, "min-w-[220px] flex-1")}
              placeholder="Mot de passe de la sauvegarde"
              autoComplete="off"
              value={importPass}
              onChange={(event) => setImportPass(event.target.value)}
            />
            <DButton
              variant="primary"
              disabled={importBusy !== null || importPass === ""}
              onClick={() => void handleInspect()}
            >
              {importBusy === "inspect" ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <ShieldCheck className="size-3.5" />
              )}
              Analyser l'archive
            </DButton>
          </div>
        ) : null}

        {inspection ? (
          <div className="space-y-3 rounded-xl border border-line/70 bg-surface-2/60 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
              <span className="font-semibold text-ink">
                Sauvegarde du {formatBackupDate(inspection.created_at)}
              </span>
              <div className="flex items-center gap-1.5">
                <Badge tone="neutral">
                  {inspection.source_kind === "server" ? "Origine : serveur" : "Origine : local"}
                </Badge>
                <Badge tone="neutral">v{inspection.app_version}</Badge>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-[12px]">
              <span className="font-semibold text-ink-muted">En cas d'élément existant :</span>
              <button
                type="button"
                onClick={() => setImportStrategy("merge")}
                className={cn(
                  "rounded-lg border px-2.5 py-1 text-[11.5px] font-semibold transition",
                  importStrategy === "merge"
                    ? "border-accent bg-accent-soft text-accent-ink"
                    : "border-line/70 text-ink-muted hover:text-ink",
                )}
              >
                Fusionner (conserver l'existant)
              </button>
              <button
                type="button"
                onClick={() => setImportStrategy("replace")}
                className={cn(
                  "rounded-lg border px-2.5 py-1 text-[11.5px] font-semibold transition",
                  importStrategy === "replace"
                    ? "border-amber-500/60 bg-amber-500/12 text-amber-800 dark:text-amber-300"
                    : "border-line/70 text-ink-muted hover:text-ink",
                )}
              >
                Remplacer
              </button>
            </div>

            {inspection.accounts.length > 0 ? (
              <div className="space-y-1.5">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                  Comptes mail ({inspection.accounts.length})
                </p>
                <div className="space-y-1.5">
                  {inspection.accounts.map((acc) => {
                    const checked =
                      importScope.accounts &&
                      (importAccountIds === null || importAccountIds.includes(acc.id));
                    return (
                      <label
                        key={acc.id}
                        className="flex cursor-pointer items-start gap-2 rounded-lg border border-line/60 bg-surface px-2.5 py-1.5 text-[12px]"
                      >
                        <input
                          type="checkbox"
                          className="mt-0.5 size-4 accent-[var(--accent)]"
                          checked={checked}
                          onChange={(event) => {
                            if (!importScope.accounts && event.target.checked) {
                              setImportScope((prev) => ({ ...prev, accounts: true }));
                            }
                            toggleImportAccount(acc.id, event.target.checked);
                          }}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="flex flex-wrap items-center gap-1.5">
                            <strong className="text-ink">{acc.label}</strong>
                            <span className="text-[11px] text-ink-muted">{acc.email}</span>
                            {acc.already_exists ? (
                              <Badge tone="neutral">
                                {importStrategy === "merge" ? "Déjà présent (ignoré)" : "Sera remplacé"}
                              </Badge>
                            ) : null}
                            {acc.needs_reauth_on_target ? (
                              <Badge tone="amber">Ré-auth requise</Badge>
                            ) : null}
                          </span>
                          {acc.reauth_reason ? (
                            <span className="mt-0.5 block text-[11px] text-amber-700 dark:text-amber-300">
                              {acc.reauth_reason}
                            </span>
                          ) : null}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
            ) : null}

            <div className="grid gap-1.5 sm:grid-cols-2">
              {inspection.has_llm ? (
                <ScopeCheckbox
                  checked={importScope.llm}
                  label="Configuration IA (LLM / Copilot)"
                  onChange={(checked) => setImportScope((prev) => ({ ...prev, llm: checked }))}
                />
              ) : null}
              {inspection.has_decision ? (
                <ScopeCheckbox
                  checked={importScope.decision}
                  label={`Triage, catégories (${inspection.custom_categories_count}) & anti-spam`}
                  onChange={(checked) => setImportScope((prev) => ({ ...prev, decision: checked }))}
                />
              ) : null}
              {inspection.calendar_sources_count > 0 || inspection.calendar_definitions_count > 0 ? (
                <ScopeCheckbox
                  checked={importScope.calendars}
                  label={`Agendas (${inspection.calendar_sources_count + inspection.calendar_definitions_count})`}
                  onChange={(checked) =>
                    setImportScope((prev) => ({ ...prev, calendars: checked }))
                  }
                />
              ) : null}
              {inspection.planning_tasks_count > 0 ||
              inspection.planning_suggestions_count > 0 ||
              inspection.planning_events_count > 0 ? (
                <ScopeCheckbox
                  checked={importScope.planning}
                  label="Planification & Kanban"
                  detail={`${inspection.planning_tasks_count} tâche(s) · ${inspection.planning_events_count} RDV`}
                  onChange={(checked) => setImportScope((prev) => ({ ...prev, planning: checked }))}
                />
              ) : null}
              {inspection.pgp_keys_count > 0 ? (
                <ScopeCheckbox
                  checked={importScope.pgp}
                  label={`Clés PGP (${inspection.pgp_keys_count})`}
                  onChange={(checked) => setImportScope((prev) => ({ ...prev, pgp: checked }))}
                />
              ) : null}
              {inspection.has_prefs ? (
                <ScopeCheckbox
                  checked={importScope.prefs}
                  label="Préférences"
                  onChange={(checked) => setImportScope((prev) => ({ ...prev, prefs: checked }))}
                />
              ) : null}
              {inspection.has_mail_cache ? (
                <ScopeCheckbox
                  checked={importScope.mail_cache}
                  label="Cache des mails"
                  detail={`${inspection.mail_cache_messages} message(s) · ${formatBytes(inspection.mail_cache_bytes)}`}
                  onChange={(checked) =>
                    setImportScope((prev) => ({ ...prev, mail_cache: checked }))
                  }
                />
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <DButton
                variant="primary"
                disabled={importBusy !== null}
                onClick={() => void handleImport()}
              >
                {importBusy === "import" ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Upload className="size-3.5" />
                )}
                Restaurer la sélection
              </DButton>
              <DButton
                variant="ghost"
                disabled={importBusy !== null}
                onClick={() => setInspection(null)}
              >
                Annuler
              </DButton>
            </div>
          </div>
        ) : null}

        {importError ? (
          <p className="flex items-start gap-1.5 rounded-xl bg-rose-500/10 px-2.5 py-2 text-[11.5px] font-semibold text-rose-700 dark:text-rose-300">
            <AlertTriangle className="mt-px size-3.5 shrink-0" />
            {importError}
          </p>
        ) : null}
        {importReport ? <ImportReportSummary report={importReport} /> : null}
      </Surface>

      {/* 3. Sauvegarde automatique planifiée */}
      <Surface className="space-y-3 p-3.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Clock className="size-3.5 text-ink-muted" />
            <SectionLabel>Sauvegarde automatique planifiée</SectionLabel>
          </div>
          <Badge tone={scheduleState?.config.enabled ? "green" : "neutral"}>
            {scheduleState?.config.enabled ? "Active" : "Désactivée"}
          </Badge>
        </div>

        <p className={hint}>
          {isLocalMode
            ? "Le démon local crée périodiquement une archive chiffrée avec rotation automatique."
            : "lavande-server crée périodiquement une archive chiffrée sur le serveur avec rotation automatique."}
        </p>

        {scheduleDraft ? (
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-3 rounded-xl border border-line/60 px-3 py-2">
              <div>
                <p className="text-[12.5px] font-semibold text-ink">Activer les sauvegardes auto</p>
                <p className="text-[11px] font-medium text-ink-muted">
                  Dernière exécution : {formatBackupDate(scheduleState?.config.last_run_at)}
                </p>
              </div>
              <Switch
                checked={scheduleDraft.enabled}
                onChange={(checked) =>
                  setScheduleDraft((prev) => (prev ? { ...prev, enabled: checked } : prev))
                }
                label="Activer les sauvegardes automatiques"
              />
            </div>

            <div className="grid gap-2 sm:grid-cols-2">
              <label className="space-y-1 text-[11.5px] font-semibold text-ink-muted">
                <span>Fréquence</span>
                <select
                  aria-label="Fréquence de sauvegarde"
                  className={cn(
                    "w-full rounded-xl border border-line/80 bg-surface px-2.5 py-2 text-[12.5px] font-medium text-ink",
                    fieldClass,
                  )}
                  value={scheduleDraft.interval_hours}
                  onChange={(event) =>
                    setScheduleDraft((prev) =>
                      prev ? { ...prev, interval_hours: Number(event.target.value) } : prev,
                    )
                  }
                >
                  {BACKUP_INTERVAL_OPTIONS.map((option) => (
                    <option key={option.hours} value={option.hours}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="space-y-1 text-[11.5px] font-semibold text-ink-muted">
                <span>Archives conservées (rotation)</span>
                <TextInput
                  type="number"
                  min={1}
                  max={100}
                  aria-label="Nombre d'archives conservées"
                  className={fieldClass}
                  value={String(scheduleDraft.retention)}
                  onChange={(event) =>
                    setScheduleDraft((prev) =>
                      prev
                        ? {
                            ...prev,
                            retention: Math.max(1, Math.min(100, Number(event.target.value) || 1)),
                          }
                        : prev,
                    )
                  }
                />
              </label>
            </div>

            <label className="block space-y-1 text-[11.5px] font-semibold text-ink-muted">
              <span>Dossier des sauvegardes (vide = dossier par défaut)</span>
              <TextInput
                aria-label="Dossier des sauvegardes automatiques"
                className={cn(fieldClass, "font-mono text-[12px]")}
                placeholder={scheduleState?.resolved_directory ?? "backups/"}
                value={scheduleDraft.directory ?? ""}
                onChange={(event) =>
                  setScheduleDraft((prev) =>
                    prev ? { ...prev, directory: event.target.value || null } : prev,
                  )
                }
              />
            </label>

            <div className="space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-1 text-[11.5px] font-semibold text-ink-muted">
                <span>Mot de passe des sauvegardes automatiques</span>
                {scheduleState?.has_passphrase ? (
                  <Badge tone="green">Enregistré dans le coffre</Badge>
                ) : (
                  <Badge tone="amber">Requis pour activer</Badge>
                )}
              </div>
              <TextInput
                type="password"
                aria-label="Mot de passe de sauvegarde automatique"
                className={fieldClass}
                placeholder={
                  scheduleState?.has_passphrase
                    ? "Laisser vide pour conserver le mot de passe actuel"
                    : "Définir un mot de passe (8 caractères min.)"
                }
                autoComplete="new-password"
                value={schedulePass}
                onChange={(event) => setSchedulePass(event.target.value)}
              />
              <p className="text-[11px] font-medium text-ink-muted">
                Conservé dans le coffre sécurisé de Lavande. Note-le en lieu sûr : il reste
                indispensable pour restaurer sur une autre machine.
              </p>
            </div>

            <ScopeCheckbox
              checked={scheduleDraft.scope.mail_cache}
              label="Inclure le cache des mails dans les sauvegardes automatiques"
              detail="Archives plus volumineuses, mais restauration hors-ligne immédiate"
              onChange={(checked) =>
                setScheduleDraft((prev) =>
                  prev ? { ...prev, scope: { ...prev.scope, mail_cache: checked } } : prev,
                )
              }
            />

            {scheduleState?.config.last_error ? (
              <p className="flex items-start gap-1.5 rounded-xl bg-amber-500/12 px-2.5 py-2 text-[11.5px] font-semibold text-amber-800 dark:text-amber-300">
                <AlertTriangle className="mt-px size-3.5 shrink-0" />
                Dernière erreur : {scheduleState.config.last_error}
              </p>
            ) : null}

            <div className="flex flex-wrap items-center gap-2">
              <DButton
                variant="primary"
                disabled={scheduleBusy !== null}
                onClick={() => void handleSaveSchedule()}
              >
                {scheduleBusy === "save" ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Check className="size-3.5" />
                )}
                Enregistrer
              </DButton>
              <DButton
                variant="soft"
                disabled={scheduleBusy !== null || !scheduleState?.has_passphrase}
                onClick={() => void handleRunNow()}
              >
                {scheduleBusy === "run" ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Play className="size-3.5" />
                )}
                Sauvegarder maintenant
              </DButton>
            </div>
          </div>
        ) : null}

        {scheduleError ? (
          <p className="flex items-start gap-1.5 rounded-xl bg-rose-500/10 px-2.5 py-2 text-[11.5px] font-semibold text-rose-700 dark:text-rose-300">
            <AlertTriangle className="mt-px size-3.5 shrink-0" />
            {scheduleError}
          </p>
        ) : null}
        {scheduleNotice ? (
          <p className="rounded-xl bg-accent-soft px-2.5 py-2 text-[11.5px] font-semibold text-accent-ink">
            {scheduleNotice}
          </p>
        ) : null}

        {/* Liste des archives stockées */}
        <div className="space-y-2 border-t border-line/60 pt-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5">
              <HardDrive className="size-3.5 shrink-0 text-ink-muted" />
              <span className="truncate text-[11.5px] font-semibold text-ink">
                Archives enregistrées ({files.length})
              </span>
            </div>
            <DButton variant="ghost" onClick={() => void reload()}>
              <RefreshCw className="size-3.5" />
              Actualiser
            </DButton>
          </div>
          {filesDir ? (
            <p className="truncate font-mono text-[11px] text-ink-muted">{filesDir}</p>
          ) : null}
          {files.length === 0 ? (
            <p className="text-[11.5px] font-medium text-ink-muted">
              Aucune archive enregistrée dans ce dossier pour le moment.
            </p>
          ) : (
            <div className="space-y-1.5">
              {files.map((file) => (
                <div
                  key={file.filename}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line/60 px-2.5 py-2 text-[12px]"
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-mono text-[11.5px] font-semibold text-ink">
                      {file.filename}
                    </p>
                    <p className="text-[11px] font-medium text-ink-muted">
                      {formatBackupDate(file.created_at)} · {formatBytes(file.size_bytes)}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <DButton
                      variant="soft"
                      disabled={fileActionBusy === file.filename}
                      onClick={() => void handleDownloadStored(file.filename)}
                    >
                      <Download className="size-3.5" />
                      Télécharger
                    </DButton>
                    <DButton
                      variant="soft"
                      disabled={fileActionBusy === file.filename}
                      onClick={() => selectStoredForRestore(file.filename)}
                    >
                      <Upload className="size-3.5" />
                      Restaurer
                    </DButton>
                    {confirmDeleteFile === file.filename ? (
                      <>
                        <DButton
                          variant="danger"
                          disabled={fileActionBusy === file.filename}
                          onClick={() => void handleDeleteStored(file.filename)}
                        >
                          Confirmer
                        </DButton>
                        <DButton
                          variant="ghost"
                          disabled={fileActionBusy === file.filename}
                          onClick={() => setConfirmDeleteFile(null)}
                        >
                          Annuler
                        </DButton>
                      </>
                    ) : (
                      <DButton
                        variant="danger"
                        disabled={fileActionBusy === file.filename}
                        aria-label={`Supprimer ${file.filename}`}
                        onClick={() => setConfirmDeleteFile(file.filename)}
                      >
                        <Trash2 className="size-3.5" />
                      </DButton>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </Surface>
    </div>
  );
}
