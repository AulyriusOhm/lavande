import { useState, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { DesktopPlanning, NewTaskDialog } from "@/desktop/planning";
import { MailStoreProvider } from "@/lib/store";
import { PlanningProvider } from "@/lib/planning-store";
import { PrefsProvider } from "@/lib/prefs";
import { ThemeProvider } from "@/lib/theme";
import type { TaskState } from "@/lib/tasks";
import { LOCAL_SCHEMA_VERSION, docKey, type Doc } from "@/lib/sync/merge";
import { createDevice, createMemoryStorage, emptyState, type SyncStorage } from "@/lib/sync/storage";

vi.stubEnv("VITE_MAIL_BACKEND", "demo");

function taskDoc(
  id: string,
  title: string,
  state: TaskState,
  extra: Record<string, unknown> = {},
): Doc {
  return {
    id,
    kind: "task",
    v: LOCAL_SCHEMA_VERSION,
    raw: {
      title,
      meta: "manuel",
      state,
      due: "demain",
      dueTone: "soon",
      ...extra,
    },
    fields: {},
    readOnly: false,
    updatedAt: new Date(0).toISOString(),
  };
}

function seededStorage(docs: Doc[]): SyncStorage {
  const base = emptyState(createDevice("test", "test"));
  return createMemoryStorage({
    ...base,
    docs: Object.fromEntries(docs.map((doc) => [docKey(doc.kind, doc.id), doc])),
  });
}

function PlanningWithDialog() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <DesktopPlanning onNewTask={() => setOpen(true)} onOpenSync={() => {}} />
      <NewTaskDialog open={open} onClose={() => setOpen(false)} />
    </>
  );
}

function mount(storage: SyncStorage) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <PrefsProvider>
      <ThemeProvider>
        <PlanningProvider storage={storage}>
          <MailStoreProvider>{children}</MailStoreProvider>
        </PlanningProvider>
      </ThemeProvider>
    </PrefsProvider>
  );
  return render(<PlanningWithDialog />, { wrapper });
}

beforeEach(() => {
  window.localStorage.clear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ keys: [] }) }) as unknown as Response),
  );
});

describe("Nouvelle tâche · focus", () => {
  it("cible le titre, boucle dans les deux sens et revient au déclencheur après Échap", () => {
    mount(seededStorage([taskDoc("a", "Relire", "todo")]));
    const trigger = screen.getByRole("button", { name: "Nouvelle tâche" });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = within(screen.getByRole("dialog", { name: "Nouvelle tâche" }));
    expect(document.activeElement).toBe(dialog.getByLabelText("Intitulé"));
    const close = dialog.getByRole("button", { name: "Fermer" });
    const cancel = dialog.getByRole("button", { name: "Annuler" });
    close.focus();
    fireEvent.keyDown(close, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(cancel);
    fireEvent.keyDown(cancel, { key: "Tab" });
    expect(document.activeElement).toBe(close);
    fireEvent.keyDown(close, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("cible la tâche créée ou le déclencheur si le filtre masque la carte", () => {
    mount(seededStorage([taskDoc("a", "Relire", "todo")]));
    const trigger = screen.getByRole("button", { name: "Nouvelle tâche" });
    const create = (title: string) => {
      trigger.focus();
      fireEvent.click(trigger);
      const input = screen.getByLabelText("Intitulé");
      fireEvent.change(input, { target: { value: title } });
      expect(fireEvent.keyDown(input, { key: "Enter" })).toBe(false);
      expect(screen.queryByRole("dialog")).toBeNull();
    };
    create("Nouvelle carte");
    expect(document.activeElement).toBe(screen.getByText("Nouvelle carte").closest("button"));
    fireEvent.change(screen.getByLabelText("Rechercher une tâche"), { target: { value: "Relire" } });
    create("Carte masquée");
    expect(document.activeElement).toBe(trigger);
  });
});

describe("Kanban PC (#6) · recherche, filtres, ajout rapide et sous-tâches", () => {
  it("conserve le filtre et les tâches en basculant entre tableau et liste", () => {
    mount(seededStorage([taskDoc("a", "Relire", "todo"), taskDoc("b", "Publier", "doing")]));
    fireEvent.change(screen.getByLabelText("Rechercher une tâche"), { target: { value: "Relire" } });
    fireEvent.click(screen.getByRole("button", { name: "Liste" }));
    expect(screen.getByTestId("task-card").dataset.density).toBe("compact");
    fireEvent.click(screen.getByRole("button", { name: "Tableau" }));
    expect(screen.getByTestId("task-card").textContent).toContain("Relire");
  });

  it("filtre les tâches par recherche texte et par filtre En retard / Avec mail", () => {
    mount(
      seededStorage([
        taskDoc("a", "Corriger l'autodétection OVH", "todo", { dueTone: "late", due: "il y a 2 j" }),
        taskDoc("b", "Répondre à Camille", "doing", { mailId: "1" }),
        taskDoc("c", "Archiver les factures", "done", { dueTone: "none", due: "hier" }),
      ]),
    );

    expect(screen.getAllByTestId("task-card")).toHaveLength(3);

    fireEvent.change(screen.getByLabelText("Rechercher une tâche"), { target: { value: "OVH" } });
    expect(screen.getAllByTestId("task-card")).toHaveLength(1);
    expect(screen.getAllByTestId("task-card")[0].textContent).toContain("Corriger l'autodétection OVH");

    fireEvent.click(screen.getByLabelText("Effacer la recherche"));
    expect(screen.getAllByTestId("task-card")).toHaveLength(3);

    fireEvent.click(screen.getByTestId("quick-filter-late"));
    expect(screen.getAllByTestId("task-card")).toHaveLength(1);
    expect(screen.getAllByTestId("task-card")[0].textContent).toContain("OVH");

    fireEvent.click(screen.getByTestId("quick-filter-mail"));
    expect(screen.getAllByTestId("task-card")).toHaveLength(1);
    expect(screen.getAllByTestId("task-card")[0].textContent).toContain("Camille");
  });

  it("ajoute une tâche rapidement directement dans une colonne précise", () => {
    mount(seededStorage([taskDoc("a", "Tâche existante", "todo")]));

    fireEvent.click(screen.getByLabelText("Ajouter une tâche dans En cours"));
    const input = screen.getByLabelText("Titre de la tâche dans En cours");
    fireEvent.change(input, { target: { value: "Déployer la 0.9.9" } });
    fireEvent.submit(input.closest("form")!);

    expect(within(screen.getByTestId("column-doing")).getByText("Déployer la 0.9.9")).toBeTruthy();
  });

  it("explique le stockage local et garde un accès aux réglages", () => {
    mount(seededStorage([taskDoc("a", "Relire", "todo")]));
    const local = screen.getByRole("button", { name: "En local" });
    local.focus();
    fireEvent.click(local);
    const detail = within(screen.getByRole("dialog", { name: "En local" }));
    expect(detail.getByText(/enregistrées sur cet appareil/)).toBeTruthy();
    expect(detail.getByRole("button", { name: "Ouvrir les réglages" })).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(document.activeElement).toBe(local);
  });

  it("déplie les libellés de Plus et les replie au clavier sans ouvrir la tâche", () => {
    mount(seededStorage([taskDoc("a", "Relire", "doing")]));
    const more = screen.getByRole("button", { name: /Plus d’actions pour « Relire »/ });
    const back = screen.getByLabelText("Revenir « Relire » en À faire");
    expect(more.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(more);
    expect(more.getAttribute("aria-expanded")).toBe("true");
    expect(back.textContent).toBe("À faire");
    back.focus();
    fireEvent.keyDown(back, { key: "Escape" });
    expect(document.activeElement).toBe(more);
    expect(more.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(back);
    expect(within(screen.getByTestId("column-todo")).getByText("Relire")).toBeTruthy();
  });

  it("avance une carte ou la marque faite d'un clic sans ouvrir le panneau", () => {
    mount(seededStorage([taskDoc("a", "Relancer le client", "todo")]));

    fireEvent.click(screen.getByLabelText("Passer « Relancer le client » en En cours"));
    expect(within(screen.getByTestId("column-doing")).getByText("Relancer le client")).toBeTruthy();

    fireEvent.click(screen.getByLabelText("Marquer « Relancer le client » comme fait"));
    expect(within(screen.getByTestId("column-done")).getByText("Relancer le client")).toBeTruthy();
  });

  it("permet d'ajouter, cocher et supprimer des sous-tâches avec calcul auto de la progression", () => {
    mount(seededStorage([taskDoc("a", "Préparer la release", "doing")]));

    fireEvent.click(screen.getByTestId("task-card"));

    const input = screen.getByLabelText("Nouvelle sous-tâche");
    fireEvent.change(input, { target: { value: "Mettre à jour le changelog" } });
    fireEvent.submit(input.closest("form")!);

    fireEvent.change(screen.getByLabelText("Nouvelle sous-tâche"), {
      target: { value: "Vérifier les signatures" },
    });
    fireEvent.submit(screen.getByLabelText("Nouvelle sous-tâche").closest("form")!);

    expect(within(screen.getByTestId("task-card")).getByText("0/2")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Mettre à jour le changelog" }));
    expect(within(screen.getByTestId("task-card")).getByText("1/2")).toBeTruthy();
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("50");

    fireEvent.click(screen.getByLabelText("Supprimer la sous-tâche Vérifier les signatures"));
    expect(within(screen.getByTestId("task-card")).getByText("1/1")).toBeTruthy();
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("100");
  });

  it("duplique une tâche et efface les tâches terminées", () => {
    mount(
      seededStorage([
        taskDoc("a", "Audit sécurité", "todo"),
        taskDoc("b", "Tâche finie", "done"),
      ]),
    );

    fireEvent.click(within(screen.getByTestId("column-todo")).getByTestId("task-card"));
    fireEvent.click(screen.getByRole("button", { name: "Dupliquer" }));

    expect(within(screen.getByTestId("column-todo")).getByText("Audit sécurité (copie)")).toBeTruthy();

    fireEvent.click(screen.getByLabelText("Effacer les tâches terminées"));
    expect(within(screen.getByTestId("column-done")).queryByText("Tâche finie")).toBeNull();
  });
});
