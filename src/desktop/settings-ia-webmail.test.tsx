import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

/** Webmail : la session serveur remplace le démon embarqué. */
const server = vi.hoisted(() => ({ webmail: true }));

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return {
    ...actual,
    mailApi: {
      ...actual.mailApi,
      get webmail() {
        return server.webmail;
      },
    },
  };
});

import { DesktopSettings } from "@/desktop/settings";
import { MailStoreProvider } from "@/lib/store";
import { PlanningProvider } from "@/lib/planning-store";
import { PrefsProvider } from "@/lib/prefs";
import { ThemeProvider } from "@/lib/theme";
import { createMemoryStorage } from "@/lib/sync/storage";

vi.stubEnv("VITE_MAIL_BACKEND", "demo");

const REMOTE_LLM = {
  endpoint: "https://llm.example/v1",
  model: "gpt-4o-mini",
  provider: "openai",
  copilotClientId: "",
};

const REMOTE_DECISION = {
  enabled: true,
  provider: "custom",
  protocol: "systemone",
  endpoint: "https://decision.example/v1",
  model: "mammoth-1",
  auth_header: "bearer",
  thresholds: { llm_escalate: 0.5, category: 0.72, security: 0.8, folder: 0.85 },
  custom_categories: [],
  default_inbox_filter: "all",
  notif_mode: "all",
  pre_send_guard: true,
  totp_popup: true,
  spam_enabled: false,
  trusted_senders: [],
  trusted_domains: [],
  recent_mail_count: 40,
  has_api_key: true,
  ready: true,
};

const response = (payload: unknown, status = 200): Response =>
  ({
    ok: status < 400,
    status,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  }) as unknown as Response;

type Call = { url: string; method: string; body: unknown };

function stubFetch() {
  const calls: Call[] = [];
  const fetchMock = vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url.endsWith("/ai/llm/config")) return response({ config: REMOTE_LLM, has_api_key: true, ready: true });
    if (url.endsWith("/ai/llm/probe")) return response({ ok: true, model: "gpt-4o-mini", latency_ms: 12 });
    if (url.endsWith("/ai/llm/models")) return response([{ id: "gpt-4o-mini", name: "GPT" }]);
    if (url.endsWith("/ai/decision/config")) return response(REMOTE_DECISION);
    if (url.endsWith("/ai/summary"))
      return response({
        period: { id: "rolling", label: "Non lus · 7 jours" },
        headline: "",
        groups: { actions: [], infos: [], notifications: [] },
        tasks: [],
        mailCount: 0,
        generatedAt: Date.now(),
        source: "local",
        mailIds: [],
      });
    if (url.endsWith("/pgp/keys")) return response({ keys: [] });
    if (url.endsWith("/prefs")) return response({ prefs: {} });
    return response([]);
  });
  vi.stubGlobal("fetch", fetchMock);
  return calls;
}

const puts = (calls: Call[], suffix: string) =>
  calls.filter((call) => call.url.endsWith(suffix) && call.method === "PUT");

function mount() {
  return render(
    <PrefsProvider>
      <ThemeProvider>
        <PlanningProvider storage={createMemoryStorage()}>
          <MailStoreProvider>
            <DesktopSettings />
          </MailStoreProvider>
        </PlanningProvider>
      </ThemeProvider>
    </PrefsProvider>,
  );
}

function openSection(label: string) {
  const nav = screen.getByRole("navigation", { name: "Sections des réglages" });
  fireEvent.click(within(nav).getByRole("button", { name: label }));
}

beforeEach(() => {
  server.webmail = true;
  window.localStorage.clear();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("Réglages · section IA en webmail", () => {
  it("affiche la configuration du serveur et jamais la clé API", async () => {
    stubFetch();
    mount();
    openSection("Intelligence artificielle");

    await waitFor(() =>
      expect((screen.getByLabelText("Endpoint du modèle") as HTMLInputElement).value).toBe(
        REMOTE_LLM.endpoint,
      ),
    );
    expect((screen.getByLabelText("Nom du modèle") as HTMLInputElement).value).toBe("gpt-4o-mini");

    const key = screen.getByLabelText("Clé API") as HTMLInputElement;
    expect(key.value).toBe("");
    expect(key.getAttribute("placeholder")).toBe("•••••••• (remplacer la clé)");
    expect(screen.getByText("Clé enregistrée sur le serveur")).toBeTruthy();
    // La config décision vient du serveur : le badge suit son `enabled`.
    expect(screen.getAllByText("actif · rapide").length).toBeGreaterThan(0);
  });

  it("enregistre le modèle choisi sur le serveur", async () => {
    const calls = stubFetch();
    mount();
    openSection("Intelligence artificielle");

    const model = await screen.findByLabelText("Nom du modèle");
    await waitFor(() => expect((model as HTMLInputElement).value).toBe("gpt-4o-mini"));
    fireEvent.change(model, { target: { value: "gpt-4o" } });

    await waitFor(() => expect(puts(calls, "/ai/llm/config")).toHaveLength(1));
    expect(puts(calls, "/ai/llm/config")[0].body).toEqual({
      config: { endpoint: REMOTE_LLM.endpoint, model: "gpt-4o", provider: "openai", copilotClientId: "" },
    });
  });

  it("teste la connexion depuis le serveur, sans clé locale", async () => {
    const calls = stubFetch();
    mount();
    openSection("Intelligence artificielle");

    const button = (await screen.findByText("Tester la connexion")).closest("button");
    await waitFor(() => expect(button?.disabled).toBe(false));
    fireEvent.click(button as HTMLButtonElement);

    expect(await screen.findByText("Réponse du modèle · Modèle joignable · gpt-4o-mini")).toBeTruthy();
    expect(calls.some((call) => call.url.endsWith("/ai/llm/probe") && call.method === "POST")).toBe(true);
  });

  it("efface la clé du serveur", async () => {
    const calls = stubFetch();
    mount();
    openSection("Intelligence artificielle");

    fireEvent.click(await screen.findByText("Effacer la clé"));

    await waitFor(() => expect(puts(calls, "/ai/llm/config")).toHaveLength(1));
    expect(puts(calls, "/ai/llm/config")[0].body).toEqual({
      config: { endpoint: REMOTE_LLM.endpoint, model: REMOTE_LLM.model, provider: "openai", copilotClientId: "" },
      clear_api_key: true,
    });
  });
});
