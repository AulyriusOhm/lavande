import { useState } from "react";
import { CheckCircle2, LoaderCircle } from "lucide-react";
import { errorText } from "@/lib/api";

export function useUmbraAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  function clear() {
    setError("");
    setNotice("");
  }

  async function run(operation: () => Promise<void | string>) {
    if (busy) return;
    clear();
    setBusy(true);
    try {
      const message = await operation();
      if (message) setNotice(message);
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  }

  let feedback = null;
  if (busy) {
    feedback = <p role="status" className="flex items-center gap-2"><LoaderCircle aria-hidden size={15} className="animate-spin" />Opération en cours…</p>;
  } else if (error) {
    feedback = <p role="alert" className="text-red-700 dark:text-red-300">{error}</p>;
  } else if (notice) {
    feedback = <p role="status" className="flex items-center gap-2 text-accent"><CheckCircle2 aria-hidden size={15} />{notice}</p>;
  }

  return { busy, run, clear, feedback };
}
