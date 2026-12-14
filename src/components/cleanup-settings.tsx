import { useEffect, useState } from "react";
import type { CustomCategory } from "@/lib/decision";
import { decisionDb } from "@/lib/decision-db";

export function CleanupSettings({
  categories,
  onChange,
}: {
  categories: CustomCategory[];
  onChange: (categories: CustomCategory[]) => void;
}) {
  const [senders, setSenders] = useState<string[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    decisionDb()
      .listProtectedSenders()
      .then(
        (items) => {
          if (active) setSenders(items);
        },
        () => {
          if (active) setError("Impossible de charger les protections.");
        },
      );
    return () => {
      active = false;
    };
  }, []);

  async function unprotect(email: string) {
    setError("");
    try {
      await decisionDb().setSenderProtected(email, false);
      setSenders((items) => items?.filter((item) => item !== email) ?? null);
    } catch {
      setError("Impossible de retirer la protection.");
    }
  }

  return (
    <div className="space-y-4 rounded-2xl border border-line bg-surface p-5 text-[13px] text-ink">
      <p className="text-ink-soft">
        Le nettoyage propose les publicités, les notifications et les codes expirés. Les messages étoilés sont exclus.
        Aucun message n’est supprimé automatiquement.
      </p>
      {categories.length > 0 && (
        <fieldset className="divide-y divide-line">
          <legend className="font-bold">Catégories supplémentaires à proposer</legend>
          {categories.map((category) => (
            <label key={category.id} className="flex min-h-11 items-center justify-between gap-3">
              {category.name}
              <input
                type="checkbox"
                className="size-4 accent-accent"
                checked={category.cleanupEligible}
                onChange={(event) =>
                  onChange(
                    categories.map((item) =>
                      item.id === category.id ? { ...item, cleanupEligible: event.target.checked } : item,
                    ),
                  )
                }
              />
            </label>
          ))}
        </fieldset>
      )}
      <h3 className="font-bold">Expéditeurs protégés</h3>
      {error && <p role="alert" className="font-semibold text-rose-700 dark:text-rose-300">{error}</p>}
      {!senders && !error && <p>Chargement…</p>}
      {senders?.length === 0 && <p className="text-ink-muted">Aucun expéditeur protégé.</p>}
      {senders?.map((email) => (
        <div key={email} className="flex items-center justify-between gap-3 border-t border-line">
          <span className="break-all">{email}</span>
          <button
            type="button"
            className="focus-ring min-h-11 font-bold text-accent-ink"
            onClick={() => unprotect(email)}
            aria-label={`Retirer la protection de ${email}`}
          >
            Retirer
          </button>
        </div>
      ))}
    </div>
  );
}
