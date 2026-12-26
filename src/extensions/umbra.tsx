import { useEffect, useMemo, useState, type FormEvent } from "react";
import { KeyRound } from "lucide-react";
import { errorText } from "@/lib/api";
import { defineExtension } from "./sdk";
import { field, primary } from "./styles";
import type { AliasActions, AliasInvoke, Connection, Page } from "./umbra-api";
import { AliasManager } from "./umbra-manager";
import { useUmbraAction } from "./umbra-manager-action";
import { invalidateUmbra } from "./use-umbra";

export type { AliasActions } from "./umbra-api";

export function AliasesPanel({ invoke, advanced = false, standalone = false }: {
  invoke: AliasInvoke; advanced?: boolean; standalone?: boolean;
}) {
  const [connection, setConnection] = useState<Connection | Page | null>();
  const [error, setError] = useState("");
  const { busy, run, feedback } = useUmbraAction();
  const [pending, setPending] = useState(false);
  const [revision, setRevision] = useState(0);
  const session = useMemo(() => {
    if (!connection) return;
    const request: AliasInvoke = async (action, input) => {
      setPending(true);
      try {
        return await invoke(action, input);
      } finally {
        setPending(false);
      }
    };
    return { binding: connection.binding, destination: connection.destination, invoke: request };
  }, [connection, invoke]);

  useEffect(() => {
    let current = true;
    setConnection(undefined);
    setError("");
    invoke("status", {}).then(async (result) => {
      if (!current) return;
      if (!result || !standalone) return setConnection(result);
      const page = await invoke("list", { binding: result.binding, page: 1 });
      if (page.binding !== result.binding || page.destination !== result.destination) throw new Error("Connexion modifiée. Rouvrez l’onglet.");
      if (current) setConnection(page);
    }).catch((reason) => {
      if (current) setError(errorText(reason));
    });
    return () => { current = false; };
  }, [invoke, standalone, revision]);

  function connect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const url = String(data.get("url"));
    const token = String(data.get("token"));
    const password = form.elements.namedItem("token");
    if (password instanceof HTMLInputElement) password.value = "";
    void run(async () => {
      setConnection(await invoke("connect", { url, token }));
      if (advanced) invalidateUmbra();
    });
  }

  if (connection === undefined) return error ? (
    <div className="space-y-2">
      <p role="alert">{error}</p>
      <button type="button" className={primary} onClick={() => setRevision((n) => n + 1)}>Réessayer</button>
    </div>
  ) : <p role="status">Chargement…</p>;
  return (
    <fieldset className="min-w-0 space-y-3" disabled={busy || pending} aria-busy={busy || pending}>
      {connection && session ? (
        <AliasManager session={session} advanced={advanced} initialPage={"aliases" in connection ? connection : undefined}
          disconnect={standalone ? undefined : () => run(async () => {
            await invoke("disconnect", { binding: connection.binding });
            setConnection(null);
            if (advanced) invalidateUmbra();
          })} />
      ) : (
        <form className="space-y-3" onSubmit={connect}>
          <label className="block font-semibold text-ink">Adresse du service HTTPS public (port 443)
            <input name="url" type="url" required pattern="https://.+" placeholder="https://alias.exemple.fr"
              autoCapitalize="none" spellCheck={false} className={`${field} mt-1 font-normal`} />
          </label>
          <label className="block font-semibold text-ink">Jeton API dédié
            <input name="token" type="password" required autoComplete="off" className={`${field} mt-1 font-normal`} />
          </label>
          <p>Vérifiez l’adresse avant l’envoi. Le jeton est conservé dans le coffre de Lavande après une connexion réussie.</p>
          <button className={primary}><KeyRound aria-hidden size={16} />Connecter et afficher les alias</button>
        </form>
      )}
      {feedback}
    </fieldset>
  );
}

export const umbra = defineExtension<AliasActions>("umbra", "Consulter les alias et activer ou suspendre le transfert de leurs messages.", AliasesPanel);
