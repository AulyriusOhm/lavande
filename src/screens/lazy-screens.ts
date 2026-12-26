import { lazy } from "react";

export const ConnectScreen = lazy(() =>
  import("@/screens/connect-screen").then((m) => ({ default: m.ConnectScreen })),
);
export const CleanupScreen = lazy(() =>
  import("@/screens/cleanup-screen").then((m) => ({ default: m.CleanupScreen })),
);
export const ExtensionScreen = lazy(() => import("@/screens/extension-screen"));
export const PgpScreen = lazy(() =>
  import("@/screens/pgp-screen").then((m) => ({ default: m.PgpScreen })),
);
export const ShortcutsOverlay = lazy(() =>
  import("@/components/shortcuts-overlay").then((m) => ({ default: m.ShortcutsOverlay })),
);
