// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { FolderLabelPills } from "./folder-label-pills";

describe("FolderLabelPills", () => {
  it("ne rend rien sans libellé", () => {
    const { container } = render(<FolderLabelPills labels={[]} />);
    expect(container.firstChild).toBeNull();
  });

  it("affiche les pastilles avec leurs couleurs Gmail et tronque au-delà de max", () => {
    render(
      <FolderLabelPills
        max={2}
        labels={[
          { path: "Factures", name: "Factures", color: "#fb4c2f", textColor: "#ffffff" },
          { path: "Banque", name: "Banque", color: "#16a765", textColor: "#ffffff" },
          { path: "Perso", name: "Perso", color: "#4986e7", textColor: "#ffffff" },
        ]}
      />,
    );
    const pill = screen.getByText("Factures").closest("[data-gmail-label]") as HTMLElement;
    expect(pill).toBeTruthy();
    expect(pill.style.backgroundColor).toBe("rgb(251, 76, 47)");
    expect(pill.style.color).toBe("rgb(255, 255, 255)");
    expect(screen.getByText("Banque")).toBeTruthy();
    expect(screen.queryByText("Perso")).toBeNull();
    expect(screen.getByText("+1")).toBeTruthy();
  });
});
