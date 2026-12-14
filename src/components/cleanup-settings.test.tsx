import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { CleanupSettings } from "@/components/cleanup-settings";
import * as database from "@/lib/decision-db";

it("retire une protection persistée et ne change que l’éligibilité de la catégorie choisie", async () => {
  const db = database.createMemoryDecisionDb();
  const spy = vi.spyOn(database, "decisionDb").mockReturnValue(db);
  try {
    await db.setSenderProtected("info@example.org", true);
    const category = {
      id: "news", name: "Actualités", description: "Presse", color: "sky", excludeFromPriority: false,
      allowNotifications: true, cleanupEligible: false,
    };
    const onChange = vi.fn();
    render(<CleanupSettings categories={[category]} onChange={onChange} />);
    fireEvent.click(await screen.findByRole("button", { name: "Retirer la protection de info@example.org" }));
    await screen.findByText("Aucun expéditeur protégé.");
    expect(await db.listProtectedSenders()).toEqual([]);
    fireEvent.click(screen.getByRole("checkbox", { name: "Actualités" }));
    expect(onChange).toHaveBeenCalledWith([{ ...category, cleanupEligible: true }]);
  } finally {
    spy.mockRestore();
  }
});
