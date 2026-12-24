import { useCallback, useEffect, useState } from "react";
import { Play } from "lucide-react";
import { errorText, request } from "@/lib/api";
import { type Invoke } from "./sdk";
import { storePath, type Installed } from "./store";
import { AliasesPanel, type AliasActions } from "./umbra";
import { field, primary } from "./styles";

export function NativePanel({ item, signal }: { item: Installed; signal: AbortSignal }) {
  const [session, setSession] = useState<AbortSignal>();
  useEffect(() => {
    const controller = new AbortController();
    const close = () => controller.abort();
    signal.addEventListener("abort", close);
    if (!signal.aborted) setSession(controller.signal);
    return () => { close(); signal.removeEventListener("abort", close); };
  }, [signal]);
  const { manifest: { id, panel }, sha256 } = item;
  const send = useCallback(<T,>(payload: object) => request<T>(`${storePath}/${id}/actions`, {
    method: "POST", body: { sha256, request: payload }, signal: session, timeout: 30_000,
  }), [id, sha256, session]);
  const invoke = useCallback<Invoke<AliasActions>>((action, input) => send({ ...input, action }), [send]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [output, setOutput] = useState<string>();
  const [input, setInput] = useState("");
  const tooLong = input.length > 4096 || new TextEncoder().encode(input).length > 4096;
  if (!session || session.aborted || !item.enabled) return null;
  if (panel.kind === "aliases") return <AliasesPanel invoke={invoke} />;
  return (
    <form className="space-y-2" onSubmit={async (event) => {
      event.preventDefault();
      if (tooLong || busy) return;
      setOutput(undefined);
      setBusy(true);
      setError("");
      try {
        const result = await send<{ output: string }>({ action: "run", input });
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
