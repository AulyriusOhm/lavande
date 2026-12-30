import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  AlertTriangle,
  Bell,
  Blocks,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Download,
  Eye,
  EyeOff,
  FolderTree,
  KeyRound,
  Keyboard,
  ListChecks,
  Loader2,
  Lock,
  Mail as MailIcon,
  Moon,
  Palette,
  PenLine,
  Plus,
  RefreshCw,
  Sparkles,
  Sun,
  SunMoon,
  Trash2,
  Users,
} from "lucide-react";
import { ACCENT_PRESETS, accentContrast, useTheme, type ThemeMode } from "@/lib/theme";
import { useLlmSettings } from "@/components/ai-settings-controls";
import { PRELOAD_BODY_MAX, clampPreloadBodyCount, decisionReady } from "@/lib/decision";
import { useAiSettingsSource } from "@/components/ai-settings-source";
import { CategoryManagerSheet } from "@/components/category-manager-sheet";
import { ContactsSyncRow } from "@/components/contacts-sync-row";
import { OfflineReadingSettings } from "@/components/offline-reading-settings";
import { EnvironmentsSettings } from "@/components/environments-settings";
import { OAuthProviderSettings } from "@/components/oauth-provider-settings";
import { KanbanSettings } from "@/components/kanban-settings";
import { SignatureEditor } from "@/components/signature-editor";
import { CalendarSettings } from "@/components/calendar-settings";
import { DecisionSettingsCard } from "@/components/decision-settings";
import { AiUsageCard, LlmSettingsCard } from "@/components/llm-settings";
import { OptionChoiceCard } from "@/components/option-choice-card";
import { isWebmail } from "@/lib/api";
import { SUMMARY_MODES } from "@/lib/summary";
import {
  SWIPE_ACTIONS,
  CALENDAR_LEAD_MINUTES,
  UPDATE_INTERVALS,
  updateIntervalLabel,

  THREAD_VIEWS,
  MAIL_DENSITIES,
  MAIL_PREVIEWS,
  MAIL_PREVIEW_STYLES,
  activeSignature,
  mergeFlags,
  perimeterOf,
  usePrefs,
} from "@/lib/prefs";
import { TEAM_MEMBERS_MAX } from "@/lib/team";
import { useAccountPassword, useTeamSettings } from "@/components/account-settings-controls";
import { ALL_ACCOUNTS } from "@/lib/accounts";
import { useMailStore } from "@/lib/store";
import { MCP_SERVERS, mcpCounts } from "@/lib/mcp";
import type { Mail } from "@/lib/mail";
import { cn } from "@/lib/utils";
import { AccentPreview } from "@/components/accent-preview";
import { Avatar, Card, SectionTitle, ToggleRow } from "@/components/ui/primitives";
import { FolderRow } from "@/components/folder-row";
import { SyncSettings } from "@/components/sync-settings";
import { DevicesSettings } from "@/components/devices-settings";
import { LocalAuthSettings } from "@/components/local-auth-settings";
import { ExtensionTabToggle, useExtensionSettings, type ExtensionSectionId } from "@/extensions/settings";
import { BackupSettings } from "@/components/backup-settings";
import { ServerConnection } from "@/components/server-connection";
import { connectionMode, inTauriShell } from "@/lib/connection";
import { ZimbraFiltersPanel } from "@/components/zimbra-filters";
import { ZimbraTagsPanel } from "@/components/zimbra-tags";
import { hasZimbraAccount } from "@/lib/zimbra";
import { AiFoldersPicker } from "@/components/ai-folders-picker";
import { MergedFoldersPicker } from "@/components/merged-folders-picker";
import { ShortcutList } from "@/components/shortcut-list";
import { detectModKey } from "@/lib/shortcuts";
import { requestNotifications } from "@/lib/notify";
import { shortcutCatalog } from "@/lib/app-shortcuts";
import { BlurFade } from "@/components/ui/blur-fade";
import { CleanupSettings } from "@/components/cleanup-settings";
import { AnimatedGradientText } from "@/components/ui/animated-text";
import { APP_VERSION, phaseLabel, useUpdater, type UpdateTone } from "@/lib/updater";
import { parseStructuredReleaseNotes } from "@/lib/changelog";
import { ReleaseHistory, ReleaseNotesGroups } from "@/components/release-notes";
import {
  backgroundSyncSupported,
  readBackgroundSync,
  useMutedAccountsSync,
  writeBackgroundSync,
} from "@/lib/background-sync";
import { useBackLayer } from "@/lib/back";

type GroupId =
  | ExtensionSectionId
  | "comptes"
  | "moi-equipe"
  | "apparence"
  | "synchronisation"
  | "securite"
  | "ia"
  | "nettoyage"
  | "mcp"
  | "extensions"
  | "application";

const GROUPS: { id: GroupId; label: string; hint: string; icon: typeof Sun }[] = [
  { id: "comptes", label: "Comptes", hint: "Boîtes mail, environnements, signatures", icon: MailIcon },
  { id: "moi-equipe", label: "Moi et mon équipe", hint: "Identité, rôle, équipe par boîte", icon: Users },
  { id: "apparence", label: "Apparence", hint: "Thème, couleur d'accent, modules", icon: Palette },
  { id: "synchronisation", label: "Synchronisation", hint: "Appareils, calendriers, notifications", icon: RefreshCw },
  { id: "securite", label: "Sécurité & PGP", hint: "Clés et chiffrement de bout en bout", icon: KeyRound },
  { id: "ia", label: "IA", hint: "Modèle, résumés, suggestions de tâches", icon: Sparkles },
  { id: "nettoyage", label: "Nettoyage intelligent", hint: "Catégories et expéditeurs protégés", icon: Sparkles },
  { id: "mcp", label: "MCP", hint: "Serveurs et outils de l'assistant", icon: Blocks },
  { id: "extensions", label: "Extensions", hint: "Intégrations et accès autorisés", icon: Blocks },
  { id: "application", label: "Application", hint: "Gestes, raccourcis clavier, version", icon: Keyboard },
];

export function SettingsScreen({
  active = true,
  mails,
  account,
  onOpenAccounts,
  onOpenPgp,
  onOpenMcp,
}: {
  active?: boolean;
  mails: Mail[];
  account: string;
  onOpenAccounts: () => void;
  onOpenPgp: () => void;
  onOpenMcp: () => void;
}) {
  const { accent, amoled, mode: themeMode, brand, setAccent, setAmoled, setMode: setThemeMode, reset } = useTheme();
  const {
    accounts,
    mode,
    readOnly,
    openConnect,
    askRemoveAccount,
    updateAccountPassword,
    reconnectAccount,
    folderOptions,
    hiddenFolderOptions,
    hideFolder,
    unhideFolder,
    deleteFolder,
    account: currentAccount,
    triageMails,
  } = useMailStore();
  const {
    swipeLeft,
    swipeRight,
    setSwipe,
    mcpEnabled,
    calendarEnabled,
    planningEnabled,
    setCalendarEnabled,
    setPlanningEnabled,
    notifications,
    setNotifications,
    setAccountNotification,
    llm: localLlm,
    setLlm: setLocalLlm,
    decision: localDecision,
    setDecision: setLocalDecision,
    aiReplyEnabled,
    setAiReplyEnabled,
    summary,
    setSummary,
    aiTasks,
    setAiTasks,
    perimeters,
    setAccountPerimeter,
    teamContext,
    setTeamContext,
    threadView,
    setThreadView,
    mailDensity,
    setMailDensity,
    mailPreview,
    setMailPreview,
    mailPreviewStyle,
    setMailPreviewStyle,
    signatures,
    updates,
    setUpdates,
  } = usePrefs();
  const ai = useAiSettingsSource({
    llm: localLlm,
    setLlm: setLocalLlm,
    decision: localDecision,
    setDecision: setLocalDecision,
    daemon: mode === "api",
  });
  const { decision } = ai;
  const decisionLayerReady = decisionReady(decision);
  const [openGroup, setOpenGroup] = useState<GroupId | null>(null);
  const {
    passwordAccount, passwordValue, passwordVisible, savingPassword, passwordError,
    togglePasswordEdit, cancelPasswordEdit, changePassword, setPasswordVisible, runUpdatePassword,
  } = useAccountPassword(updateAccountPassword);
  const { teamTarget, setTeamAccount, team, updateTeam, patchMember, addMember, removeMember } =
    useTeamSettings(accounts, teamContext, setTeamContext, account);
  const [signatureAccount, setSignatureAccount] = useState<string | null>(null);
  const signaturesRef = useRef<HTMLDivElement | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const llmCtrl = useLlmSettings(ai, "mobile");
  const { isLlmReady } = llmCtrl;
  const [categoriesOpen, setCategoriesOpen] = useState(false);
  const [backgroundSync, setBackgroundSync] = useState(false);
  const [backgroundSyncError, setBackgroundSyncError] = useState<string | null>(null);
  const backgroundSyncOn = backgroundSyncSupported();
  useMutedAccountsSync(accounts, perimeters);
  const scrollRef = useRef<HTMLDivElement>(null);
  const extensions = useExtensionSettings();
  const groups = GROUPS.flatMap((entry) => {
    if (entry.id === "mcp" && import.meta.env.VITE_PLATFORM === "android") return [];
    return entry.id === "securite" ? [entry, ...extensions.sections] : [entry];
  });
  const group = groups.find((entry) => entry.id === openGroup) ?? null;
  if (openGroup !== null && !group) setOpenGroup(null);
  const enabled = mergeFlags(
    Object.fromEntries(MCP_SERVERS.map((server) => [server.id, server.status === "connected"])),
    mcpEnabled,
  );
  const mcp = mcpCounts((server) => enabled[server.id]);
  const mod = detectModKey();
  const shortcuts = shortcutCatalog();
  const customFolders = [
    ...folderOptions.filter((entry) => entry.id === "other").map((entry) => ({ entry, hidden: false })),
    ...hiddenFolderOptions.map((entry) => ({ entry, hidden: true })),
  ];
  const canHideFolders = currentAccount !== ALL_ACCOUNTS;
  const updater = useUpdater();
  const updateState = phaseLabel(updater.phase);
  const installedVersion = updater.current ?? APP_VERSION;

  const showGroup = (id: GroupId | null) => {
    setOpenGroup(id);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  };

  useBackLayer(active && openGroup !== null, () => showGroup(null));

  useEffect(() => {
    if (!backgroundSyncOn) return;
    let alive = true;
    void readBackgroundSync().then((enabled) => {
      if (alive) setBackgroundSync(enabled);
    });
    return () => {
      alive = false;
    };
  }, [backgroundSyncOn]);

  const toggleBackgroundSync = async (enabled: boolean) => {
    setBackgroundSyncError(null);
    setBackgroundSync(enabled);
    try {
      await writeBackgroundSync(enabled);
    } catch (failure) {
      setBackgroundSync(!enabled);
      setBackgroundSyncError(failureText(failure));
    }
  };

  const unreadFor = (id: string) =>
    mails.filter(
      (mail) =>
        mail.unread &&
        mail.folder !== "spam" &&
        mail.folder !== "trash" &&
        (id === ALL_ACCOUNTS || mail.account === id),
    ).length;

  return (
    <div className="relative flex h-full flex-col bg-topbar-bg">
      <div className="h-2.5 shrink-0 bg-topbar-bg" aria-hidden="true" />
      <div ref={scrollRef} className="mobile-app-sheet perf-scroll relative min-h-0 flex-1 overflow-y-auto no-scrollbar bg-canvas pb-24">

      <header className="relative px-5 pt-4">
        {group ? (
          <div className="flex items-center gap-1">
            <button
              type="button"
              aria-label="Retour aux réglages"
              onClick={() => showGroup(null)}
              className="focus-ring -ml-2.5 grid size-11 shrink-0 place-items-center rounded-full text-ink-soft transition-colors hover:bg-surface-2 hover:text-ink"
            >
              <ArrowLeft className="size-5" />
            </button>
            <p className="text-[10.5px] font-bold tracking-[0.18em] text-ink-muted uppercase">Réglages</p>
          </div>
        ) : (
          <p className="text-[10.5px] font-bold tracking-[0.18em] text-ink-muted uppercase">{brand}</p>
        )}
        <h1 className="mt-1.5 text-[27px] leading-none font-extrabold tracking-[-0.035em] text-ink">
          {group ? <bdi className="wrap-anywhere">{group.label}</bdi> : "Réglages"}
        </h1>
      </header>

      {group === null ? (
        <BlurFade delay={0.05}>
          <Card className="mx-5 mt-5 divide-y divide-line/80 overflow-hidden">
            {groups.map((entry) => {
              const Icon = entry.icon;
              return (
                <Row
                  key={entry.id}
                  icon={<Icon className="size-4" />}
                  label={entry.label}
                  hint={entry.hint}
                  onClick={() => showGroup(entry.id)}
                >
                  <ChevronRight className="size-4 text-ink-muted" />
                </Row>
              );
            })}
          </Card>
        </BlurFade>
      ) : null}

      {openGroup === "comptes" ? (
        <>
          <BlurFade delay={0.05}>
            <Card className="mx-5 mt-5 flex flex-wrap items-center gap-3 p-3.5">
              <Avatar
                name={accounts.find((entry) => entry.id === account)?.label ?? "Compte"}
                size={48}
                rounded="rounded-2xl"
                tone={0}
              />
              <div className="min-w-0 flex-1 basis-36 leading-tight wrap-anywhere">
                <p className="text-[14px] font-bold text-ink">
                  {accounts.find((entry) => entry.id === account)?.label ?? "Tous les comptes"}
                </p>
                <p className="mt-1 text-[12px] font-medium text-ink-muted">
                  {accounts.find((entry) => entry.id === account)?.email ??
                    `${accounts.length} compte${accounts.length > 1 ? "s" : ""}`}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  const target = accounts.find((entry) => entry.id === account) ?? accounts[0];
                  if (target) setSignatureAccount(target.id);
                  signaturesRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
                }}
                className="focus-ring inline-flex min-h-11 grow items-center justify-center gap-2 rounded-xl bg-accent-soft px-3 py-2 text-[12.5px] font-semibold text-accent-ink hover:bg-accent-ring/40"
              >
                <PenLine className="size-3.5" />
                Signature e-mail
              </button>
            </Card>
          </BlurFade>

          <SectionTitle hint={`${accounts.length} compte${accounts.length > 1 ? "s" : ""}`}>Comptes</SectionTitle>
          <BlurFade delay={0.08}>
            <Card className="mx-5 divide-y divide-line/80 overflow-hidden">
              {accounts.map((item) => (
                <div key={item.id}>
                  <div
                    className={cn(
                      "flex flex-wrap items-center justify-end gap-1 pr-1.5 transition-colors",
                      item.id === account && "bg-accent-soft/40",
                    )}
                  >
                    <button
                      type="button"
                      onClick={onOpenAccounts}
                      className="focus-row flex min-w-0 flex-1 basis-full items-center gap-2 py-3 pr-1 pl-3.5 text-left min-[400px]:basis-56 transition-colors hover:bg-surface-2/70"
                    >
                      <span
                        className="grid size-8 shrink-0 place-items-center rounded-xl text-[11px] font-black"
                        style={{ backgroundColor: item.color, color: accentContrast(item.color) }}
                      >
                        {item.label[0]}
                      </span>
                      <span className="min-w-0 flex-1 leading-tight">
                        <span className="block wrap-anywhere text-[12.5px] font-bold text-ink">{item.label}</span>
                        <span className="block wrap-anywhere text-[12px] font-medium text-ink-muted">{item.email}</span>
                        {item.needsReauth && (
                          <span className="mt-1 block text-[11px] font-semibold text-amber-700 dark:text-amber-300">
                            {item.oauth ? "Connexion expirée" : "Mot de passe requis"}
                          </span>
                        )}
                      </span>
                      {unreadFor(item.id) > 0 && (
                        <span className="rounded-full bg-accent-soft px-1.5 py-0.5 text-[10px] font-bold text-accent-ink">
                          {unreadFor(item.id)}
                        </span>
                      )}
                      <ChevronRight className="size-4 shrink-0 text-ink-muted" />
                    </button>
                    {mode === "api" && !readOnly && item.oauth && (
                      <button
                        type="button"
                        aria-label={`Reconnecter ${item.label}`}
                        onClick={() => void reconnectAccount(item)}
                        className="focus-ring grid size-11 shrink-0 place-items-center rounded-full text-ink-muted transition-colors hover:bg-accent-soft hover:text-accent-ink"
                      >
                        <RefreshCw className="size-3.5" />
                      </button>
                    )}
                    {mode === "api" && !readOnly && !item.oauth && (
                      <button
                        type="button"
                        aria-label={`Modifier le mot de passe de ${item.label}`}
                        aria-pressed={passwordAccount === item.id}
                        onClick={() => togglePasswordEdit(item.id)}
                        className={cn(
                          "focus-ring grid size-11 shrink-0 place-items-center rounded-full transition-colors",
                          item.needsReauth || passwordAccount === item.id
                            ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                            : "text-ink-muted hover:bg-accent-soft hover:text-accent-ink",
                        )}
                      >
                        <KeyRound className="size-3.5" />
                      </button>
                    )}
                    {mode === "api" && !readOnly && (
                      <button
                        type="button"
                        aria-label={`Retirer le compte ${item.label}`}
                        onClick={() => askRemoveAccount(item)}
                        className="focus-ring grid size-11 shrink-0 place-items-center rounded-full text-ink-muted transition-colors hover:bg-rose-500/10 hover:text-rose-700 dark:hover:text-rose-300"
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    )}
                  </div>
                  {mode === "api" && !readOnly && !item.oauth && passwordAccount === item.id ? (
                    <form
                      className="space-y-2.5 border-t border-line/60 bg-surface-2/50 px-3.5 py-3"
                      onSubmit={(event) => {
                        event.preventDefault();
                        void runUpdatePassword(item.id);
                      }}
                    >
                      <p className="text-[11.5px] font-medium text-ink-muted">
                        Lavande vérifie la connexion IMAP avant d’enregistrer le nouveau mot de passe.
                      </p>
                      <div className="relative">
                        <input
                          type={passwordVisible ? "text" : "password"}
                          aria-label={`Nouveau mot de passe pour ${item.email}`}
                          autoComplete="current-password"
                          placeholder="Nouveau mot de passe"
                          value={passwordValue}
                          disabled={savingPassword}
                          onChange={(event) => changePassword(event.target.value)}
                          className="focus-ring h-11 w-full rounded-2xl border border-line bg-surface pr-11 pl-3.5 text-[13px] font-medium text-ink placeholder:text-ink-muted"
                        />
                        <button
                          type="button"
                          aria-label={
                            passwordVisible ? "Masquer le mot de passe" : "Afficher le mot de passe"
                          }
                          onClick={() => setPasswordVisible((value) => !value)}
                          className="focus-ring absolute top-1/2 right-1 grid size-9 -translate-y-1/2 place-items-center rounded-full text-ink-muted hover:text-ink"
                        >
                          {passwordVisible ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                        </button>
                      </div>
                      {passwordError ? (
                        <p
                          role="alert"
                          className="text-[11.5px] font-semibold text-rose-600 dark:text-rose-300"
                        >
                          {passwordError}
                        </p>
                      ) : null}
                      <div className="flex items-center justify-end gap-2">
                        <button
                          type="button"
                          disabled={savingPassword}
                          onClick={cancelPasswordEdit}
                          className="focus-ring inline-flex min-h-10 items-center rounded-full px-3 text-[12px] font-bold text-ink-soft hover:bg-surface"
                        >
                          Annuler
                        </button>
                        <button
                          type="submit"
                          disabled={savingPassword || !passwordValue}
                          className="focus-ring inline-flex min-h-10 items-center gap-1.5 rounded-full bg-accent px-4 text-[12px] font-bold text-accent-contrast disabled:opacity-60"
                        >
                          {savingPassword ? (
                            <Loader2 className="size-3.5 animate-spin" />
                          ) : (
                            <Check className="size-3.5" />
                          )}
                          {savingPassword ? "Vérification…" : "Enregistrer"}
                        </button>
                      </div>
                    </form>
                  ) : null}
                </div>
              ))}
              {readOnly ? null : (
                <Row
                  icon={<Plus className="size-4" />}
                  label="Ajouter un compte"
                  hint="IMAP + SMTP · connexion testée par le service local"
                  onClick={openConnect}
                >
                  <ChevronRight className="size-4 text-ink-muted" />
                </Row>
              )}
              <Row
                icon={<Users className="size-4" />}
                label="Boîte unifiée"
                hint="Choisir les comptes · tous les comptes dans une liste"
                onClick={onOpenAccounts}
              >
                <ChevronRight className="size-4 text-ink-muted" />
              </Row>
            </Card>
          </BlurFade>

          {!readOnly && (isWebmail || connectionMode() === "remote") ? (
            <>
              <SectionTitle hint="Application Web · serveur">Connexion Google / Gmail</SectionTitle>
              <BlurFade delay={0.07}>
                <Card className="mx-5 overflow-hidden">
                  <OAuthProviderSettings compact />
                </Card>
              </BlurFade>
            </>
          ) : null}

          {mode === "api" && accounts.length > 0 ? (
            <>
              <SectionTitle hint="ex. Réception + Informatique">Dossier fusionné</SectionTitle>
              <BlurFade delay={0.08}>
                <div className="mx-5 space-y-3">
                  {accounts.map((item) => (
                    <Card key={item.id} className="overflow-hidden">
                      <div className="flex items-center gap-2.5 px-3.5 pt-3 pb-1">
                        <span
                          className="grid size-7 shrink-0 place-items-center rounded-xl text-[11px] font-black"
                          style={{ backgroundColor: item.color, color: accentContrast(item.color) }}
                        >
                          {item.label[0]}
                        </span>
                        <p className="min-w-0 flex-1 truncate text-[12.5px] font-bold text-ink">
                          {item.label}
                        </p>
                      </div>
                      <MergedFoldersPicker account={item} variant="mobile" />
                    </Card>
                  ))}
                </div>
              </BlurFade>
            </>
          ) : null}

          <SectionTitle hint="par compte">Périmètre de synchronisation</SectionTitle>
          <BlurFade delay={0.1}>
            <div className="mx-5 space-y-3">
              {accounts.map((item) => (
                <Card key={item.id} className="overflow-hidden">
                  <div className="flex items-center gap-2.5 px-3.5 pt-3 pb-1">
                    <span
                      className="grid size-8 shrink-0 place-items-center rounded-xl text-[11px] font-black"
                      style={{ backgroundColor: item.color, color: accentContrast(item.color) }}
                    >
                      {item.label[0]}
                    </span>
                    <div className="min-w-0 flex-1 leading-tight">
                      <p className="truncate text-[12.5px] font-bold text-ink">{item.label}</p>
                      <p className="truncate text-[11.5px] font-medium text-ink-muted">{item.email}</p>
                    </div>
                  </div>
                  <div
                    role="group"
                    aria-label={`Périmètre de synchronisation de ${item.label}`}
                    className="divide-y divide-line/80"
                  >
                    <ToggleRow
                      icon={<MailIcon className="size-4" />}
                      label="Mails"
                      hint="Relève la boîte, les dossiers et le fil en direct"
                      checked={perimeterOf(perimeters, item.id).mails}
                      onChange={(value) => setAccountPerimeter(item.id, { mails: value })}
                    />
                    <ToggleRow
                      icon={<CalendarDays className="size-4" />}
                      label="Agenda"
                      hint="Affiche et relit les calendriers du compte (Google, CalDAV rattaché)"
                      checked={perimeterOf(perimeters, item.id).calendar}
                      onChange={(value) => setAccountPerimeter(item.id, { calendar: value })}
                    />
                    {!item.oauth ? <ContactsSyncRow accountId={item.id} variant="mobile" /> : null}
                  </div>
                </Card>
              ))}
              {accounts.length === 0 ? (
                <Card className="p-3.5">
                  <p className="text-[12px] font-medium text-ink-muted">
                    Aucun compte : le périmètre se règle après la connexion d'une boîte.
                  </p>
                </Card>
              ) : null}
            </div>
            <p className="mt-2 px-5 text-[12px] leading-relaxed font-medium text-ink-muted">
              Un agenda coupé garde ses sources CalDAV, ICS et Google rangées : seule la part du compte est mise en
              pause.
            </p>
          </BlurFade>

          {customFolders.length > 0 ? (
            <>
              <SectionTitle hint="compte sélectionné">Dossiers</SectionTitle>
              <BlurFade delay={0.1}>
                <Card className="mx-5 divide-y divide-line/80 overflow-hidden">
                  {customFolders.map(({ entry, hidden }) => (
                    <div key={entry.path} className="px-1.5 py-1">
                      <FolderRow
                        label={entry.label}
                        variant="mobile"
                        onDelete={() => void deleteFolder(entry.path, entry.label)}
                        onHide={
                          canHideFolders && !hidden ? () => hideFolder(entry.path) : undefined
                        }
                        onUnhide={
                          canHideFolders && hidden ? () => unhideFolder(entry.path) : undefined
                        }
                      >
                        <div className="flex min-h-11 items-center gap-3 px-2">
                          <span className="grid size-8 shrink-0 place-items-center rounded-xl bg-surface-2 text-ink-soft">
                            <FolderTree className="size-4" />
                          </span>
                          <span className="min-w-0 flex-1 leading-tight">
                            <span className="block truncate text-[12.5px] font-bold text-ink">
                              {entry.label}
                            </span>
                            <span className="block truncate text-[11.5px] font-medium text-ink-muted">
                              {entry.path}
                            </span>
                          </span>
                          {hidden ? (
                            <span className="shrink-0 rounded-lg bg-surface-2 px-1.5 py-0.5 text-[10px] font-bold tracking-wide text-ink-muted uppercase">
                              masqué
                            </span>
                          ) : null}
                        </div>
                      </FolderRow>
                    </div>
                  ))}
                </Card>
                <p className="mt-2 px-5 text-[12px] leading-relaxed font-medium text-ink-muted">
                  Masquer un dossier le retire de la liste sans rien effacer sur le serveur ; le
                  réafficher le remet. Le supprimer l'efface sur le serveur IMAP, avec les messages
                  qu'il contient.
                </p>
              </BlurFade>
            </>
          ) : null}

          <div ref={signaturesRef}>
            <SectionTitle
              hint={`${accounts.filter((item) => activeSignature(signatures, item.id)).length} sur ${accounts.length} compte${accounts.length > 1 ? "s" : ""}`}
            >
              Signatures
            </SectionTitle>
            <BlurFade delay={0.11}>
              <div className="mx-5">
                {accounts.length > 0 ? (
                  <>
                    {accounts.length > 1 ? (
                      <div className="mb-2.5 flex flex-wrap items-center gap-1.5">
                        {accounts.map((item) => {
                          const targetId =
                            accounts.find((entry) => entry.id === signatureAccount)?.id ??
                            accounts.find((entry) => entry.id === account)?.id ??
                            accounts[0].id;
                          const active = targetId === item.id;
                          return (
                            <button
                              key={item.id}
                              type="button"
                              aria-pressed={active}
                              onClick={() => setSignatureAccount(item.id)}
                              className={cn(
                                "focus-ring inline-flex min-h-11 items-center gap-1.5 rounded-full border px-3 text-[12px] font-bold transition-colors",
                                active
                                  ? "border-accent-ring bg-accent-soft text-accent-ink"
                                  : "border-line bg-surface text-ink-soft hover:border-accent-ring",
                              )}
                            >
                              <span
                                className="size-2 rounded-full"
                                style={{ backgroundColor: item.color }}
                              />
                              {item.label}
                              {activeSignature(signatures, item.id) ? (
                                <Check className="size-3" strokeWidth={3} />
                              ) : null}
                            </button>
                          );
                        })}
                      </div>
                    ) : null}
                    <SignatureEditor
                      account={
                        accounts.find((entry) => entry.id === signatureAccount) ??
                        accounts.find((entry) => entry.id === account) ??
                        accounts[0]
                      }
                    />
                  </>
                ) : (
                  <Card className="p-4">
                    <p className="text-[12.5px] font-bold text-ink">Aucun compte</p>
                    <p className="mt-0.5 text-[12px] font-medium text-ink-muted">
                      Ajoute un compte pour lui donner sa propre signature.
                    </p>
                  </Card>
                )}
              </div>
            </BlurFade>
          </div>

          {hasZimbraAccount(accounts) ? (
            <>
              <SectionTitle hint="serveur Zimbra">Filtres & absence</SectionTitle>
              <BlurFade delay={0.12}>
                <div className="mx-5">
                  <ZimbraFiltersPanel variant="mobile" />
                  <div className="mt-3">
                    <ZimbraTagsPanel variant="mobile" />
                  </div>
                </div>
              </BlurFade>
            </>
          ) : null}

          <SectionTitle hint="perso · travail">Environnements</SectionTitle>
          <BlurFade delay={0.12}>
            <div className="mx-5">
              <EnvironmentsSettings />
            </div>
          </BlurFade>
        </>
      ) : null}

      {openGroup === "moi-equipe" ? (
        <>
          <SectionTitle hint="par boîte">Moi et mon équipe</SectionTitle>
          <BlurFade delay={0.08}>
            <div role="group" aria-label="Boîte de la fiche" className="mx-5 flex gap-1.5 overflow-x-auto pb-1">
              {accounts.map((item) => {
                const selected = teamTarget?.id === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => setTeamAccount(item.id)}
                    className={cn(
                      "focus-ring inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full px-3 text-[11.5px] font-bold transition-colors",
                      selected
                        ? "bg-accent text-accent-contrast"
                        : "border border-line bg-surface text-ink-soft hover:border-accent-ring",
                    )}
                  >
                    <span className="size-2 rounded-full" style={{ backgroundColor: item.color }} />
                    {item.label}
                  </button>
                );
              })}
            </div>
            {teamTarget ? (
              <Card className="mx-5 mt-3 space-y-3 p-3.5">
                <label className="block">
                  <span className="text-[10.5px] font-bold tracking-[0.16em] text-ink-muted uppercase">
                    Ton nom
                  </span>
                  <input
                    aria-label="Ton nom"
                    type="text"
                    autoComplete="off"
                    placeholder="Camille Laurent"
                    value={team.identity}
                    onChange={(event) => updateTeam({ identity: event.target.value })}
                    className="focus-ring mt-1.5 h-11 w-full rounded-xl border border-line bg-surface px-3 text-[13px] font-medium text-ink placeholder:font-medium placeholder:text-ink-muted"
                  />
                </label>
                <label className="block">
                  <span className="text-[10.5px] font-bold tracking-[0.16em] text-ink-muted uppercase">
                    Ton rôle
                  </span>
                  <input
                    aria-label="Ton rôle"
                    type="text"
                    autoComplete="off"
                    placeholder="Responsable projet"
                    value={team.role}
                    onChange={(event) => updateTeam({ role: event.target.value })}
                    className="focus-ring mt-1.5 h-11 w-full rounded-xl border border-line bg-surface px-3 text-[13px] font-medium text-ink placeholder:font-medium placeholder:text-ink-muted"
                  />
                </label>
                <label className="block">
                  <span className="text-[10.5px] font-bold tracking-[0.16em] text-ink-muted uppercase">
                    Contexte de la boîte
                  </span>
                  <textarea
                    aria-label="Contexte de la boîte"
                    rows={3}
                    placeholder="Je suis Camille Laurent, responsable projet…"
                    value={team.context}
                    onChange={(event) => updateTeam({ context: event.target.value })}
                    className="focus-ring mt-1.5 w-full resize-none rounded-xl border border-line bg-surface px-3 py-2.5 text-[13px] leading-relaxed font-medium text-ink placeholder:font-medium placeholder:text-ink-muted"
                  />
                </label>
                <div className="overflow-hidden rounded-xl border border-line bg-surface">
                  <ToggleRow
                    icon={<Users className="size-4" />}
                    label="Boîte partagée ou adresse générique"
                    hint="Ne pas t'assigner d'office les mails dans le résumé et les suggestions (croisé avec ton rôle et ton équipe)"
                    checked={team.sharedMailbox === true}
                    onChange={(checked) => updateTeam({ sharedMailbox: checked || undefined })}
                  />
                </div>
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10.5px] font-bold tracking-[0.16em] text-ink-muted uppercase">
                      Équipe
                    </span>
                    <button
                      type="button"
                      disabled={team.members.length >= TEAM_MEMBERS_MAX}
                      onClick={addMember}
                      className="focus-ring inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full border border-line bg-surface px-3 text-[11.5px] font-bold text-ink-soft transition-colors disabled:opacity-40"
                    >
                      <Plus className="size-3.5" />
                      Ajouter un membre
                    </button>
                  </div>
                  {team.members.map((member, index) => (
                    <div key={index} className="space-y-1.5 rounded-xl border border-line bg-surface-2/40 p-2">
                      <div className="flex items-center gap-1.5">
                        <input
                          aria-label={`Nom du membre ${index + 1}`}
                          type="text"
                          autoComplete="off"
                          placeholder="Stéphane"
                          value={member.name}
                          onChange={(event) => patchMember(index, { name: event.target.value })}
                          className="focus-ring h-11 min-w-0 flex-1 rounded-xl border border-line bg-surface px-3 text-[13px] font-medium text-ink placeholder:font-medium placeholder:text-ink-muted"
                        />
                        <input
                          aria-label={`Périmètre du membre ${index + 1}`}
                          type="text"
                          autoComplete="off"
                          placeholder="Ateliers, planning"
                          value={member.scope}
                          onChange={(event) => patchMember(index, { scope: event.target.value })}
                          className="focus-ring h-11 min-w-0 flex-1 rounded-xl border border-line bg-surface px-3 text-[13px] font-medium text-ink placeholder:font-medium placeholder:text-ink-muted"
                        />
                        <button
                          type="button"
                          aria-label={`Retirer le membre ${index + 1}`}
                          onClick={() => removeMember(index)}
                          className="focus-ring grid size-11 shrink-0 place-items-center rounded-full text-ink-muted transition-colors hover:bg-surface-2 hover:text-ink"
                        >
                          <Trash2 className="size-3.5" />
                        </button>
                      </div>
                      <input
                        aria-label={`E-mail du membre ${index + 1}`}
                        type="email"
                        autoComplete="off"
                        placeholder="stephane@entreprise.fr (pour « Répondu par Prénom »)"
                        value={member.email ?? ""}
                        onChange={(event) => patchMember(index, { email: event.target.value })}
                        className="focus-ring h-10 w-full rounded-xl border border-line bg-surface px-3 text-[12.5px] font-medium text-ink placeholder:font-medium placeholder:text-ink-muted"
                      />
                    </div>
                  ))}
                </div>
                <p className="text-[12px] leading-relaxed font-medium text-ink-muted">
                  {`Chaque boîte garde sa propre fiche · ${TEAM_MEMBERS_MAX} membres au plus.`}
                </p>
              </Card>
            ) : (
              <Card className="mx-5 mt-3 p-3.5">
                <p className="text-[12px] font-medium text-ink-muted">
                  Aucun compte : la fiche se remplit après la connexion d'une boîte.
                </p>
              </Card>
            )}
            <p className="mt-2 px-5 text-[12px] leading-relaxed font-medium text-ink-muted">
              L'assistant reçoit cette fiche comme contexte fiable, en dehors des mails.
            </p>
          </BlurFade>
        </>
      ) : null}

      {openGroup === "apparence" ? (
        <>
          <SectionTitle hint={accent.toUpperCase()}>Couleur d'accent</SectionTitle>
          <BlurFade delay={0.08}>
            <Card className="mx-5 p-4">
              <div className="grid grid-cols-5 justify-items-center gap-y-1">
                {ACCENT_PRESETS.map((preset) => {
                  const selected = preset.value.toLowerCase() === accent.toLowerCase();
                  return (
                    <button
                      key={preset.value}
                      type="button"
                      title={preset.name}
                      aria-label={preset.name}
                      aria-pressed={selected}
                      onClick={() => setAccent(preset.value)}
                      className="focus-ring grid size-11 place-items-center rounded-full"
                    >
                      <span
                        className="size-8 rounded-full transition-transform duration-200 hover:scale-110"
                        style={{
                          backgroundColor: preset.value,
                          boxShadow: selected
                            ? `0 0 0 2px var(--surface), 0 0 0 4px ${preset.value}`
                            : "inset 0 0 0 1px rgba(0,0,0,0.06)",
                        }}
                      />
                    </button>
                  );
                })}

                <label
                  className={cn(
                    "relative grid size-11 cursor-pointer place-items-center rounded-full",
                    "focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent",
                  )}
                  title="Couleur personnalisée"
                >
                  <span className="grid size-8 place-items-center rounded-full border border-line bg-surface text-[13px] font-black text-ink-soft">
                    +
                  </span>
                  <input
                    type="color"
                    value={accent}
                    onChange={(event) => setAccent(event.target.value)}
                    className="absolute inset-0 size-full cursor-pointer opacity-0"
                    aria-label="Choisir une couleur personnalisée"
                  />
                </label>
              </div>

              <AccentPreview />
            </Card>
          </BlurFade>

          <SectionTitle>Modules</SectionTitle>
          <BlurFade delay={0.12}>
            <Card className="mx-5 divide-y divide-line/80 overflow-hidden">
              <ToggleRow
                icon={<CalendarDays className="size-4" />}
                label="Calendrier"
                hint="Onglet Agenda, rendez-vous et disponibilités"
                checked={calendarEnabled}
                onChange={setCalendarEnabled}
              />
              <ToggleRow
                icon={<ListChecks className="size-4" />}
                label="Planification"
                hint="Onglet Planif., tâches et suggestions issues des mails"
                checked={planningEnabled}
                onChange={setPlanningEnabled}
              />
              {extensions.sections.map((entry) => entry.tabKey && (
                <ExtensionTabToggle key={entry.tabKey} value={entry.tabKey} label={`Onglet ${entry.label}`} icon={entry.icon} />
              ))}
            </Card>
            <p className="mt-2 px-5 text-[12px] leading-relaxed font-medium text-ink-muted">
              Un module désactivé disparaît du dock et du balayage horizontal. Tes données restent en place.
            </p>
            {planningEnabled ? (
              <div className="mt-4">
                <p className="mb-2 px-5 text-[10.5px] font-bold tracking-[0.16em] text-ink-muted uppercase">
                  Réglages du Kanban
                </p>
                <KanbanSettings variant="mobile" />
              </div>
            ) : null}
          </BlurFade>

          <SectionTitle>Apparence</SectionTitle>
          <BlurFade delay={0.15}>
            <Card className="mx-5 p-1.5">
              <div className="flex gap-1.5">
                {([
                  { label: "Clair", icon: Sun, value: "light" },
                  { label: "Sombre", icon: Moon, value: "dark" },
                  { label: "Auto", icon: SunMoon, value: "auto" },
                ] as { label: string; icon: typeof Sun; value: ThemeMode }[]).map((option) => {
                  const selected = themeMode === option.value;
                  const Icon = option.icon;
                  return (
                    <button
                      key={option.label}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => setThemeMode(option.value)}
                      className={cn(
                        "focus-ring flex min-h-11 flex-1 items-center justify-center gap-2 rounded-[18px] py-2.5 text-[12.5px] font-bold transition-all",
                        selected
                          ? "bg-accent-soft text-accent-ink ring-1 ring-accent-ring/60"
                          : "text-ink-muted hover:bg-surface-2",
                      )}
                    >
                      <Icon className="size-4" />
                      {option.label}
                    </button>
                  );
                })}
              </div>
            </Card>
            <Card className="mx-5 mt-2.5 overflow-hidden">
              <ToggleRow
                icon={<Moon className="size-4" />}
                label="Mode nuit AMOLED (Orchidée)"
                hint={
                  themeMode === "light"
                    ? "Actif uniquement en mode Sombre · passe en Sombre pour l'activer"
                    : "Fond noir pur (#000000) lorsque le thème sombre Orchidée est actif"
                }
                checked={amoled}
                onChange={(checked) => {
                  setAmoled(checked);
                  if (checked && themeMode === "light") setThemeMode("dark");
                }}
              />
            </Card>
            <div className="mt-3 flex justify-center px-5">
              <button
                type="button"
                onClick={reset}
                className="focus-ring min-h-11 rounded-full border border-line px-4 text-[11.5px] font-bold text-ink-soft transition-colors hover:border-accent-ring hover:text-accent-ink"
              >
                Réinitialiser le thème
              </button>
            </div>
          </BlurFade>

          <OptionChoiceCard
            variant="mobile"
            delay={0.18}
            title="Affichage des conversations"
            subtitle="Dans la rédaction d'un brouillon ou d'une réponse"
            options={THREAD_VIEWS}
            value={threadView}
            onChange={setThreadView}
          />

          <OptionChoiceCard
            variant="mobile"
            delay={0.2}
            title="Affichage des mails"
            subtitle="Dans la boîte de réception et la recherche"
            options={MAIL_DENSITIES}
            value={mailDensity}
            onChange={setMailDensity}
          />

          <OptionChoiceCard
            variant="mobile"
            delay={0.22}
            title="Aperçu de la liste"
            subtitle="Contenu de la troisième ligne"
            options={MAIL_PREVIEWS}
            value={mailPreview}
            onChange={setMailPreview}
            isDisabled={(id) => id === "ai" && !decisionLayerReady}
            hint={
              mailPreview === "ai" && !decisionLayerReady
                ? "Modèle de décision non configuré : l'aperçu reste l'extrait du message."
                : undefined
            }
          />

          {mailPreview === "ai" && decisionLayerReady ? (
            <OptionChoiceCard
              variant="mobile"
              delay={0.24}
              title="Style de description"
              subtitle="Forme de la description du modèle"
              options={MAIL_PREVIEW_STYLES}
              value={mailPreviewStyle}
              onChange={setMailPreviewStyle}
            >
              <div className="mt-3 rounded-2xl border border-line bg-surface-2/60 p-2.5">
                <p className="text-[10px] font-bold tracking-[0.12em] text-ink-muted uppercase">
                  Exemple — mail de Marc Delaunay
                </p>
                <p className="mt-1 text-[12px] font-bold text-ink">Devis signé — retour de ma part</p>
                {[
                  { id: "signaux" as const, label: "Signaux", text: "Réponse attendue · Tâche détectée" },
                  {
                    id: "phrase" as const,
                    label: "Description rapide",
                    text: "Avenant signé : confirmer le lancement de la phase 2 lundi.",
                  },
                ].map((sample) => {
                  const selected = mailPreviewStyle === sample.id;
                  return (
                    <button
                      key={sample.id}
                      type="button"
                      aria-pressed={selected}
                      aria-label={`${sample.label} — ${sample.text}`}
                      onClick={() => setMailPreviewStyle(sample.id)}
                      className={cn(
                        "focus-ring mt-1.5 flex w-full items-baseline gap-1.5 rounded-xl border px-2.5 py-2 text-left transition-colors",
                        selected
                          ? "border-transparent bg-accent-soft ring-1 ring-accent-ring/60"
                          : "border-line bg-surface",
                      )}
                    >
                      <span className="shrink-0 rounded-full bg-surface-2 px-1.5 py-0.5 text-[10px] font-bold text-ink-soft">
                        {sample.label}
                      </span>
                      <Sparkles className="size-3 shrink-0 text-accent-ink" strokeWidth={2.4} />
                      <span className="min-w-0 text-[12.5px] leading-snug font-medium text-accent-ink">
                        {sample.text}
                      </span>
                    </button>
                  );
                })}
              </div>
            </OptionChoiceCard>
          ) : null}
        </>
      ) : null}

      {openGroup === "synchronisation" ? (
        <>
          <SectionTitle
            hint={
              connectionMode() === "local" ? "chiffré de bout en bout" : "données sur le serveur"
            }
          >
            Synchronisation
          </SectionTitle>
          <BlurFade delay={0.08}>
            <div className="mx-5">
              <SyncSettings variant="mobile" />
            </div>
          </BlurFade>

          <BlurFade delay={0.1}>
            <Card className="mx-5 space-y-1.5 p-3.5">
              <label className="grid gap-1">
                <span className={MOBILE_LABEL}>Corps des mails récents</span>
                <input
                  aria-label="Nombre de mails récents dont le corps est préchargé"
                  type="number"
                  min={0}
                  max={PRELOAD_BODY_MAX}
                  value={decision.preloadBodyCount}
                  onChange={(event) =>
                    ai.patchDecision({
                      preloadBodyCount: clampPreloadBodyCount(Number(event.target.value)),
                    })
                  }
                  className={MOBILE_FIELD}
                />
              </label>
              <p className="text-[12px] leading-relaxed font-medium text-ink-muted">
                {decision.preloadBodyCount === 0
                  ? "Préchargement coupé : le corps est relu à l'ouverture."
                  : `Le corps des ${decision.preloadBodyCount} mails les plus récents est chargé après la synchro : ouverture instantanée (0–${PRELOAD_BODY_MAX}).`}
              </p>
              {!readOnly && <OfflineReadingSettings />}
            </Card>
          </BlurFade>

          <CalendarSettings variant="mobile" />

          <SectionTitle hint={notifications.enabled ? "actives" : "coupées"}>Notifications</SectionTitle>
          <BlurFade delay={0.12}>
            <Card className="mx-5 divide-y divide-line/80 overflow-hidden">
              <ToggleRow
                icon={<Bell className="size-4" />}
                label="Notifications"
                hint="Nouveaux mails et rappels, tant que l'app tourne"
                checked={notifications.enabled}
                onChange={(value) => {
                  setNotifications({ enabled: value });
                  if (value) void requestNotifications();
                }}
              />
            </Card>

            <Card className="mx-5 mt-3 divide-y divide-line/80 overflow-hidden">
              <ToggleRow
                icon={<CalendarDays className="size-4" />}
                label="Rappels d'agenda"
                hint="Un rendez-vous du calendrier commence bientôt"
                checked={notifications.calendar}
                onChange={(value) => setNotifications({ calendar: value })}
              />
              <div className="px-3.5 py-3">
                <div className="flex items-center gap-3">
                  <span className="grid size-8 shrink-0 place-items-center rounded-xl bg-surface-2 text-ink-soft">
                    <Clock className="size-4" />
                  </span>
                  <div className="min-w-0 flex-1 leading-tight">
                    <p className="text-[12.5px] font-bold text-ink">Délai du rappel</p>
                    <p className="text-[12px] font-medium text-ink-muted">Avant le début du rendez-vous</p>
                  </div>
                </div>
                <div
                  role="radiogroup"
                  aria-label="Délai du rappel calendrier"
                  className={cn("mt-2.5 flex gap-1.5", !notifications.calendar && "opacity-55")}
                >
                  {CALENDAR_LEAD_MINUTES.map((minutes) => {
                    const selected = notifications.calendarMinutes === minutes;
                    return (
                      <button
                        key={minutes}
                        type="button"
                        role="radio"
                        disabled={!notifications.calendar}
                        aria-checked={selected}
                        onClick={() => setNotifications({ calendarMinutes: minutes })}
                        className={cn(
                          "focus-ring min-h-11 flex-1 rounded-xl px-1 text-[11.5px] font-bold transition-colors disabled:cursor-not-allowed",
                          selected
                            ? "bg-accent text-accent-contrast"
                            : "border border-line bg-surface text-ink-soft hover:border-accent-ring",
                        )}
                      >
                        {minutes === 0 ? "À l'heure" : `${minutes} min`}
                      </button>
                    );
                  })}
                </div>
              </div>
            </Card>

            <p className="mt-2 px-5 text-[12px] leading-relaxed font-medium text-ink-muted">
              Un compte absent de la liste suit l'interrupteur général. App fermée, aucune notification n'est
              envoyée.
            </p>
          </BlurFade>

          <SectionTitle hint={`${accounts.length} compte${accounts.length > 1 ? "s" : ""}`}>
            Notifications par compte
          </SectionTitle>
          <BlurFade delay={0.155}>
            <Card className="mx-5 divide-y divide-line/80 overflow-hidden">
              {accounts.map((item) => (
                <ToggleRow
                  key={item.id}
                  icon={<Bell className="size-4" />}
                  label={item.label}
                  hint={item.email}
                  checked={notifications.accounts[item.id] !== false}
                  onChange={(value) => setAccountNotification(item.id, value)}
                />
              ))}
              {accounts.length === 0 ? (
                <p className="px-3.5 py-3 text-[12px] font-medium text-ink-muted">
                  Aucun compte : ajoute une boîte pour régler ses notifications.
                </p>
              ) : null}
            </Card>
          </BlurFade>

          {backgroundSyncOn ? (
            <>
              <SectionTitle hint="Android">Application</SectionTitle>
              <BlurFade delay={0.19}>
                <Card className="mx-5 divide-y divide-line/80 overflow-hidden">
                  <ToggleRow
                    icon={<RefreshCw className="size-4" />}
                    label="Synchronisation en arrière-plan"
                    hint="Relevé des boîtes app fermée"
                    checked={backgroundSync}
                    onChange={(value) => void toggleBackgroundSync(value)}
                  />
                </Card>
                <p className="mt-2 px-5 text-[12px] leading-relaxed font-medium text-ink-muted">
                  Android relève les boîtes toutes les 15 minutes au mieux, réseau obligatoire. Le widget de
                  l'écran d'accueil affiche les non-lus par compte.
                </p>
                {backgroundSyncError ? (
                  <p className="mx-5 mt-2 flex items-start gap-1.5 rounded-xl bg-rose-500/10 px-2.5 py-2 text-[11px] font-semibold text-rose-700 dark:text-rose-300">
                    <AlertTriangle className="mt-px size-3.5 shrink-0" />
                    Réglage non enregistré · {backgroundSyncError}
                  </p>
                ) : null}
              </BlurFade>
            </>
          ) : null}
        </>
      ) : null}

      {openGroup === "securite" ? (
        <>
          <SectionTitle hint="clés et chiffrement">Sécurité</SectionTitle>
          <BlurFade delay={0.08}>
            <Card className="mx-5 divide-y divide-line/80 overflow-hidden">
              <Row
                icon={<KeyRound className="size-4" />}
                label="Gérer mes clés PGP"
                hint="Générer, importer, exporter et supprimer"
                onClick={onOpenPgp}
              >
                <ChevronRight className="size-4 text-ink-muted" />
              </Row>
            </Card>
          </BlurFade>

          {isWebmail ? (
            <>
              <SectionTitle hint="clients PC & Android">Appareils connectés</SectionTitle>
              <BlurFade delay={0.1}>
                <div className="mx-5 space-y-3">
                  <LocalAuthSettings />
                  <DevicesSettings variant="mobile" />
                </div>
              </BlurFade>
            </>
          ) : null}
        </>
      ) : null}

      {openGroup === "extensions" ? (
        <div className="mx-5">{extensions.shop(showGroup)}</div>
      ) : null}

      {active && group?.id.startsWith("extension:") ? (
        <div key={group.id} className="mx-5 mt-5">
          {extensions.panel(group.id, () => showGroup("extensions"))}
        </div>
      ) : null}

      {openGroup === "ia" ? (
        <>
          <SectionTitle hint={decisionReady(decision) ? "actif · rapide" : "inactif"}>
            Modèle de décision · Système 1
          </SectionTitle>
          <BlurFade delay={0.05}>
            <DecisionSettingsCard
              ai={ai}
              daemon={mode === "api"}
              readOnly={readOnly}
              variant="mobile"
              onOpenCategories={() => setCategoriesOpen(true)}
            />
          </BlurFade>

          <SectionTitle hint={isLlmReady ? "modèle configuré" : "local"}>
            Intelligence artificielle
          </SectionTitle>
          <BlurFade delay={0.08}>
            <LlmSettingsCard ai={ai} ctrl={llmCtrl} variant="mobile" />
          </BlurFade>

          <BlurFade delay={0.1}>
            <AiUsageCard variant="mobile" />
          </BlurFade>

          <BlurFade delay={0.12}>
            <Card className="mx-5 mt-3 divide-y divide-line/80 overflow-hidden">
              <ToggleRow
                icon={<Sparkles className="size-4" />}
                label="Suggestions de réponse IA"
                hint="Le modèle lit la conversation du fil · désactivable, repli sur les réponses locales"
                checked={aiReplyEnabled}
                onChange={setAiReplyEnabled}
              />
              <ToggleRow
                icon={<Sparkles className="size-4" />}
                label={summary.mode === "rolling" ? "Résumé des non lus" : "Résumés périodiques"}
                hint={
                  summary.mode === "rolling"
                    ? "Les mails non lus des N derniers jours"
                    : "Un résumé de la boîte de réception matin, midi et soir"
                }
                checked={summary.enabled}
                onChange={(value) => setSummary({ enabled: value })}
              />
              <ToggleRow
                icon={<Lock className="size-4" />}
                label="Autoriser l'analyse de mes mails par le LLM"
                hint="Sans accord, le résumé reste local (compteurs et expéditeurs)"
                checked={summary.llmConsent}
                onChange={(value) => setSummary({ llmConsent: value })}
              />
              <ToggleRow
                icon={<ListChecks className="size-4" />}
                label="Suggestions de tâches IA"
                hint="Extraire des tâches actionnables des mails récents · tout reste à valider"
                checked={aiTasks.enabled}
                onChange={(value) => setAiTasks({ enabled: value })}
              />
              <ToggleRow
                icon={<CalendarDays className="size-4" />}
                label="Suggestions de rendez-vous IA"
                hint="Extraire aussi des rendez-vous des mêmes mails · à valider dans l'agenda"
                checked={aiTasks.events}
                onChange={(value) => setAiTasks({ events: value })}
              />
            </Card>
            <p className="mt-2 px-5 text-[12px] leading-relaxed font-medium text-ink-muted">
              Le modèle reçoit uniquement les expéditeurs, objets et premières lignes des mails ; aucune tâche
              n'est créée sans validation.
            </p>
          </BlurFade>

          <SectionTitle hint={summary.mode === "rolling" ? `non lus · ${summary.rollingDays} j` : "matin · midi · soir"}>
            Fenêtre du résumé
          </SectionTitle>
          <BlurFade delay={0.14}>
            <Card className="mx-5 space-y-3 p-3.5">
              <div className="flex gap-1.5">
                {SUMMARY_MODES.map((option) => {
                  const selected = summary.mode === option.id;
                  return (
                    <button
                      key={option.id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => setSummary({ mode: option.id })}
                      className={cn(
                        "focus-ring min-h-11 flex-1 rounded-xl px-1 text-[11.5px] font-bold transition-colors",
                        selected
                          ? "bg-accent text-accent-contrast"
                          : "border border-line bg-surface text-ink-soft hover:border-accent-ring",
                      )}
                    >
                      {option.label}
                    </button>
                  );
                })}
              </div>
              <p className="text-[12px] leading-relaxed font-medium text-ink-muted">
                {SUMMARY_MODES.find((option) => option.id === summary.mode)?.hint}
              </p>
              {summary.mode === "rolling" ? (
                <label className="grid gap-1">
                  <span className={MOBILE_LABEL}>Mails non lus depuis</span>
                  <input
                    aria-label="Nombre de jours de mails non lus"
                    type="number"
                    min={1}
                    max={90}
                    value={summary.rollingDays}
                    onChange={(event) => setSummary({ rollingDays: clampRollingDays(event.target.value) })}
                    className={MOBILE_FIELD}
                  />
                </label>
              ) : null}
            </Card>
          </BlurFade>

          <SectionTitle
            hint={`${accounts.length - aiTasks.excludedAccounts.filter((id) => accounts.some((item) => item.id === id)).length} sur ${accounts.length}`}
          >
            Suggestions par compte
          </SectionTitle>
          <BlurFade delay={0.16}>
            <Card className="mx-5 divide-y divide-line/80 overflow-hidden">
              {accounts.map((item) => {
                const excluded = aiTasks.excludedAccounts.includes(item.id);
                return (
                  <ToggleRow
                    key={item.id}
                    icon={<Sparkles className="size-4" />}
                    label={item.label}
                    hint={
                      excluded
                        ? "Exclu · ses mails ne produisent ni tâche ni rendez-vous suggérés"
                        : "Analysé par l'IA"
                    }
                    checked={!excluded}
                    onChange={(value) =>
                      setAiTasks({
                        excludedAccounts: value
                          ? aiTasks.excludedAccounts.filter((id) => id !== item.id)
                          : [...aiTasks.excludedAccounts, item.id],
                      })
                    }
                  />
                );
              })}
              {accounts.length === 0 ? (
                <p className="px-3.5 py-3 text-[12px] font-medium text-ink-muted">
                  Aucun compte : ajoute une boîte pour l'exclure des suggestions.
                </p>
              ) : null}
            </Card>
          </BlurFade>

          {mode === "api" ? (
            <>
              <SectionTitle hint="résumé, tâches et tri">Dossiers analysés par l'IA</SectionTitle>
              <BlurFade delay={0.18}>
                <div className="mx-5 space-y-3">
                  {accounts.map((item) => (
                    <Card key={item.id} className="overflow-hidden">
                      <AiFoldersPicker account={item} variant="mobile" />
                    </Card>
                  ))}
                  {accounts.length === 0 ? (
                    <Card className="p-3.5">
                      <p className="text-[12px] font-medium text-ink-muted">
                        Aucun compte : les dossiers analysés se choisissent après la connexion d'une
                        boîte.
                      </p>
                    </Card>
                  ) : null}
                </div>
              </BlurFade>
            </>
          ) : null}
        </>
      ) : null}

      {openGroup === "nettoyage" && (
        <div className="mx-5 mt-5">
          <CleanupSettings categories={decision.customCategories} onChange={(customCategories) => ai.patchDecision({ customCategories })} />
        </div>
      )}

      {openGroup === "mcp" ? (
        <>
          <SectionTitle>Assistant</SectionTitle>
          <BlurFade delay={0.08}>
            <Card className="mx-5 divide-y divide-line/80 overflow-hidden">
              <Row
                icon={<Blocks className="size-4" />}
                label="Serveurs MCP"
                hint={`${mcp.activeServers} serveurs actifs · ${mcp.activeTools} outils actifs`}
                onClick={onOpenMcp}
              >
                <ChevronRight className="size-4 text-ink-muted" />
              </Row>
            </Card>
          </BlurFade>
        </>
      ) : null}

      {openGroup === "application" ? (
        <>
          <SectionTitle>Gestes des mails</SectionTitle>
          <BlurFade delay={0.08}>
            <Card className="mx-5 space-y-3 p-3.5">
              {(
                [
                  { side: "left" as const, title: "Glisser vers la gauche", current: swipeLeft },
                  { side: "right" as const, title: "Glisser vers la droite", current: swipeRight },
                ]
              ).map((row) => (
                <div key={row.side}>
                  <p className="mb-1.5 text-[11px] font-bold text-ink">{row.title}</p>
                  <div className="flex flex-wrap gap-1.5">
                    {SWIPE_ACTIONS.map((action) => {
                      const active = action.id === row.current;
                      return (
                        <button
                          key={action.id}
                          type="button"
                          aria-pressed={active}
                          onClick={() => setSwipe(row.side, action.id)}
                          className={cn(
                            "focus-ring min-h-11 rounded-full px-3 text-[11px] font-bold transition-all",
                            active
                              ? "bg-accent text-accent-contrast shadow-[0_4px_12px_-6px_var(--accent)]"
                              : "border border-line bg-surface text-ink-soft hover:border-accent-ring",
                          )}
                        >
                          {action.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
              <p className="text-[12px] leading-relaxed font-medium text-ink-muted">
                Ces gestes s'appliquent aux mails de la boîte. Les gestes des suggestions de la
                planification sont gérés séparément.
              </p>
            </Card>
          </BlurFade>

          <SectionTitle hint={mod === "meta" ? "⌘ sur Mac" : "Ctrl sur cet appareil"}>
            Raccourcis clavier
          </SectionTitle>
          <BlurFade delay={0.12}>
            <Card className="mx-5 overflow-hidden">
              <button
                type="button"
                aria-expanded={shortcutsOpen}
                onClick={() => setShortcutsOpen(!shortcutsOpen)}
                className="focus-row flex w-full items-center gap-3 px-3.5 py-3 transition-colors hover:bg-surface-2/70"
              >
                <span className="grid size-8 shrink-0 place-items-center rounded-xl bg-surface-2 text-ink-soft">
                  <Keyboard className="size-4" />
                </span>
                <span className="min-w-0 flex-1 text-left leading-tight">
                  <span className="block text-[12.5px] font-bold text-ink">Toutes les touches</span>
                  <span className="block text-[12px] font-medium text-ink-muted">
                    {shortcuts.length} raccourcis · navigation, message et aide
                  </span>
                </span>
                <ChevronDown
                  className={cn(
                    "size-4 shrink-0 text-ink-muted transition-transform duration-200",
                    shortcutsOpen && "rotate-180",
                  )}
                />
              </button>
              {shortcutsOpen && (
                <div className="border-t border-line px-1 py-1">
                  <ShortcutList shortcuts={shortcuts} mod={mod} />
                </div>
              )}
            </Card>
          </BlurFade>

          <SectionTitle hint={`v${installedVersion}`}>Mise à jour</SectionTitle>
          <BlurFade delay={0.14}>
            <Card className="mx-5 space-y-3 p-3.5">
              <div className="flex items-center justify-between gap-3">
                <div className="leading-tight">
                  <p className={MOBILE_LABEL}>Version installée</p>
                  <p className="mt-1 text-[17px] font-extrabold tracking-[-0.02em] text-ink tabular-nums">
                    v{installedVersion}
                  </p>
                </div>
                {updater.supported ? (
                  <span
                    className={cn(
                      "inline-flex shrink-0 items-center rounded-full px-2.5 py-1 text-[10.5px] font-bold",
                      UPDATE_TONES[updateState.tone],
                    )}
                  >
                    {updateState.label}
                  </span>
                ) : null}
              </div>

              {updater.supported ? (
                <>
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      disabled={updater.busy}
                      onClick={() => void updater.check()}
                      className="focus-ring inline-flex min-h-10 items-center gap-1 rounded-full border border-line bg-surface px-2.5 text-[11.5px] font-bold text-ink-soft transition-colors hover:border-accent-ring hover:text-accent-ink disabled:pointer-events-none disabled:opacity-45"
                    >
                      <RefreshCw
                        className={cn("size-3.5", updater.phase.kind === "checking" && "animate-spin")}
                      />
                      Vérifier les mises à jour
                    </button>
                    {updater.canInstall ? (
                      <button
                        type="button"
                        disabled={updater.busy}
                        onClick={() => void updater.install()}
                        className="focus-ring inline-flex min-h-10 items-center gap-1 rounded-full bg-accent px-3 text-[11.5px] font-bold text-accent-contrast disabled:pointer-events-none disabled:opacity-45"
                      >
                        <Download className="size-3.5" />
                        Installer
                      </button>
                    ) : null}
                  </div>

                  {updater.phase.kind === "available" && updater.phase.installNotice ? (
                    <p className="text-[12px] text-ink-soft">{updater.phase.installNotice}</p>
                  ) : null}
                  {updater.phase.kind === "downloading" ? (
                    <div className="h-1.5 overflow-hidden rounded-full bg-surface-2">
                      <div
                        className={cn(
                          "h-full rounded-full bg-accent transition-[width] duration-300",
                          updater.phase.percent === null && "animate-pulse",
                        )}
                        style={{ width: `${updater.phase.percent ?? 35}%` }}
                      />
                    </div>
                  ) : null}

                  {updater.phase.kind === "available" && updater.phase.notes ? (
                    <div className="max-h-64 overflow-y-auto pr-1">
                      <ReleaseNotesGroups {...parseStructuredReleaseNotes(updater.phase.notes)} />
                    </div>
                  ) : null}

                  {updater.phase.kind === "error" ? (
                    <p className="flex items-start gap-1.5 rounded-xl bg-rose-500/10 px-2.5 py-2 text-[11px] font-semibold text-rose-700 dark:text-rose-300">
                      <AlertTriangle className="mt-px size-3.5 shrink-0" />
                      {updater.phase.message}
                    </p>
                  ) : null}

                  <p className="text-[11px] leading-relaxed font-medium text-ink-muted">
                    L'APK signé est vérifié avant installation, puis Android installe et relance
                    Lavande sur la nouvelle version.
                  </p>
                </>
              ) : null}

              <div className="border-t border-line/70 pt-1">
                <ToggleRow
                  icon={<RefreshCw className="size-4" />}
                  label="Vérification automatique"
                  hint="Fréquence de vérification ci-dessous"
                  checked={updates.autoCheck}
                  onChange={(value) => setUpdates({ autoCheck: value })}
                />
                {updates.autoCheck ? (
                  <div className="px-3.5 pt-1">
                    <p className={MOBILE_LABEL}>Fréquence de vérification</p>
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {UPDATE_INTERVALS.map((hours) => {
                        const selected = updates.intervalHours === hours;
                        return (
                          <button
                            key={hours}
                            type="button"
                            aria-pressed={selected}
                            onClick={() => setUpdates({ intervalHours: hours })}
                            className={cn(
                              "focus-ring min-h-10 rounded-full px-3 text-[11.5px] font-bold transition-colors",
                              selected
                                ? "bg-accent-soft text-accent-ink ring-1 ring-accent-ring/60"
                                : "border border-line bg-surface text-ink-soft hover:border-accent-ring",
                            )}
                          >
                            {updateIntervalLabel(hours)}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : null}
              </div>
            </Card>

            <Card className="mx-5 mt-3 p-3.5">
              <ReleaseHistory installedVersion={installedVersion} variant="mobile" />
            </Card>
          </BlurFade>

          <SectionTitle hint="chiffrée & auto">Sauvegarde</SectionTitle>
          <BlurFade delay={0.14}>
            <div className="mx-5">
              <BackupSettings variant="mobile" />
            </div>
          </BlurFade>

          {inTauriShell() ? (
            <>
              <SectionTitle hint="mode remote">Serveur</SectionTitle>
              <BlurFade delay={0.15}>
                <div className="mx-5">
                  <ServerConnection variant="mobile" />
                </div>
              </BlurFade>
            </>
          ) : null}

          <BlurFade delay={0.15}>
            <div className="mt-6 px-5 text-center">
              <p className="text-[11px] font-semibold text-ink-muted">
                <AnimatedGradientText>{brand}</AnimatedGradientText> · v{APP_VERSION}
                {import.meta.env.VITE_DISTRIBUTION === "1" ? null : " · design preview"}
              </p>
              {import.meta.env.VITE_DISTRIBUTION === "1" ? null : (
                <a
                  href="?desktop"
                  className="focus-ring mt-2 flex min-h-11 items-center justify-center rounded-full text-[11.5px] font-bold text-accent-ink transition-colors hover:bg-accent-soft"
                >
                  Voir la maquette PC →
                </a>
              )}
            </div>
          </BlurFade>
        </>
      ) : null}

      <CategoryManagerSheet
        open={categoriesOpen}
        onClose={() => setCategoriesOpen(false)}
        onRetriage={() => triageMails(mails, true)}
      />
      </div>
    </div>
  );
}

const MOBILE_FIELD =
  "focus-ring h-11 w-full rounded-xl border border-line bg-surface px-3 text-[13px] font-medium text-ink placeholder:font-medium placeholder:text-ink-muted";

const failureText = (failure: unknown): string =>
  failure instanceof Error ? failure.message : typeof failure === "string" ? failure : "échec inconnu";

const MOBILE_LABEL = "text-[10.5px] font-bold tracking-[0.16em] text-ink-muted uppercase";

const clampRollingDays = (value: string): number => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return 1;
  return Math.min(90, Math.max(1, Math.round(parsed)));
};

const UPDATE_TONES: Record<UpdateTone, string> = {
  neutral: "bg-surface-2 text-ink-muted",
  accent: "bg-accent-soft text-accent-ink",
  green: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300",
  amber: "bg-amber-500/14 text-amber-700 dark:text-amber-300",
  rose: "bg-rose-500/12 text-rose-700 dark:text-rose-300",
};

function Row({
  icon,
  label,
  hint,
  children,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  hint: string;
  children: React.ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="focus-row flex w-full items-center gap-3 px-3.5 py-3 transition-colors hover:bg-surface-2/70"
    >
      <span className="grid size-8 shrink-0 place-items-center rounded-xl bg-surface-2 text-ink-soft">{icon}</span>
      <span className="min-w-0 flex-1 text-left leading-tight">
        <bdi className="block text-[12.5px] font-bold wrap-anywhere text-ink">{label}</bdi>
        <bdi className="block text-[12px] font-medium wrap-anywhere text-ink-muted">{hint}</bdi>
      </span>
      {children}
    </button>
  );
}
