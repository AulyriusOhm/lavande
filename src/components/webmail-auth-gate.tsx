import { type FormEvent, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { Check, Copy, KeyRound, Loader2, Lock, ShieldCheck } from "lucide-react";
import { isWebmail } from "@/lib/api";
import { clearListCache, setWebmailIdentity } from "@/lib/offline-cache";
import { discardOutbox } from "@/lib/outbox";
import {
  type AuthStatus,
  LocalAuthError,
  type TotpSetupPayload,
  enableTotp,
  fetchAuthStatus,
  loginLocal,
  setupLocalAccount,
  startTotpSetup,
} from "@/lib/local-auth";

export const AUTH_REQUIRED_EVENT = "lavande:auth-required";

function clearMailSession(): void {
  setWebmailIdentity(null);
  clearListCache();
  discardOutbox();
}

/** Porte d'entrée auth webmail (`VITE_WEBMAIL=1`) : OIDC, premier démarrage ou login local+TOTP. Transparent hors webmail. */
export function WebmailAuthGate({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AuthStatus | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [postSetupTotp, setPostSetupTotp] = useState(false);

  const authRun = useRef(0);
  const refresh = useCallback(async () => {
    const run = ++authRun.current;
    setLoadError(null);
    try {
      const next = await fetchAuthStatus();
      if (run !== authRun.current) return;
      if (next.authenticated && next.email) setWebmailIdentity(next.email);
      else clearMailSession();
      setStatus(next);
      if (!next.authenticated && next.oidc_enabled && !next.local_enabled) {
        window.location.assign(`${import.meta.env.BASE_URL}auth/login`);
      }
    } catch (error) {
      if (run !== authRun.current) return;
      setLoadError(
        error instanceof Error ? error.message : "Impossible de joindre le serveur Lavande",
      );
    }
  }, []);

  useEffect(() => {
    if (!isWebmail) return;
    void refresh();
    const onAuthRequired = () => {
      clearMailSession();
      setStatus(null);
      setPostSetupTotp(false);
      void refresh();
    };
    window.addEventListener(AUTH_REQUIRED_EVENT, onAuthRequired);
    return () => {
      authRun.current += 1;
      window.removeEventListener(AUTH_REQUIRED_EVENT, onAuthRequired);
    };
  }, [refresh]);

  if (!isWebmail) return <>{children}</>;

  if (loadError) {
    return (
      <AuthCard title="Serveur indisponible" subtitle={loadError}>
        <button
          type="button"
          onClick={() => void refresh()}
          className="w-full rounded-xl bg-accent px-4 py-2.5 text-[13px] font-bold text-white transition-opacity hover:opacity-90"
        >
          Réessayer
        </button>
      </AuthCard>
    );
  }

  if (!status) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-canvas text-ink-soft">
        <span className="text-[13px] font-semibold">Chargement…</span>
      </div>
    );
  }

  if (postSetupTotp) {
    return (
      <PostSetupTotpScreen
        onDone={() => {
          setPostSetupTotp(false);
          void refresh();
        }}
      />
    );
  }

  if (status.authenticated) return <>{children}</>;

  if (status.setup_required) {
    return (
      <SetupScreen
        onCreated={() => {
          setPostSetupTotp(true);
        }}
      />
    );
  }

  if (status.local_enabled) {
    return (
      <LoginScreen
        oidcEnabled={status.oidc_enabled}
        totpRequired={status.totp_required}
        onAuthenticated={() => void refresh()}
      />
    );
  }

  return (
    <AuthCard
      title="Connexion requise"
      subtitle="Redirection vers ton fournisseur d'identité…"
    >
      <a
        href={`${import.meta.env.BASE_URL}auth/login`}
        className="block w-full rounded-xl bg-accent px-4 py-2.5 text-center text-[13px] font-bold text-white no-underline transition-opacity hover:opacity-90"
      >
        Se connecter avec SSO
      </a>
    </AuthCard>
  );
}

function AuthCard({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-full w-full items-center justify-center bg-linear-to-b from-accent-soft to-canvas px-4 py-10 text-ink">
      <div className="w-full max-w-md rounded-[20px] border border-line bg-surface p-6 shadow-sm">
        <div className="mb-5 flex items-center gap-3">
          <div className="grid size-10 place-items-center rounded-xl bg-accent/15 text-accent">
            <Lock className="size-5" />
          </div>
          <div>
            <h1 className="text-[20px] font-extrabold tracking-tight text-ink">{title}</h1>
            <p className="text-[12.5px] font-medium text-ink-soft">{subtitle}</p>
          </div>
        </div>
        {children}
      </div>
    </div>
  );
}

function SetupScreen({ onCreated }: { onCreated: () => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    if (!email.trim().includes("@")) {
      setError("Saisis une adresse e-mail valide.");
      return;
    }
    if (password.length < 10) {
      setError("Le mot de passe maître doit contenir au moins 10 caractères.");
      return;
    }
    if (password !== confirm) {
      setError("Les deux mots de passe ne correspondent pas.");
      return;
    }
    setBusy(true);
    try {
      await setupLocalAccount(email.trim(), password);
      onCreated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Échec de l'initialisation.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthCard
      title="Bienvenue sur Lavande"
      subtitle="Crée ton compte propriétaire pour sécuriser ce serveur."
    >
      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3.5">
        <div>
          <label className="mb-1 block text-[12px] font-bold text-ink-soft" htmlFor="setup-email">
            Ton adresse e-mail
          </label>
          <input
            id="setup-email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="toi@domaine.fr"
            className="w-full rounded-xl border border-line bg-canvas px-3 py-2 text-[13px] text-ink focus-ring focus:border-accent"
          />
        </div>
        <div>
          <label className="mb-1 block text-[12px] font-bold text-ink-soft" htmlFor="setup-pass">
            Mot de passe maître (10 caractères min.)
          </label>
          <input
            id="setup-pass"
            type="password"
            autoComplete="new-password"
            required
            minLength={10}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="w-full rounded-xl border border-line bg-canvas px-3 py-2 text-[13px] text-ink focus-ring focus:border-accent"
          />
        </div>
        <div>
          <label
            className="mb-1 block text-[12px] font-bold text-ink-soft"
            htmlFor="setup-confirm"
          >
            Confirmer le mot de passe
          </label>
          <input
            id="setup-confirm"
            type="password"
            autoComplete="new-password"
            required
            minLength={10}
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            className="w-full rounded-xl border border-line bg-canvas px-3 py-2 text-[13px] text-ink focus-ring focus:border-accent"
          />
        </div>
        {error ? (
          <p role="alert" className="rounded-xl bg-red-500/10 px-3 py-2 text-[12px] font-semibold text-red-600 dark:text-red-400">
            {error}
          </p>
        ) : null}
        <button
          type="submit"
          disabled={busy}
          className="w-full rounded-xl bg-accent px-4 py-2.5 text-[13px] font-bold text-white transition-opacity hover:opacity-90 disabled:opacity-60"
        >
          {busy ? "Création en cours…" : "Créer mon compte propriétaire"}
        </button>
      </form>
    </AuthCard>
  );
}

function PostSetupTotpScreen({ onDone }: { onDone: () => void }) {
  const [payload, setPayload] = useState<TotpSetupPayload | null>(null);
  const [qrUrl, setQrUrl] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    void startTotpSetup()
      .then(async (res) => {
        if (!active) return;
        setPayload(res);
        const qr = await import("qrcode");
        const url = await qr.toDataURL(res.otpauth_uri, { width: 200, margin: 1 });
        if (active) setQrUrl(url);
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : "Erreur TOTP");
      });
    return () => {
      active = false;
    };
  }, []);

  const handleEnable = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await enableTotp(code.trim());
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Code invalide.");
    } finally {
      setBusy(false);
    }
  };

  const handleCopy = async () => {
    if (!payload) return;
    try {
      await navigator.clipboard.writeText(payload.secret);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* presse-papiers indisponible */
    }
  };

  return (
    <AuthCard
      title="Double authentification (recommandé)"
      subtitle="Scanne ce QR code avec Aegis, Ente Auth, Bitwarden ou Google Authenticator."
    >
      <div className="space-y-4">
        {payload === null && !error ? (
          <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-line bg-canvas px-4 py-8 text-ink-muted">
            <Loader2 className="size-5 animate-spin text-accent" />
            <p className="text-[12px] font-semibold">Génération du QR code…</p>
          </div>
        ) : null}
        {qrUrl ? (
          <div className="flex flex-col items-center gap-2 rounded-xl border border-line bg-white p-3">
            <img src={qrUrl} alt="QR code TOTP" className="size-44" />
          </div>
        ) : null}
        {payload ? (
          <div className="flex items-center justify-between gap-2 rounded-xl border border-line bg-canvas px-3 py-2">
            <code className="truncate font-mono text-[11.5px] font-semibold text-ink">
              {payload.secret}
            </code>
            <button
              type="button"
              onClick={() => void handleCopy()}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-surface-2 px-2 py-1 text-[11px] font-bold text-ink-soft hover:text-ink"
            >
              {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
              {copied ? "Copié" : "Copier"}
            </button>
          </div>
        ) : null}
        <form onSubmit={(e) => void handleEnable(e)} className="space-y-3">
          <div>
            <label className="mb-1 block text-[12px] font-bold text-ink-soft" htmlFor="totp-init-code">
              Code à 6 chiffres généré par ton application
            </label>
            <input
              id="totp-init-code"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              placeholder="123 456"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              className="w-full rounded-xl border border-line bg-canvas px-3 py-2 font-mono text-[15px] tracking-widest text-ink focus-ring focus:border-accent"
            />
          </div>
          {error ? (
            <p role="alert" className="rounded-xl bg-red-500/10 px-3 py-2 text-[12px] font-semibold text-red-600 dark:text-red-400">
              {error}
            </p>
          ) : null}
          <div className="flex gap-2">
            <button
              type="button"
              onClick={onDone}
              className="flex-1 rounded-xl border border-line bg-canvas px-3 py-2.5 text-[12.5px] font-bold text-ink-soft hover:text-ink"
            >
              Plus tard
            </button>
            <button
              type="submit"
              disabled={busy || code.trim().length < 6}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-accent px-3 py-2.5 text-[12.5px] font-bold text-white transition-opacity hover:opacity-90 disabled:opacity-60"
            >
              <ShieldCheck className="size-4" />
              {busy ? "Vérification…" : "Activer la 2FA"}
            </button>
          </div>
        </form>
      </div>
    </AuthCard>
  );
}

function LoginScreen({
  oidcEnabled,
  totpRequired,
  onAuthenticated,
}: {
  oidcEnabled: boolean;
  totpRequired: boolean;
  onAuthenticated: () => void;
}) {
  const [password, setPassword] = useState("");
  const [totpCode, setTotpCode] = useState("");
  const [needTotp, setNeedTotp] = useState(totpRequired);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await loginLocal(password, needTotp ? totpCode.trim() : undefined);
      onAuthenticated();
    } catch (err) {
      if (err instanceof LocalAuthError && err.kind === "totp_required") {
        setNeedTotp(true);
        setError("Saisis ton code d'authentification à deux facteurs.");
      } else {
        setError(err instanceof Error ? err.message : "Connexion refusée.");
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthCard title="Connexion à Lavande" subtitle="Déverrouille ta boîte auto-hébergée.">
      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3.5">
        <div>
          <label className="mb-1 block text-[12px] font-bold text-ink-soft" htmlFor="login-pass">
            Mot de passe maître
          </label>
          <input
            id="login-pass"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="w-full rounded-xl border border-line bg-canvas px-3 py-2 text-[13px] text-ink focus-ring focus:border-accent"
          />
        </div>
        {needTotp ? (
          <div>
            <label className="mb-1 block text-[12px] font-bold text-ink-soft" htmlFor="login-totp">
              Code à 6 chiffres (TOTP)
            </label>
            <input
              id="login-totp"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              required
              placeholder="123 456"
              value={totpCode}
              onChange={(e) => setTotpCode(e.target.value)}
              className="w-full rounded-xl border border-line bg-canvas px-3 py-2 font-mono text-[15px] tracking-widest text-ink focus-ring focus:border-accent"
            />
          </div>
        ) : null}
        {error ? (
          <p role="alert" className="rounded-xl bg-red-500/10 px-3 py-2 text-[12px] font-semibold text-red-600 dark:text-red-400">
            {error}
          </p>
        ) : null}
        <button
          type="submit"
          disabled={busy}
          className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-accent px-4 py-2.5 text-[13px] font-bold text-white transition-opacity hover:opacity-90 disabled:opacity-60"
        >
          <KeyRound className="size-4" />
          {busy ? "Connexion…" : "Se connecter"}
        </button>
      </form>
      {oidcEnabled ? (
        <div className="mt-4 border-t border-line pt-4">
          <a
            href={`${import.meta.env.BASE_URL}auth/login`}
            className="block w-full rounded-xl border border-line bg-canvas px-4 py-2 text-center text-[12.5px] font-bold text-ink-soft no-underline hover:text-ink"
          >
            Se connecter avec SSO (OIDC)
          </a>
        </div>
      ) : null}
    </AuthCard>
  );
}
