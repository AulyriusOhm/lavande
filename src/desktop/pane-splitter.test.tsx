import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { PaneSplitter } from "@/desktop/pane-splitter";

const baseProps = {
  label: "Largeur",
  value: 300,
  min: 100,
  max: 500,
  onChange: () => {},
  onCommit: () => {},
  onReset: () => {},
};

describe("PaneSplitter", () => {
  it("relâche l'état de glissement au démontage en cours de glissement", () => {
    const onDraggingChange = vi.fn();
    const { unmount } = render(
      <PaneSplitter {...baseProps} onDraggingChange={onDraggingChange} />,
    );
    const handle = screen.getByRole("separator", { name: "Largeur" });

    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientX: 10 });
    expect(onDraggingChange).toHaveBeenLastCalledWith(true);

    unmount();
    expect(onDraggingChange).toHaveBeenLastCalledWith(false);
  });

  it("notifie la fin du glissement au relâchement", () => {
    const onDraggingChange = vi.fn();
    const onCommit = vi.fn();
    render(
      <PaneSplitter {...baseProps} onCommit={onCommit} onDraggingChange={onDraggingChange} />,
    );
    const handle = screen.getByRole("separator", { name: "Largeur" });

    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientX: 10 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 60 });
    fireEvent.pointerUp(handle, { pointerId: 1, clientX: 60 });

    expect(onDraggingChange).toHaveBeenLastCalledWith(false);
    expect(onCommit).toHaveBeenCalledWith(350);
  });
});
