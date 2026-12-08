import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { NotesPage } from "@/components/notes-page";
import "@/styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("Élément #root absent de notes/index.html");

createRoot(root).render(
  <StrictMode>
    <NotesPage />
  </StrictMode>,
);
