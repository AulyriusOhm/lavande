import { act, render, screen } from "@testing-library/react";
import { StrictMode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { UpdatePopup } from "@/components/update-popup";
import { PrefsProvider } from "@/lib/prefs";
import { lastCheckAt } from "@/lib/updater";

const fetchManifest = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async () => "https://lavande.lanro.eu/updates/latest.json",
}));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "0.9.15" }));
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: fetchManifest }));

const HOUR = 3_600_000;

function manifest(version: string): Response {
  return Response.json({
    version,
    platforms: { android: { signature: "c2ln", url: "https://lavande.lanro.eu/updates/Lavande.apk" } },
  });
}

async function start(): Promise<() => void> {
  const { unmount } = render(
    <StrictMode>
      <PrefsProvider>
        <UpdatePopup />
      </PrefsProvider>
    </StrictMode>,
  );
  await act(() => vi.dynamicImportSettled());
  return unmount;
}

async function wake(event: string): Promise<void> {
  await act(async () => {
    window.dispatchEvent(new Event(event));
    await vi.dynamicImportSettled();
  });
}

beforeEach(() => {
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Linux; Android 14) wv");
  localStorage.clear();
  sessionStorage.clear();
  fetchManifest.mockReset().mockImplementation(async () => manifest("0.9.16"));
});

describe("Annonce de mise à jour Android", () => {
  it("revérifie au redémarrage malgré un contrôle récent, une seule fois sous StrictMode", async () => {
    fetchManifest.mockResolvedValueOnce(manifest("0.9.15"));
    const stop = await start();
    expect(lastCheckAt()).toBeGreaterThan(0);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    stop();

    await start();
    expect(fetchManifest).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("alertdialog", { name: "Mise à jour Lavande 0.9.16" })).toBeTruthy();
  });

  it("respecte la désactivation enregistrée dès le premier montage et à la reprise", async () => {
    localStorage.setItem("lavande.prefs", JSON.stringify({ updates: { autoCheck: false } }));
    await start();
    await wake("lavande:app-resume");
    expect(fetchManifest).not.toHaveBeenCalled();
  });

  it.each(["online", "lavande:app-resume"])("réessaie après un démarrage hors ligne sur %s", async (event) => {
    fetchManifest.mockRejectedValueOnce(new Error("hors ligne"));
    await start();
    expect(lastCheckAt()).toBe(0);
    expect(screen.queryByRole("alertdialog")).toBeNull();

    await wake(event);
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    await wake(event);
    expect(fetchManifest).toHaveBeenCalledTimes(2);
  });

  it("réessaie après cinq minutes sans signal de reprise, puis respecte l’intervalle choisi", async () => {
    vi.useFakeTimers();
    try {
      localStorage.setItem("lavande.prefs", JSON.stringify({ updates: { intervalHours: 1 } }));
      fetchManifest.mockRejectedValueOnce(new Error("hors ligne"));
      await start();
      await act(() => vi.advanceTimersByTimeAsync(299_999));
      expect(fetchManifest).toHaveBeenCalledTimes(1);
      await act(() => vi.advanceTimersByTimeAsync(1));
      expect(fetchManifest).toHaveBeenCalledTimes(2);
      await act(() => vi.advanceTimersByTimeAsync(HOUR));
      expect(fetchManifest).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rattrape l'échéance au retour au premier plan et se désabonne au démontage", async () => {
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    const stop = await start();
    clock.mockReturnValue(now + 24 * HOUR);
    await wake("lavande:app-resume");
    expect(fetchManifest).toHaveBeenCalledTimes(2);
    stop();
    clock.mockReturnValue(now + 48 * HOUR);
    await wake("lavande:app-resume");
    expect(fetchManifest).toHaveBeenCalledTimes(2);
  });
});
