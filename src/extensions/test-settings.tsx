import { useState } from "react";
import { useExtensionSettings, type ExtensionSectionId } from "./settings";

export function ExtensionsSettings() {
  const [active, setActive] = useState<ExtensionSectionId | null>(null);
  const extensions = useExtensionSettings();
  return (
    <>
      <nav aria-label="Rubriques">
        {extensions.sections.map(({ id, label }) => (
          <button type="button" key={id} onClick={() => setActive(id)}>Rubrique : {label}</button>
        ))}
      </nav>
      {extensions.panel(active, () => setActive(null)) ?? extensions.shop(setActive)}
    </>
  );
}
