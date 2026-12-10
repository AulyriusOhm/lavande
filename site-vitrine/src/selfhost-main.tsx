import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { SelfhostPage } from "@/components/selfhost-page";
import "@/styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("Élément #root absent de auto-hebergement/index.html");

createRoot(root).render(
  <StrictMode>
    <SelfhostPage />
  </StrictMode>,
);
