import { useState } from "react";
import { WifiOff } from "lucide-react";
import { ToggleRow } from "@/components/ui/primitives";
import { connectionMode } from "@/lib/connection";
import { MAX_BODIES, offlineBodiesEnabled, setOfflineBodiesEnabled } from "@/lib/offline-cache";

export function OfflineReadingSettings() {
  const [enabled, setEnabled] = useState(offlineBodiesEnabled);
  const [failed, setFailed] = useState(false);
  if (connectionMode() === "webmail") return null;

  return (
    <div className="mt-3 border-t border-line">
      <ToggleRow
        icon={<WifiOff className="size-4" />}
        label="Lire les mails hors ligne"
        hint={`Conserve jusqu’à ${MAX_BODIES} messages sur cet appareil, sans chiffrement supplémentaire. Ni pièces jointes ni messages chiffrés. Désactiver efface ces copies.`}
        checked={enabled}
        onChange={(value) => {
          const saved = setOfflineBodiesEnabled(value);
          setFailed(!saved);
          if (saved) setEnabled(value);
        }}
      />
      {failed && <p role="alert" className="text-xs text-rose-700 dark:text-rose-200">Impossible de modifier le stockage local. Vérifie l’espace disponible.</p>}
    </div>
  );
}
