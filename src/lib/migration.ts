import {
  mailApi,
  type BackupImportReport,
  type BackupInventory,
  type BackupInventoryAccount,
  type BackupScope,
  type ClientBackupData,
  type MergeStrategy,
} from "@/lib/api";
import { collectLocalClientData } from "@/lib/backup";
import { remoteFetch } from "@/lib/fetch";

export type MigrationAccountPreview = BackupInventoryAccount & {
  alreadyOnServer: boolean;
  needsReauthOnServer: boolean;
  reauthReason?: string;
};

async function parseError(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { error?: unknown };
    if (typeof body.error === "string" && body.error.trim() !== "") return body.error;
  } catch {
    // Corps non JSON.
  }
  return `le serveur a répondu ${response.status}`;
}

/**
 * Interroge l'inventaire du serveur distant nouvellement appairé (avant bascule
 * définitive de la coquille en mode remote) avec le jeton d'appareil reçu.
 */
export async function fetchRemoteInventory(
  serverUrl: string,
  deviceToken: string,
): Promise<BackupInventory> {
  const base = serverUrl.trim().replace(/\/+$/, "");
  const response = await remoteFetch(`${base}/api/backup/inventory`, {
    method: "GET",
    headers: {
      authorization: `Bearer ${deviceToken}`,
      accept: "application/json",
    },
  });
  if (!response.ok) throw new Error(await parseError(response));
  return (await response.json()) as BackupInventory;
}

/**
 * Compare les comptes locaux à ceux déjà présents sur le serveur et détecte
 * les comptes OAuth qui nécessiteront une ré-authentification sur le serveur
 * (ex. Google #95 : client ID bureau ≠ client ID Web serveur).
 */
export function computeMigrationAccounts(
  local: BackupInventory,
  remote: BackupInventory | null,
): MigrationAccountPreview[] {
  const remoteAccounts = remote?.accounts ?? [];
  const remoteIsHttpsServer = remote
    ? !/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::|\/|$)/i.test(remote.public_url)
    : true;

  return local.accounts.map((acc) => {
    const alreadyOnServer = remoteAccounts.some(
      (known) =>
        known.id === acc.id || known.email.toLowerCase() === acc.email.toLowerCase(),
    );
    let needsReauthOnServer = acc.needs_reauth;
    let reauthReason: string | undefined = acc.needs_reauth
      ? "Reconnexion OAuth requise"
      : undefined;

    if (acc.auth_kind === "oauth2" && acc.oauth_provider === "google" && remoteIsHttpsServer) {
      needsReauthOnServer = true;
      reauthReason =
        "Client OAuth Google différent entre le poste local et le serveur : une reconnexion en 1 clic sera proposée après le transfert.";
    }
    return {
      ...acc,
      alreadyOnServer,
      needsReauthOnServer,
      ...(reauthReason ? { reauthReason } : {}),
    };
  });
}

/**
 * Exécute la migration sélective local → serveur (#106) :
 * 1. Collecte le `LavandeBundle` sélectif auprès du démon local + `localStorage`.
 * 2. L'envoie en HTTPS au serveur cible via `/api/backup/import-bundle`.
 */
export async function runLocalToServerMigration(options: {
  serverUrl: string;
  deviceToken: string;
  scope: BackupScope;
  strategy: MergeStrategy;
  clientData?: ClientBackupData;
}): Promise<BackupImportReport> {
  const clientData = options.clientData ?? collectLocalClientData();
  const bundle = await mailApi.backupBundle(options.scope, clientData);
  const base = options.serverUrl.trim().replace(/\/+$/, "");
  const response = await remoteFetch(`${base}/api/backup/import-bundle`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${options.deviceToken}`,
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify({
      bundle,
      scope: options.scope,
      strategy: options.strategy,
    }),
  });
  if (!response.ok) throw new Error(await parseError(response));
  return (await response.json()) as BackupImportReport;
}
