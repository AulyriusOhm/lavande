import { useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  Loader2,
  Server,
  Upload,
} from "lucide-react";
import {
  errorText,
  type BackupImportReport,
  type BackupInventory,
  type BackupScope,
  type ClientBackupData,
  type MergeStrategy,
} from "@/lib/api";
import { DEFAULT_BACKUP_SCOPE, formatBytes } from "@/lib/backup";
import { computeMigrationAccounts, runLocalToServerMigration } from "@/lib/migration";
import { cn } from "@/lib/utils";
import { Badge, DButton, SectionLabel, Surface } from "@/desktop/ui";

type Props = {
  serverUrl: string;
  deviceToken: string;
  localInventory: BackupInventory;
  localClientData: ClientBackupData;
  remoteInventory: BackupInventory | null;
  remoteInventoryError?: string | null;
  onFinish: () => Promise<void>;
  onSkip: () => Promise<void>;
  onCancel: () => void;
};

export function MigrationWizard({
  serverUrl,
  deviceToken,
  localInventory,
  localClientData,
  remoteInventory,
  remoteInventoryError = null,
  onFinish,
  onSkip,
  onCancel,
}: Props) {
  const accountPreviews = useMemo(
    () => computeMigrationAccounts(localInventory, remoteInventory),
    [localInventory, remoteInventory],
  );

  const localTasks = Math.max(
    localInventory.planning_tasks_count,
    localClientData.planning?.tasks.length ?? 0,
  );
  const localEvents = Math.max(
    localInventory.planning_events_count,
    localClientData.planning?.events.length ?? 0,
  );
  const localCalendars =
    localInventory.calendar_sources_count + (localClientData.calendar_definitions?.length ?? 0);
  const hasLocalLlm = Boolean(localInventory.has_llm || localClientData.llm);
  const hasLocalDecision =
    localInventory.has_decision || localInventory.custom_categories_count > 0;
  const hasLocalPlanning = localTasks > 0 || localEvents > 0;
  const hasLocalPrefs = Boolean(localClientData.prefs && Object.keys(localClientData.prefs).length > 0);

  const remoteUnknown = remoteInventory === null;
  const [selectedAccounts, setSelectedAccounts] = useState<string[]>(() =>
    remoteUnknown ? [] : accountPreviews.filter((a) => !a.alreadyOnServer).map((a) => a.id),
  );
  const [scope, setScope] = useState<BackupScope>(() => ({
    ...DEFAULT_BACKUP_SCOPE,
    accounts: !remoteUnknown && accountPreviews.some((a) => !a.alreadyOnServer),
    llm: hasLocalLlm,
    decision: hasLocalDecision,
    calendars: localCalendars > 0,
    planning: hasLocalPlanning,
    pgp: localInventory.pgp_keys_count > 0,
    prefs: hasLocalPrefs,
    mail_cache: false,
  }));
  const [strategy, setStrategy] = useState<MergeStrategy>("merge");
  const [busy, setBusy] = useState<"migrate" | "skip" | "finish" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<BackupImportReport | null>(null);

  const serverHasData = Boolean(
    remoteInventory &&
      (remoteInventory.accounts.length > 0 ||
        remoteInventory.planning_tasks_count > 0 ||
        remoteInventory.calendar_definitions_count > 0 ||
        remoteInventory.has_llm),
  );

  const toggleAccount = (id: string, checked: boolean) => {
    const next = checked
      ? Array.from(new Set([...selectedAccounts, id]))
      : selectedAccounts.filter((x) => x !== id);
    setSelectedAccounts(next);
    setScope((current) => ({ ...current, accounts: next.length > 0 }));
  };

  const handleMigrate = async () => {
    setBusy("migrate");
    setError(null);
    try {
      const effectiveScope: BackupScope = {
        ...scope,
        accounts: selectedAccounts.length > 0,
        account_ids: selectedAccounts.length > 0 ? selectedAccounts : null,
      };
      const result = await runLocalToServerMigration({
        serverUrl,
        deviceToken,
        scope: effectiveScope,
        strategy,
        clientData: localClientData,
      });
      setReport(result);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(null);
    }
  };

  const handleSkip = async () => {
    setBusy("skip");
    setError(null);
    try {
      await onSkip();
    } catch (failure) {
      setError(errorText(failure));
      setBusy(null);
    }
  };

  const handleFinish = async () => {
    setBusy("finish");
    setError(null);
    try {
      await onFinish();
    } catch (failure) {
      setError(errorText(failure));
      setBusy(null);
    }
  };

  const nothingSelected =
    selectedAccounts.length === 0 &&
    !scope.llm &&
    !scope.decision &&
    !scope.calendars &&
    !scope.planning &&
    !scope.pgp &&
    !scope.prefs &&
    !scope.mail_cache;

  if (report) {
    return (
      <Surface className="space-y-3 border-emerald-500/35 p-3.5">
        <div className="flex items-center gap-1.5 text-emerald-700 dark:text-emerald-300">
          <Check className="size-4" />
          <SectionLabel>Migration vers le serveur terminée</SectionLabel>
        </div>

        <ul className="space-y-1 text-[12px] font-medium text-ink-muted">
          {report.accounts_imported > 0 ? (
            <li>• {report.accounts_imported} compte(s) mail transféré(s)</li>
          ) : null}
          {report.accounts_updated > 0 ? (
            <li>• {report.accounts_updated} compte(s) mail mis à jour</li>
          ) : null}
          {report.accounts_skipped > 0 ? (
            <li>• {report.accounts_skipped} compte(s) déjà présent(s) conservé(s)</li>
          ) : null}
          {report.llm_imported ? <li>• Configuration IA (LLM / Copilot) transférée</li> : null}
          {report.decision_imported ? <li>• Triage IA, catégories et anti-spam fusionnés</li> : null}
          {report.calendar_sources_imported + report.calendar_definitions_imported > 0 ? (
            <li>
              • Agendas transférés ({report.calendar_sources_imported + report.calendar_definitions_imported})
            </li>
          ) : null}
          {report.planning_tasks_imported + report.planning_events_imported > 0 ? (
            <li>
              • Planification transférée ({report.planning_tasks_imported} tâche(s),{" "}
              {report.planning_events_imported} rendez-vous)
            </li>
          ) : null}
          {report.pgp_keys_imported > 0 ? (
            <li>• {report.pgp_keys_imported} clé(s) PGP transférée(s)</li>
          ) : null}
          {report.prefs_imported ? <li>• Préférences transférées</li> : null}
          {report.mail_cache_restored ? <li>• Cache des mails transféré</li> : null}
        </ul>

        {report.accounts_needing_reauth.length > 0 ? (
          <div className="space-y-1 rounded-xl bg-amber-500/12 p-2.5 text-[11.5px] text-amber-800 dark:text-amber-300">
            <p className="font-semibold">
              Ré-authentification OAuth à effectuer après bascule sur le serveur :
            </p>
            <ul className="list-disc space-y-0.5 pl-4 font-medium">
              {report.accounts_needing_reauth.map((notice) => (
                <li key={notice.id}>
                  <strong>{notice.label}</strong> ({notice.email}) — {notice.reason}
                </li>
              ))}
            </ul>
            <p className="pt-1 text-[11px]">
              Ouvre <strong>Réglages → Comptes</strong> après le redémarrage et clique « Reconnecter »
              sur chaque compte signalé.
            </p>
          </div>
        ) : null}

        {error ? (
          <p role="alert" className="flex items-start gap-1.5 rounded-xl bg-rose-500/10 px-2.5 py-2 text-[11.5px] font-semibold text-rose-700 dark:text-rose-300">
            <AlertTriangle className="mt-px size-3.5 shrink-0" />
            {error}
          </p>
        ) : null}

        <DButton
          variant="primary"
          disabled={busy !== null}
          onClick={() => void handleFinish()}
        >
          {busy === "finish" ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <ArrowRight className="size-3.5" />
          )}
          Terminer et redémarrer sur le serveur
        </DButton>
      </Surface>
    );
  }

  return (
    <Surface className="space-y-3 p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Upload className="size-3.5 text-accent-ink" />
          <SectionLabel>Migrer tes données locales vers le serveur</SectionLabel>
        </div>
        <Badge tone={remoteUnknown ? "neutral" : serverHasData ? "amber" : "green"}>
          {remoteUnknown ? "État du serveur inconnu" : serverHasData ? "Serveur déjà peuplé" : "Serveur vierge"}
        </Badge>
      </div>

      <p className="text-[12px] leading-relaxed font-medium text-ink-muted">
        L'appairage avec <span className="font-mono text-ink">{serverUrl}</span> est validé. Ce
        poste contient déjà une configuration locale : coche précisément ce que tu veux transférer
        avant de basculer en mode serveur.
      </p>

      {remoteUnknown ? (
        <div
          role="alert"
          className="flex items-start gap-1.5 rounded-xl bg-amber-500/12 px-2.5 py-2 text-[11.5px] font-semibold text-amber-800 dark:text-amber-300"
        >
          <AlertTriangle className="mt-px size-3.5 shrink-0" />
          <span>
            Inventaire du serveur illisible : impossible de savoir ce qui s'y trouve déjà. Aucun
            compte n'est présélectionné, vérifie avant de migrer.
            {remoteInventoryError ? ` · ${remoteInventoryError}` : null}
          </span>
        </div>
      ) : null}

      {serverHasData && remoteInventory ? (
        <div className="space-y-2 rounded-xl bg-surface-2/60 p-2.5 text-[11.5px]">
          <p className="flex items-center gap-1.5 font-semibold text-ink">
            <Server className="size-3.5 text-ink-muted" />
            Déjà présent sur le serveur : {remoteInventory.accounts.length} compte(s),{" "}
            {remoteInventory.planning_tasks_count} tâche(s),{" "}
            {remoteInventory.calendar_definitions_count} agenda(s).
          </p>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-medium text-ink-muted">En cas de doublon :</span>
            <button
              type="button"
              aria-pressed={strategy === "merge"}
              onClick={() => setStrategy("merge")}
              className={cn(
                "focus-ring rounded-lg border px-2 py-0.5 text-[11px] font-semibold transition",
                strategy === "merge"
                  ? "border-accent bg-accent-soft text-accent-ink"
                  : "border-line/70 text-ink-muted hover:text-ink",
              )}
            >
              Fusionner (conserver le serveur)
            </button>
            <button
              type="button"
              aria-pressed={strategy === "replace"}
              onClick={() => setStrategy("replace")}
              className={cn(
                "focus-ring rounded-lg border px-2 py-0.5 text-[11px] font-semibold transition",
                strategy === "replace"
                  ? "border-amber-500/60 bg-amber-500/12 text-amber-800 dark:text-amber-300"
                  : "border-line/70 text-ink-muted hover:text-ink",
              )}
            >
              Remplacer avec le local
            </button>
          </div>
        </div>
      ) : null}

      {accountPreviews.length > 0 ? (
        <div className="space-y-1.5">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
            Comptes mail locaux ({accountPreviews.length})
          </p>
          <div className="space-y-1.5">
            {accountPreviews.map((acc) => {
              const checked = selectedAccounts.includes(acc.id);
              return (
                <label
                  key={acc.id}
                  className="flex cursor-pointer items-start gap-2 rounded-xl border border-line/60 px-2.5 py-2 text-[12px]"
                >
                  <input
                    type="checkbox"
                    className="mt-0.5 size-4 accent-[var(--accent)]"
                    checked={checked}
                    onChange={(event) => toggleAccount(acc.id, event.target.checked)}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-1.5">
                      <strong className="text-ink">{acc.label}</strong>
                      <span className="text-[11px] text-ink-muted">{acc.email}</span>
                      {remoteUnknown ? (
                        <Badge tone="neutral">Présence inconnue</Badge>
                      ) : acc.alreadyOnServer ? (
                        <Badge tone="neutral">Déjà sur le serveur</Badge>
                      ) : null}
                      {acc.needsReauthOnServer ? (
                        <Badge tone="amber">Ré-auth requise</Badge>
                      ) : null}
                    </span>
                    {acc.reauthReason ? (
                      <span className="mt-0.5 block text-[11px] text-amber-700 dark:text-amber-300">
                        {acc.reauthReason}
                      </span>
                    ) : null}
                  </span>
                </label>
              );
            })}
          </div>
        </div>
      ) : null}

      <div className="space-y-1.5">
        <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
          Fonctionnalités et réglages
        </p>
        <div className="grid gap-1.5 sm:grid-cols-2">
          {hasLocalLlm ? (
            <label className="flex cursor-pointer items-start gap-2 rounded-xl border border-line/60 px-2.5 py-2 text-[12px]">
              <input
                type="checkbox"
                className="mt-0.5 size-4 accent-[var(--accent)]"
                checked={scope.llm}
                onChange={(event) => setScope((p) => ({ ...p, llm: event.target.checked }))}
              />
              <span>
                <strong className="block text-ink">Configuration IA (LLM)</strong>
                <span className="text-[11px] text-ink-muted">Fournisseur, modèle, clé API et Copilot</span>
              </span>
            </label>
          ) : null}
          {hasLocalDecision ? (
            <label className="flex cursor-pointer items-start gap-2 rounded-xl border border-line/60 px-2.5 py-2 text-[12px]">
              <input
                type="checkbox"
                className="mt-0.5 size-4 accent-[var(--accent)]"
                checked={scope.decision}
                onChange={(event) => setScope((p) => ({ ...p, decision: event.target.checked }))}
              />
              <span>
                <strong className="block text-ink">
                  Triage & catégories ({localInventory.custom_categories_count})
                </strong>
                <span className="text-[11px] text-ink-muted">Catégories, whitelists, anti-spam</span>
              </span>
            </label>
          ) : null}
          {localCalendars > 0 ? (
            <label className="flex cursor-pointer items-start gap-2 rounded-xl border border-line/60 px-2.5 py-2 text-[12px]">
              <input
                type="checkbox"
                className="mt-0.5 size-4 accent-[var(--accent)]"
                checked={scope.calendars}
                onChange={(event) => setScope((p) => ({ ...p, calendars: event.target.checked }))}
              />
              <span>
                <strong className="block text-ink">Agendas ({localCalendars})</strong>
                <span className="text-[11px] text-ink-muted">Définitions, ICS et sources CalDAV</span>
              </span>
            </label>
          ) : null}
          {hasLocalPlanning ? (
            <label className="flex cursor-pointer items-start gap-2 rounded-xl border border-line/60 px-2.5 py-2 text-[12px]">
              <input
                type="checkbox"
                className="mt-0.5 size-4 accent-[var(--accent)]"
                checked={scope.planning}
                onChange={(event) => setScope((p) => ({ ...p, planning: event.target.checked }))}
              />
              <span>
                <strong className="block text-ink">Planification / Kanban</strong>
                <span className="text-[11px] text-ink-muted">
                  {localTasks} tâche(s) · {localEvents} rendez-vous
                </span>
              </span>
            </label>
          ) : null}
          {localInventory.pgp_keys_count > 0 ? (
            <label className="flex cursor-pointer items-start gap-2 rounded-xl border border-line/60 px-2.5 py-2 text-[12px]">
              <input
                type="checkbox"
                className="mt-0.5 size-4 accent-[var(--accent)]"
                checked={scope.pgp}
                onChange={(event) => setScope((p) => ({ ...p, pgp: event.target.checked }))}
              />
              <span>
                <strong className="block text-ink">
                  Clés PGP ({localInventory.pgp_keys_count})
                </strong>
                <span className="text-[11px] text-ink-muted">Clés publiques et privées</span>
              </span>
            </label>
          ) : null}
          {hasLocalPrefs ? (
            <label className="flex cursor-pointer items-start gap-2 rounded-xl border border-line/60 px-2.5 py-2 text-[12px]">
              <input
                type="checkbox"
                className="mt-0.5 size-4 accent-[var(--accent)]"
                checked={scope.prefs}
                onChange={(event) => setScope((p) => ({ ...p, prefs: event.target.checked }))}
              />
              <span>
                <strong className="block text-ink">Préférences</strong>
                <span className="text-[11px] text-ink-muted">
                  Signatures, équipe, périmètres, dossiers
                </span>
              </span>
            </label>
          ) : null}
          {localInventory.mail_cache_messages > 0 ? (
            <label className="flex cursor-pointer items-start gap-2 rounded-xl border border-line/60 px-2.5 py-2 text-[12px]">
              <input
                type="checkbox"
                className="mt-0.5 size-4 accent-[var(--accent)]"
                checked={scope.mail_cache}
                onChange={(event) => setScope((p) => ({ ...p, mail_cache: event.target.checked }))}
              />
              <span>
                <strong className="block text-ink">Cache des mails (optionnel)</strong>
                <span className="text-[11px] text-ink-muted">
                  {localInventory.mail_cache_messages} message(s) ·{" "}
                  {formatBytes(localInventory.mail_cache_bytes)}
                </span>
              </span>
            </label>
          ) : null}
        </div>
      </div>

      {error ? (
        <p role="alert" className="flex items-start gap-1.5 rounded-xl bg-rose-500/10 px-2.5 py-2 text-[11.5px] font-semibold text-rose-700 dark:text-rose-300">
          <AlertTriangle className="mt-px size-3.5 shrink-0" />
          {error}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-2 pt-1">
        <DButton
          variant="primary"
          disabled={busy !== null || nothingSelected}
          onClick={() => void handleMigrate()}
        >
          {busy === "migrate" ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <Upload className="size-3.5" />
          )}
          Migrer la sélection (redémarre l'app)
        </DButton>
        <DButton
          variant="soft"
          disabled={busy !== null}
          onClick={() => void handleSkip()}
        >
          {busy === "skip" ? <Loader2 className="size-3.5 animate-spin" /> : null}
          Connecter sans migrer (redémarre l'app)
        </DButton>
        <DButton variant="ghost" disabled={busy !== null} onClick={onCancel}>
          Annuler
        </DButton>
      </div>
    </Surface>
  );
}
