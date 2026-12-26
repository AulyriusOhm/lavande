import { useCallback, useEffect, useRef, useState } from "react";
import { NOTICE_EVENT } from "@/lib/open-external";
import type { NoticeData } from "@/components/ui/notice";
import { READ_ONLY_NOTICE, demoReadOnly } from "@/lib/mail-backend";

export type Notify = (message: string, option?: { label: string; run: () => void } | "brief") => void;

export function useMailNotices() {
  const [notices, setNotices] = useState<NoticeData[]>([]);

  const noticeId = useRef(0);

  const notify = useCallback<Notify>((message, option) => {
    const action = option === "brief" ? undefined : option;
    setNotices((current) => {
      const existingIndex = current.findIndex(
        (item) => item.message === message && item.actionLabel === action?.label,
      );
      if (existingIndex !== -1) {
        const existing = current[existingIndex];
        const next = [...current];
        next[existingIndex] = {
          ...existing,
          count: (existing.count ?? 1) + 1,
          onAction: action?.run ?? existing.onAction,
        };
        return next;
      }
      noticeId.current += 1;
      const entry: NoticeData = {
        id: noticeId.current,
        message,
        brief: option === "brief",
        actionLabel: action?.label,
        onAction: action?.run,
      };
      if (current.length >= 3) {
        return [...current.slice(current.length - 2), entry];
      }
      return [...current, entry];
    });
  }, []);

  const dismissNotice = useCallback(() => setNotices((current) => current.slice(1)), []);

  /** Démo vitrine : la mutation est refusée et l'utilisateur est prévenu. */
  const readOnlyBlocked = useCallback(() => {
    if (!demoReadOnly) return false;
    notify(READ_ONLY_NOTICE);
    return true;
  }, [notify]);

  // Un lien confié au navigateur système peut échouer côté coquille : l'erreur
  // remonte en notice au lieu de disparaître dans la console de la webview.
  useEffect(() => {
    const onNotice = (event: Event) => notify(String((event as CustomEvent).detail));
    window.addEventListener(NOTICE_EVENT, onNotice);
    return () => window.removeEventListener(NOTICE_EVENT, onNotice);
  }, [notify]);

  return { notify, readOnlyBlocked, notices, dismissNotice };
}
