import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Loader2, LogOut, Server } from "lucide-react";
import { errorText, mailApi, type BackupInventory, type ClientBackupData } from "@/lib/api";
import { collectLocalClientData, hasLocalDataToMigrate } from "@/lib/backup";
import {
  CODE_LENGTH,
  commitServerConnection,
  connectionReady,
  disconnectFromServer,
  inTauriShell,
  pairWithServer,
  readConnection,
  redeemPairingCode,
  type ConnectionState,
} from "@/lib/connection";
import { fetchRemoteInventory } from "@/lib/migration";
import { cn } from "@/lib/utils";
import { MigrationWizard } from "@/components/migration-wizard";
import { Badge, DButton, SectionLabel, Surface, TextInput } from "@/desktop/ui";

type PendingMigration = {
  serverUrl: string;
  deviceToken: string;
  localInventory: BackupInventory;
  localClientData: ClientBackupData;
  remoteInventory: BackupInventory | null;
  remoteInventoryError: string | null;
};

const LOCAL_STATE: ConnectionState = { mode: "local", serverUrl: null, hasToken: false };

// Le démon embarqué est décidé au démarrage côté Rust : relance l'app si possible.
async function restartApp(): Promise<boolean> {
  try {
    const { relaunch } = await import("@tauri-apps/plugin-process");
    await relaunch();
    return true;
  } catch {
    return false;
  }
}

export function ServerConnection({
  variant = "mobile",
  setup = false,
}: {
  variant?: "mobile" | "desktop";
  setup?: boolean;
}) {
  const [state, setState] = useState<ConnectionState | null>(null);
  const [serverUrl, setServerUrl] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState<"connect" | "disconnect" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pendingMigration, setPendingMigration] = useState<PendingMigration | null>(null);
  const mobile = variant === "mobile";

  useEffect(() => {
    let closed = false;
    void connectionReady
      .then(() => readConnection())
      .then((current) => {
        if (closed) return;
        setState(current);
        setServerUrl(current.serverUrl ?? "");
      })
      .catch((failure: unknown) => {
        if (!closed) setError(errorText(failure));
      });
    return () => {
      closed = true;
    };
  }, []);

  const apply = useCallback(async (key: "connect" | "disconnect", action: () => Promise<ConnectionState>) => {
    setBusy(key);
    setError(null);
    setNotice(null);
    try {
      const next = await action();
      setState(next);
      setServerUrl(next.serverUrl ?? "");
      setCode("");
      const restarted = await restartApp();
      setNotice(
        restarted
          ? "Lavande redémarre pour appliquer le nouveau mode."
          : "Redémarre Lavande pour appliquer le nouveau mode.",
      );
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(null);
    }
  }, []);

  const finalize = useCallback(async (url: string, token: string) => {
    const next = await commitServerConnection(url, token);
    setPendingMigration(null);
    setState(next);
    setServerUrl(next.serverUrl ?? "");
    setCode("");
    const restarted = await restartApp();
    setNotice(
      restarted
        ? "Lavande redémarre pour appliquer le nouveau mode."
        : "Redémarre Lavande pour appliquer le nouveau mode.",
    );
  }, []);

  const connect = useCallback(async () => {
    setBusy("connect");
    setError(null);
    setNotice(null);
    try {
      let localInventory: BackupInventory | null = null;
      if (typeof redeemPairingCode === "function" && typeof mailApi.backupInventory === "function") {
        localInventory = await mailApi.backupInventory().catch(() => null);
      }
      const localClientData = collectLocalClientData();
      if (localInventory && hasLocalDataToMigrate(localInventory, localClientData)) {
        const { serverUrl: normalizedUrl, deviceToken } = await redeemPairingCode(serverUrl, code);
        let remoteInventory: BackupInventory | null = null;
        let remoteInventoryError: string | null = null;
        try {
          remoteInventory = await fetchRemoteInventory(normalizedUrl, deviceToken);
        } catch (failure) {
          remoteInventoryError = errorText(failure);
        }
        setPendingMigration({
          serverUrl: normalizedUrl,
          deviceToken,
          localInventory,
          localClientData,
          remoteInventory,
          remoteInventoryError,
        });
        return;
      }

      const next = await pairWithServer(serverUrl, code);
      setState(next);
      setServerUrl(next.serverUrl ?? "");
      setCode("");
      const restarted = await restartApp();
      setNotice(
        restarted
          ? "Lavande redémarre pour appliquer le nouveau mode."
          : "Redémarre Lavande pour appliquer le nouveau mode.",
      );
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(null);
    }
  }, [code, serverUrl]);

  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const disconnect = () => {
    setConfirmDisconnect(false);
    void apply("disconnect", () => disconnectFromServer().then(() => LOCAL_STATE));
  };

  if (!inTauriShell()) return null;

  const remote = state?.mode === "remote";
  const ready = serverUrl.trim() !== "" && code.trim().length === CODE_LENGTH;
  const field = mobile ? "min-h-11" : "";
  const action = "h-auto min-h-11 max-w-full shrink py-2 whitespace-normal";
  const hint = "text-[12px] leading-relaxed font-medium text-ink-muted";

  return (
    <div className="space-y-3 wrap-anywhere">
      {(!setup || remote) && (
        <Surface className="p-3.5">
          <SectionLabel>Mode de connexion</SectionLabel>
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <Badge tone={remote ? "green" : "neutral"}>
              {state === null ? "lecture…" : remote ? "Connecté au serveur" : "Mode local"}
            </Badge>
            {state?.serverUrl ? (
              <span className="min-w-0 truncate font-mono text-[11.5px] font-semibold text-ink-muted">
                {state.serverUrl}
              </span>
            ) : null}
          </div>
          <p className={cn("mt-2", hint)}>
            {remote
              ? "Cet appareil est connecté à ton serveur Lavande ; le service local reste arrêté."
              : "Cet appareil relève tes boîtes en local. Appaire-le à un serveur Lavande pour partager comptes, planning et préférences avec le webmail et tes autres appareils."}
          </p>
          {remote ? (
            confirmDisconnect ? (
              <div className="mt-2.5 flex flex-wrap items-center gap-2">
                <DButton variant="danger" className={action} disabled={busy !== null} onClick={disconnect}>
                  {busy === "disconnect" ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <LogOut className="size-3.5" />
                  )}
                  Confirmer la déconnexion (redémarre l'app)
                </DButton>
                <DButton
                  variant="ghost"
                  className={mobile ? "min-h-11 rounded-full" : ""}
                  disabled={busy !== null}
                  onClick={() => setConfirmDisconnect(false)}
                >
                  Annuler
                </DButton>
              </div>
            ) : (
              <DButton
                variant="danger"
                className={cn("mt-2.5", action)}
                disabled={busy !== null}
                onClick={() => setConfirmDisconnect(true)}
              >
                {busy === "disconnect" ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <LogOut className="size-3.5" />
                )}
                Déconnecter du serveur
              </DButton>
            )
          ) : null}
        </Surface>
      )}

      {remote ? null : pendingMigration ? (
        <MigrationWizard
          serverUrl={pendingMigration.serverUrl}
          deviceToken={pendingMigration.deviceToken}
          localInventory={pendingMigration.localInventory}
          localClientData={pendingMigration.localClientData}
          remoteInventory={pendingMigration.remoteInventory}
          remoteInventoryError={pendingMigration.remoteInventoryError}
          onFinish={() => finalize(pendingMigration.serverUrl, pendingMigration.deviceToken)}
          onSkip={() => finalize(pendingMigration.serverUrl, pendingMigration.deviceToken)}
          onCancel={() => setPendingMigration(null)}
        />
      ) : (
        <Surface className={setup ? "rounded-none border-0 bg-transparent" : "p-3.5"}>
          {setup ? (
            <p className="text-[13px] leading-relaxed font-medium text-ink-soft">
              Retrouve les comptes, les tâches et les réglages de ton serveur sur cet appareil.
            </p>
          ) : (
            <div className="flex items-center gap-1.5">
              <Server className="size-3.5 text-ink-muted" />
              <SectionLabel>Appairer un serveur</SectionLabel>
            </div>
          )}
          <p className={cn("mt-2", hint)}>
            Dans le webmail, ouvre <strong>Réglages → Appareils connectés → Ajouter un appareil</strong> pour
            obtenir le code à 6 caractères.
          </p>
          <div className="mt-5 space-y-4">
            <label className="block space-y-1.5 text-[12.5px] font-semibold text-ink-soft">
              <span>URL du serveur</span>
              <TextInput
                inputMode="url"
                autoCapitalize="none"
                aria-label="URL du serveur"
                className={field}
                value={serverUrl}
                placeholder="https://lavande.exemple"
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setServerUrl(event.target.value)}
              />
            </label>
            <label className="block space-y-1.5 text-[12.5px] font-semibold text-ink-soft">
              <span>Code d'appairage</span>
              <TextInput
                aria-label="Code d'appairage"
                className={cn(field, "font-mono tracking-[0.2em] uppercase")}
                maxLength={CODE_LENGTH}
                value={code}
                placeholder="ABC123"
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setCode(event.target.value.toUpperCase())}
              />
            </label>
            <DButton
              variant="primary"
              className={cn(action, "shadow-none", mobile && "w-full")}
              disabled={busy !== null || !ready}
              onClick={() => void connect()}
            >
              {busy === "connect" && <Loader2 className="size-3.5 animate-spin" />}
              Connecter
            </DButton>
          </div>
        </Surface>
      )}

      {error !== null ? (
        <p className="flex items-start gap-1.5 rounded-xl bg-rose-500/10 px-2.5 py-2 text-[11.5px] font-semibold text-rose-700 dark:text-rose-300">
          <AlertTriangle className="mt-px size-3.5 shrink-0" />
          {error}
        </p>
      ) : null}
      {notice !== null ? (
        <p className="rounded-xl bg-accent-soft px-2.5 py-2 text-[11.5px] font-semibold text-accent-ink">
          {notice}
        </p>
      ) : null}
    </div>
  );
}
