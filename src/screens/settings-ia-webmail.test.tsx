import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

/** Webmail : la session serveur remplace le démon embarqué, sur mobile aussi. */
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

import { SettingsScreen } from "@/screens/settings-screen";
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
  enabled: false,
  provider: "neuralwatt",
  protocol: "systemone",
  endpoint: "https://api.neuralwatt.com/v1/systemone",
  model: "mammoth-1",
  auth_header: "bearer",
  thresholds: { llm_escalate: 0.55, category: 0.7, security: 0.8, folder: 0.85 },
  custom_categories: [],
  default_inbox_filter: "all",
  notif_mode: "all",
  pre_send_guard: true,
  totp_popup: true,
  spam_enabled: false,
  trusted_senders: [],
  trusted_domains: [],
  recent_mail_count: 40,
  has_api_key: false,
  ready: false,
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
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      calls.push({
        url,
        method: init?.method ?? "GET",
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      if (url.endsWith("/ai/llm/config"))
        return response({ config: REMOTE_LLM, has_api_key: false, ready: false });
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
      return response([]);
    }),
  );
  return calls;
}

const puts = (calls: Call[], suffix: string) =>
  calls.filter((call) => call.url.endsWith(suffix) && call.method === "PUT");

function mount() {
  render(
    <PrefsProvider>
      <ThemeProvider>
        <PlanningProvider storage={createMemoryStorage()}>
          <MailStoreProvider>
            <SettingsScreen
              mails={[]}
              account="all"
              onOpenAccounts={() => {}}
              onOpenPgp={() => {}}
              onOpenMcp={() => {}}
            />
          </MailStoreProvider>
        </PlanningProvider>
      </ThemeProvider>
    </PrefsProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: /^IA/ }));
}

beforeEach(() => {
  server.webmail = true;
  window.localStorage.clear();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("Réglages mobile · section IA en webmail", () => {
  it("affiche la configuration du serveur et enregistre la saisie chez lui", async () => {
    const calls = stubFetch();
    mount();

    const endpoint = screen.getByLabelText("Endpoint du modèle") as HTMLInputElement;
    await waitFor(() => expect(endpoint.value).toBe(REMOTE_LLM.endpoint));
    expect((screen.getByLabelText("Clé API") as HTMLInputElement).value).toBe("");
    expect(screen.getByText("Aucune clé enregistrée sur le serveur")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Nom du modèle"), { target: { value: "gpt-4o" } });

    await waitFor(() => expect(puts(calls, "/ai/llm/config")).toHaveLength(1));
    expect(puts(calls, "/ai/llm/config")[0].body).toEqual({
      config: { endpoint: REMOTE_LLM.endpoint, model: "gpt-4o", provider: "openai", copilotClientId: "" },
    });
    // Rien n'est écrit dans les préférences de l'appareil.
    const prefs = JSON.parse(window.localStorage.getItem("lavande.prefs") ?? "{}") as {
      llm?: { model?: string };
    };
    expect(prefs.llm?.model ?? "").toBe("");
  });
});
