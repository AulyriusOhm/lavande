import { useEffect, type RefObject } from "react";

export function useInboxPaging(
  container: RefObject<HTMLElement | null>,
  enabled: boolean,
  loadMore: () => void,
): void {
  useEffect(() => {
    const list = container.current;
    if (!enabled || !list) return;

    let previousTop = list.scrollTop;
    const onScroll = () => {
      const { scrollTop, clientHeight, scrollHeight } = list;
      const down = scrollTop > previousTop;
      previousTop = scrollTop;
      if (!down || !clientHeight || scrollHeight - scrollTop > 2 * clientHeight) return;
      list.removeEventListener("scroll", onScroll);
      loadMore();
    };

    list.addEventListener("scroll", onScroll, { passive: true });
    return () => list.removeEventListener("scroll", onScroll);
  }, [container, enabled, loadMore]);
}
