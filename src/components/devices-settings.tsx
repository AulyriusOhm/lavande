import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  AlertTriangle,
  Loader2,
  Monitor,
  QrCode,
  RefreshCw,
  Smartphone,
  Trash2,
  X,
} from "lucide-react";
import { errorText, mailApi, type ServerDevice, type ServerPairing } from "@/lib/api";
import { useMailStore } from "@/lib/store";
import { useEscapeLayer } from "@/desktop/escape";
import { useBackLayer } from "@/lib/back";
import { useFocusTrap } from "@/components/ui/modal-dialog";
import { cn } from "@/lib/utils";
import { Badge, DButton, DIconButton, SectionLabel, Surface } from "@/desktop/ui";

const DAY = new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium" });
const STAMP = new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium", timeStyle: "short" });

/** Le serveur date en secondes Unix, l'affichage veut des millisecondes. */
const toDate = (unix: number) => new Date(unix * 1000);

function formatDay(unix: number): string {
  const date = toDate(unix);
  return Number.isNaN(date.getTime()) ? "—" : DAY.format(date);
}

/** Activité récente en relatif ; la date exacte au-delà d'un jour. */
function formatLastSeen(unix: number): string {
  const elapsed = Date.now() - unix * 1000;
  if (!Number.isFinite(elapsed) || elapsed < 0) return formatDay(unix);
  const minutes = Math.floor(elapsed / 60_000);
  if (minutes < 1) return "à l'instant";
  if (minutes < 60) return `il y a ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `il y a ${hours} h`;
  return STAMP.format(toDate(unix));
}

function remainingSeconds(expiresAt: number): number {
  return Math.max(0, Math.ceil(expiresAt - Date.now() / 1000));
}

function countdown(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  return `${String(minutes).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

/** « ABC123 » se lit mieux espacé : « A B C 1 2 3 ». */
const spacedCode = (code: string) => code.split("").join(" ");

function Dialog({
  label,
  onClose,
  children,
}: {
  label: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useEscapeLayer(true, onClose);
  useBackLayer(true, onClose);
  useFocusTrap(dialogRef, true);

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.16 }}
      className="fixed inset-0 z-[60] grid place-items-center p-4"
    >
      <button
        type="button"
        aria-label={`Fermer ${label}`}
        onClick={onClose}
        className="absolute inset-0 cursor-default bg-scrim backdrop-blur-[2px]"
      />
      <motion.div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        initial={{ opacity: 0, y: 10, scale: 0.97 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 8, scale: 0.98 }}
        transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
        className="relative w-[min(420px,100%)] overflow-hidden rounded-[26px] border border-line bg-canvas shadow-2xl"
      >
        <header className="flex items-center gap-3 border-b border-line px-4 py-3">
          <h2 className="min-w-0 flex-1 text-[14.5px] leading-tight font-extrabold tracking-[-0.02em] text-ink">
            {label}
          </h2>
          <button
            type="button"
            aria-label="Fermer"
            onClick={onClose}
            className="focus-ring grid size-9 shrink-0 place-items-center rounded-full text-ink-soft transition-colors hover:bg-surface-2 hover:text-ink"
          >
            <X className="size-4" strokeWidth={2.2} />
          </button>
        </header>
        <div className="px-4 py-4">{children}</div>
      </motion.div>
    </motion.div>
  );
}

/**
 * `qrcode` est une dépendance lourde : elle n'entre dans le bundle qu'à
 * l'ouverture de la fenêtre, jamais au chargement du webmail.
 */
function PairingQr({ payload }: { payload: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    setFailed(false);
    setUrl(null);
    void import("qrcode")
      .then(({ toDataURL }) => toDataURL(payload, { margin: 1, width: 220 }))
      .then((data) => {
        if (alive) setUrl(data);
      })
      .catch(() => {
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [payload]);

  if (failed) {
    return (
      <p className="grid h-[220px] w-[220px] place-items-center rounded-2xl bg-surface-2 px-3 text-center text-[11.5px] font-semibold text-ink-muted">
        QR indisponible · saisis le code à la main
      </p>
    );
  }

  if (url === null) {
    return (
      <div className="grid h-[220px] w-[220px] place-items-center rounded-2xl bg-surface-2 text-ink-muted">
        <Loader2 className="size-5 animate-spin" />
        <span className="sr-only">Préparation du QR code…</span>
      </div>
    );
  }

  // Fond blanc obligatoire : un lecteur ne décode pas un QR sur fond sombre.
  return (
    <div className="grid w-fit place-items-center rounded-2xl bg-white p-2">
      <img src={url} alt="QR code d'appairage" width={220} height={220} />
    </div>
  );
}

function PairingDialog({
  pairing,
  error,
  busy,
  onClose,
  onRenew,
}: {
  pairing: ServerPairing;
  error: string | null;
  busy: boolean;
  onClose: () => void;
  onRenew: () => void;
}) {
  const [remaining, setRemaining] = useState(() => remainingSeconds(pairing.expires_at));

  useEffect(() => {
    setRemaining(remainingSeconds(pairing.expires_at));
    const timer = window.setInterval(() => setRemaining(remainingSeconds(pairing.expires_at)), 1000);
    return () => window.clearInterval(timer);
  }, [pairing.expires_at]);

  const expired = remaining <= 0;

  return (
    <Dialog label="Appairer un appareil" onClose={onClose}>
      <div className="space-y-3">
        <div className="flex justify-center">
          <PairingQr payload={pairing.qr_payload} />
        </div>

        <div className="text-center">
          <p className="text-[10px] font-bold tracking-[0.16em] text-ink-muted uppercase">Code d'appairage</p>
          <p className="mt-1 font-mono text-[24px] leading-none font-extrabold tracking-[0.18em] text-ink">
            {spacedCode(pairing.code)}
          </p>
          {expired ? (
            <p className="mt-1.5 inline-flex items-center gap-1.5 text-[12px] font-bold text-rose-700 dark:text-rose-300">
              <AlertTriangle className="size-3.5 shrink-0" />
              Code expiré
            </p>
          ) : (
            <p className="mt-1.5 font-mono text-[12px] font-semibold text-ink-muted tabular-nums">
              {countdown(remaining)}
            </p>
          )}
        </div>

        {error !== null ? (
          <p
            role="alert"
            className="rounded-xl bg-rose-500/10 px-2.5 py-2 text-[11.5px] font-semibold text-rose-700 dark:text-rose-300"
          >
            {error}
          </p>
        ) : null}

        <p className="text-center text-[11px] leading-relaxed font-medium text-ink-muted">
          Usage unique · valable 3 minutes · à saisir dans Lavande PC ou Android.
        </p>

        <div className="flex flex-wrap justify-center gap-2">
          {expired ? (
            <DButton variant="primary" size="md" disabled={busy} onClick={onRenew}>
              {busy ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
              Nouveau code
            </DButton>
          ) : null}
        </div>
      </div>
    </Dialog>
  );
}

function DevicesList({
  devices,
  onRevoke,
}: {
  devices: ServerDevice[];
  onRevoke?: (device: ServerDevice) => void;
}) {
  return (
    <ul className="divide-y divide-line/70">
      {devices.map((device) => {
        const Icon = device.kind === "android" ? Smartphone : Monitor;
        const revoked = device.revoked_at !== null;
        return (
          <li
            key={device.id}
            className={cn("flex items-center gap-2.5 px-3.5 py-2.5", revoked && "opacity-55")}
          >
            <span className="grid size-9 shrink-0 place-items-center rounded-2xl bg-surface-2 text-ink-soft">
              <Icon className="size-4" strokeWidth={2.2} />
            </span>
            <div className="min-w-0 flex-1 leading-tight">
              <p className="flex items-center gap-1.5 text-[12.5px] font-bold text-ink">
                <span className="truncate">{device.name}</span>
                {revoked ? <Badge tone="rose">Révoqué</Badge> : null}
              </p>
              <p className="truncate text-[11.5px] font-medium text-ink-muted">
                appairé le {formatDay(device.created_at)} · dernière activité{" "}
                {formatLastSeen(device.last_seen_at)}
              </p>
            </div>
            {revoked || onRevoke === undefined ? null : (
              <DButton
                variant="danger"
                size="sm"
                aria-label={`Révoquer ${device.name}`}
                onClick={() => onRevoke(device)}
              >
                <Trash2 className="size-3.5" />
                Révoquer
              </DButton>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function DevicesSettings({ variant = "desktop" }: { variant?: "mobile" | "desktop" }) {
  const { notify } = useMailStore();
  const touch = variant === "mobile";

  /** `null` : la liste n'a encore rien reçu du serveur. */
  const [devices, setDevices] = useState<ServerDevice[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pairing, setPairing] = useState<ServerPairing | null>(null);
  const [pairingBusy, setPairingBusy] = useState(false);
  const [pairingError, setPairingError] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<ServerDevice | null>(null);
  const [revokeBusy, setRevokeBusy] = useState(false);
  const [revokeError, setRevokeError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const { devices: list } = await mailApi.serverDevices();
      setDevices(list);
      setError(null);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const openPairing = async () => {
    setPairingBusy(true);
    setPairingError(null);
    try {
      setPairing(await mailApi.serverPairingCreate());
    } catch (failure) {
      setPairingError(errorText(failure));
    } finally {
      setPairingBusy(false);
    }
  };

  // Un appareil a pu s'appairer pendant que la fenêtre était ouverte : on relit
  // la liste à la fermeture plutôt que d'interroger le serveur en boucle.
  const closePairing = () => {
    setPairing(null);
    setPairingError(null);
    void load();
  };

  const confirmRevoke = async () => {
    if (revoking === null) return;
    const { id, name } = revoking;
    setRevokeBusy(true);
    setRevokeError(null);
    try {
      await mailApi.serverRevokeDevice(id);
      setRevoking(null);
      notify(`Appareil révoqué · ${name}`);
      await load();
    } catch (failure) {
      setRevokeError(errorText(failure));
    } finally {
      setRevokeBusy(false);
    }
  };

  const active = devices?.filter((device) => device.revoked_at === null) ?? [];
  const revoked = devices?.filter((device) => device.revoked_at !== null) ?? [];

  const retry = error === null ? null : (
    <div className="flex flex-wrap items-center gap-2 px-3.5 py-3">
      <p
        role="alert"
        className="flex min-w-0 flex-1 items-start gap-1.5 text-[11.5px] font-semibold text-rose-700 dark:text-rose-300"
      >
        <AlertTriangle className="mt-px size-3.5 shrink-0" />
        {error}
      </p>
      <DButton variant="ghost" size="sm" disabled={loading} onClick={() => void load()}>
        <RefreshCw className={cn("size-3.5", loading && "animate-spin")} />
        Réessayer
      </DButton>
    </div>
  );

  return (
    <div className="space-y-3">
      <Surface className="overflow-hidden">
        <div className="flex items-center gap-2 px-3.5 pt-3">
          <SectionLabel>Appareils</SectionLabel>
          <span className="text-[11px] font-semibold text-ink-muted">
            {active.length} actif{active.length > 1 ? "s" : ""}
          </span>
          <DIconButton
            label="Rafraîchir la liste des appareils"
            className={cn("ml-auto size-8", touch && "size-11")}
            disabled={loading}
            onClick={() => void load()}
          >
            <RefreshCw className={cn("size-3.5", loading && "animate-spin")} />
          </DIconButton>
        </div>

        <div className="mt-2 border-t border-line/70">
          {devices === null && loading ? (
            <div className="divide-y divide-line/70">
              {[0, 1].map((row) => (
                <div key={row} className="space-y-2 px-3.5 py-3">
                  <div className="h-3.5 w-1/3 animate-pulse rounded-full bg-surface-2" />
                  <div className="h-3 w-2/3 animate-pulse rounded-full bg-surface-2" />
                </div>
              ))}
              <p className="sr-only">Chargement des appareils…</p>
            </div>
          ) : devices === null ? (
            retry
          ) : (
            <>
              {active.length === 0 ? (
                <div className="px-3.5 py-3">
                  <p className="text-[12.5px] font-bold text-ink">Aucun appareil appairé</p>
                  <p className="mt-1 text-[11.5px] leading-relaxed font-medium text-ink-muted">
                    Un appareil rejoint le compte avec un code à usage unique : génère-le ici, puis
                    saisis-le dans Lavande PC ou Android. Chacun garde ensuite sa propre session.
                  </p>
                </div>
              ) : (
                <DevicesList devices={active} onRevoke={setRevoking} />
              )}
              {error === null ? null : retry}
              {revoked.length === 0 ? null : (
                <div className="border-t border-line/70">
                  <p className="px-3.5 pt-2.5 pb-1 text-[10.5px] font-bold tracking-[0.14em] text-ink-muted uppercase">
                    Révoqués
                  </p>
                  <DevicesList devices={revoked} />
                </div>
              )}
            </>
          )}
        </div>
      </Surface>

      <Surface className="p-3.5">
        <SectionLabel>Appairer un appareil</SectionLabel>
        <p className="mt-1.5 text-[11.5px] leading-relaxed font-medium text-ink-muted">
          Un ordinateur ou un téléphone Lavande rejoint ce compte sans mot de passe : un code à usage
          unique ouvre une session propre à l'appareil, révocable à tout moment.
        </p>
        <DButton
          variant="primary"
          size="md"
          className={cn("mt-2.5", touch && "min-h-11 w-full rounded-full")}
          disabled={pairingBusy || pairing !== null}
          onClick={() => void openPairing()}
        >
          {pairingBusy ? <Loader2 className="size-3.5 animate-spin" /> : <QrCode className="size-3.5" />}
          Appairer un appareil
        </DButton>
        {pairingError === null || pairing !== null ? null : (
          <p role="alert" className="mt-2 text-[11.5px] font-semibold text-rose-700 dark:text-rose-300">
            {pairingError}
          </p>
        )}
      </Surface>

      <AnimatePresence>
        {pairing === null ? null : (
          <PairingDialog
            key="appairage"
            pairing={pairing}
            error={pairingError}
            busy={pairingBusy}
            onClose={closePairing}
            onRenew={() => void openPairing()}
          />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {revoking === null ? null : (
          <Dialog
            key="revocation"
            label={`Révoquer ${revoking.name} ?`}
            onClose={() => {
              setRevoking(null);
              setRevokeError(null);
            }}
          >
            <div className="space-y-3">
              <p className="text-[12px] leading-relaxed font-medium text-ink-muted">
                La session de cet appareil est fermée immédiatement, flux de synchronisation compris. Un
                nouveau code sera nécessaire pour le réappairer.
              </p>
              {revokeError === null ? null : (
                <p
                  role="alert"
                  className="rounded-xl bg-rose-500/10 px-2.5 py-2 text-[11.5px] font-semibold text-rose-700 dark:text-rose-300"
                >
                  {revokeError}
                </p>
              )}
              <div className="flex flex-wrap justify-end gap-2">
                <DButton
                  variant="plain"
                  size={touch ? "lg" : "md"}
                  disabled={revokeBusy}
                  onClick={() => {
                    setRevoking(null);
                    setRevokeError(null);
                  }}
                >
                  Annuler
                </DButton>
                <DButton
                  variant="danger"
                  size={touch ? "lg" : "md"}
                  disabled={revokeBusy}
                  onClick={() => void confirmRevoke()}
                >
                  {revokeBusy ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <Trash2 className="size-3.5" />
                  )}
                  Révoquer
                </DButton>
              </div>
            </div>
          </Dialog>
        )}
      </AnimatePresence>
    </div>
  );
}

