import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { connectionReady } from "@/lib/connection";
import App from "./App";
import "./index.css";

// Le mode remote/local est lu en IPC côté Tauri : attendre `connectionReady`
// avant le premier rendu évite que PlanningProvider, decisionDb et les hooks
// serveur ne se figent en mode local avant la réponse de la coquille.
void connectionReady.finally(() => {
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
});
