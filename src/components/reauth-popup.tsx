import { useEffect, useState } from "react";
import { Check, Copy, ExternalLink, Eye, EyeOff, KeyRound, Loader2, RefreshCw, X } from "lucide-react";
import { errorText } from "@/lib/api";
import { openExternal } from "@/lib/open-external";
import { cn } from "@/lib/utils";

export type ReauthDeviceCode = {
  userCode: string;
  verificationUri: string;
  expiresAt: number;
};

export type ReauthPopupAlert = {
  accountId: string;
  label: string;
  email: string;
  deviceCode?: ReauthDeviceCode;
};

export type ReauthPopupProps = {
  alert: ReauthPopupAlert | null;
  isPassword?: boolean;
  onDismiss: () => void;
  onReconnect: (accountId: string) => void;
  onUpdatePassword?: (accountId: string, password: string) => Promise<void>;
};

export function ReauthPopup({
  alert,
  isPassword = false,
  onDismiss,
  onReconnect,
  onUpdatePassword,
}: ReauthPopupProps) {
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const expiresAt = alert?.deviceCode?.expiresAt ?? null;
  useEffect(() => {
    setBusy(false);
    setPassword("");
    setShowPassword(false);
    setPasswordError(null);
  }, [alert?.accountId, alert?.deviceCode?.userCode]);

  useEffect(() => {
    if (!expiresAt) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [expiresAt]);

  if (!alert) return null;

  const accountName = alert.label.trim() || alert.accountId;
  const device = alert.deviceCode;
  const passwordMode = isPassword && !device && typeof onUpdatePassword === "function";
  const remainingSec = device ? Math.max(0, Math.ceil((device.expiresAt - now) / 1000)) : 0;
  const remainingLabel = `${Math.floor(remainingSec / 60)}:${String(remainingSec % 60).padStart(2, "0")}`;

  const copyCode = () => {
    if (!device) return;
    navigator.clipboard?.writeText(device.userCode).then(
      () => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 2000);
      },
      () => setCopied(false),
    );
  };

  const submitPassword = async () => {
    if (!onUpdatePassword || !password) {
      setPasswordError("Saisis le nouveau mot de passe.");
      return;
    }
    setBusy(true);
    setPasswordError(null);
    try {
      await onUpdatePassword(alert.accountId, password);
      setPassword("");
    } catch (failure) {
      setPasswordError(errorText(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="alert"
      aria-label={
        passwordMode
          ? `Mot de passe requis pour ${accountName}`
          : `Connexion expirée pour ${accountName}`
      }
      className={cn(
        "pointer-events-auto fixed top-3 right-3 left-3 z-[70] sm:top-5 sm:right-5 sm:left-auto sm:w-[360px]",
        "rounded-3xl border border-accent-ring bg-surface p-4 shadow-xl",
      )}
    >
      <div className="flex items-start gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-2xl bg-accent-soft text-accent-ink">
          {passwordMode ? (
            <KeyRound className="size-4.5" strokeWidth={2.2} />
          ) : (
            <RefreshCw className="size-4.5" strokeWidth={2.2} />
          )}
        </span>

        <div className="min-w-0 flex-1">
          <p className="text-[10.5px] font-bold tracking-[0.14em] text-accent-ink uppercase">
            {passwordMode ? "Mot de passe requis" : "Connexion expirée"}
          </p>
          <p className="truncate text-[14px] font-extrabold tracking-tight text-ink">{accountName}</p>
          {alert.email ? (
            <p className="truncate text-[11.5px] font-medium text-ink-muted">{alert.email}</p>
          ) : null}
        </div>

        <button
          type="button"
          aria-label="Fermer"
          onClick={onDismiss}
          className="focus-ring -mt-1 -mr-1 grid size-9 shrink-0 place-items-center rounded-full text-ink-muted transition-colors hover:bg-surface-2 hover:text-ink"
        >
          <X className="size-4" strokeWidth={2.2} />
        </button>
      </div>

      {device ? (
        <div className="mt-3 space-y-2.5">
          <p className="text-[11.5px] leading-relaxed font-medium text-ink-muted">
            Saisis ce code sur Microsoft pour reconnecter ce compte
            {remainingSec > 0 ? (
              <span className="ml-1 font-bold text-ink tabular-nums">({remainingLabel})</span>
            ) : (
              <span className="ml-1 font-bold text-rose-600 dark:text-rose-300">(expiré)</span>
            )}
            {" :"}
          </p>
          <div className="flex items-center justify-between gap-2 rounded-2xl border border-line bg-surface-2 px-3.5 py-2.5">
            <code className="font-mono text-[16px] font-extrabold tracking-[0.14em] text-ink select-all">
              {device.userCode}
            </code>
            <button
              type="button"
              onClick={copyCode}
              className="focus-ring inline-flex min-h-8 items-center gap-1 rounded-full border border-line bg-surface px-2.5 text-[11.5px] font-bold text-ink transition-colors hover:bg-surface-2"
            >
              {copied ? <Check className="size-3.5 text-accent-ink" /> : <Copy className="size-3.5" />}
              <span>{copied ? "Copié" : "Copier"}</span>
            </button>
          </div>
          <button
            type="button"
            onClick={() => openExternal(device.verificationUri)}
            className="focus-ring inline-flex min-h-10 w-full items-center justify-center gap-1.5 rounded-full bg-accent px-3.5 text-[12.5px] font-bold text-accent-contrast shadow-[0_8px_20px_-10px_var(--accent)] transition-all hover:brightness-105 active:scale-95"
          >
            <ExternalLink className="size-4" strokeWidth={2.2} />
            <span>Ouvrir la page Microsoft</span>
          </button>
        </div>
      ) : passwordMode ? (
        <form
          className="mt-3 space-y-2.5"
          onSubmit={(event) => {
            event.preventDefault();
            void submitPassword();
          }}
        >
          <p className="text-[11.5px] leading-relaxed font-medium text-ink-muted">
            Le serveur a refusé le mot de passe de ce compte. Saisis le nouveau mot de passe pour
            reprendre la synchronisation.
          </p>
          <div className="relative">
            <input
              type={showPassword ? "text" : "password"}
              aria-label={`Nouveau mot de passe pour ${accountName}`}
              autoComplete="current-password"
              placeholder="Nouveau mot de passe"
              value={password}
              disabled={busy}
              onChange={(event) => {
                setPassword(event.target.value);
                if (passwordError) setPasswordError(null);
              }}
              className="focus-ring h-10 w-full rounded-2xl border border-line bg-surface-2 pr-10 pl-3.5 text-[12.5px] font-medium text-ink placeholder:text-ink-muted"
            />
            <button
              type="button"
              aria-label={showPassword ? "Masquer le mot de passe" : "Afficher le mot de passe"}
              onClick={() => setShowPassword((value) => !value)}
              className="focus-ring absolute top-1/2 right-1.5 grid size-8 -translate-y-1/2 place-items-center rounded-full text-ink-muted hover:text-ink"
            >
              {showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
            </button>
          </div>
          {passwordError ? (
            <p className="text-[11.5px] font-semibold text-rose-600 dark:text-rose-300">
              {passwordError}
            </p>
          ) : null}
          <button
            type="submit"
            disabled={busy || !password}
            className="focus-ring inline-flex min-h-11 w-full items-center justify-center gap-1.5 rounded-full bg-accent px-3.5 text-[12.5px] font-bold text-accent-contrast shadow-[0_8px_20px_-10px_var(--accent)] transition-all hover:brightness-105 active:scale-95 disabled:opacity-60"
          >
            {busy ? (
              <Loader2 className="size-4 animate-spin" strokeWidth={2.2} />
            ) : (
              <Check className="size-4" strokeWidth={2.2} />
            )}
            <span>{busy ? "Vérification…" : "Mettre à jour le mot de passe"}</span>
          </button>
        </form>
      ) : (
        <>
          <p className="mt-3 text-[11.5px] leading-relaxed font-medium text-ink-muted">
            La connexion de ce compte a expiré. Reconnecte-toi pour reprendre la synchronisation.
          </p>

          <div className="mt-3 flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                onReconnect(alert.accountId);
              }}
              className="focus-ring inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-full bg-accent px-3.5 text-[12.5px] font-bold text-accent-contrast shadow-[0_8px_20px_-10px_var(--accent)] transition-all hover:brightness-105 active:scale-95 disabled:opacity-60"
            >
              {busy ? (
                <Loader2 className="size-4 animate-spin" strokeWidth={2.2} />
              ) : (
                <RefreshCw className="size-4" strokeWidth={2.2} />
              )}
              <span>{busy ? "Reconnexion…" : "Se reconnecter"}</span>
            </button>
          </div>
        </>
      )}
    </div>
  );
}
