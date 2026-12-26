import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Blocks } from "lucide-react";
import * as extensionSettings from "@/extensions/settings";
import { DesktopSettings } from "@/desktop/settings";
import { MailStoreProvider } from "@/lib/store";
import { PlanningProvider } from "@/lib/planning-store";
import { PrefsProvider } from "@/lib/prefs";
import { ThemeProvider } from "@/lib/theme";
import { createMemoryStorage } from "@/lib/sync/storage";

vi.stubEnv("VITE_MAIL_BACKEND", "local");

/** Un compte à mot de passe : sans lui, l'UI Zimbra (Filtres & absence) est masquée (#92). */
const PASSWORD_ACCOUNT = {
  id: "pro",
  label: "Pro",
  email: "roman@exemple.tld",
  username: "roman@exemple.tld",
  imap: { host: "mail.exemple.tld", port: 993, encryption: "tls" },
  smtp: { host: "mail.exemple.tld", port: 465, encryption: "tls" },
  folders: 1,
  auth_kind: "password",
};

const GROUPS = [
  "Comptes",
  "Moi et mon équipe",
  "Apparence",
  "Synchronisation",
  "Sécurité",
  "IA",
  "Nettoyage",
  "MCP",
  "Application",
];

const GROUP_SECTIONS: Record<string, string[]> = {
  Comptes: ["Comptes", "Environnements", "Signatures", "Filtres & absence"],
  "Moi et mon équipe": ["Moi et mon équipe"],
  Apparence: ["Apparence", "Modules", "Kanban"],
  Synchronisation: ["Synchronisation", "Calendriers", "Notifications"],
  Sécurité: ["Sécurité & PGP"],
  IA: ["Intelligence artificielle", "Résumés", "Suggestions de tâches"],
  Nettoyage: ["Nettoyage intelligent"],
  MCP: ["Serveurs MCP"],
  Application: ["Extensions", "Raccourcis clavier", "Mise à jour", "Sauvegarde", "À propos"],
};

const SECTIONS = [
  { label: "Comptes", anchor: "reglages-comptes" },
  { label: "Environnements", anchor: "reglages-environnements" },
  { label: "Signatures", anchor: "reglages-signatures" },
  { label: "Filtres & absence", anchor: "reglages-messagerie" },
  { label: "Moi et mon équipe", anchor: "reglages-moi-equipe" },
  { label: "Apparence", anchor: "reglages-apparence" },
  { label: "Modules", anchor: "reglages-modules" },
  { label: "Kanban", anchor: "reglages-kanban" },
  { label: "Synchronisation", anchor: "reglages-synchronisation" },
  { label: "Calendriers", anchor: "reglages-calendriers" },
  { label: "Notifications", anchor: "reglages-notifications" },
  { label: "Sécurité & PGP", anchor: "reglages-securite" },
  { label: "Intelligence artificielle", anchor: "reglages-ia" },
  { label: "Résumés", anchor: "reglages-resumes" },
  { label: "Suggestions de tâches", anchor: "reglages-taches-ia" },
  { label: "Nettoyage intelligent", anchor: "reglages-nettoyage" },
  { label: "Serveurs MCP", anchor: "reglages-assistant" },
  { label: "Extensions", anchor: "reglages-extensions" },
  { label: "Raccourcis clavier", anchor: "reglages-clavier" },
  { label: "Mise à jour", anchor: "reglages-mise-a-jour" },
  { label: "Sauvegarde", anchor: "reglages-sauvegarde" },
  { label: "À propos", anchor: "reglages-apropos" },
];

const scrolled: Element[] = [];

beforeEach(() => {
  window.localStorage.clear();
  scrolled.length = 0;
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this);
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const { pathname } = new URL(String(input), "http://localhost");
      const known = pathname.endsWith("/api/accounts")
        ? [PASSWORD_ACCOUNT]
        : pathname.endsWith("/folders") || pathname.endsWith("/folder-counts")
          ? []
          : null;
      return {
        ok: true,
        status: known === null ? 204 : 200,
        text: async () => (known === null ? "" : JSON.stringify(known)),
        json: async () => known ?? {},
      } as unknown as Response;
    }),
  );
});

function renderSettings() {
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

const nav = () => screen.getByRole("navigation", { name: "Sections des réglages" });
const sidebarGroups = () => within(nav()).getAllByRole("group").filter((node) => node.tagName !== "OPTGROUP");
const compactNav = () => screen.getByRole<HTMLSelectElement>("combobox", { name: "Rubrique des réglages" });
const search = () => screen.getByRole("textbox", { name: "Rechercher un réglage" });
const mountedAnchors = () => Array.from(document.querySelectorAll("[id^='reglages-']")).map((node) => node.id);

describe("Réglages · sommaire groupé", () => {
  it("range les sections en neuf groupes nommés, dans l'ordre acté", () => {
    renderSettings();

    const groups = sidebarGroups();
    expect(groups.map((group) => group.getAttribute("aria-label"))).toEqual(GROUPS);
    groups.forEach((group, index) => {
      expect(within(group).getByText(GROUPS[index], { selector: "p" })).toBeTruthy();
    });
  });

  it("rattache chaque section à son groupe", async () => {
    renderSettings();

    await waitFor(() => {
      const groups = sidebarGroups();
      const mapping = Object.fromEntries(
        groups.map((group) => [
          group.getAttribute("aria-label"),
          within(group)
            .getAllByRole("button")
            .map((button) => button.textContent),
        ]),
      );
      expect(mapping).toEqual(GROUP_SECTIONS);
    });
  });

  it("garde toutes les sous-sections, dans l'ordre des groupes", async () => {
    renderSettings();

    await waitFor(() =>
      expect(within(nav()).getAllByRole("button").map((button) => button.textContent)).toEqual(
        SECTIONS.map((section) => section.label),
      ),
    );
  });
});

describe("Réglages · une page à la fois", () => {
  it("recherche une extension active et ne la rouvre pas après sa disparition", () => {
    const entry = {
      id: "extension:test", label: "Mon outil", icon: Blocks, hint: "Extension · Auteur", keywords: "réponses",
    } as const;
    const sections = [entry];
    vi.spyOn(extensionSettings, "useExtensionSettings").mockReturnValue({
      sections,
      shop: (open) => <button onClick={() => open(entry.id)}>Ouvrir mon outil</button>,
      panel: (_, manage) => <button onClick={manage}>Gérer mon outil</button>,
    });
    renderSettings();
    const groups = within(nav()).getAllByRole("group").map((group) => group.getAttribute("aria-label"));
    expect(groups[groups.indexOf("Sécurité") + 1]).toBe("Extensions actives");
    expect(within(compactNav()).getByRole("option", { name: entry.label })).toBeTruthy();
    fireEvent.change(search(), { target: { value: "reponses" } });
    fireEvent.keyDown(search(), { key: "Enter" });
    expect(mountedAnchors()).toEqual([`reglages-${entry.id}`]);
    fireEvent.click(screen.getByText("Gérer mon outil"));
    fireEvent.click(screen.getByText("Ouvrir mon outil"));
    expect(screen.getByText("Gérer mon outil")).toBeTruthy();
    sections.pop();
    fireEvent.change(search(), { target: { value: "x" } });
    expect(mountedAnchors()).toEqual(["reglages-extensions"]);
    sections.push(entry);
    fireEvent.change(search(), { target: { value: "" } });
    expect(mountedAnchors()).toEqual(["reglages-extensions"]);
  });

  it("ne monte que la section active, Comptes au départ", () => {
    renderSettings();

    expect(mountedAnchors()).toEqual(["reglages-comptes"]);
  });

  it("navigue vers une page, remplace la précédente et marque le sommaire", () => {
    renderSettings();

    const target = within(nav()).getByRole("button", { name: "Calendriers" });
    fireEvent.click(target);

    expect(target.getAttribute("aria-current")).toBe("true");
    expect(within(nav()).getByRole("button", { name: "Comptes" }).getAttribute("aria-current")).toBe("false");
    expect(mountedAnchors()).toEqual(["reglages-calendriers"]);
    expect(scrolled).toEqual([]);
  });

  it("garde la recherche et la rubrique active dans le sélecteur compact", async () => {
    renderSettings();
    await waitFor(() => expect(Array.from(compactNav().options, (option) => option.label)).toEqual(SECTIONS.map((s) => s.label)));
    fireEvent.click(within(nav()).getByRole("button", { name: "Notifications" }));
    expect(compactNav().value).toBe("notifications");
    fireEvent.change(search(), { target: { value: "caldav" } });
    expect(compactNav().options).toHaveLength(2);
    fireEvent.keyDown(search(), { key: "Enter" });
    expect(compactNav().value).toBe("calendriers");
    fireEvent.change(compactNav(), { target: { value: "mise-a-jour" } });
    expect(mountedAnchors()).toEqual(["reglages-mise-a-jour"]);
  });
});

describe("Réglages · recherche", () => {
  it("filtre le sommaire par libellé ou mot-clé, sans tenir compte des accents", () => {
    renderSettings();

    fireEvent.change(search(), { target: { value: "pgp" } });
    expect(within(nav()).getAllByRole("button").map((button) => button.textContent)).toEqual(["Sécurité & PGP"]);

    fireEvent.change(search(), { target: { value: "securite" } });
    expect(within(nav()).getAllByRole("button").map((button) => button.textContent)).toEqual(["Sécurité & PGP"]);
  });

  it("ouvre la première correspondance avec Entrée et vide la recherche", async () => {
    renderSettings();

    fireEvent.change(search(), { target: { value: "caldav" } });
    fireEvent.keyDown(search(), { key: "Enter" });

    expect(mountedAnchors()).toEqual(["reglages-calendriers"]);
    expect((search() as HTMLInputElement).value).toBe("");
    await waitFor(() => expect(within(nav()).getAllByRole("button")).toHaveLength(SECTIONS.length));
  });

  it("dit quand rien ne correspond et restaure le sommaire avec Échap", async () => {
    renderSettings();

    fireEvent.change(search(), { target: { value: "zzz" } });
    expect(within(nav()).queryAllByRole("button")).toEqual([]);
    expect(within(nav()).getByText("Aucun réglage ne correspond.")).toBeTruthy();

    fireEvent.keyDown(search(), { key: "Escape" });
    await waitFor(() => expect(within(nav()).getAllByRole("button")).toHaveLength(SECTIONS.length));
  });
});