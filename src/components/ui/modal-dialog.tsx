import { useEffect, type RefObject } from "react";

const FOCUSABLE =
  'a[href], area[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const traps: HTMLElement[] = [];

function focusableInside(container: HTMLElement): HTMLElement[] {
  const laidOut = container.getClientRects().length > 0;
  return Array.from(container.querySelectorAll<HTMLElement>(`${FOCUSABLE}, summary, [contenteditable="true"]`)).filter((el) => {
    if (el.closest('[hidden], [inert], [aria-hidden="true"]') || el.matches(":disabled")) return false;
    if (laidOut && (!el.getClientRects().length || getComputedStyle(el).visibility === "hidden")) return false;
    return el.tabIndex >= 0 || el.isContentEditable;
  });
}

/** Piège le focus clavier (Tab / Shift+Tab) dans la modale et le restaure à la fermeture. */
export function useFocusTrap(
  containerRef: RefObject<HTMLElement | null>,
  active: boolean,
): void {
  useEffect(() => {
    if (!active) return;
    const container = containerRef.current;
    if (!container) return;

    traps.push(container);
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    if (!container.contains(document.activeElement)) {
      const items = focusableInside(container);
      const target = items.find((item) => item.hasAttribute("data-initial-focus")) ?? items[0] ?? container;
      if (target === container && !container.hasAttribute("tabindex")) {
        container.setAttribute("tabindex", "-1");
      }
      target.focus({ preventScroll: true });
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Tab" || event.defaultPrevented || traps.at(-1) !== container) return;
      const items = focusableInside(container);
      if (items.length === 0) {
        event.preventDefault();
        container.focus({ preventScroll: true });
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const current = document.activeElement;
      if (event.shiftKey) {
        if (current === first || !container.contains(current)) {
          event.preventDefault();
          last.focus({ preventScroll: true });
        }
      } else if (current === last || !container.contains(current)) {
        event.preventDefault();
        first.focus({ preventScroll: true });
      }
    };

    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      const wasTop = traps.at(-1) === container;
      traps.splice(traps.lastIndexOf(container), 1);
      if (wasTop && previous?.isConnected) {
        previous.focus({ preventScroll: true });
      }
    };
  }, [active, containerRef]);
}
