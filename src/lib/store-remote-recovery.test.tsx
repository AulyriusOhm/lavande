import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { ApiError } from "@/lib/api";
import { PlanningProvider } from "@/lib/planning-store";
import { PrefsProvider } from "@/lib/prefs";
import { MailStoreProvider, useMailStore } from "@/lib/store";
import { createMemoryStorage } from "@/lib/sync/storage";

const { accounts, listDecisions, remoteFlag } = vi.hoisted(() => ({
  accounts: vi.fn(),
  listDecisions: vi.fn(async () => []),
  remoteFlag: { value: true },
}));

vi.mock("@/lib/connection", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/connection")>();
  return {
    ...actual,
    isRemote: () => remoteFlag.value,
    remoteServerUrl: () => (remoteFlag.value ? "https://lavande.exemple" : null),
  };
});

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return {
    ...actual,
    mailApi: {
      ...actual.mailApi,
      accounts,
      listDecisions,
      serverPrefsGet: async () => ({ prefs: {} }),
      serverLlmConfig: async () => ({ ready: false }),
    },
  };
});

vi.mock("@/lib/sse", () => ({ subscribeEvents: () => ({ close: () => undefined }) }));

const network = () => new ApiError("requête réseau impossible : dns error", "network", 0);

function mount() {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <PrefsProvider>
      <PlanningProvider storage={createMemoryStorage()}>
        <MailStoreProvider>{children}</MailStoreProvider>
      </PlanningProvider>
    </PrefsProvider>
  );
  return renderHook(() => useMailStore(), { wrapper });
}

beforeEach(() => {
  window.localStorage.clear();
  remoteFlag.value = true;
  accounts.mockReset();
  listDecisions.mockClear();
  vi.stubEnv("VITE_MAIL_BACKEND", "api");
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("reprise auto de la boîte en mode remote", () => {
  it("passe de hors ligne à une boîte chargée quand le réseau revient", async () => {
    accounts.mockRejectedValueOnce(network()).mockResolvedValueOnce([]);
    const { result } = mount();
    await waitFor(() => expect(result.current.phase).toBe("offline"));

    act(() => {
      window.dispatchEvent(new Event("online"));
    });

    await waitFor(() => expect(result.current.phase).toBe("empty"), { timeout: 500 });
    expect(accounts).toHaveBeenCalledTimes(2);
  });

  it("passe de hors ligne à une boîte chargée au retour au premier plan", async () => {
    accounts.mockRejectedValueOnce(network()).mockResolvedValueOnce([]);
    const { result } = mount();
    await waitFor(() => expect(result.current.phase).toBe("offline"));

    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });

    await waitFor(() => expect(result.current.phase).toBe("empty"), { timeout: 500 });
    expect(accounts).toHaveBeenCalledTimes(2);
  });

  it("déduplique le réveil Android et le retour du réseau", async () => {
    accounts.mockRejectedValueOnce(network()).mockResolvedValueOnce([]);
    const { result } = mount();
    await waitFor(() => expect(result.current.phase).toBe("offline"));
    act(() => {
      window.dispatchEvent(new Event("lavande:app-resume"));
      window.dispatchEvent(new Event("online"));
    });
    await waitFor(() => expect(result.current.phase).toBe("empty"), { timeout: 500 });
    expect(accounts).toHaveBeenCalledTimes(2);
  });

  it("ne rejoue pas un refus d'authentification au retour de la connexion", async () => {
    accounts.mockRejectedValueOnce(new ApiError("jeton refusé", "auth", 401));
    const { result } = mount();
    await waitFor(() => expect(result.current.phase).toBe("offline"));

    await act(async () => {
      window.dispatchEvent(new Event("online"));
      document.dispatchEvent(new Event("visibilitychange"));
    });

    expect(accounts).toHaveBeenCalledTimes(1);
    expect(result.current.phase).toBe("offline");
  });

  it("reprend automatiquement en mode local quand le démon démarre après un échec Load failed", async () => {
    remoteFlag.value = false;
    accounts.mockRejectedValueOnce(new ApiError("Load failed", "network", 0)).mockResolvedValueOnce([]);
    const { result } = mount();
    await waitFor(() => expect(result.current.phase).toBe("offline"));

    await waitFor(() => expect(result.current.phase).toBe("empty"), { timeout: 2500 });
    expect(accounts).toHaveBeenCalledTimes(2);
  });

  it("reprend automatiquement sur erreur 502/503 de redémarrage serveur", async () => {
    remoteFlag.value = false;
    accounts
      .mockRejectedValueOnce(new ApiError("le service a répondu 502", "config", 502))
      .mockResolvedValueOnce([]);
    const { result } = mount();
    await waitFor(() => expect(result.current.phase).toBe("offline"));

    await waitFor(() => expect(result.current.phase).toBe("empty"), { timeout: 2500 });
    expect(accounts).toHaveBeenCalledTimes(2);
  });
});
