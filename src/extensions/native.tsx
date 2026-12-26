import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { Play } from "lucide-react";
import { errorText, request } from "@/lib/api";
import { storePath, type Installed } from "./store";
import { AliasesPanel } from "./umbra";
import { field, primary } from "./styles";

const AntispamSettings = lazy(() => import("@/components/antispam-settings"));

export function NativePanel({ item, signal, standalone }: { item: Installed; signal?: AbortSignal; standalone?: boolean }) {
  const [session, setSession] = useState<AbortSignal>();
  useEffect(() => {
    const controller = new AbortController();
    const close = () => controller.abort();
    signal?.addEventListener("abort", close);
    if (!signal?.aborted) setSession(controller.signal);
    return () => { close(); signal?.removeEventListener("abort", close); };
  }, [signal]);
  const { manifest: { id, panel }, sha256 } = item;
  const invoke = useCallback(<T,>(action: string, input: object) => request<T>(`${storePath}/${id}/actions`, {
    method: "POST", body: { sha256, request: { ...input, action } }, signal: session, timeout: 30_000,
  }), [id, sha256, session]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [output, setOutput] = useState<string>();
  const [input, setInput] = useState("");
  const tooLong = input.length > 4096 || new TextEncoder().encode(input).length > 4096;
  if (!session || session.aborted || !item.enabled) return null;
  if (panel.kind === "rspamd") return (
    <Suspense fallback={<p role="status">Chargement de Rspamd…</p>}>
      <AntispamSettings invoke={invoke} signal={session} />
    </Suspense>
  );
  if (panel.kind === "aliases") return <AliasesPanel invoke={invoke} advanced={id === "umbra"} standalone={standalone} />;
  return (
    <form className="space-y-2" onSubmit={async (event) => {
      event.preventDefault();
      if (tooLong || busy) return;
      setOutput(undefined);
      setBusy(true);
      setError("");
      try {
        const result = await invoke<{ output: string }>("run", { input });
        if (typeof result?.output !== "string") throw new Error("Réponse de l’extension invalide.");
        setOutput(result.output);
      } catch (reason) {
        setError(errorText(reason));
      } finally {
        setBusy(false);
      }
    }}>
      <label className="block font-semibold text-ink">{panel.label}
        <textarea name="input" rows={2} className={`${field} mt-1 font-normal`} disabled={busy} aria-invalid={tooLong}
          value={input} onChange={(event) => { setInput(event.target.value); setError(""); setOutput(undefined); }} />
      </label>
      {tooLong && <p role="alert">Le texte dépasse 4 096 octets en UTF-8.</p>}
      <button className={primary} disabled={busy || tooLong}><Play size={15} aria-hidden />{panel.button}</button>
      {output !== undefined && <output className="block rounded-xl bg-surface-2 p-3 whitespace-pre-wrap text-ink">{output}</output>}
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
