import { lazy, useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { Deferred } from "./deferred";

it("attend l’ouverture puis rend le focus si Échap annule un dialogue encore en chargement", () => {
  const load = vi.fn(() => new Promise<{ default: () => null }>(() => {}));
  const Dialog = lazy(load);
  function Host() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button onClick={() => setOpen(true)}>Ouvrir</button>
        <Deferred when={open} onCancel={() => setOpen(false)}>
          <Dialog />
        </Deferred>
      </>
    );
  }

  render(<Host />);
  const trigger = screen.getByRole("button", { name: "Ouvrir" });
  expect(load).not.toHaveBeenCalled();
  trigger.focus();
  fireEvent.click(trigger);
  expect(load).toHaveBeenCalledTimes(1);
  const cancel = screen.getByRole("button", { name: "Annuler le chargement" });
  expect(document.activeElement).toBe(cancel);
  expect(fireEvent.keyDown(cancel, { key: "Tab" })).toBe(false);
  fireEvent.keyDown(cancel, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(trigger);
});
