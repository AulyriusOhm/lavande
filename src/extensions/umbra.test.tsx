import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ExtensionsSettings } from "./test-settings";

const destination = "https://alias.example.org";
const catalog = [{ id: "umbra", name: "Umbra", enabled: true, apiVersion: 1, capabilities: ["credentials", "network", "remote_write"] }];
const alias = { id: "al_1", email: "shop@example.org", active: true };
const binding = "connection-id";
const page = { destination, binding, provider: "Umbra", page: 1, more: false, aliases: [alias] };

it("connecte Umbra, suspend un alias sur demande et efface le jeton", async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(new Response(null, { status: 405 }))
    .mockResolvedValueOnce(Response.json(catalog))
    .mockResolvedValueOnce(Response.json(null))
    .mockResolvedValueOnce(Response.json(page))
    .mockResolvedValueOnce(Response.json({ id: alias.id, active: false }))
    .mockResolvedValueOnce(Response.json(null));
  vi.stubGlobal("fetch", fetch);
  render(<ExtensionsSettings />);
  fireEvent.change(await screen.findByLabelText(/Adresse du service/), { target: { value: destination } });
  const token = screen.getByLabelText<HTMLInputElement>("Jeton API dédié");
  fireEvent.change(token, { target: { value: "private-token" } });
  fireEvent.click(screen.getByText("Connecter et afficher les alias"));
  expect(token.value).toBe("");
  const toggle = await screen.findByRole("switch", { name: alias.email });
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("false"));
  fireEvent.click(screen.getByText("Déconnecter et effacer le jeton"));
  await screen.findByLabelText(/Adresse du service/);
  expect(fetch.mock.calls.slice(2).map(([url, init]) => {
    expect(url).toBe("/api/extensions/umbra/actions");
    return JSON.parse(init.body).request;
  })).toEqual([
    { action: "status" },
    { action: "connect", url: destination, token: "private-token" },
    { action: "set_active", binding, id: alias.id, active: false },
    { action: "disconnect", binding },
  ]);
});

it("attend une demande explicite et ne bascule pas un alias en cas d’erreur", async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(Response.json(catalog))
    .mockResolvedValueOnce(Response.json({ destination, binding }))
    .mockResolvedValueOnce(Response.json({ ...page, provider: "Addy.io" }))
    .mockResolvedValueOnce(Response.json({ error: "Jeton refusé.", kind: "extension" }, { status: 502 }));
  vi.stubGlobal("fetch", fetch);
  render(<ExtensionsSettings />);
  const list = await screen.findByText("Afficher les alias");
  expect(fetch).toHaveBeenCalledTimes(3);
  fireEvent.click(list);
  await screen.findByText(/Addy.io/);
  const toggle = screen.getByRole("switch", { name: alias.email });
  fireEvent.click(toggle);
  await screen.findByText(/Jeton refusé/);
  expect(toggle.getAttribute("aria-checked")).toBe("true");
});
