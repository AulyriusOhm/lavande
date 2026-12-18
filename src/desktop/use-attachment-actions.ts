import { useRef, useState } from "react";
import { downloadAttachment, openAttachment } from "@/lib/attachments";
import type { Mail, MailAttachment } from "@/lib/mail";

export type AttachmentResult = { message: string; path: string | null };

type AttachmentHandlers = {
  onStart?: () => void;
  onResult?: (result: AttachmentResult) => void;
};

const keyOf = (mail: Mail, file: MailAttachment) => `${mail.id}:${file.name}`;

export function useAttachmentActions() {
  const [busyKeys, setBusyKeys] = useState<Set<string>>(() => new Set());
  const currentKey = useRef<string | null>(null);

  const isBusy = (mail: Mail, file: MailAttachment) => busyKeys.has(keyOf(mail, file));

  const run = async (
    kind: "open" | "download",
    mail: Mail,
    file: MailAttachment,
    handlers: AttachmentHandlers = {},
  ) => {
    const key = keyOf(mail, file);
    currentKey.current = key;
    setBusyKeys((current) => new Set(current).add(key));
    handlers.onStart?.();
    try {
      const result =
        kind === "open" ? await openAttachment(mail, file) : await downloadAttachment(mail, file);
      if (currentKey.current === key) handlers.onResult?.(result);
    } finally {
      setBusyKeys((current) => {
        if (!current.has(key)) return current;
        const next = new Set(current);
        next.delete(key);
        return next;
      });
    }
  };

  return {
    isBusy,
    open: (mail: Mail, file: MailAttachment, handlers?: AttachmentHandlers) =>
      run("open", mail, file, handlers),
    download: (mail: Mail, file: MailAttachment, handlers?: AttachmentHandlers) =>
      run("download", mail, file, handlers),
  };
}
