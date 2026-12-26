import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { Blocks } from "lucide-react";
import { beforeEach, expect, it, vi } from "vitest";
import { request } from "@/lib/api";
import { enabledTabs } from "@/lib/main-tabs";
import { PrefsProvider, usePrefs } from "@/lib/prefs";
import { offersTab, tabKey, updateExtensionTab, useExtensionTab } from "./main-tab";
import { ExtensionTabToggle } from "./settings";
import { storePath, type Installed, type Snapshot } from "./store";

vi.mock("@/lib/api", async (original) => ({ ...await original<typeof import("@/lib/api")>(), request: vi.fn() }));
const api = vi.mocked(request);
const item: Installed = {
  sourceId: null, publicKey: `${"A".repeat(43)}=`, sha256: "b".repeat(64), enabled: true,
  manifest: {
    id: "outil", name: "Outil", version: "1.1.0", author: "Test", category: "Local", description: "Un outil",
    sdk: 2, mainTab: true, permissions: [], panel: { kind: "template", label: "Nom", button: "Essayer", template: "Bonjour {input}" },
  },
};
const store: Snapshot = { sources: [], installed: [item], available: [], audit: [] };
const pin = tabKey(item);
const mount = () => renderHook(() => ({ tab: useExtensionTab(), prefs: usePrefs() }), { wrapper: PrefsProvider });

beforeEach(() => {
  localStorage.clear();
  api.mockReset();
});

it("n’ouvre rien par défaut, épingle entre Planification et Réglages et mémorise le choix local", async () => {
  api.mockResolvedValue(store);
  const first = mount();
  expect(first.result.current.tab).toBeNull();
  expect(api).not.toHaveBeenCalled();
  act(() => first.result.current.prefs.setExtensionTab(pin));
  await waitFor(() => expect(first.result.current.tab).toEqual(item));
  expect(enabledTabs(true, true, first.result.current.tab).map((t) => t.title)).toEqual([
    "Courrier", "Agenda", "Planification", "Outil", "Réglages",
  ]);
  expect(enabledTabs(false, false, item).map((t) => t.id)).toEqual(["inbox", "extension", "settings"]);
  first.unmount();
  const second = mount();
  await waitFor(() => expect(second.result.current.tab).toEqual(item));
  act(() => second.result.current.prefs.setExtensionTab(null));
  expect(second.result.current.tab).toBeNull();
  expect(api.mock.calls.map(([url]) => url)).toEqual([storePath, storePath]);
});

it("ignore une lecture tardive après désactivation, une clé différente, une source absente ou un manifeste non éligible", async () => {
  localStorage.setItem("lavande.prefs", JSON.stringify({ extensionTab: pin }));
  let finish!: (value: Snapshot) => void;
  api.mockReturnValueOnce(new Promise<Snapshot>((resolve) => { finish = resolve; }));
  const { result } = mount();
  expect(result.current.tab).toBeUndefined();
  for (const invalid of [
    { ...item, enabled: false }, { ...item, sourceId: "removed" }, { ...item, publicKey: `${"C".repeat(43)}=` },
    { ...item, manifest: { ...item.manifest, mainTab: false } }, { ...item, manifest: { ...item.manifest, mainTab: undefined } },
  ]) {
    act(() => updateExtensionTab({ ...store, installed: [invalid] }));
    expect(result.current.tab).toBeNull();
  }
  await act(async () => finish(store));
  expect(result.current.tab).toBeNull();
  act(() => updateExtensionTab(store));
  expect(result.current.tab).toEqual(item);
});

it("exige une confirmation pour remplacer l’onglet sans changer l’activation du paquet", () => {
  localStorage.setItem("lavande.prefs", JSON.stringify({ extensionTab: pin }));
  render(<PrefsProvider><ExtensionTabToggle value={`autre:${item.publicKey}`} label="Autre" icon={Blocks} /></PrefsProvider>);
  const toggle = screen.getByRole("switch");
  fireEvent.click(toggle);
  fireEvent.click(screen.getByText("Annuler"));
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  fireEvent.click(toggle);
  fireEvent.click(screen.getByText("Remplacer l’onglet"));
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(api).not.toHaveBeenCalled();
});

it("réserve la compatibilité sans mainTab au pilote Umbra 1.0.0 et respecte un refus explicite", () => {
  const legacy: Installed = { ...item, manifest: { ...item.manifest, id: "umbra", version: "1.0.0", mainTab: undefined,
    panel: { kind: "aliases", infoPath: "/api/info", aliasesPath: "/api/aliases", activePath: "/api/active-aliases" } } };
  expect(offersTab(legacy)).toBe(true);
  expect(offersTab({ ...legacy, manifest: { ...legacy.manifest, mainTab: false } })).toBe(false);
  expect(offersTab({ ...legacy, manifest: { ...legacy.manifest, id: "autre" } })).toBe(false);
});
