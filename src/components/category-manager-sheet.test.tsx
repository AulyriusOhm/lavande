import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { CategoryManagerSheet } from "@/components/category-manager-sheet";
import { MailStoreProvider } from "@/lib/store";
import { PlanningProvider } from "@/lib/planning-store";
import { PrefsProvider } from "@/lib/prefs";
import { createMemoryStorage } from "@/lib/sync/storage";

vi.stubEnv("VITE_MAIL_BACKEND", "api");

const response = (payload: unknown): Response =>
  ({
    ok: true,
    status: 200,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  }) as unknown as Response;

const puts: { url: string; body: unknown }[] = [];

function stubBackend() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method === "PUT" && url.includes("/ai/decision/config")) {
        puts.push({ url, body: JSON.parse(String(init?.body)) });
        return response({});
      }
      if (url === "/api/accounts") return response([]);
      return response([]);
    }),
  );
}

function seedPrefs() {
  window.localStorage.setItem(
    "lavande.prefs",
    JSON.stringify({
      decision: {
        customCategories: [
          {
            id: "factures",
            name: "Factures",
            description: "Comptes à payer",
            color: "amber",
            excludeFromPriority: false,
            allowNotifications: true,
            cleanupEligible: false,
          },
        ],
        defaultInboxFilter: "custom:factures",
      },
    }),
  );
}

function mount(onClose = () => {}) {
  return render(
    <PrefsProvider>
      <PlanningProvider storage={createMemoryStorage()}>
        <MailStoreProvider>
          <CategoryManagerSheet open onClose={onClose} />
        </MailStoreProvider>
      </PlanningProvider>
    </PrefsProvider>,
  );
}

beforeEach(() => {
  puts.length = 0;
  window.localStorage.clear();
  seedPrefs();
  stubBackend();
});

describe("suppression d'une catégorie", () => {
  it("pousse le filtre par défaut corrigé dans le même appel serveur que la suppression", async () => {
    mount();

    fireEvent.click(screen.getByRole("button", { name: "Supprimer Factures" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirmer" }));

    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]!.body).toMatchObject({
      custom_categories: [],
      default_inbox_filter: "all",
    });
    const stored = JSON.parse(window.localStorage.getItem("lavande.prefs") ?? "{}") as {
      decision?: { defaultInboxFilter?: string };
    };
    expect(stored.decision?.defaultInboxFilter).toBe("all");
  });

  it("ne ferme qu'une fois sur Échap", () => {
    const onClose = vi.fn();
    mount(onClose);

    fireEvent.keyDown(window, { key: "Escape" });

    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
