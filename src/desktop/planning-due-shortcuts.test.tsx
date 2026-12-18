import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { PrefsProvider } from "@/lib/prefs";
import { ThemeProvider } from "@/lib/theme";
import { PlanningProvider } from "@/lib/planning-store";
import { MailStoreProvider } from "@/lib/store";
import { createMemoryStorage } from "@/lib/sync/storage";
import { NewTaskDialog } from "@/desktop/planning";

vi.stubEnv("VITE_MAIL_BACKEND", "demo");

const ORIGINAL_TZ = process.env.TZ;

function mount() {
  render(
    <PrefsProvider>
      <ThemeProvider>
        <PlanningProvider storage={createMemoryStorage()}>
          <MailStoreProvider>
            <NewTaskDialog open onClose={() => {}} />
          </MailStoreProvider>
        </PlanningProvider>
      </ThemeProvider>
    </PrefsProvider>,
  );
}

beforeEach(() => {
  window.localStorage.clear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ keys: [] }) }) as unknown as Response),
  );
});

afterEach(() => {
  vi.useRealTimers();
  if (ORIGINAL_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = ORIGINAL_TZ;
});

describe("Nouvelle tâche PC · raccourcis d'échéance", () => {
  it("« Demain » donne bien le lendemain à UTC+13", () => {
    process.env.TZ = "Pacific/Auckland";
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2024, 0, 15, 12, 0, 0));
    mount();

    const echeance = () => screen.getByLabelText("Échéance") as HTMLInputElement;

    fireEvent.click(screen.getByRole("button", { name: "Demain" }));
    expect(echeance().value).toBe("2024-01-16");

    fireEvent.click(screen.getByRole("button", { name: "Aujourd'hui" }));
    expect(echeance().value).toBe("2024-01-15");
  });
});
