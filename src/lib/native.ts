/**
 * Quelle coquille afficher. La maquette mobile dans un navigateur reste la vue
 * par défaut des builds de dev/démo (`?desktop` la force), mais une app
 * packagée n'a pas d'URL à paramétrer : la coquille Tauri de bureau doit ouvrir
 * la vue PC, celle d'Android la vue plein écran. Le webmail servi par
 * lavande-server n'est pas une maquette : navigateur de bureau → vue PC,
 * mobile → plein écran, sans cadre.
 */
export type ShellLayout = "desktop" | "native" | "stage";

type ShellSignals = {
  search: string;
  tauri: boolean;
  userAgent: string;
  webmail?: boolean;
};

export function resolveShell({ search, tauri, userAgent, webmail }: ShellSignals): ShellLayout {
  const parameters = new URLSearchParams(search);
  if (parameters.has("desktop")) return "desktop";
  if (!tauri) {
    if (parameters.has("app")) return "native";
    if (webmail) return /Android|iPhone|iPad|iPod|Mobile/i.test(userAgent) ? "native" : "desktop";
    return "stage";
  }
  return /Android/i.test(userAgent) ? "native" : "desktop";
}

export function shellLayout(): ShellLayout {
  return resolveShell({
    search: window.location.search,
    tauri: "__TAURI_INTERNALS__" in window,
    userAgent: navigator.userAgent,
    webmail: import.meta.env.VITE_WEBMAIL === "1",
  });
}

export function isNativeShell(): boolean {
  return shellLayout() === "native";
}
