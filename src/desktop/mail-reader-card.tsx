import {
  AlertTriangle,
  Download,
  ExternalLink,
  FolderOpen,
  Loader2,
  Paperclip,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
} from "lucide-react";
import type { MailSelectionContext } from "@/components/mail-body";
import { MailBody, MailBodyLoading } from "@/components/mail-body";
import { MailRecipients } from "@/components/mail-recipients";
import { UmbraReader } from "@/extensions/umbra-reader";
import { MessageTags } from "@/components/message-tags";
import { FolderLabelPills } from "@/components/folder-label-pills";
import { InvitationBanner } from "@/components/invitation-banner";
import { PgpNotice } from "@/components/ui/pgp-badge";
import { Avatar } from "@/components/ui/primitives";
import { Badge, DButton } from "@/desktop/ui";
import type { Mail, MailAttachment } from "@/lib/mail";
import { messagePgpStatus } from "@/lib/pgp";
import { senderDomain } from "@/lib/triage";
import { cn } from "@/lib/utils";

export type MailReaderAccount = {
  label?: string;
  email?: string;
  tone?: "accent" | "sky" | "rose";
  zimbra?: boolean;
};

export type MailReaderAttachments = {
  isBusy: (mail: Mail, file: MailAttachment) => boolean;
  onOpen: (mail: Mail, file: MailAttachment) => void;
  onDownload: (mail: Mail, file: MailAttachment) => void;
  notice?: string | null;
  path?: string | null;
  onOpenFolder?: () => void;
};

type MailReaderCardProps = {
  mail: Mail;
  readOnly: boolean;
  account?: MailReaderAccount;
  pgpLocked?: boolean;
  phishingAlert?: boolean;
  promptInjectionAlert?: boolean;
  bodyLoading?: boolean;
  onOpenPgp?: () => void;
  onTrustSender?: () => void;
  onTrustDomain?: () => void;
  onSelectionContextMenu?: (selection: MailSelectionContext) => void;
  tags?: {
    hideTrigger?: boolean;
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
  };
  attachments: MailReaderAttachments;
};

export function MailReaderCard({
  mail,
  readOnly,
  account,
  pgpLocked = false,
  phishingAlert = false,
  promptInjectionAlert = false,
  bodyLoading = false,
  onOpenPgp,
  onTrustSender,
  onTrustDomain,
  onSelectionContextMenu,
  tags,
  attachments,
}: MailReaderCardProps) {
  const pgpStatus = messagePgpStatus(mail);
  const domain = senderDomain(mail.email);
  const trustActions =
    !readOnly && (onTrustSender || onTrustDomain) ? (
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        {onTrustSender ? (
          <button
            type="button"
            onClick={onTrustSender}
            className="focus-ring inline-flex h-7 items-center gap-1 rounded-full border border-red-500/30 bg-surface px-2.5 text-[11px] font-bold text-ink transition-colors hover:border-accent-ring"
          >
            <ShieldCheck className="size-3.5" strokeWidth={2.2} />
            Pas suspect
          </button>
        ) : null}
        {onTrustDomain && domain ? (
          <button
            type="button"
            onClick={onTrustDomain}
            className="focus-ring inline-flex h-7 items-center rounded-full border border-red-500/20 bg-surface/75 px-2.5 text-[11px] font-semibold text-ink-soft transition-colors hover:border-accent-ring hover:text-ink"
          >
            Faire confiance à @{domain}
          </button>
        ) : null}
      </div>
    ) : null;

  return (
    <article
      data-testid="mail-reader-card"
      className="overflow-hidden rounded-2xl border border-line bg-surface"
    >
      <div className="px-5 py-4">
        <div className="flex items-center gap-3">
          <Avatar
            name={mail.folder === "sent" ? "Moi" : mail.name}
            tone={mail.tone}
            size={40}
            rounded="rounded-full"
          />
          <div className="min-w-0 flex-1 leading-tight">
            <div className="flex flex-wrap items-center gap-2">
              <p className="truncate text-[14px] font-extrabold text-ink">
                {mail.folder === "sent" ? "Moi" : mail.name}
              </p>
              {account?.label ? <Badge tone={account.tone ?? "accent"}>{account.label}</Badge> : null}
            </div>
            <p className="mt-0.5 truncate text-[12px] font-medium text-ink-muted">
              {mail.folder === "sent"
                ? (mail.date ?? mail.time)
                : `${mail.email} · ${mail.date ?? mail.time}`}
            </p>
          </div>
        </div>

        <MailRecipients mail={mail} className="mt-2" />
        {!readOnly && mail.umbra && <UmbraReader mail={mail} />}
        <FolderLabelPills labels={mail.labels} className="mt-2" />
        <MessageTags
          source={mail.source}
          zimbra={Boolean(account?.zimbra)}
          hideTrigger={tags?.hideTrigger}
          open={tags?.open}
          onOpenChange={tags?.onOpenChange}
        />

        {pgpStatus ? <PgpNotice status={pgpStatus} className="mb-1" /> : null}
      </div>

      {mail.attachments?.length ? (
        <div className="space-y-2 border-t border-line bg-surface-2/55 px-5 py-3">
          <div className="flex flex-wrap gap-2">
            {mail.attachments.map((file, index) => {
              const busy = attachments.isBusy(mail, file);
              return (
                <div key={`${file.name}-${index}`} className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => attachments.onOpen(mail, file)}
                    aria-label={`Ouvrir ${file.name} (${file.size})`}
                    className="flex items-center gap-2 rounded-[12px] border border-line bg-surface px-3 py-2 transition-colors hover:border-accent-ring disabled:opacity-60"
                  >
                    <Paperclip className="size-3.5 shrink-0 text-ink-muted" />
                    <span className="text-[12px] font-semibold text-ink-soft">{file.name}</span>
                    <span className="text-[11px] font-semibold text-ink-muted">{file.size}</span>
                    {busy ? (
                      <Loader2 className="size-3.5 animate-spin text-ink-muted" />
                    ) : (
                      <ExternalLink className="size-3.5 text-ink-muted" />
                    )}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => attachments.onDownload(mail, file)}
                    aria-label={`Télécharger ${file.name}`}
                    title="Enregistrer dans les téléchargements"
                    className="focus-ring grid size-8 shrink-0 place-items-center rounded-[10px] border border-line bg-surface text-ink-muted transition-colors hover:border-accent-ring hover:text-ink disabled:opacity-60"
                  >
                    <Download className="size-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
          {attachments.notice ? (
            <p role="status" aria-live="polite" className="text-[11px] font-medium text-ink-muted">
              {attachments.notice}
            </p>
          ) : null}
          {attachments.path && attachments.onOpenFolder ? (
            <button
              type="button"
              onClick={attachments.onOpenFolder}
              className="focus-ring inline-flex items-center gap-1.5 text-[11px] font-semibold text-accent-ink transition-colors duration-200 hover:text-accent"
            >
              <FolderOpen className="size-3.5" />
              Ouvrir le dossier
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="border-t border-line bg-surface px-5 py-5">
        {pgpLocked ? (
          <div
            role="status"
            className="mb-4 flex items-start gap-3 rounded-[16px] border border-accent-ring/50 bg-surface-2 px-4 py-3"
          >
            <ShieldOff className="mt-0.5 size-4 shrink-0 text-accent-ink" strokeWidth={2.4} />
            <div className="min-w-0 flex-1">
              <p className="text-[12.5px] leading-snug font-bold text-ink">
                Message chiffré · PGP désactivé pour ce compte
              </p>
              <p className="mt-1 text-[11.5px] leading-snug font-medium text-ink-soft">
                Active PGP pour ce compte dans les réglages pour le déchiffrer.
              </p>
            </div>
            {onOpenPgp ? (
              <DButton size="sm" variant="soft" onClick={onOpenPgp} className="shrink-0">
                Ouvrir les réglages
              </DButton>
            ) : null}
          </div>
        ) : null}

        {mail.source ? (
          <InvitationBanner
            accountId={mail.source.accountId}
            folderPath={mail.source.folderPath}
            uid={mail.source.uid}
            attachments={mail.attachments}
            selfEmail={account?.email}
            readOnly={readOnly}
          />
        ) : null}

        {phishingAlert ? (
          <div
            role="alert"
            className="mb-4 flex items-start gap-2.5 rounded-[16px] border border-red-500/40 bg-red-500/10 px-4 py-3 text-red-700 dark:text-red-300"
          >
            <ShieldAlert className="mt-0.5 size-4.5 shrink-0" strokeWidth={2.4} />
            <div className="min-w-0 flex-1">
              <p className="text-[12.5px] leading-snug font-bold">Alerte hameçonnage (phishing)</p>
              <p className="mt-1 text-[11.5px] leading-snug font-medium">
                Ce message présente des signes d'hameçonnage. Ne clique pas sur les liens et n'ouvre
                pas les pièces jointes.
              </p>
              {trustActions}
            </div>
          </div>
        ) : null}

        {promptInjectionAlert ? (
          <div
            role="status"
            className="mb-4 flex items-start gap-2.5 rounded-[16px] border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-amber-800 dark:text-amber-300"
          >
            <AlertTriangle className="mt-0.5 size-4 shrink-0" strokeWidth={2.4} />
            <div className="min-w-0 flex-1">
              <p className="text-[12px] leading-snug font-bold">Mail isolé des automatismes IA</p>
              <p className="mt-0.5 text-[11px] leading-snug font-medium">
                Tentative d'injection de prompt détectée · exclu des résumés et extractions
                automatiques.
              </p>
              {trustActions}
            </div>
          </div>
        ) : null}

        {bodyLoading ? (
          <MailBodyLoading className="max-w-[80ch] text-[14.5px] leading-[1.78]" />
        ) : (
          <MailBody
            className={cn("text-[14.5px] leading-[1.78]", mail.html ? "w-full" : "max-w-[80ch]")}
            html={mail.html}
            paragraphs={mail.body}
            source={mail.source}
            senderEmail={mail.email}
            encrypted={mail.pgp === "encrypted"}
            onSelectionContextMenu={onSelectionContextMenu}
          />
        )}
      </div>
    </article>
  );
}
