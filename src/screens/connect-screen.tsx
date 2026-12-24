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
import { CONTACTS_HINT, DEFAULT_PERIMETER, perimeterOf, usePrefs, type AccountPerimeter } from "@/lib/prefs";
import { SwitchTrack, ToggleRow } from "@/components/ui/primitives";
import { cn } from "@/lib/utils";
import { IconButton } from "@/components/ui/primitives";
import { BlurFade } from "@/components/ui/blur-fade";
import { BrandMark } from "@/components/brand-mark";

const ENCRYPTIONS: { value: Encryption; label: string; imap: number; smtp: number }[] = [
  { value: "tls", label: "TLS", imap: 993, smtp: 465 },
  { value: "start_tls", label: "STARTTLS", imap: 143, smtp: 587 },
];

const FIELD =
  "focus-ring h-11 w-full rounded-xl border border-line bg-surface px-3 text-[13px] font-medium text-ink placeholder:font-medium placeholder:text-ink-muted";
const LABEL = "block text-[12.5px] font-semibold text-ink-soft";
const PRIMARY =
  "focus-ring inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-accent px-4 py-2.5 text-[13px] font-bold text-accent-contrast hover:brightness-105 disabled:opacity-60";

const portsOf = (value: Encryption) => ENCRYPTIONS.find((entry) => entry.value === value) ?? ENCRYPTIONS[0];

export type OAuthProvider = "google" | "microsoft" | "custom";

type OAuthEnv = Pick<
  ImportMetaEnv,
  "VITE_OAUTH_CLIENT_ID" | "VITE_MICROSOFT_CLIENT_ID" | "VITE_GOOGLE_CLIENT_ID" | "VITE_GOOGLE_CLIENT_SECRET"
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
    name: "Gmail",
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
    name: "Outlook",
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
    label: "OVH",
    authHint: "password",
    note: "Détecte les serveurs avec ton adresse : proX.mail.ovh.net pour Email Pro ou Exchange, ssl0.ovh.net pour MX Plan.",
  },
  {
    id: "icloud",
    name: "iCloud",
    label: "iCloud",
    imapHost: "imap.mail.me.com",
    imapPort: 993,
    imapEncryption: "tls",
    smtpHost: "smtp.mail.me.com",
    smtpPort: 587,
    smtpEncryption: "start_tls",
    authHint: "password",
    note: "Crée un mot de passe d’application sur account.apple.com, dans Sécurité.",
  },
  {
    id: "other",
    name: "Autre",
    authHint: "password",
  },
];

const OAUTH_DEFAULTS: Record<
  "google" | "microsoft",
  {
    imap: { host: string; port: number; encryption: Encryption };
    smtp: { host: string; port: number; encryption: Encryption };
  }
> = {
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
  const [manualOpen, setManualOpen] = useState(false);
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
  const [saveServerOAuth, setSaveServerOAuth] = useState(true);
  const [oauthBusy, setOauthBusy] = useState<string | null>(null);
  const [oauthError, setOauthError] = useState<string | null>(null);
  const [pendingUrl, setPendingUrl] = useState<string | null>(null);
  const [device, setDevice] = useState<DeviceCode | null>(null);
  const [deviceRemaining, setDeviceRemaining] = useState(0);
  const [deviceCopied, setDeviceCopied] = useState(false);
  const deviceRun = useRef(0);
  const devicePanel = useRef<HTMLDivElement>(null);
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
    devicePanel.current?.scrollIntoView?.({ block: "nearest" });
    const tick = () => setDeviceRemaining(Math.max(0, Math.ceil((device.expiresAt - Date.now()) / 1000)));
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

  const loopbackRedirect = isLoopbackRedirect(redirectUri);
  const hasReadyClient = (provider: OAuthProvider) =>
    Boolean(builtInClientId(provider, import.meta.env, loopbackRedirect)) ||
    serverOAuthProviders.includes(provider);
  const selectedProvider = PROVIDER_PRESETS.find((item) => item.id === preset);
  const gmailAppPasswordMode = preset === "gmail" && !hasReadyClient("google");
  const prefersOAuth = (preset === "gmail" && hasReadyClient("google")) || preset === "microsoft";
  const showPassword = !prefersOAuth || manualOpen;
  const selectPreset = (item: ProviderPreset) => {
    setManualOpen(false);
    setPreset(item.id);
    setOauthError(null);
    resetFormError();
    if (!label.trim() || label === selectedProvider?.label) setLabel(item.label ?? "");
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
      setDiscovery(null);
      if (selectedProvider?.imapHost) {
        setImapHost("");
        setSmtpHost("");
        changeImapEncryption("tls");
        changeSmtpEncryption("tls");
      }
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
            found.reason ?? "Aucune configuration publiée pour ce domaine : saisis les serveurs à la main.",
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

  const oauthProviders = OAUTH_PROVIDERS.filter(
    (entry) => !selectedProvider || preset === "other" || entry.value === selectedProvider.authHint,
  );
  const manualProviders = oauthProviders.filter((entry) => !hasReadyClient(entry.value));

  const oauthProblem = (provider: OAuthProvider) => {
    if (!email.trim().includes("@")) return "Renseigne d'abord l'adresse e-mail.";
    if (provider === "custom" && (!imapHost.trim() || !smtpHost.trim())) {
      return "Renseigne d'abord les serveurs (bouton « Détecter les serveurs » sous l'adresse).";
    }
    if (
      provider === "google" &&
      !loopbackRedirect &&
      manualProviders.some((entry) => entry.value === "google") &&
      manualClientIds.google.trim() &&
      !manualClientSecrets.google.trim()
    ) {
      return "Un client Google « Application Web » exige aussi le secret du client (client_secret).";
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
        resolveClientId(provider, manualClientIds[provider], import.meta.env, loopbackRedirect) || undefined,
      client_secret:
        resolveClientSecret(provider, manualClientSecrets[provider], import.meta.env, loopbackRedirect) ||
        undefined,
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
      if (
        provider === "google" &&
        !loopbackRedirect &&
        saveServerOAuth &&
        manualProviders.some((entry) => entry.value === "google") &&
        manualClientIds.google.trim()
      ) {
        await mailApi.saveOAuthProvider("google", {
          client_id: manualClientIds.google.trim(),
          client_secret: manualClientSecrets.google.trim() || undefined,
        });
        setServerOAuthProviders((current) =>
          current.includes("google") ? current : [...current, "google"],
        );
      }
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
    if (busy || !showPassword) return;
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
          await mailApi.setSyncFolders(oauthAccount.id, perimeter.mails ? selected : []).catch(() => {});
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

  const activeStep = step === "folders" ? 2 : email.includes("@") && imapHost.trim() ? 1 : 0;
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
          desktop
            ? "grid h-full w-full place-items-center"
            : "flex h-full flex-col items-center justify-center px-6",
        )}
      >
        <div className="relative flex min-w-0 max-w-full flex-col items-center text-center wrap-anywhere">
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
    <div key={`${screen}-${step}`} className="h-full overflow-y-auto bg-canvas wrap-anywhere">
      <div className="mx-auto w-full max-w-[728px] px-5 pt-5 pb-10 sm:px-8 sm:pt-8">
        <header className="flex items-center gap-3">
          {onClose ? (
            <IconButton aria-label="Fermer la connexion de compte" onClick={onClose} className="-ml-3">
              <ArrowLeft className="size-5" />
            </IconButton>
          ) : (
            <BrandMark size={32} />
          )}
          <div className="min-w-0 flex-1">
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
            className="mt-5 grid grid-cols-3 gap-2 text-[11.5px] font-semibold"
          >
            {["Adresse", "Connexion", "Dossiers"].map((title, index) => (
              <li
                key={title}
                aria-current={index === activeStep ? "step" : undefined}
                className={cn(
                  "flex items-center gap-1 border-t-[3px] pt-1.5",
                  index <= activeStep ? "border-accent text-accent-ink" : "border-line text-ink-muted",
                )}
              >
                {index < activeStep && <Check className="size-3 shrink-0" />}
                {title}
              </li>
            ))}
          </ol>
        ) : null}

        {inTauriShell() && step === "form" ? (
          <div className="mt-5 grid grid-cols-2 gap-1 rounded-xl bg-surface-2 p-1">
            <button
              type="button"
              aria-pressed={screen === "account"}
              onClick={() => setScreen("account")}
              className={cn(
                "focus-ring inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg text-[12px] font-bold transition-colors",
                screen === "account"
                  ? "bg-surface text-accent-ink"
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
                "focus-ring inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg text-[12px] font-bold transition-colors",
                screen === "server"
                  ? "bg-surface text-accent-ink"
                  : "text-ink-soft hover:bg-surface-2 hover:text-ink",
              )}
            >
              <Server className="size-3.5" />
              Serveur Lavande
            </button>
          </div>
        ) : null}

        {screen === "server" ? (
          <div className="mt-5">
            <ServerConnection variant={variant} setup />
          </div>
        ) : step === "folders" && (draft || oauthAccount) ? (
          <div className="mt-5">
            <p className="text-[13px] font-semibold text-ink">{(draft ?? oauthAccount)!.email}</p>
            <p className="mt-1 text-[12px] leading-relaxed text-ink-soft">
              Tu pourras modifier ces choix dans les réglages.
            </p>

            <BlurFade delay={0.04}>
              <p className="mt-4 mb-1.5 text-[10.5px] font-bold tracking-[0.16em] text-ink-muted uppercase">
                Synchroniser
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
              <button
                type="button"
                onClick={() => void connect()}
                disabled={busy}
                className={cn(PRIMARY, !desktop && "w-full")}
              >
                {busy ? <Loader2 className="size-4 animate-spin" /> : <PlugZap className="size-4" />}
                {busy
                  ? "Connexion en cours…"
                  : oauthAccount
                    ? "Terminer la configuration"
                    : "Connecter le compte"}
              </button>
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
          <form onSubmit={submit} className="mt-5">
            <BlurFade yOffset={8}>
              {isRemote() && phase === "empty" ? (
                <p className="mb-3 rounded-xl bg-accent-soft px-3 py-2 text-[11.5px] leading-relaxed font-semibold text-accent-ink">
                  Ce poste est connecté à {remoteServerUrl()} mais le serveur ne porte encore aucun compte
                  mail. Ajoute-en un ci-dessous, ou gère la connexion dans « Serveur Lavande ».
                </p>
              ) : null}
              <p className="text-[13px] leading-relaxed font-medium text-ink-soft">
                Choisis ton fournisseur ou saisis ton adresse pour détecter les serveurs.
              </p>
            </BlurFade>

            <BlurFade delay={0.04}>
              <div className="mt-4">
                <div role="group" aria-label="Choisir un fournisseur" className="flex flex-wrap gap-1.5">
                  {PROVIDER_PRESETS.map((item) => {
                    const selectedPreset = preset === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        data-testid={`preset-${item.id}`}
                        disabled={oauthBusy !== null || discovering}
                        aria-pressed={selectedPreset}
                        onClick={() => selectPreset(item)}
                        className={cn(
                          "focus-ring flex min-h-11 flex-1 basis-[84px] items-center justify-center rounded-xl border px-2 text-[12.5px] font-semibold transition-colors",
                          selectedPreset
                            ? "border-accent-ring bg-accent-soft/70 text-accent-ink"
                            : "border-line bg-surface hover:border-accent-ring/60",
                        )}
                      >
                        {item.name}
                      </button>
                    );
                  })}
                </div>
                {selectedProvider?.note ? (
                  <p className="mt-3 text-[12px] leading-relaxed font-medium text-ink-soft">
                    {selectedProvider.note}
                  </p>
                ) : null}
                {gmailAppPasswordMode ? (
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-accent-ring/40 bg-accent-soft/50 px-3.5 py-2.5">
                    <p className="min-w-0 flex-1 text-[12px] leading-relaxed font-medium text-ink-soft">
                      Avec la validation en deux étapes de Google, utilise un <strong>mot de passe d'application</strong> pour le courrier.
                      Pour synchroniser aussi l’agenda et les couleurs des libellés, choisis la connexion OAuth2 avancée.
                    </p>
                    <button
                      type="button"
                      onClick={() => openExternal("https://myaccount.google.com/apppasswords")}
                      className="focus-ring inline-flex shrink-0 items-center gap-1.5 rounded-full border border-accent-ring/60 bg-surface px-3 py-1.5 text-[11.5px] font-bold text-accent-ink transition-colors hover:bg-accent-soft"
                    >
                      <ExternalLink className="size-3" strokeWidth={2.5} />
                      Créer un mot de passe d'app
                    </button>
                  </div>
                ) : null}
              </div>

              <div className="mt-5 grid gap-3 sm:grid-cols-2">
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
                    onBlur={(event) => {
                      if (event.relatedTarget instanceof HTMLButtonElement) return;
                      if (!imapHost.trim() && !smtpHost.trim()) void applyDiscovery();
                    }}
                    placeholder="prenom@domaine.fr"
                    autoComplete="email"
                    required
                  />
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <button
                      type="button"
                      onClick={() => void applyDiscovery()}
                      disabled={discovering || oauthBusy !== null || !email.includes("@")}
                      className="focus-ring inline-flex min-h-10 items-center gap-1.5 rounded-lg text-[12px] font-semibold text-accent-ink hover:underline disabled:text-ink-muted disabled:no-underline"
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
                          "min-w-0 basis-full text-[12px] font-medium",
                          discovery.tone === "ok"
                            ? "text-emerald-700 dark:text-emerald-300"
                            : "text-ink-muted",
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
                    placeholder="Perso, Studio… (facultatif)"
                    autoComplete="off"
                  />
                </div>
                {oauthProviders.length > 0 && !gmailAppPasswordMode && (
                  <div className="mt-2 border-t border-line pt-4 sm:col-span-2">
                    <p className={LABEL}>Connexion sans mot de passe</p>
                    {manualProviders.length > 0 && (
                      <p className="mt-1 text-[12px] leading-relaxed text-ink-muted">
                        Identifiant d’application requis pour{" "}
                        {manualProviders.map((entry) => entry.label).join(" et ")}.
                      </p>
                    )}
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
                          placeholder={
                            entry.value === "google" && !loopbackRedirect
                              ? "Client secret (obligatoire pour Application Web)"
                              : "Client secret (si requis)"
                          }
                          autoComplete="off"
                          aria-label={`Secret d'application ${entry.label} (client_secret)`}
                        />
                        {entry.value === "google" && !loopbackRedirect ? (
                          <label className="mt-2 flex cursor-pointer items-center gap-2 text-[11.5px] font-medium text-ink-soft">
                            <input
                              type="checkbox"
                              checked={saveServerOAuth}
                              onChange={(event) => setSaveServerOAuth(event.target.checked)}
                              className="size-3.5 accent-accent"
                            />
                            Mémoriser ces identifiants sur le serveur pour les prochains comptes
                          </label>
                        ) : null}
                      </div>
                    ))}
                    {manualProviders.some((entry) => entry.value !== "microsoft") ? (
                      <OAuthGuide redirectUri={redirectUri} />
                    ) : null}
                    <div className="mt-2 flex flex-wrap gap-2">
                      {oauthProviders.map((entry) => {
                        return (
                          <button
                            key={entry.value}
                            type="button"
                            onClick={() => {
                              void (entry.value === "microsoft"
                                ? startDeviceOAuth()
                                : startOAuth(entry.value));
                            }}
                            disabled={oauthBusy !== null || discovering}
                            className={cn(
                              "focus-ring inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl border px-3 text-[13px] font-semibold transition-colors disabled:opacity-60",
                              prefersOAuth
                                ? "border-accent bg-accent text-accent-contrast"
                                : "border-line bg-surface text-ink hover:border-accent-ring",
                            )}
                          >
                            {oauthBusy === entry.value ? (
                              <Loader2 className="size-3.5 animate-spin" />
                            ) : (
                              <ExternalLink className="size-3.5 shrink-0" />
                            )}
                            {entry.label}
                          </button>
                        );
                      })}
                      {oauthBusy && !device && (
                        <span role="status" className="self-center text-[12px] font-semibold text-ink-muted">
                          En attente de confirmation…
                        </span>
                      )}
                    </div>
                    {device ? (
                      <div
                        ref={devicePanel}
                        className="mt-3 scroll-mb-4 rounded-xl border border-line bg-surface p-3"
                      >
                        <p className="text-[12.5px] leading-relaxed font-medium text-ink-soft">
                          Saisis ce code sur le site de Microsoft, puis reviens ici.
                        </p>
                        <div className="mt-3 flex flex-wrap items-center gap-2">
                          <code
                            aria-label="Code de connexion Microsoft"
                            className="min-w-fit flex-1 rounded-lg bg-surface-2 px-2 py-3 text-center font-mono text-[17px] leading-5 font-bold tracking-[0.13em] whitespace-nowrap text-ink select-all"
                          >
                            {device.userCode}
                          </code>
                          <button
                            type="button"
                            onClick={copyDeviceCode}
                            className="focus-ring inline-flex min-h-11 items-center gap-1.5 rounded-lg px-2 text-[12px] font-bold text-accent-ink hover:bg-surface-2"
                          >
                            {deviceCopied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                            {deviceCopied ? "Copié" : "Copier"}
                          </button>
                        </div>
                        <div className="mt-2 flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => openExternal(device.verificationUri)}
                            aria-label={`Ouvrir le site de Microsoft : ${device.verificationUri}`}
                            className="focus-ring inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-accent-soft px-3 text-[12.5px] font-bold text-accent-ink hover:underline"
                          >
                            Ouvrir le site de Microsoft
                            <ExternalLink className="size-3.5" />
                          </button>
                          <span className="text-[11px] font-bold text-ink-muted tabular-nums">
                            Code valable {clockText(deviceRemaining)}
                          </span>
                          <button
                            type="button"
                            onClick={stopDeviceFlow}
                            className="focus-ring ml-auto min-h-11 rounded-lg px-3 text-[12px] font-semibold text-ink-soft hover:bg-surface-2"
                          >
                            Annuler
                          </button>
                        </div>
                      </div>
                    ) : null}
                    {oauthError ? (
                      <p className="mt-2 text-[11.5px] font-semibold text-rose-700 dark:text-rose-300">
                        {oauthError}
                      </p>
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
                )}
                {prefersOAuth && (
                  <button
                    type="button"
                    aria-expanded={manualOpen}
                    onClick={() => setManualOpen(!manualOpen)}
                    className="focus-ring flex min-h-11 items-center justify-between gap-2 rounded-lg text-left text-[12.5px] font-semibold text-ink-soft hover:text-ink sm:col-span-2"
                  >
                    Utiliser un mot de passe d’application
                    <ChevronDown className={cn("size-4 shrink-0", manualOpen && "rotate-180")} />
                  </button>
                )}
                {showPassword && (
                  <>
                    {oauthProviders.length > 0 && !prefersOAuth && (
                      <p className="mt-2 border-t border-line pt-4 text-[12.5px] font-semibold text-ink-soft sm:col-span-2">
                        Connexion par mot de passe
                      </p>
                    )}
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
                        {gmailAppPasswordMode ? "Mot de passe d'application" : "Mot de passe"}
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
                        placeholder={gmailAppPasswordMode ? "xxxx xxxx xxxx xxxx" : "••••••••"}
                        autoComplete="current-password"
                        required
                      />
                    </div>
                  </>
                )}
                {gmailAppPasswordMode && (
                  <details className="mt-2 rounded-xl border border-line bg-surface/60 px-3.5 py-2.5 sm:col-span-2">
                    <summary className="cursor-pointer text-[12px] font-semibold text-ink-soft hover:text-ink">
                      Connexion OAuth2 avancée (Google Cloud — agenda & couleurs de libellés)
                    </summary>
                    <div className="mt-3 space-y-2">
                      {manualProviders.map((entry) => (
                        <div key={entry.value}>
                          <input
                            className={cn(FIELD, "h-9 text-[12px]")}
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
                            placeholder={
                              !loopbackRedirect
                                ? "Client secret (obligatoire pour Application Web)"
                                : "Client secret (si requis)"
                            }
                            autoComplete="off"
                            aria-label={`Secret d'application ${entry.label} (client_secret)`}
                          />
                          {!loopbackRedirect ? (
                            <label className="mt-2 flex cursor-pointer items-center gap-2 text-[11.5px] font-medium text-ink-soft">
                              <input
                                type="checkbox"
                                checked={saveServerOAuth}
                                onChange={(event) => setSaveServerOAuth(event.target.checked)}
                                className="size-3.5 accent-accent"
                              />
                              Mémoriser ces identifiants sur le serveur pour les prochains comptes
                            </label>
                          ) : null}
                        </div>
                      ))}
                      <OAuthGuide redirectUri={redirectUri} />
                      <div className="flex flex-wrap gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => void startOAuth("google")}
                          disabled={oauthBusy !== null || discovering}
                          className="focus-ring inline-flex min-h-10 flex-1 items-center justify-center gap-2 rounded-xl border border-line bg-surface px-3 text-[12.5px] font-semibold text-ink transition-colors hover:border-accent-ring disabled:opacity-60"
                        >
                          {oauthBusy === "google" ? (
                            <Loader2 className="size-3.5 animate-spin" />
                          ) : (
                            <ExternalLink className="size-3.5 shrink-0" />
                          )}
                          Google
                        </button>
                      </div>
                      {oauthError ? (
                        <p className="text-[11.5px] font-semibold text-rose-700 dark:text-rose-300">
                          {oauthError}
                        </p>
                      ) : null}
                    </div>
                  </details>
                )}
              </div>
            </BlurFade>

            {showPassword &&
              (() => {
                const serversCollapsed = Boolean(
                  imapHost.trim() && smtpHost.trim() && !serversOpen && !error,
                );
                return (
                  <div className="mt-5">
                    {serversCollapsed ? (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-line bg-surface px-4 py-3">
                        <div className="flex min-w-0 flex-1 basis-64 items-center gap-2 text-[12px] leading-relaxed font-medium text-ink-soft">
                          <Server className="size-4 shrink-0 text-accent-ink" />
                          <span>
                            Serveurs configurés · IMAP {imapHost}:{imapPort} · SMTP {smtpHost}:{smtpPort}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setServersOpen(true)}
                          className="focus-ring inline-flex min-h-10 items-center gap-1 rounded-lg px-2 text-[12px] font-semibold text-accent-ink hover:bg-surface-2"
                        >
                          Modifier
                          <ChevronDown className="size-3" />
                        </button>
                      </div>
                    ) : null}
                    <div className={serversCollapsed ? "hidden" : "grid gap-3 sm:grid-cols-2"}>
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

            <div className="mt-5 flex flex-wrap gap-2">
              {showPassword && (
                <button type="submit" disabled={busy} className={cn(PRIMARY, "w-full sm:w-auto")}>
                  {busy && <Loader2 className="size-4 animate-spin" />}
                  {busy ? "Test de connexion…" : "Tester et continuer"}
                </button>
              )}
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
    </div>
  );
}
