import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ExtensionsSettings } from "./test-settings";

it("exécute Bonjour via l’hôte sans fournisseur ni accès réseau externe", async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ sources: [], installed: [], available: [], audit: [] }))
    .mockResolvedValueOnce(Response.json([
      { id: "greeting", name: "Bonjour", enabled: true, apiVersion: 1, capabilities: ["settings"] },
      { id: "umbra", name: "Umbra", enabled: true, apiVersion: 1, capabilities: ["network"] },
    ]))
    .mockResolvedValueOnce(Response.json({ name: "", message: "" }))
    .mockResolvedValueOnce(Response.json({ name: "Léa", message: "Bonjour Léa !" }));
  vi.stubGlobal("fetch", fetch);
  render(<ExtensionsSettings />);
  fireEvent.click(await screen.findByText("Installées"));
  fireEvent.click(screen.getByText("Modules de développement"));
  fireEvent.change(await screen.findByLabelText("Prénom"), { target: { value: "Léa" } });
  fireEvent.click(screen.getByText("Dire bonjour"));
  await screen.findByText("Bonjour Léa !");
  expect(screen.queryByText("Umbra")).toBeNull();
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    "/api/extensions/store", "/api/extensions", "/api/extensions/greeting/actions", "/api/extensions/greeting/actions",
  ]);
  expect(JSON.parse(fetch.mock.calls[3][1].body).request).toEqual({ action: "greet", name: "Léa" });
});
