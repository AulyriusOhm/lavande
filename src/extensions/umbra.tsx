import { useEffect, useState, type FormEvent } from "react";
import { Switch } from "@/components/ui/primitives";
import { errorText } from "@/lib/api";
import { defineExtension, type Invoke } from "./sdk";

type Alias = { id: string; email: string; active: boolean };
type Connection = { destination: string; binding: string };
type Page = Connection & {
  provider: "Umbra" | "Addy.io";
  capabilities: { llm_filter: boolean; quarantine: boolean; filter_logs: boolean };
  aliases: Alias[];
  page: number;
  more: boolean;
};
type Actions = {
  status: { input: Record<string, never>; output: Connection | null };
  connect: { input: { url: string; token: string }; output: Page };
  disconnect: { input: { binding: string }; output: null };
  list: { input: { binding: string; page: number }; output: Page };
  set_active: { input: { binding: string; id: string; active: boolean }; output: Pick<Alias, "id" | "active"> };
};

const button = "focus-ring min-h-11 rounded-xl border border-line px-3 font-semibold text-ink disabled:opacity-50";
const field = "focus-ring mt-1 block w-full min-w-0 rounded-xl border border-line bg-transparent px-3 py-2 text-ink";

function UmbraPanel({ invoke }: { invoke: Invoke<Actions> }) {
  const [connection, setConnection] = useState<Connection | null>();
  const [page, setPage] = useState<Page>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    invoke("status", {}).then(setConnection)
      .catch((reason) => setError(errorText(reason)));
  }, [invoke]);

  async function run(operation: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await operation();
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  }

  function connect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const url = String(data.get("url"));
    const token = String(data.get("token"));
    const password = form.elements.namedItem("token");
    if (password instanceof HTMLInputElement) password.value = "";
    void run(async () => {
      const result = await invoke("connect", { url, token });
      setConnection({ destination: result.destination, binding: result.binding });
      setPage(result);
    });
  }

  function load(number: number) {
    if (!connection) return;
    void run(async () => setPage(await invoke("list", { binding: connection.binding, page: number })));
  }

  function toggle(current: Page, id: string, active: boolean) {
    void run(async () => {
      const changed = await invoke("set_active", { binding: current.binding, id, active });
      setPage({ ...current, aliases: current.aliases.map((item) => item.id === changed.id ? { ...item, ...changed } : item) });
    });
  }

  return (
    <div className="space-y-3">
      {connection === null && (
        <form className="space-y-3" onSubmit={connect}>
          <label className="block">Adresse du service HTTPS public (port 443)
            <input name="url" type="url" required pattern="https://.+" placeholder="https://app.addy.io" className={field} />
          </label>
          <label className="block">Jeton API dédié
            <input name="token" type="password" required autoComplete="off" className={field} />
          </label>
          <p>Vérifiez l’adresse avant l’envoi. Le jeton est conservé dans le coffre de Lavande après une connexion réussie.</p>
          <button className={button} disabled={busy}>Connecter et afficher les alias</button>
        </form>
      )}
      {connection && (
        <>
          <p className="break-all font-semibold">{page && `${page.provider} · `}{connection.destination}</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={button} disabled={busy} onClick={() => load(page?.page ?? 1)}>
              {page ? "Actualiser les alias" : "Afficher les alias"}
            </button>
            <button type="button" className={button} disabled={busy} onClick={() => run(async () => {
              await invoke("disconnect", { binding: connection.binding });
              setPage(undefined);
              setConnection(null);
            })}>Déconnecter et effacer le jeton</button>
          </div>
        </>
      )}
      {error && <p role="alert" className="text-red-600 dark:text-red-300">{error}</p>}
      {(busy || (connection === undefined && !error)) && <p role="status">Chargement…</p>}
      {page && (
        <>
          <p>{page.aliases.length ? "Désactiver un alias interrompt le transfert de ses messages." : "Aucun alias sur cette page."}</p>
          <ul className="divide-y divide-line">
            {page.aliases.map((alias) => (
              <li key={alias.id} className="flex items-center justify-between gap-2 py-1">
                <span className="min-w-0 break-all text-ink">{alias.email}</span>
                <Switch checked={alias.active} disabled={busy} label={alias.email} onChange={(active) => toggle(page, alias.id, active)} />
              </li>
            ))}
          </ul>
          {(page.page > 1 || page.more) && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button type="button" className={button} disabled={busy || page.page === 1} onClick={() => load(page.page - 1)}>Précédente</button>
              <span>Page {page.page}</span>
              <button type="button" className={button} disabled={busy || !page.more} onClick={() => load(page.page + 1)}>Suivante</button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

export const umbra = defineExtension<Actions>("umbra", "Consulter les alias et activer ou suspendre le transfert de leurs messages.", UmbraPanel);
