import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { KanbanSettings } from "@/components/kanban-settings";
import { DesktopPlanning } from "@/desktop/planning";
import { MailStoreProvider } from "@/lib/store";
import { PlanningProvider } from "@/lib/planning-store";
import { PrefsProvider } from "@/lib/prefs";
import { ThemeProvider } from "@/lib/theme";
import { allAssignablePeople, primaryMyName } from "@/lib/team";
import type { TaskState } from "@/lib/tasks";
import { LOCAL_SCHEMA_VERSION, docKey, type Doc } from "@/lib/sync/merge";
import { createDevice, createMemoryStorage, emptyState, type SyncStorage } from "@/lib/sync/storage";

vi.stubEnv("VITE_MAIL_BACKEND", "demo");

function taskDoc(id: string, title: string, state: TaskState, extra: Record<string, unknown> = {}): Doc {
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

function seedTeamPrefs(extra: Record<string, unknown> = {}) {
  window.localStorage.setItem(
    "lavande.prefs",
    JSON.stringify({
      teamContext: {
        pro: {
          identity: "Roman FELDEN",
          role: "Lead dev",
          context: "",
          members: [
            { name: "Stéphane", scope: "Infra" },
            { name: "Léa", scope: "Design" },
          ],
        },
        perso: {
          identity: "Roman FELDEN",
          role: "",
          context: "",
          members: [{ name: "Camille", scope: "Client" }],
        },
      },
      ...extra,
    }),
  );
}

function mountWithProviders(ui: ReactNode, storage: SyncStorage = seededStorage([])) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <PrefsProvider>
      <ThemeProvider>
        <PlanningProvider storage={storage}>
          <MailStoreProvider>{children}</MailStoreProvider>
        </PlanningProvider>
      </ThemeProvider>
    </PrefsProvider>
  );
  return render(ui, { wrapper });
}

beforeEach(() => {
  window.localStorage.clear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ keys: [] }) }) as unknown as Response),
  );
});

describe("Assignation équipe · inclut Moi + tous les membres", () => {
  it("place Moi en tête puis tous les collègues dédoublonnés", () => {
    const people = allAssignablePeople({
      teamContext: {
        pro: {
          identity: "Roman FELDEN",
          role: "CTO",
          context: "",
          members: [
            { name: "Stéphane", scope: "Infra" },
            { name: "roman felden", scope: "doublon" },
          ],
        },
        perso: {
          identity: "",
          role: "",
          context: "",
          members: [{ name: "Léa", scope: "Design" }],
        },
      },
    });

    expect(people.map((p) => `${p.name}:${p.isMe}`)).toEqual([
      "Roman FELDEN:true",
      "Stéphane:false",
      "Léa:false",
    ]);
    expect(
      primaryMyName({
        teamContext: { pro: { identity: "Roman FELDEN", role: "", context: "", members: [] } },
      }),
    ).toBe("Roman FELDEN");
  });

  it("propose Moi et toute l'équipe en 1 clic dans le panneau détail d'une tâche", () => {
    seedTeamPrefs();
    mountWithProviders(
      <DesktopPlanning onNewTask={() => {}} onOpenSync={() => {}} />,
      seededStorage([taskDoc("a", "Corriger le bug DNS", "todo")]),
    );

    fireEvent.click(screen.getByTestId("task-card"));

    const quickPick = screen.getByTestId("assignee-quick-pick");
    expect(within(quickPick).getByTestId("assignee-pick-me").textContent).toContain("Roman FELDEN");
    expect(within(quickPick).getByTestId("assignee-pick-me").textContent).toContain("Moi");
    expect(within(quickPick).getByTestId("assignee-pick-Stéphane")).toBeTruthy();
    expect(within(quickPick).getByTestId("assignee-pick-Léa")).toBeTruthy();
    expect(within(quickPick).getByTestId("assignee-pick-Camille")).toBeTruthy();

    fireEvent.click(within(quickPick).getByTestId("assignee-pick-me"));
    expect(screen.getByTestId("assignee-chip").textContent).toBe("Roman FELDEN");

    fireEvent.click(within(quickPick).getByTestId("assignee-pick-Stéphane"));
    expect(screen.getByTestId("assignee-chip").textContent).toBe("Stéphane");
  });
});

describe("Réglages du Kanban · colonnes, WIP, densité et assignation par défaut", () => {
  it("permet de masquer/renommer une colonne, définir un WIP max et pré-assigner à Moi", () => {
    seedTeamPrefs();
    mountWithProviders(
      <>
        <KanbanSettings variant="desktop" />
        <DesktopPlanning onNewTask={() => {}} onOpenSync={() => {}} />
      </>,
      seededStorage([
        taskDoc("a", "Tâche 1", "doing"),
        taskDoc("b", "Tâche 2", "doing"),
      ]),
    );

    // Masquer la colonne « En attente »
    fireEvent.click(screen.getByLabelText("Afficher la colonne En attente"));
    expect(screen.queryByTestId("column-waiting")).toBeNull();

    // Renommer « À valider » en « Revue »
    fireEvent.change(screen.getByLabelText("Nom de la colonne À valider"), {
      target: { value: "Revue" },
    });
    expect(screen.getByRole("region", { name: "Revue" })).toBeTruthy();

    // Limite WIP = 1 sur « En cours » (2 tâches -> 2/1)
    fireEvent.change(screen.getByLabelText("Limite WIP de la colonne En cours"), {
      target: { value: "1" },
    });
    expect(screen.getByTestId("column-count-doing").textContent).toBe("2/1");

    // Passer en densité compacte
    fireEvent.click(screen.getByRole("button", { name: /Compact/ }));
    expect(screen.getAllByTestId("task-card")[0].getAttribute("data-density")).toBe("compact");

    // Assignation par défaut = Moi -> ajout rapide assigne automatiquement Roman FELDEN
    fireEvent.click(screen.getByRole("button", { name: /Moi \(Roman FELDEN\)/ }));
    fireEvent.click(screen.getByLabelText("Ajouter une tâche dans À faire"));
    const input = screen.getByLabelText("Titre de la tâche dans À faire");
    fireEvent.change(input, { target: { value: "Tâche auto-assignée" } });
    fireEvent.submit(input.closest("form")!);

    const todoCol = screen.getByTestId("column-todo");
    expect(within(todoCol).getByText("Tâche auto-assignée")).toBeTruthy();
    expect(within(todoCol).getByTestId("assignee-chip").textContent).toBe("Roman FELDEN");
  });
});
