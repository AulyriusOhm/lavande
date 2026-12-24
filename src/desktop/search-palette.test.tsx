import { useState, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { DesktopSearch } from "@/desktop/search";
import { PlanningProvider } from "@/lib/planning-store";
import { PrefsProvider } from "@/lib/prefs";
import { MailStoreProvider } from "@/lib/store";
import { createMemoryStorage } from "@/lib/sync/storage";

vi.stubEnv("VITE_MAIL_BACKEND", "demo");

if (!window.matchMedia) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (media: string) => ({
      media,
      matches: false,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }),
  });
}

const RECENT_KEY = "lavande.recent-searches";

function mount(children: ReactNode = <DesktopSearch open onClose={() => {}} />) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <PrefsProvider>
      <PlanningProvider storage={createMemoryStorage()}>
        <MailStoreProvider>{children}</MailStoreProvider>
      </PlanningProvider>
    </PrefsProvider>
  );
  return render(children, { wrapper });
}

const input = () => screen.getByLabelText<HTMLInputElement>("Rechercher dans tous les comptes");
const button = (name: string) => screen.getByRole("button", { name });
const status = () => screen.getByRole("status").textContent ?? "";

function type(value: string) {
  fireEvent.change(input(), { target: { value } });
}

beforeEach(() => {
  window.localStorage.clear();
});

describe("palette PC · historique et contacts", () => {
  it("lit l'historique partagé et le vide sur place", async () => {
    window.localStorage.setItem(RECENT_KEY, JSON.stringify(["facture"]));
    mount();

    fireEvent.click(button("Effacer l’historique"));
    expect(document.activeElement).toBe(input());

    await waitFor(() => expect(JSON.parse(window.localStorage.getItem(RECENT_KEY)!)).toEqual([]));
    expect(screen.queryByRole("button", { name: "facture" })).toBeNull();
  });

  it("liste les expéditeurs de la boîte en démo", async () => {
    mount();

    await waitFor(() => expect(screen.getByText("Marc Delaunay")).toBeTruthy());
  });

  it("remplit le champ depuis une recherche récente", () => {
    window.localStorage.setItem(RECENT_KEY, JSON.stringify(["facture"]));
    mount();

    fireEvent.click(screen.getByRole("button", { name: "facture" }));

    expect(input().value).toBe("facture");
    expect(document.activeElement).toBe(input());
  });

  it("garde les recherches récentes en une seule entrée par requête", async () => {
    window.localStorage.setItem(RECENT_KEY, JSON.stringify(["facture", "camille"]));
    mount();

    fireEvent.click(screen.getByRole("button", { name: "camille" }));
    await screen.findByRole("grid");

    fireEvent.keyDown(input(), { key: "Enter" });

    await waitFor(() =>
      expect(JSON.parse(window.localStorage.getItem(RECENT_KEY)!)).toEqual(["camille", "facture"]),
    );
  });
});

describe("palette PC · résultats", () => {
  it("surligne les mots du texte libre dans l'objet et l'aperçu", async () => {
    mount();
    type("maquettes");

    await waitFor(() => expect(document.querySelectorAll("mark").length).toBeGreaterThan(0));
    const marks = Array.from(document.querySelectorAll("mark")).map((mark) => mark.textContent);
    expect(marks.some((text) => text?.toLowerCase() === "maquettes")).toBe(true);
  });

  it("bloque clic et Entrée dès la frappe, même si on revient à la requête initiale avant le délai", async () => {
    const close = vi.fn();
    mount(<DesktopSearch open onClose={close} />);
    type("Marc");
    const grid = await screen.findByRole("grid");
    const old = grid.querySelector("button")!;
    type("absent777");
    expect(old.isConnected).toBe(false);
    expect(input().hasAttribute("aria-activedescendant")).toBe(false);
    fireEvent.click(old);
    fireEvent.keyDown(input(), { key: "Enter" });
    type("Marc");
    expect(screen.queryByRole("grid")).toBeNull();
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(close).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(RECENT_KEY)).toBeNull();
    await screen.findByRole("grid");
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(close).toHaveBeenCalledOnce();
  });

  it("annonce et défile jusqu’à la ligne active, y compris au bouclage dans les deux sens", async () => {
    mount();
    type("a");
    await screen.findByRole("grid");
    const rows = screen.getAllByRole("row");
    expect(rows).toHaveLength(12);
    expect(status()).toBe("12 conversations · 16 messages");
    for (const row of rows) row.scrollIntoView = vi.fn();
    const move = (key: string, index: number) => {
      fireEvent.keyDown(input(), { key });
      expect(document.activeElement).toBe(input());
      expect(input().getAttribute("aria-activedescendant")).toBe(rows[index].id);
      expect(rows[index].getAttribute("aria-selected")).toBe("true");
      expect(rows[index].scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
    };
    move("ArrowUp", 11);
    move("ArrowDown", 0);
    for (let index = 1; index < rows.length; index++) move("ArrowDown", index);
    expect(rows[11].scrollIntoView).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(input(), { key: "Enter", isComposing: true });
    expect(window.localStorage.getItem(RECENT_KEY)).toBeNull();
  });

  it("ne répète pas l’absence de résultats et propose de repartir du champ vide", async () => {
    mount();
    type("tuyau-555");
    await waitFor(() => expect(status()).toBe("Aucun mail pour “tuyau-555”. Essaie un nom ou un mot de l’objet."));
    expect(screen.queryByText(/0 résultat|Aucun message|Rien pour/)).toBeNull();
    fireEvent.click(button("Effacer"));
    expect(input().value).toBe("");
    expect(document.activeElement).toBe(input());
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("applique un opérateur de la grammaire", async () => {
    mount();
    type("from:camille");

    await waitFor(() => expect(document.querySelectorAll("[data-selected]").length).toBeGreaterThan(0));
    expect(button("De…").getAttribute("aria-pressed")).toBe("true");
  });
});

describe("palette PC · filtres", () => {
  it("insère ou sélectionne les champs sans écraser une expression entre guillemets", () => {
    mount();
    type("budget");
    for (const [label, prefix] of [["De…", "from:"], ["À…", "to:"], ["Objet…", "subject:"]]) {
      const previous = input().value;
      fireEvent.click(button(label));
      expect(document.activeElement).toBe(input());
      expect(input().value).toBe(`${previous} ${prefix}`);
      type(`${input().value}marc`);
    }
    type('budget subject:"devis is:unread" from:marc');
    fireEvent.click(button("Objet…"));
    expect(input().value.slice(input().selectionStart!, input().selectionEnd!)).toBe('"devis is:unread"');
    fireEvent.click(button("Non lus"));
    fireEvent.click(button("Avec fichier"));
    expect(input().value).toBe('budget subject:"devis is:unread" from:marc is:unread has:attachment');
    fireEvent.click(button("Non lus"));
    expect(input().value).toBe('budget subject:"devis is:unread" from:marc has:attachment');
    expect(button("Non lus").getAttribute("aria-pressed")).toBe("false");
    expect(button("Avec fichier").getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByText(/is:starred/)).toBeNull();
    fireEvent.click(button("Syntaxe avancée"));
    expect(screen.getByText(/is:starred/)).toBeTruthy();
  });

  it("édite les bornes de date sans détourner les flèches et Entrée du formulaire", async () => {
    const close = vi.fn();
    mount(<DesktopSearch open onClose={close} />);
    type("a after:2000-01-01");
    await screen.findByRole("grid");
    fireEvent.click(button("Date…"));
    const after = screen.getByLabelText<HTMLInputElement>("À partir du");
    expect(after.value).toBe("2000-01-01");
    expect(fireEvent.keyDown(after, { key: "ArrowDown" })).toBe(true);
    fireEvent.keyDown(after, { key: "Enter" });
    expect(close).not.toHaveBeenCalled();
    fireEvent.change(after, { target: { value: "2025-01-01" } });
    fireEvent.change(screen.getByLabelText("Avant le"), { target: { value: "2026-01-01" } });
    fireEvent.click(button("Appliquer"));
    expect(input().value).toBe("a after:2025-01-01 before:2026-01-01");
    expect(document.activeElement).toBe(input());
    expect(screen.queryByRole("grid")).toBeNull();
  });
});

function SearchHost() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button onClick={() => setOpen(true)}>Recherche</button>
      <button onKeyDown={(event) => { if (event.ctrlKey && event.key === "k") setOpen(true); }}>Courrier</button>
      <DesktopSearch open={open} onClose={() => setOpen(false)} />
    </>
  );
}

describe("palette PC · focus", () => {
  it.each(["Recherche", "Courrier"])("confine les deux sens et rend le focus à %s", (origin) => {
    mount(<SearchHost />);
    const trigger = button(origin);
    trigger.focus();
    if (origin === "Recherche") fireEvent.click(trigger);
    else fireEvent.keyDown(trigger, { key: "k", ctrlKey: true });
    expect(document.activeElement).toBe(input());
    const last = screen.getByRole("dialog").querySelectorAll("button");
    fireEvent.keyDown(input(), { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(last[last.length - 1]);
    fireEvent.keyDown(document.activeElement!, { key: "Tab" });
    expect(document.activeElement).toBe(input());
    fireEvent.keyDown(input(), { key: "Escape" });
    expect(document.activeElement).toBe(trigger);
  });
});
