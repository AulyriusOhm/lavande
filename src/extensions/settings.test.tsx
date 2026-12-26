import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api";
import { panels } from "./registry";
import { defineExtension, type Entry } from "./sdk";
import { ExtensionsSettings } from "./test-settings";

const mocks = vi.hoisted(() => ({ connection: () => {}, demo: false, legacy: vi.fn(), store: vi.fn() }));
vi.mock("@/lib/connection", () => ({ subscribeConnection: (callback: () => void) => {
  mocks.connection = callback;
  return () => {};
} }));
vi.mock("@/lib/demo-mode", () => ({ get demoReadOnly() { return mocks.demo; }, READ_ONLY_NOTICE: "Lecture seule" }));
vi.mock("@/lib/api", () => ({ request: (path: string, options: unknown) => path === "/extensions/store"
  ? mocks.store(path, options) : mocks.legacy(path, options), ApiError: class extends Error {
  constructor(message: string, _kind: string, public status: number) { super(message); }
}, errorText: String }));
vi.mock("./registry", () => ({ panels: [] }));

const entry: Entry = { id: "sample", name: "Exemple", apiVersion: 1, capabilities: ["settings"], enabled: false };
const api = mocks.legacy;
beforeEach(() => {
  mocks.demo = false;
  api.mockReset();
  mocks.store.mockReset().mockRejectedValue(new ApiError("absent", "config", 404));
  panels.length = 0;
  panels.push(defineExtension<{ run: { input: { value: number }; output: number } }>("sample", "Test", ({ invoke }) => (
    <button onClick={() => void invoke("run", { value: 3 })}>Tester</button>
  )));
});

it("attend le consentement, lie les actions au module et démonte son panneau", async () => {
  api.mockResolvedValueOnce([entry]).mockResolvedValueOnce({ ...entry, enabled: true })
    .mockResolvedValueOnce(3).mockResolvedValueOnce(entry);
  render(<ExtensionsSettings />);
  const toggle = await screen.findByRole("switch");
  expect(screen.queryByText("Tester")).toBeNull();
  fireEvent.click(toggle);
  fireEvent.click(screen.getByText("Annuler"));
  expect(api).toHaveBeenCalledTimes(1);
  fireEvent.click(toggle);
  fireEvent.click(screen.getByText("Autoriser et activer"));
  fireEvent.click(await screen.findByText("Tester"));
  expect(api).toHaveBeenNthCalledWith(2, "/extensions/sample", expect.objectContaining({
    method: "PUT", body: { enabled: true, apiVersion: 1, capabilities: ["settings"] },
  }));
  expect(api).toHaveBeenNthCalledWith(3, "/extensions/sample/actions", expect.objectContaining({
    method: "POST", body: { apiVersion: 1, request: { action: "run", value: 3 } },
  }));
  fireEvent.click(toggle);
  await waitFor(() => expect(screen.queryByText("Tester")).toBeNull());
});

it("ignore les versions incompatibles et recharge à la bascule de serveur", async () => {
  api.mockResolvedValueOnce([{ ...entry, enabled: true, apiVersion: 2 }]).mockResolvedValueOnce([entry]);
  render(<ExtensionsSettings />);
  await screen.findByText(/incompatible/);
  expect(screen.queryByRole("switch")).toBeNull();
  fireEvent.click(screen.getByText("Actualiser les extensions"));
  await screen.findByRole("switch");
  api.mockResolvedValueOnce([]);
  const signal = api.mock.calls[1][1]?.signal;
  act(() => mocks.connection());
  expect(signal?.aborted).toBe(true);
  await screen.findByText(/Aucune extension/);
});

it("permet la révocation sans exécuter un panneau incompatible", async () => {
  const incompatible = { ...entry, apiVersion: 2 };
  api.mockResolvedValueOnce([{ ...incompatible, enabled: true }]).mockResolvedValueOnce(incompatible);
  render(<ExtensionsSettings />);
  fireEvent.click(await screen.findByText("Désactiver cette extension"));
  await waitFor(() => expect(screen.queryByText("Désactiver cette extension")).toBeNull());
  expect(api).toHaveBeenLastCalledWith("/extensions/sample", expect.objectContaining({
    method: "PUT", body: { enabled: false, apiVersion: 2, capabilities: ["settings"] },
  }));
  expect(screen.queryByText("Tester")).toBeNull();
});

it("retire immédiatement le panneau et resynchronise le consentement après une erreur de coffre", async () => {
  api.mockResolvedValueOnce([{ ...entry, enabled: true }])
    .mockRejectedValueOnce(new Error("Coffre indisponible")).mockResolvedValueOnce([entry]);
  render(<ExtensionsSettings />);
  await screen.findByText("Tester");
  fireEvent.click(screen.getByRole("switch"));
  expect(screen.queryByText("Tester")).toBeNull();
  await screen.findByText(/Coffre indisponible/);
  expect((await screen.findByRole("switch")).getAttribute("aria-checked")).toBe("false");
  expect(api).toHaveBeenCalledTimes(3);
});

it("supporte un ancien serveur sans SDK", async () => {
  api.mockRejectedValueOnce(new ApiError("absent", "config", 404));
  render(<ExtensionsSettings />);
  await screen.findByText(/ne prend pas en charge/);
});

it("ne contacte pas le serveur en démo lecture seule", () => {
  mocks.demo = true;
  render(<ExtensionsSettings />);
  expect(screen.getByText("Lecture seule")).toBeTruthy();
  expect(api).not.toHaveBeenCalled();
  expect(mocks.store).not.toHaveBeenCalled();
});

it("isole un panneau en erreur sans perdre son interrupteur", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  panels[0].Panel = () => { throw new Error("échec"); };
  api.mockResolvedValueOnce([{ ...entry, enabled: true }]);
  render(<ExtensionsSettings />);
  await screen.findByText(/Impossible d’afficher/);
  expect(screen.getByRole("switch")).toBeTruthy();
});
