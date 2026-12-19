import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  Loader2,
  Mail as MailIcon,
  PlugZap,
  Radar,
  Server,
  Sparkles,
  Users,
} from "lucide-react";
import { ApiError, errorText, mailApi, waitForOAuthSession } from "@/lib/api";
import type { ApiFolder, DiscoverySource, Encryption, NewAccount, OAuthStartInput } from "@/lib/api";
import { accountSlug } from "@/lib/mail-backend";
import { descendantPaths } from "@/lib/folder-tree";
import { isTauriShell, openExternal } from "@/lib/open-external";
import { inTauriShell, isRemote, remoteServerUrl } from "@/lib/connection";
import { ServerConnection } from "@/components/server-connection";
import { OAuthGuide } from "@/components/oauth-guide";
import { useFolderTree, type FolderTreeRow } from "@/components/folder-tree";
import { useMailStore } from "@/lib/store";
import {
  CONTACTS_HINT,
  DEFAULT_PERIMETER,
  perimeterOf,
  usePrefs,
  type AccountPerimeter,
} from "@/lib/prefs";
import { SwitchTrack, ToggleRow } from "@/components/ui/primitives";
import { cn } from "@/lib/utils";
import { IconButton } from "@/components/ui/primitives";
import { BlurFade } from "@/components/ui/blur-fade";
import { ShimmerButton } from "@/components/ui/shimmer-button";

const ENCRYPTIONS: { value: Encryption; label: string; imap: number; smtp: number }[] = [
  { value: "tls", label: "TLS · 993 / 465", imap: 993, smtp: 465 },
  { value: "start_tls", label: "STARTTLS · 143 / 587", imap: 143, smtp: 587 },
];

const FIELD =
  "focus-ring h-11 w-full rounded-xl border border-line bg-surface px-3 text-[13px] font-medium text-ink placeholder:font-medium placeholder:text-ink-muted";
const LABEL = "text-[10.5px] font-bold tracking-[0.16em] text-ink-muted uppercase";

const portsOf = (value: Encryption) =>
  ENCRYPTIONS.find((entry) => entry.value === value) ?? ENCRYPTIONS[0];

export type OAuthProvider = "google" | "microsoft" | "custom";

type OAuthEnv = Pick<
  ImportMetaEnv,
  | "VITE_OAUTH_CLIENT_ID"
  | "VITE_MICROSOFT_CLIENT_ID"
  | "VITE_GOOGLE_CLIENT_ID"
  | "VITE_GOOGLE_CLIENT_SECRET"
>;

const OAUTH_PROVIDERS: { value: OAuthProvider; label: string }[] = [
  { value: "google", label: "Google" },
  { value: "microsoft", label: "Microsoft" },
];

/** Le client Google embarqué (« Application de bureau ») refuse les redirections HTTPS : loopback HTTP uniquement. */
export function isLoopbackRedirect(uri: string): boolean {
  try {
    const parsed = new URL(uri);
    if (parsed.protocol !== "http:") return false;
    return (
      parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "localhost" ||
      parsed.hostname === "[::1]" ||
      parsed.hostname === "::1"
    );
  } catch {
    return false;
  }
}

export function builtInClientId(
  provider: OAuthProvider,
  env: OAuthEnv = import.meta.env,
  loopback = true,
): string {
  if (provider === "google") return loopback ? (env.VITE_GOOGLE_CLIENT_ID ?? "") : "";
  if (provider === "microsoft") {
    return env.VITE_OAUTH_CLIENT_ID ?? env.VITE_MICROSOFT_CLIENT_ID ?? "";
  }
  return "";
}

export function resolveClientId(
  provider: OAuthProvider,
  manualClientId: string,
  env: OAuthEnv = import.meta.env,
  loopback = true,
): string {
  return manualClientId.trim() || builtInClientId(provider, env, loopback);
}

export function builtInClientSecret(
  provider: OAuthProvider,
  env: OAuthEnv = import.meta.env,
  loopback = true,
): string {
  if (provider === "google") return loopback ? (env.VITE_GOOGLE_CLIENT_SECRET ?? "") : "";
  return "";
}

export function resolveClientSecret(
  provider: OAuthProvider,
  manualSecret: string,
  env: OAuthEnv = import.meta.env,
  loopback = true,
): string {
  return manualSecret.trim() || builtInClientSecret(provider, env, loopback);
}

const ORIGIN_LABEL: Record<DiscoverySource, string> = {
  ispdb: "base Thunderbird",
  autoconfig: "configuration du domaine",
  well_known: "configuration du domaine",
  dns_srv: "enregistrement DNS (SRV)",
  mx: "hébergeur détecté (MX)",
  guess: "détection par sondage",
};

const failureText = (failure: unknown) =>
  failure instanceof ApiError ? `${failure.kind} · ${failure.message}` : errorText(failure);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const clockText = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;

type DeviceCode = { userCode: string; verificationUri: string; expiresAt: number };

type ProviderPresetId = "gmail" | "microsoft" | "ovh" | "icloud" | "other";

interface ProviderPreset {
  id: ProviderPresetId;
  name: string;
  subtitle: string;
  label?: string;
  imapHost?: string;
  imapPort?: number;
  imapEncryption?: Encryption;
  smtpHost?: string;
  smtpPort?: number;
  smtpEncryption?: Encryption;
  authHint: "google" | "microsoft" | "password";
  note?: string;
}

const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: "gmail",
    name: "Google / Gmail",
    subtitle: "Connexion OAuth2",
    label: "Gmail",
    imapHost: "imap.gmail.com",
    imapPort: 993,
    imapEncryption: "tls",
    smtpHost: "smtp.gmail.com",
    smtpPort: 465,
    smtpEncryption: "tls",
    authHint: "google",
  },
  {
    id: "microsoft",
    name: "Outlook / M365",
    subtitle: "Outlook.com & Exchange Online",
    label: "Outlook",
    imapHost: "outlook.office365.com",
    imapPort: 993,
    imapEncryption: "tls",
    smtpHost: "smtp.office365.com",
    smtpPort: 587,
    smtpEncryption: "start_tls",
    authHint: "microsoft",
  },
  {
    id: "ovh",
    name: "OVHcloud",
    subtitle: "Email Pro (proX) · MX Plan",
    label: "OVH",
    authHint: "password",
    note: "OVHcloud utilise proX.mail.ovh.net (SMTP 587 STARTTLS) pour Email Pro / Exchange, ou ssl0.ovh.net pour MX Plan. Saisis ton adresse puis clique sur « Détecter les serveurs ».",
  },
  {
    id: "icloud",
    name: "iCloud Mail",
    subtitle: "Mot de passe d'application",
    label: "iCloud",
    imapHost: "imap.mail.me.com",
    imapPort: 993,
    imapEncryption: "tls",
    smtpHost: "smtp.mail.me.com",
    smtpPort: 587,
    smtpEncryption: "start_tls",
    authHint: "password",
    note: "Apple impose un mot de passe d'application (à générer sur account.apple.com → Sécurité).",
  },
  {
    id: "other",
    name: "Autre / IMAP",
    subtitle: "Détection auto ou manuel",
    authHint: "password",
  },
];

const OAUTH_DEFAULTS: Record<"google" | "microsoft", {
  imap: { host: string; port: number; encryption: Encryption };
  smtp: { host: string; port: number; encryption: Encryption };
}> = {
  google: {
    imap: { host: "imap.gmail.com", port: 993, encryption: "tls" },
    smtp: { host: "smtp.gmail.com", port: 465, encryption: "tls" },
  },
  microsoft: {
    imap: { host: "outlook.office365.com", port: 993, encryption: "tls" },
    smtp: { host: "smtp.office365.com", port: 587, encryption: "start_tls" },
  },
};

function defaultLabelFromEmail(address: string): string {
  const domain = address.trim().split("@")[1] ?? "";
  if (!domain) return address.trim();
  const base = domain.split(".")[0] ?? domain;
  return base ? base.charAt(0).toUpperCase() + base.slice(1) : domain;
}

export function ConnectScreen({
  onClose,
  variant = "mobile",
  initialScreen = "account",
}: {
  onClose?: () => void;
  variant?: "mobile" | "desktop";
  initialScreen?: "account" | "server";
}) {
  const desktop = variant === "desktop";
  const { createAccount, useDemo, phase, refreshMailbox } = useMailStore();
  const { setAccountPerimeter, aiTasks, setAiTasks } = usePrefs();
  const [perimeter, setPerimeter] = useState<AccountPerimeter>({ ...DEFAULT_PERIMETER });
  const [aiEnabled, setAiEnabled] = useState(true);
  const [preset, setPreset] = useState<ProviderPresetId | null>(null);
  const [serversOpen, setServersOpen] = useState(true);
  const [label, setLabel] = useState("");
  const [email, setEmail] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [imapHost, setImapHost] = useState("");
  const [imapPort, setImapPort] = useState(String(ENCRYPTIONS[0].imap));
  const [imapEncryption, setImapEncryption] = useState<Encryption>(ENCRYPTIONS[0].value);
  const [smtpHost, setSmtpHost] = useState("");
  const [smtpPort, setSmtpPort] = useState(String(ENCRYPTIONS[0].smtp));
  const [smtpEncryption, setSmtpEncryption] = useState<Encryption>(ENCRYPTIONS[0].value);
  const [busy, setBusy] = useState(false);
  const [screen, setScreen] = useState<"account" | "server">(initialScreen);
  const [step, setStep] = useState<"form" | "folders">("form");
  const [draft, setDraft] = useState<NewAccount | null>(null);
  const [oauthAccount, setOauthAccount] = useState<{
    id: string;
    email: string;
    label: string;
  } | null>(null);
  const [folders, setFolders] = useState<ApiFolder[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const rows = useFolderTree(folders);

  const [error, setError] = useState<string | null>(null);
  const [discovering, setDiscovering] = useState(false);
  const [manualClientIds, setManualClientIds] = useState<Record<OAuthProvider, string>>({
    google: "",
    microsoft: "",
    custom: "",
  });
  const [manualClientSecrets, setManualClientSecrets] = useState<Record<OAuthProvider, string>>({
    google: "",
    microsoft: "",
    custom: "",
  });
  const [oauthBusy, setOauthBusy] = useState<string | null>(null);
  const [oauthError, setOauthError] = useState<string | null>(null);
  const [pendingUrl, setPendingUrl] = useState<string | null>(null);
  const [device, setDevice] = useState<DeviceCode | null>(null);
  const [deviceRemaining, setDeviceRemaining] = useState(0);
  const [deviceCopied, setDeviceCopied] = useState(false);
  const deviceRun = useRef(0);
  const previewAbortRef = useRef<AbortController | null>(null);
  const [connected, setConnected] = useState(false);
  const [serverOAuthProviders, setServerOAuthProviders] = useState<string[]>([]);
  const [redirectUri, setRedirectUri] = useState(() => {
    if (isTauriShell()) {
      const remote = isRemote() ? remoteServerUrl()?.replace(/\/+$/, "") : null;
      return remote ? `${remote}/api/oauth/callback` : "http://127.0.0.1:8790/api/oauth/callback";
    }
    return `${window.location.origin}/api/oauth/callback`;
  });

  useEffect(() => {
    let cancelled = false;
    mailApi
      .health()
      .then((health) => {
        if (cancelled) return;
        if (health.public_url) {
          setRedirectUri(`${health.public_url.replace(/\/+$/, "")}/api/oauth/callback`);
        }
        if (Array.isArray(health.oauth_providers)) {
          setServerOAuthProviders(health.oauth_providers);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);
  const [discovery, setDiscovery] = useState<{ tone: "ok" | "none"; text: string } | null>(null);

  useEffect(
    () => () => {
      deviceRun.current += 1;
      previewAbortRef.current?.abort();
      previewAbortRef.current = null;
    },
    [],
  );

  useEffect(() => {
    if (!device) return;
    const tick = () =>
      setDeviceRemaining(Math.max(0, Math.ceil((device.expiresAt - Date.now()) / 1000)));
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [device]);

  const cancelPreview = () => {
    previewAbortRef.current?.abort();
    previewAbortRef.current = null;
    setBusy(false);
  };

  const resetFormError = () => {
    if (error) setError(null);
    if (previewAbortRef.current) cancelPreview();
  };

  const selectPreset = (item: ProviderPreset) => {
    setPreset(item.id);
    setOauthError(null);
    resetFormError();
    if (item.label) setLabel((current) => current.trim() || item.label!);
    if (item.imapHost && item.smtpHost) {
      setImapHost(item.imapHost);
      setImapPort(String(item.imapPort ?? 993));
      setImapEncryption(item.imapEncryption ?? "tls");
      setSmtpHost(item.smtpHost);
      setSmtpPort(String(item.smtpPort ?? 465));
      setSmtpEncryption(item.smtpEncryption ?? "tls");
      setDiscovery({ tone: "ok", text: `Serveurs ${item.name} préconfigurés` });
      setServersOpen(false);
    } else {
      setServersOpen(true);
      if (item.id === "ovh" && email.trim().includes("@")) {
        void applyDiscovery();
      }
    }
  };

  const applyDiscovery = async () => {
    const address = email.trim();
    if (discovering || !address.includes("@")) return;
    setDiscovering(true);
    setDiscovery(null);
    resetFormError();
    try {
      const found = await mailApi.discover(address);
      const incoming = found.incoming;
      const outgoing = found.outgoing;
      if (!found.found || !incoming || !outgoing) {
        setServersOpen(true);
        setDiscovery({
          tone: "none",
          text:
            found.reason ??
            "Aucune configuration publiée pour ce domaine : saisis les serveurs à la main.",
        });
        return;
      }
      const detectedName = found.display_name || found.provider;
      const name = detectedName || "Configuration trouvée";
      setLabel((current) => current.trim() || detectedName || defaultLabelFromEmail(address));
      setUsername((current) => current.trim() || incoming.username || address);
      setImapHost(incoming.host);
      setImapPort(String(incoming.port));
      setImapEncryption(incoming.encryption);
      setSmtpHost(outgoing.host);
      setSmtpPort(String(outgoing.port));
      setSmtpEncryption(outgoing.encryption);
      if (incoming.host.includes("gmail.com")) setPreset("gmail");
      else if (incoming.host.includes("office365.com") || incoming.host.includes("outlook.com")) {
        setPreset("microsoft");
      } else if (incoming.host.includes("ovh.net")) {
        setPreset("ovh");
      } else if (incoming.host.includes("mail.me.com")) {
        setPreset("icloud");
      }
      setServersOpen(false);
      setDiscovery({
        tone: "ok",
        text: `${name} · ${found.source ? ORIGIN_LABEL[found.source] : "détection"}`,
      });
    } catch (failure: unknown) {
      setServersOpen(true);
      setDiscovery({ tone: "none", text: errorText(failure) });
    } finally {
      setDiscovering(false);
    }
  };

  const changeImapEncryption = (value: Encryption) => {
    resetFormError();
    setImapEncryption(value);
    setImapPort(String(portsOf(value).imap));
  };

  const changeSmtpEncryption = (value: Encryption) => {
    resetFormError();
    setSmtpEncryption(value);
    setSmtpPort(String(portsOf(value).smtp));
  };

  const loopbackRedirect = isLoopbackRedirect(redirectUri);
  const hasReadyClient = (provider: OAuthProvider) =>
    Boolean(builtInClientId(provider, import.meta.env, loopbackRedirect)) ||
    serverOAuthProviders.includes(provider);
  const manualProviders = OAUTH_PROVIDERS.filter((entry) => !hasReadyClient(entry.value));
  const embeddedNames = OAUTH_PROVIDERS.filter((entry) => hasReadyClient(entry.value))
    .map((entry) => entry.label)
    .join(" et ");
  const manualNames = manualProviders.map((entry) => entry.label).join(" et ");

  const oauthProblem = (provider: OAuthProvider) => {
    if (!email.trim().includes("@")) return "Renseigne d'abord l'adresse e-mail.";
    if (provider === "custom" && (!imapHost.trim() || !smtpHost.trim())) {
      return "Renseigne d'abord les serveurs (bouton « Détecter les serveurs » sous l'adresse).";
    }
    return null;
  };

  const oauthInput = (provider: OAuthProvider): OAuthStartInput => {
    const address = email.trim();
    const defaults = provider === "google" || provider === "microsoft" ? OAUTH_DEFAULTS[provider] : null;
    const resolvedImap = imapHost.trim()
      ? { host: imapHost.trim(), port: Number(imapPort), encryption: imapEncryption }
      : (defaults?.imap ?? { host: "", port: Number(imapPort), encryption: imapEncryption });
    const resolvedSmtp = smtpHost.trim()
      ? { host: smtpHost.trim(), port: Number(smtpPort), encryption: smtpEncryption }
      : (defaults?.smtp ?? { host: "", port: Number(smtpPort), encryption: smtpEncryption });
    if (!imapHost.trim() && defaults) {
      setImapHost(defaults.imap.host);
      setImapPort(String(defaults.imap.port));
      setImapEncryption(defaults.imap.encryption);
    }
    if (!smtpHost.trim() && defaults) {
      setSmtpHost(defaults.smtp.host);
      setSmtpPort(String(defaults.smtp.port));
      setSmtpEncryption(defaults.smtp.encryption);
    }
    return {
      provider,
      email: address,
      label: label.trim() || address,
      id: accountSlug(address),
      imap: resolvedImap,
      smtp: resolvedSmtp,
      client_id:
        resolveClientId(provider, manualClientIds[provider], import.meta.env, loopbackRedirect) ||
        undefined,
      client_secret:
        resolveClientSecret(
          provider,
          manualClientSecrets[provider],
          import.meta.env,
          loopbackRedirect,
        ) || undefined,
    };
  };

  const enterOAuthConfigure = async (accountId: string) => {
    const address = email.trim();
    const found = await mailApi.folders(accountId).catch(() => [] as ApiFolder[]);
    setDraft(null);
    setOauthAccount({ id: accountId, email: address, label: label.trim() || address });
    setPerimeter({ ...DEFAULT_PERIMETER });
    setAiEnabled(true);
    setFolders(found);
    setSelected(found.map((folder) => folder.path));
    setError(null);
    setStep("folders");
  };

  const applyAccountSetup = async (accountId: string, isOAuth: boolean) => {
    setAccountPerimeter(accountId, perimeterOf({ [accountId]: perimeter }, accountId));
    if (!aiEnabled) {
      if (!aiTasks.excludedAccounts.includes(accountId)) {
        setAiTasks({ excludedAccounts: [...aiTasks.excludedAccounts, accountId] });
      }
      await mailApi.setAiFolders(accountId, []).catch(() => {});
    } else if (aiTasks.excludedAccounts.includes(accountId)) {
      setAiTasks({
        excludedAccounts: aiTasks.excludedAccounts.filter((entry) => entry !== accountId),
      });
    }
    if (!isOAuth && perimeter.contacts) {
      void mailApi.syncCarddav(accountId).catch(() => {});
    }
  };

  const startOAuth = async (provider: OAuthProvider) => {
    const problem = oauthProblem(provider);
    if (problem) {
      setOauthError(problem);
      return;
    }
    const tab = isTauriShell() ? null : window.open("", "_blank");
    setOauthBusy(provider);
    setOauthError(null);
    setPendingUrl(null);
    try {
      const started = await mailApi.oauthStart(oauthInput(provider));
      if (tab) {
        tab.location.replace(started.auth_url);
      } else {
        openExternal(started.auth_url);
      }
      setPendingUrl(started.auth_url);
      const outcome = await waitForOAuthSession(started.session);
      if (outcome.status === "done") {
        setPendingUrl(null);
        await enterOAuthConfigure(outcome.account_id ?? accountSlug(email.trim()));
        return;
      }
      tab?.close();
      setPendingUrl(null);
      setOauthError(outcome.error ?? "Connexion OAuth2 interrompue.");
    } catch (failure: unknown) {
      tab?.close();
      setPendingUrl(null);
      setOauthError(errorText(failure));
    } finally {
      setOauthBusy(null);
    }
  };

  const stopDeviceFlow = () => {
    deviceRun.current += 1;
    setDevice(null);
    setDeviceRemaining(0);
    setOauthBusy(null);
  };

  const copyDeviceCode = () => {
    if (!device) return;
    navigator.clipboard?.writeText(device.userCode).then(
      () => {
        setDeviceCopied(true);
        window.setTimeout(() => setDeviceCopied(false), 2000);
      },
      () => setDeviceCopied(false),
    );
  };

  const startDeviceOAuth = async () => {
    const problem = oauthProblem("microsoft");
    if (problem) {
      setOauthError(problem);
      return;
    }
    const run = ++deviceRun.current;
    const current = () => deviceRun.current === run;
    setOauthBusy("microsoft");
    setOauthError(null);
    setPendingUrl(null);
    setDevice(null);
    setDeviceCopied(false);
    try {
      const started = await mailApi.oauthDeviceStart(oauthInput("microsoft"));
      if (!current()) return;
      const expiresAt = Date.now() + started.expires_in * 1000;
      setDevice({
        userCode: started.user_code,
        verificationUri: started.verification_uri,
        expiresAt,
      });
      for (;;) {
        await sleep(started.interval * 1000);
        if (!current()) return;
        if (Date.now() > expiresAt) throw new Error("Code expiré · relance la connexion Microsoft");
        const status = await mailApi.oauthDevicePoll(started.session);
        if (!current()) return;
        if (status.status === "pending") continue;
        if (status.status !== "done") {
          throw new Error(status.error?.trim() || "Connexion Microsoft refusée");
        }
        setDevice(null);
        await enterOAuthConfigure(status.account_id ?? accountSlug(email.trim()));
        return;
      }
    } catch (failure: unknown) {
      if (!current()) return;
      setDevice(null);
      setOauthError(errorText(failure));
    } finally {
      if (current()) setOauthBusy(null);
    }
  };

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const address = email.trim();
    const input: NewAccount = {
      id: accountSlug(address),
      label: label.trim() || defaultLabelFromEmail(address),
      email: address,
      username: username.trim() || address,
      imap: { host: imapHost.trim(), port: Number(imapPort), encryption: imapEncryption },
      smtp: { host: smtpHost.trim(), port: Number(smtpPort), encryption: smtpEncryption },
      auth: { kind: "password", password },
    };
    const controller = new AbortController();
    previewAbortRef.current = controller;
    setBusy(true);
    setError(null);
    try {
      const found = await mailApi.previewFolders(input, controller.signal);
      if (controller.signal.aborted) return;
      setOauthAccount(null);
      setDraft(input);
      setPerimeter({ ...DEFAULT_PERIMETER });
      setAiEnabled(true);
      setFolders(found);
      setSelected(found.map((folder) => folder.path));
      setStep("folders");
    } catch (failure: unknown) {
      if (controller.signal.aborted || (failure instanceof ApiError && failure.kind === "aborted")) {
        return;
      }
      setServersOpen(true);
      setError(failureText(failure));
    } finally {
      if (previewAbortRef.current === controller) {
        previewAbortRef.current = null;
        setBusy(false);
      }
    }
  };

  const connect = async () => {
    if ((!draft && !oauthAccount) || busy) return;
    setBusy(true);
    setError(null);
    try {
      if (draft) {
        const accountId = await createAccount({
          ...draft,
          synced_folders: perimeter.mails ? selected : [],
        });
        await applyAccountSetup(accountId, false);
        setConnected(true);
        await sleep(800);
        onClose?.();
        return;
      }
      if (oauthAccount) {
        if (folders.length > 0 || !perimeter.mails) {
          await mailApi
            .setSyncFolders(oauthAccount.id, perimeter.mails ? selected : [])
            .catch(() => {});
        }
        await applyAccountSetup(oauthAccount.id, true);
        setConnected(true);
        await sleep(1200);
        await refreshMailbox();
        onClose?.();
      }
    } catch (failure: unknown) {
      setError(failureText(failure));
    } finally {
      setBusy(false);
    }
  };

  const toggleFolder = (row: FolderTreeRow<ApiFolder>) => {
    const affected = [row.node.path, ...descendantPaths(row.node)].filter((path) =>
      folders.some((folder) => folder.path === path),
    );
    setSelected((current) =>
      affected.every((path) => current.includes(path))
        ? current.filter((path) => !affected.includes(path))
        : [...new Set([...current, ...affected])],
    );
  };

  const errorBlock = error ? (
    <div
      role="alert"
      className="mt-4 rounded-xl border border-rose-500/30 bg-rose-50 px-4 py-3 text-[12px] leading-relaxed font-semibold break-words text-rose-700 dark:bg-rose-950/40 dark:text-rose-300"
    >
      {error}
    </div>
  ) : null;

  if (connected) {
    return (
      <div
        className={cn(
          "relative bg-canvas",
          desktop ? "grid h-full w-full place-items-center" : "flex h-full flex-col items-center justify-center px-6",
        )}
      >
        <div className="relative flex flex-col items-center text-center">
          <span className="grid size-14 place-items-center rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
            <CheckCircle2 className="size-7" strokeWidth={2.4} />
          </span>
          <h1 className="mt-4 text-[21px] leading-tight font-extrabold tracking-[-0.035em] text-ink">
            Authentification réussie
          </h1>
          <p className="mt-1 text-[12.5px] font-bold text-ink-soft">{label.trim() || email}</p>
          <p className="mt-3 inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-ink-muted">
            <Loader2 className="size-3.5 animate-spin" />
            Ouverture de la boîte…
          </p>
        </div>
      </div>
    );
  }

  return (
    <div
      className={cn(
        "relative bg-canvas",
        desktop ? "h-full w-full overflow-y-auto" : "flex h-full flex-col",
      )}
    >

      <header
        className={cn(
          "relative flex shrink-0 items-center gap-2",
          desktop ? "mx-auto w-full max-w-[780px] px-10 pt-9 pb-2" : "px-3 pt-3 pb-1",
        )}
      >
        {onClose && (
          <IconButton aria-label="Fermer la connexion de compte" onClick={onClose}>
            <ArrowLeft className="size-4.5" />
          </IconButton>
        )}
        <div className="min-w-0 flex-1">
          <p className="text-[10.5px] font-bold tracking-[0.18em] text-ink-muted uppercase">Connexion</p>
          <h1
            className={cn(
              "mt-0.5 leading-tight font-extrabold tracking-[-0.035em] text-ink",
              desktop ? "text-[27px]" : "text-[21px]",
            )}
          >
            {screen === "server"
              ? "Serveur Lavande"
              : step === "folders"
                ? "Configurer le compte"
                : "Ajouter un compte"}
          </h1>
        </div>
      </header>

      {screen === "account" ? (
        <ol
          aria-label="Étapes d'ajout du compte"
          className={cn(
            "relative flex shrink-0 items-center gap-2 text-[11px] font-bold",
            desktop ? "mx-auto w-full max-w-[780px] px-10 pb-2" : "px-5 pb-1.5",
          )}
        >
          {[
            {
              num: 1,
              text: "Adresse",
              active: step === "form" && !(email.trim().includes("@") && Boolean(imapHost.trim())),
              done: step === "folders" || (email.trim().includes("@") && Boolean(imapHost.trim())),
            },
            {
              num: 2,
              text: "Connexion",
              active: step === "form" && email.trim().includes("@") && Boolean(imapHost.trim()),
              done: step === "folders",
            },
            { num: 3, text: "Dossiers & réglages", active: step === "folders", done: false },
          ].map((item, idx) => (
            <li key={item.num} className="flex items-center gap-1.5">
              {idx > 0 ? <span aria-hidden="true" className="h-px w-4 bg-line" /> : null}
              <span
                className={cn(
                  "grid size-5 shrink-0 place-items-center rounded-full text-[10px] font-extrabold tabular-nums",
                  item.done
                    ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                    : item.active
                      ? "bg-accent text-accent-contrast"
                      : "bg-surface-2 text-ink-muted",
                )}
              >
                {item.done ? <Check className="size-3" strokeWidth={3} /> : item.num}
              </span>
              <span className={cn(item.active ? "text-ink" : "text-ink-muted")}>{item.text}</span>
            </li>
          ))}
        </ol>
      ) : null}

      {inTauriShell() && step === "form" ? (
        <div
          className={cn(
            "relative flex shrink-0 gap-1",
            desktop ? "mx-auto w-full max-w-[780px] px-10 pb-1" : "px-3 pb-1",
          )}
        >
          <button
            type="button"
            aria-pressed={screen === "account"}
            onClick={() => setScreen("account")}
            className={cn(
              "focus-ring inline-flex min-h-9 flex-1 items-center justify-center gap-1.5 rounded-full text-[11.5px] font-bold transition-colors",
              screen === "account"
                ? "bg-accent-soft text-accent-ink"
                : "text-ink-soft hover:bg-surface-2 hover:text-ink",
            )}
          >
            <MailIcon className="size-3.5" />
            Boîte mail
          </button>
          <button
            type="button"
            aria-pressed={screen === "server"}
            onClick={() => setScreen("server")}
            className={cn(
              "focus-ring inline-flex min-h-9 flex-1 items-center justify-center gap-1.5 rounded-full text-[11.5px] font-bold transition-colors",
              screen === "server"
                ? "bg-accent-soft text-accent-ink"
                : "text-ink-soft hover:bg-surface-2 hover:text-ink",
            )}
          >
            <Server className="size-3.5" />
            Serveur Lavande
          </button>
        </div>
      ) : null}

      {screen === "server" ? (
        <div
          className={cn(
            "relative min-h-0 flex-1 overflow-y-auto no-scrollbar",
            desktop ? "mx-auto w-full max-w-[780px] px-10 pt-3 pb-12" : "px-5 pt-2 pb-8",
          )}
        >
          <BlurFade yOffset={8}>
            <p className="text-[11.5px] leading-relaxed font-medium text-ink-muted">
              Appaire ce poste à un serveur Lavande existant : comptes, planification et
              préférences viendront du serveur, sans boîte mail à ajouter ici.
            </p>
          </BlurFade>
          <div className="mt-4">
            <ServerConnection variant={variant} />
          </div>
        </div>
      ) : step === "folders" && (draft || oauthAccount) ? (
        <div
          className={cn(
            "relative min-h-0 flex-1 overflow-y-auto no-scrollbar",
            desktop ? "mx-auto w-full max-w-[780px] px-10 pt-3 pb-12" : "px-5 pt-2 pb-8",
          )}
        >
          <BlurFade yOffset={8}>
            <p className="text-[11.5px] leading-relaxed font-medium text-ink-muted">
              {(draft ?? oauthAccount)!.email} · Choisis ce que Lavande synchronise et analyse sur
              cette boîte : tout reste modifiable ensuite dans les réglages.
            </p>
          </BlurFade>

          <BlurFade delay={0.04}>
            <p className="mt-4 mb-1.5 text-[10.5px] font-bold tracking-[0.16em] text-ink-muted uppercase">
              Périmètre de synchronisation
            </p>
            <div className="divide-y divide-line/80 overflow-hidden rounded-2xl border border-line bg-surface">
              <ToggleRow
                icon={<MailIcon className="size-4" />}
                label="Mails"
                hint="Relève la boîte, les dossiers et le fil en direct"
                checked={perimeter.mails}
                onChange={(value) => setPerimeter((current) => ({ ...current, mails: value }))}
              />
              <ToggleRow
                icon={<CalendarDays className="size-4" />}
                label="Agenda"
                hint="Affiche et relit les calendriers du compte (Google, CalDAV rattaché)"
                checked={perimeter.calendar}
                onChange={(value) => setPerimeter((current) => ({ ...current, calendar: value }))}
              />
              {oauthAccount ? (
                <div aria-disabled="true" className="flex w-full items-center gap-3 px-3.5 py-3 opacity-60">
                  <span className="grid size-8 shrink-0 place-items-center rounded-xl bg-surface-2 text-ink-soft">
                    <Users className="size-4" />
                  </span>
                  <span className="min-w-0 flex-1 leading-tight">
                    <span className="block text-[12.5px] font-bold text-ink">Contacts</span>
                    <span className="block text-[11px] font-medium text-ink-muted">
                      Synchronisation CardDAV disponible sur les comptes mot de passe
                    </span>
                  </span>
                  <SwitchTrack checked={false} />
                </div>
              ) : (
                <ToggleRow
                  icon={<Users className="size-4" />}
                  label="Contacts"
                  hint={CONTACTS_HINT}
                  checked={perimeter.contacts}
                  onChange={(value) => setPerimeter((current) => ({ ...current, contacts: value }))}
                />
              )}
            </div>
          </BlurFade>

          <BlurFade delay={0.06}>
            <p className="mt-5 mb-1.5 text-[10.5px] font-bold tracking-[0.16em] text-ink-muted uppercase">
              Intelligence artificielle
            </p>
            <div className="overflow-hidden rounded-2xl border border-line bg-surface">
              <ToggleRow
                icon={<Sparkles className="size-4" />}
                label="Utiliser l'IA sur ce compte"
                hint="Résumé, triage et suggestions de tâches ou rendez-vous sur cette boîte"
                checked={aiEnabled}
                onChange={setAiEnabled}
              />
            </div>
          </BlurFade>

          {perimeter.mails ? (
            <BlurFade delay={0.08}>
              <p className="mt-5 mb-1.5 text-[10.5px] font-bold tracking-[0.16em] text-ink-muted uppercase">
                Dossiers affichés
              </p>
              {folders.length > 0 ? (
                <>
                  <div className="rounded-2xl border border-line bg-surface p-1.5">
                    {rows.map((row) => (
                      <div key={row.node.path} className="flex items-center">
                        {row.hasChildren ? (
                          <button
                            type="button"
                            onClick={row.toggle}
                            aria-expanded={row.expanded}
                            aria-label={`${row.expanded ? "Replier" : "Déplier"} ${row.node.name}`}
                            className="focus-ring grid size-7 shrink-0 place-items-center rounded-lg text-ink-muted transition-colors hover:bg-surface-2 hover:text-ink"
                          >
                            <ChevronRight
                              className={cn("size-3.5 transition-transform", row.expanded && "rotate-90")}
                            />
                          </button>
                        ) : (
                          <span className="size-7 shrink-0" />
                        )}
                        <div
                          className="min-w-0 flex-1"
                          style={row.depth ? { paddingLeft: row.depth * 14 } : undefined}
                        >
                          {row.node.item ? (
                            <label className="flex min-h-9 cursor-pointer items-center gap-2 rounded-xl px-1.5 text-[12.5px] font-semibold text-ink transition-colors hover:bg-surface-2">
                              <input
                                type="checkbox"
                                className="size-3.5 shrink-0 accent-[var(--accent)]"
                                checked={selected.includes(row.node.path)}
                                onChange={() => toggleFolder(row)}
                                aria-label={`Synchroniser ${row.node.name}`}
                              />
                              <span className="min-w-0 flex-1 truncate">{row.node.name}</span>
                            </label>
                          ) : (
                            <span className="block truncate px-1.5 py-1.5 text-[12.5px] font-semibold text-ink-muted">
                              {row.node.name}
                            </span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                  <p className="mt-2 px-1 text-[11px] font-bold text-ink-muted tabular-nums">
                    {selected.length} dossier{selected.length > 1 ? "s" : ""} à synchroniser
                  </p>
                </>
              ) : (
                <p className="rounded-2xl border border-line bg-surface px-3.5 py-3 text-[11.5px] font-medium text-ink-muted">
                  Les dossiers principaux seront synchronisés automatiquement.
                </p>
              )}
            </BlurFade>
          ) : null}

          {errorBlock}

          <div className={cn("mt-5 flex gap-2", desktop ? "flex-row items-center" : "flex-col")}>
            <ShimmerButton
              type="button"
              onClick={() => void connect()}
              disabled={busy}
              shimmerDuration={4}
              className={desktop ? "w-[260px]" : "w-full"}
            >
              {busy ? <Loader2 className="size-4 animate-spin" /> : <PlugZap className="size-4" />}
              {busy
                ? "Connexion en cours…"
                : oauthAccount
                  ? "Terminer la configuration"
                  : "Connecter le compte"}
            </ShimmerButton>
            {draft ? (
              <button
                type="button"
                onClick={() => {
                  setStep("form");
                  setError(null);
                }}
                disabled={busy}
                className="focus-ring inline-flex min-h-11 items-center justify-center gap-2 rounded-full px-4 text-[11.5px] font-bold text-ink-soft transition-colors hover:bg-surface-2 hover:text-ink disabled:opacity-50"
              >
                <ArrowLeft className="size-3.5" />
                Revenir au formulaire
              </button>
            ) : null}
          </div>
        </div>
      ) : (
        <form
          onSubmit={submit}
          className={cn(
            "relative min-h-0 flex-1 overflow-y-auto no-scrollbar",
            desktop ? "mx-auto w-full max-w-[780px] px-10 pt-3 pb-12" : "px-5 pt-2 pb-8",
          )}
        >
          <BlurFade yOffset={8}>
            {isRemote() && phase === "empty" ? (
              <p className="mb-3 rounded-xl bg-accent-soft px-3 py-2 text-[11.5px] leading-relaxed font-semibold text-accent-ink">
                Ce poste est connecté à {remoteServerUrl()} mais le serveur ne porte encore
                aucun compte mail. Ajoute-en un ci-dessous, ou gère la connexion dans
                « Serveur Lavande ».
              </p>
            ) : null}
            <p className="text-[11.5px] leading-relaxed font-medium text-ink-muted">
              {phase === "empty"
                ? isRemote()
                  ? "Renseigne ton serveur IMAP et SMTP : la connexion est testée avant l'enregistrement sur le serveur Lavande."
                  : "Aucun compte n'est encore connecté au service mail local. Renseigne ton serveur IMAP et SMTP : la connexion est testée avant l'enregistrement."
                : "La connexion est testée par le service local avant tout enregistrement. Aucun mot de passe ne transite par l'interface."}
            </p>
          </BlurFade>

          <BlurFade delay={0.04}>
            <div className="mt-4">
              <p className={LABEL}>1 · Fournisseur (optionnel)</p>
              <div
                role="group"
                aria-label="Choisir un fournisseur"
                className={cn("mt-2 grid gap-2", desktop ? "grid-cols-5" : "grid-cols-2")}
              >
                {PROVIDER_PRESETS.map((item) => {
                  const selectedPreset = preset === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      data-testid={`preset-${item.id}`}
                      aria-pressed={selectedPreset}
                      onClick={() => selectPreset(item)}
                      className={cn(
                        "focus-ring flex cursor-pointer flex-col rounded-2xl border px-3 py-2.5 text-left transition-colors",
                        selectedPreset
                          ? "border-accent-ring bg-accent-soft/70 text-accent-ink"
                          : "border-line bg-surface hover:border-accent-ring/60",
                      )}
                    >
                      <span className="text-[12px] font-extrabold text-ink">{item.name}</span>
                      <span className="mt-0.5 text-[10.5px] leading-snug font-medium text-ink-muted">
                        {item.subtitle}
                      </span>
                    </button>
                  );
                })}
              </div>
              {preset && PROVIDER_PRESETS.find((item) => item.id === preset)?.note ? (
                <p className="mt-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] leading-relaxed font-semibold text-amber-800 dark:text-amber-300">
                  {PROVIDER_PRESETS.find((item) => item.id === preset)?.note}
                </p>
              ) : null}
            </div>

            <div className={cn("mt-4", desktop ? "grid grid-cols-2 gap-3" : "space-y-3")}>
              <div>
                <label htmlFor="connect-email" className={LABEL}>
                  Adresse e-mail
                </label>
                <input
                  id="connect-email"
                  type="email"
                  className={cn(FIELD, "mt-1.5")}
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  onBlur={() => {
                    if (!imapHost.trim() && !smtpHost.trim()) void applyDiscovery();
                  }}
                  placeholder="prenom@domaine.fr"
                  autoComplete="email"
                  required
                />
                <div className="mt-1.5 flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void applyDiscovery()}
                    disabled={discovering || !email.includes("@")}
                    className="focus-ring inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 text-[11px] font-bold text-accent-ink transition-colors hover:border-accent-ring disabled:opacity-50"
                  >
                    {discovering ? (
                      <Loader2 className="size-3.5 animate-spin" />
                    ) : (
                      <Radar className="size-3.5" strokeWidth={2.4} />
                    )}
                    Détecter les serveurs
                  </button>
                  {discovery ? (
                    <p
                      className={cn(
                        "min-w-0 truncate text-[11px] font-semibold",
                        discovery.tone === "ok" ? "text-emerald-700 dark:text-emerald-300" : "text-ink-muted",
                      )}
                    >
                      {discovery.text}
                    </p>
                  ) : null}
                </div>
              </div>
              <div>
                <label htmlFor="connect-label" className={LABEL}>
                  Libellé
                </label>
                <input
                  id="connect-label"
                  className={cn(FIELD, "mt-1.5")}
                  value={label}
                  onChange={(event) => setLabel(event.target.value)}
                  placeholder="Perso, Studio… (auto si vide)"
                  autoComplete="off"
                />
              </div>
              <div
                className={cn(
                  "rounded-2xl border p-3 transition-colors",
                  preset === "gmail" || preset === "microsoft"
                    ? "border-accent-ring bg-accent-soft/45"
                    : "border-line bg-surface/60",
                  desktop && "col-span-2",
                )}
              >
                <p className={LABEL}>Connexion rapide par OAuth2 (Google / Microsoft)</p>
                <p className="mt-1 text-[11px] leading-relaxed font-medium text-ink-muted">
                  {manualProviders.length === 0
                    ? "Connecte Gmail ou Outlook sans mot de passe : le consentement s'ouvre dans ton navigateur (ou par code pour Microsoft)."
                    : `Le consentement s'ouvre dans ton navigateur. ${embeddedNames ? `${embeddedNames} : prêt sans configuration. ` : ""}${manualNames} : saisis ton identifiant d'application ci-dessous (et le secret si requis).`}
                </p>
                {manualProviders.map((entry) => (
                  <div key={entry.value}>
                    <input
                      className={cn(FIELD, "mt-2 h-9 text-[12px]")}
                      value={manualClientIds[entry.value]}
                      onChange={(event) =>
                        setManualClientIds((current) => ({
                          ...current,
                          [entry.value]: event.target.value,
                        }))
                      }
                      placeholder="Application (client) ID"
                      autoComplete="off"
                      aria-label={`Identifiant d'application ${entry.label} (client_id)`}
                    />
                    <input
                      className={cn(FIELD, "mt-2 h-9 text-[12px]")}
                      value={manualClientSecrets[entry.value]}
                      onChange={(event) =>
                        setManualClientSecrets((current) => ({
                          ...current,
                          [entry.value]: event.target.value,
                        }))
                      }
                      placeholder="Client secret (si requis)"
                      autoComplete="off"
                      aria-label={`Secret d'application ${entry.label} (client_secret)`}
                    />
                  </div>
                ))}
                {manualProviders.some((entry) => entry.value !== "microsoft") ? (
                  <OAuthGuide redirectUri={redirectUri} />
                ) : null}
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {OAUTH_PROVIDERS.map((entry) => {
                    const emphasized =
                      (preset === "gmail" && entry.value === "google") ||
                      (preset === "microsoft" && entry.value === "microsoft");
                    return (
                      <button
                        key={entry.value}
                        type="button"
                        onClick={() => {
                          void (entry.value === "microsoft"
                            ? startDeviceOAuth()
                            : startOAuth(entry.value));
                        }}
                        disabled={oauthBusy !== null}
                        className={cn(
                          "focus-ring inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-full border px-3.5 text-[11.5px] font-bold transition-colors disabled:opacity-50",
                          emphasized
                            ? "border-accent bg-accent text-accent-contrast shadow-[0_8px_22px_-12px_var(--accent)]"
                            : "border-line bg-surface text-ink hover:border-accent-ring",
                        )}
                      >
                        {oauthBusy === entry.value ? (
                          <Loader2 className="size-3.5 animate-spin" />
                        ) : (
                          <PlugZap className="size-3.5" strokeWidth={2.4} />
                        )}
                        {entry.label}
                      </button>
                    );
                  })}
                  {oauthBusy ? (
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-ink-muted">
                      <CheckCircle2 className="size-3.5" />
                      {device ? "en attente du code…" : "en attente du consentement…"}
                    </span>
                  ) : null}
                </div>
                {device ? (
                  <div className="mt-2.5 rounded-xl border border-line bg-surface-2 p-3">
                    <p className="text-[11px] leading-relaxed font-semibold text-ink-soft">
                      Va sur microsoft.com/devicelogin et saisis ce code, puis reviens ici :
                    </p>
                    <div className="mt-2 flex items-center gap-2">
                      <code
                        aria-label="Code de connexion Microsoft"
                        className="min-w-0 flex-1 rounded-lg border border-line bg-surface px-3 py-2.5 text-center font-mono text-[19px] leading-none font-black tracking-[0.22em] text-ink select-all"
                      >
                        {device.userCode}
                      </code>
                      <button
                        type="button"
                        onClick={copyDeviceCode}
                        className="focus-ring inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full border border-line bg-surface px-3 text-[11.5px] font-bold text-ink-soft transition-colors hover:border-accent-ring hover:text-accent-ink"
                      >
                        {deviceCopied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                        {deviceCopied ? "Copié" : "Copier"}
                      </button>
                    </div>
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => openExternal(device.verificationUri)}
                        className="focus-ring inline-flex min-h-9 items-center gap-1.5 rounded-full border border-line bg-surface px-3 text-[11.5px] font-bold text-accent-ink transition-colors hover:border-accent-ring"
                      >
                        <ExternalLink className="size-3.5" />
                        {device.verificationUri}
                      </button>
                      <span className="text-[11px] font-bold text-ink-muted tabular-nums">
                        Code valable {clockText(deviceRemaining)}
                      </span>
                      <button
                        type="button"
                        onClick={stopDeviceFlow}
                        className="focus-ring inline-flex min-h-9 items-center rounded-full px-3 text-[11.5px] font-bold text-ink-soft transition-colors hover:bg-surface hover:text-ink"
                      >
                        Annuler
                      </button>
                    </div>
                  </div>
                ) : null}
                {oauthError ? (
                  <p className="mt-2 text-[11.5px] font-semibold text-rose-700 dark:text-rose-300">{oauthError}</p>
                ) : null}
                {pendingUrl ? (
                  <p className="mt-2 text-[11px] leading-relaxed font-semibold text-ink-muted">
                    Rien ne s'est ouvert ?{" "}
                    <button
                      type="button"
                      onClick={() => openExternal(pendingUrl)}
                      className="font-bold text-accent-ink underline underline-offset-2"
                    >
                      Ouvrir la page de consentement
                    </button>
                  </p>
                ) : null}
              </div>
              {preset === "gmail" || preset === "microsoft" ? (
                <details className={cn("rounded-2xl border border-line bg-surface/50 px-3.5 py-2.5", desktop && "col-span-2")}>
                  <summary className="focus-ring cursor-pointer list-none text-[12px] font-bold text-ink-soft hover:text-ink">
                    Connexion manuelle (mot de passe d'application)
                  </summary>
                  <div className={cn("mt-3 grid gap-3", desktop ? "grid-cols-2" : "grid-cols-1")}>
                    <div>
                      <label htmlFor="connect-username" className={LABEL}>
                        Identifiant
                      </label>
                      <input
                        id="connect-username"
                        className={cn(FIELD, "mt-1.5")}
                        value={username}
                        onChange={(event) => setUsername(event.target.value)}
                        placeholder="souvent l'adresse complète"
                        autoComplete="username"
                      />
                    </div>
                    <div>
                      <label htmlFor="connect-password" className={LABEL}>
                        Mot de passe
                      </label>
                      <input
                        id="connect-password"
                        type="password"
                        className={cn(FIELD, "mt-1.5")}
                        value={password}
                        onChange={(event) => setPassword(event.target.value)}
                        placeholder="••••••••"
                        autoComplete="current-password"
                      />
                    </div>
                  </div>
                </details>
              ) : (
                <>
                  <div>
                    <label htmlFor="connect-username" className={LABEL}>
                      Identifiant
                    </label>
                    <input
                      id="connect-username"
                      className={cn(FIELD, "mt-1.5")}
                      value={username}
                      onChange={(event) => {
                        resetFormError();
                        setUsername(event.target.value);
                      }}
                      placeholder="souvent l'adresse complète"
                      autoComplete="username"
                    />
                  </div>
                  <div>
                    <label htmlFor="connect-password" className={LABEL}>
                      Mot de passe
                    </label>
                    <input
                      id="connect-password"
                      type="password"
                      className={cn(FIELD, "mt-1.5")}
                      value={password}
                      onChange={(event) => {
                        resetFormError();
                        setPassword(event.target.value);
                      }}
                      placeholder="••••••••"
                      autoComplete="current-password"
                      required
                    />
                  </div>
                </>
              )}
            </div>
          </BlurFade>

          {(() => {
            const serversCollapsed = Boolean(imapHost.trim() && smtpHost.trim() && !serversOpen && !error);
            return (
              <div className="mt-5">
                {serversCollapsed ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-line bg-surface px-4 py-3">
                    <div className="flex min-w-0 items-center gap-2 text-[12px] font-semibold text-ink-soft">
                      <Server className="size-4 shrink-0 text-accent-ink" />
                      <span className="truncate">
                        Serveurs configurés · IMAP {imapHost}:{imapPort} · SMTP {smtpHost}:{smtpPort}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setServersOpen(true)}
                      className="focus-ring inline-flex items-center gap-1 rounded-full border border-line bg-canvas px-3 py-1 text-[11px] font-bold text-ink-soft hover:border-accent-ring hover:text-ink"
                    >
                      Modifier
                      <ChevronDown className="size-3" />
                    </button>
                  </div>
                ) : null}
                <div
                  className={
                    serversCollapsed
                      ? "hidden"
                      : desktop
                        ? "grid grid-cols-2 gap-3"
                        : "space-y-3"
                  }
                >
                  <BlurFade delay={0.08}>
                    <div
                      role="group"
                      aria-labelledby="connect-imap-heading"
                      className="rounded-2xl border border-line bg-surface p-4"
                    >
                      <p
                        id="connect-imap-heading"
                        className="mb-3 flex items-center gap-1.5 text-[10.5px] font-bold tracking-[0.16em] text-ink-muted uppercase"
                      >
                        <Server className="size-3.5" />
                        Réception IMAP
                      </p>
                      <div className="space-y-3">
                        <div>
                          <label htmlFor="connect-imap-host" className={LABEL}>
                            Hôte IMAP
                          </label>
                          <input
                            id="connect-imap-host"
                            className={cn(FIELD, "mt-1.5")}
                            value={imapHost}
                            onChange={(event) => {
                              resetFormError();
                              setImapHost(event.target.value);
                            }}
                            placeholder="imap.domaine.fr"
                            autoComplete="off"
                            required
                          />
                        </div>
                        <div className="flex gap-2.5">
                          <div className="w-[100px] shrink-0">
                            <label htmlFor="connect-imap-port" className={LABEL}>
                              Port
                            </label>
                            <input
                              id="connect-imap-port"
                              type="number"
                              inputMode="numeric"
                              min={1}
                              max={65535}
                              className={cn(FIELD, "mt-1.5 tabular-nums")}
                              value={imapPort}
                              onChange={(event) => {
                                resetFormError();
                                setImapPort(event.target.value);
                              }}
                              required
                            />
                          </div>
                          <div className="min-w-0 flex-1">
                            <label htmlFor="connect-imap-encryption" className={LABEL}>
                              Chiffrement
                            </label>
                            <select
                              id="connect-imap-encryption"
                              className={cn(FIELD, "mt-1.5 cursor-pointer bg-surface")}
                              value={imapEncryption}
                              onChange={(event) => changeImapEncryption(event.target.value as Encryption)}
                            >
                              {ENCRYPTIONS.map((entry) => (
                                <option key={entry.value} value={entry.value}>
                                  {entry.label}
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>
                      </div>
                    </div>
                  </BlurFade>

                  <BlurFade delay={0.12}>
                    <div
                      role="group"
                      aria-labelledby="connect-smtp-heading"
                      className="rounded-2xl border border-line bg-surface p-4"
                    >
                      <p
                        id="connect-smtp-heading"
                        className="mb-3 flex items-center gap-1.5 text-[10.5px] font-bold tracking-[0.16em] text-ink-muted uppercase"
                      >
                        <PlugZap className="size-3.5" />
                        Envoi SMTP
                      </p>
                      <div className="space-y-3">
                        <div>
                          <label htmlFor="connect-smtp-host" className={LABEL}>
                            Hôte SMTP
                          </label>
                          <input
                            id="connect-smtp-host"
                            className={cn(FIELD, "mt-1.5")}
                            value={smtpHost}
                            onChange={(event) => {
                              resetFormError();
                              setSmtpHost(event.target.value);
                            }}
                            placeholder="smtp.domaine.fr"
                            autoComplete="off"
                            required
                          />
                        </div>
                        <div className="flex gap-2.5">
                          <div className="w-[100px] shrink-0">
                            <label htmlFor="connect-smtp-port" className={LABEL}>
                              Port
                            </label>
                            <input
                              id="connect-smtp-port"
                              type="number"
                              inputMode="numeric"
                              min={1}
                              max={65535}
                              className={cn(FIELD, "mt-1.5 tabular-nums")}
                              value={smtpPort}
                              onChange={(event) => {
                                resetFormError();
                                setSmtpPort(event.target.value);
                              }}
                              required
                            />
                          </div>
                          <div className="min-w-0 flex-1">
                            <label htmlFor="connect-smtp-encryption" className={LABEL}>
                              Chiffrement
                            </label>
                            <select
                              id="connect-smtp-encryption"
                              className={cn(FIELD, "mt-1.5 cursor-pointer bg-surface")}
                              value={smtpEncryption}
                              onChange={(event) => changeSmtpEncryption(event.target.value as Encryption)}
                            >
                              {ENCRYPTIONS.map((entry) => (
                                <option key={entry.value} value={entry.value}>
                                  {entry.label}
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>
                      </div>
                    </div>
                  </BlurFade>
                </div>
              </div>
            );
          })()}

          {errorBlock}

          <div className={cn("mt-5 flex flex-wrap gap-2", desktop ? "flex-row items-center" : "flex-col")}>
            <button
              type="submit"
              disabled={busy}
              className={cn(
                "focus-ring inline-flex h-11 cursor-pointer items-center justify-center gap-2 rounded-full bg-accent px-5 text-sm font-semibold text-accent-contrast transition-colors hover:brightness-105 disabled:pointer-events-none disabled:opacity-60",
                desktop ? "min-w-[220px]" : "w-full",
              )}
            >
              {busy ? <Loader2 className="size-4 animate-spin" /> : <PlugZap className="size-4" />}
              {busy ? "Test de connexion…" : "Tester et continuer"}
            </button>
            {busy ? (
              <button
                type="button"
                onClick={cancelPreview}
                className={cn(
                  "focus-ring inline-flex h-11 cursor-pointer items-center justify-center rounded-full border border-line bg-surface px-4 text-[13px] font-semibold text-ink-soft transition-colors hover:border-accent-ring hover:text-ink",
                  !desktop && "w-full",
                )}
              >
                Annuler
              </button>
            ) : null}
            {import.meta.env.VITE_DISTRIBUTION === "1" ? null : (
              <button
                type="button"
                onClick={useDemo}
                className="focus-ring inline-flex min-h-11 items-center justify-center gap-2 rounded-full px-3 text-[11.5px] font-bold text-ink-soft transition-colors hover:bg-surface-2 hover:text-ink"
              >
                <Sparkles className="size-3.5" />
                Voir la démo avec les données de la maquette
              </button>
            )}
          </div>
        </form>
      )}
    </div>
  );
}
