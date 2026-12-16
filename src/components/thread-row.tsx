import { useCallback, useEffect, useRef } from "react";
import { motion, useReducedMotion } from "motion/react";
import { Archive, CalendarDays, CornerUpLeft, MailOpen, RotateCcw, ShieldCheck, Sparkles, Star, Trash2 } from "lucide-react";
import { useMailStore } from "@/lib/store";
import { haptic } from "@/lib/haptics";
import type { Thread } from "@/lib/threads";
import { mailFolderLabel } from "@/lib/mail";
import type { Account } from "@/lib/accounts";
import { cn } from "@/lib/utils";
import { Avatar } from "@/components/ui/primitives";
import { PgpBadge } from "@/components/ui/pgp-badge";
import { SwipeAction, type SwipeActionDef } from "@/components/ui/swipe-action";
import { ShinyText } from "@/components/ui/animated-text";
import {
  usePrefs,
  type MailDensity,
  type MailPreview,
  type MailPreviewStyle,
  type SwipeActionId,
} from "@/lib/prefs";
import {
  DEFAULT_DECISION_THRESHOLDS,
  isPhishing,
  isPromptInjection,
  TAG_LABELS,
  type CustomCategory,
  type DecisionThresholds,
  type MailDecision,
} from "@/lib/decision";
import { inboxGroupForCategory, listDescription } from "@/lib/triage";
import {
  replyBadgeLabel,
  replyPreviewLine,
  threadReplyStatus,
} from "@/lib/reply-status";
import { teamContextOf } from "@/lib/team";
import { categoryColorStyle } from "@/components/category-manager-sheet";

const LONG_PRESS_MS = 500;
const LONG_PRESS_SLOP = 10;

/**
 * Badge du tag de la taxonomie (13 tags + résiduel « notification »), teinté par
 * le groupe du tag. Les catégories historiques (important, info, auth_totp, promo,
 * spam) n'ont pas de libellé dans `TAG_LABELS` : pas de badge, comportement inchangé.
 */
function tagBadge(category: string): { label: string; className: string } | null {
  const label = TAG_LABELS[category];
  if (!label) return null;
  const color = inboxGroupForCategory(category)?.color;
  return {
    label,
    className: color ? categoryColorStyle(color).pill : "bg-surface-2 text-ink-muted",
  };
}

type ThreadRowProps = {
  thread: Thread;
  onOpen: () => void;
  onToggleStar: () => void;
  onDelete?: () => void;
  onArchive?: () => void;
  onReply?: () => void;
  onToggleRead?: () => void;
  onNotSpam?: () => void;
  onRestore?: () => void;
  onLongPress?: () => void;
  delay?: number;
  showPreview?: boolean;
  showAccount?: boolean;
  showFolder?: boolean;
  density?: MailDensity;
  preview?: MailPreview;
  previewStyle?: MailPreviewStyle;
  decisionPending?: boolean;
  decision?: MailDecision | null;
  decisionThresholds?: DecisionThresholds;
  customCategories?: readonly CustomCategory[];
};

type ThreadRowStore = {
  accountById: (id: string) => Account | undefined;
  decisionReady: boolean;
  swipeLeft: SwipeActionId;
  swipeRight: SwipeActionId;
  teamContext: ReturnType<typeof usePrefs>["teamContext"];
};

function ThreadRowView({
  thread,
  onOpen,
  onToggleStar,
  onDelete,
  onArchive,
  onReply,
  onToggleRead,
  onNotSpam,
  onRestore,
  onLongPress,
  showPreview = true,
  showAccount = false,
  showFolder = false,
  density = "cozy",
  preview = "ai",
  previewStyle = "signaux",
  decisionPending = false,
  decision = null,
  decisionThresholds = DEFAULT_DECISION_THRESHOLDS,
  customCategories = [],
  accountById,
  decisionReady,
  swipeLeft,
  swipeRight,
  teamContext,
}: ThreadRowProps & ThreadRowStore) {
  const mail = thread.primary;
  const account = accountById(mail.account);
  const senderName = mail.folder === "sent" && mail.to ? `À ${mail.to}` : mail.name;
  const avatarName = mail.folder === "sent" && mail.to ? mail.to : mail.name;
  const unread = thread.unread > 0;
  const reduceMotion = useReducedMotion();
  const tight = density === "compact";
  const avatarSize = tight ? 32 : 39;
  const aiActive = preview === "ai" && decisionReady;
  const replyStatus =
    mail.folder === "sent" || mail.folder === "drafts"
      ? null
      : threadReplyStatus(thread, {
          selfEmail: account?.email,
          team: teamContextOf({ teamContext }, mail.account),
        });
  const replyPreview = replyStatus ? replyPreviewLine(replyStatus) : null;
  const description = decision
    ? listDescription(decision, decisionThresholds, previewStyle, customCategories)
    : null;
  const securityAlert = decision
    ? isPhishing(decision, decisionThresholds) || isPromptInjection(decision, decisionThresholds)
    : false;
  const pending = aiActive && !decision && decisionPending;
  const excerpt = preview === "excerpt" || (preview === "ai" && (!aiActive || (!decision && !pending)));
  const previewClass = cn("leading-[1.5]", tight ? "text-[12px]" : "text-[13px]");

  const decisionBadges: { label: string; className: string }[] = [];
  if (decision) {
    if (isPhishing(decision, decisionThresholds)) {
      decisionBadges.push({
        label: "Suspect",
        className: "bg-rose-500/12 text-rose-700 dark:text-rose-300",
      });
    }
    if (decision.urgency >= 2.0) {
      decisionBadges.push({
        label: "Urgent",
        className: "bg-amber-500/14 text-amber-700 dark:text-amber-300",
      });
    }
    if (decision.needsReply >= decisionThresholds.category && !mail.answered && !replyStatus) {
      decisionBadges.push({
        label: "À répondre",
        className: "bg-accent-soft text-accent-ink",
      });
    }
    const customCat = customCategories.find(
      (cat) => decision.category === `custom:${cat.id}` || decision.category === cat.id,
    );
    if (customCat) {
      decisionBadges.push({
        label: customCat.name,
        className: categoryColorStyle(customCat.color).pill,
      });
    }
  }

  const tag = decision ? tagBadge(decision.category) : null;
  const replyBadge =
    replyStatus?.kind === "colleague"
      ? {
          label: replyBadgeLabel(replyStatus),
          className: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300",
        }
      : null;
  const badges = [
    ...(replyBadge ? [replyBadge] : []),
    ...(tag ? [tag] : []),
    ...(aiActive && decision
      ? decisionBadges.filter((badge) => badge.label === "Suspect")
      : decisionBadges),
  ];

  let thirdLine: React.ReactNode = null;
  if (showPreview && excerpt) {
    thirdLine = (
      <p className={cn(previewClass, "line-clamp-1 font-[475] text-ink-muted")}>
        {replyPreview ?? thread.preview}
      </p>
    );
  } else if (showPreview && preview === "ai" && description) {
    const text = (
      <span
        className={cn(
          "min-w-0 line-clamp-1",
          securityAlert
            ? "font-semibold text-rose-700 dark:text-rose-300"
            : "font-medium text-accent-ink",
        )}
      >
        {description}
      </span>
    );
    const lineClass = cn(previewClass, "flex items-baseline gap-1");
    thirdLine = reduceMotion ? (
      <p className={lineClass}>
        <Sparkles className="size-3 shrink-0 text-accent-ink" strokeWidth={2.4} />
        {text}
      </p>
    ) : (
      <motion.p
        key={`${mail.id}:${previewStyle}`}
        initial={{ opacity: 0, y: 3 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.3 }}
        className={lineClass}
      >
        <Sparkles className="size-3 shrink-0 text-accent-ink" strokeWidth={2.4} />
        {text}
      </motion.p>
    );
  } else if (showPreview && pending) {
    thirdLine = (
      <p className={cn(previewClass, "flex items-baseline gap-1")}>
        <Sparkles className="size-3 shrink-0 text-accent-ink" strokeWidth={2.4} />
        <ShinyText className="min-w-0 line-clamp-1 font-medium" duration={2.2}>
          Analyse en cours…
        </ShinyText>
      </p>
    );
  }

  const press = useRef<{ timer: number; x: number; y: number } | null>(null);
  const held = useRef(false);

  const cancelPress = useCallback(() => {
    if (!press.current) return;
    window.clearTimeout(press.current.timer);
    press.current = null;
    window.removeEventListener("scroll", cancelPress, true);
  }, []);

  useEffect(() => cancelPress, [cancelPress]);

  const build = (id: SwipeActionId): SwipeActionDef | null => {
    switch (id) {
      case "delete":
        return { label: "Supprimer", icon: Trash2, tone: "danger", run: () => onDelete?.() };
      case "archive":
        if (mail.folder === "archive" && onRestore) {
          return { label: "Désarchiver", icon: Archive, tone: "neutral", run: onRestore };
        }
        return { label: "Archiver", icon: Archive, tone: "neutral", run: () => onArchive?.() };
      case "reply":
        return { label: "Répondre", icon: CornerUpLeft, tone: "accent", run: () => onReply?.() };
      case "star":
        return {
          label: thread.starred ? "Sans étoile" : "Étoiler",
          icon: Star,
          tone: "accent",
          run: onToggleStar,
        };
      case "read":
        return {
          label: mail.unread ? "Marquer lu" : "Non lu",
          icon: MailOpen,
          tone: "neutral",
          run: () => onToggleRead?.(),
        };
      default:
        return null;
    }
  };

  const special = mail.folder === "spam" || mail.folder === "trash";

  const leading = (): SwipeActionDef | null => {
    if (mail.folder === "trash") {
      return onDelete
        ? { label: "Supprimer définitivement", icon: Trash2, tone: "danger", run: onDelete }
        : null;
    }
    if (mail.folder === "spam") {
      return onDelete ? { label: "Supprimer", icon: Trash2, tone: "danger", run: onDelete } : null;
    }
    const action = build(swipeRight);
    if (mail.folder === "archive" && action?.label === "Désarchiver") return null;
    return action;
  };

  const trailing = (): SwipeActionDef | null => {
    if (mail.folder === "spam" && onNotSpam) {
      return { label: "Non spam", icon: ShieldCheck, tone: "accent", run: onNotSpam };
    }
    if (mail.folder === "trash" && onRestore) {
      return { label: "Restaurer", icon: RotateCcw, tone: "neutral", run: onRestore };
    }
    if (mail.folder === "archive" && onRestore) {
      return { label: "Désarchiver", icon: Archive, tone: "neutral", run: onRestore };
    }
    return special ? null : build(swipeLeft);
  };

  return (
    <div className="perf-row">
      <SwipeAction leading={leading()} trailing={trailing()} className="rounded-none">
      <div
        role="button"
        tabIndex={0}
        aria-label={`${senderName} — ${thread.subject}${thread.count > 1 ? ` · ${thread.count} messages` : ""}${
          unread ? " · non lu" : ""
        }${thread.starred ? " · étoilé" : ""}`}
        onClick={() => {
          if (held.current) {
            held.current = false;
            return;
          }
          onOpen();
        }}
        onKeyDown={(event) => {
          if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
            event.preventDefault();
            onOpen();
          }
        }}
        onPointerDown={(event) => {
          held.current = false;
          cancelPress();
          if (!onLongPress || event.button !== 0) return;
          if ((event.target as HTMLElement).closest("button")) return;
          const { clientX: x, clientY: y } = event;
          const timer = window.setTimeout(() => {
            press.current = null;
            window.removeEventListener("scroll", cancelPress, true);
            held.current = true;
            haptic("medium");
            onLongPress();
          }, LONG_PRESS_MS);
          press.current = { timer, x, y };
          window.addEventListener("scroll", cancelPress, { capture: true, passive: true });
        }}
        onPointerMove={(event) => {
          const current = press.current;
          if (!current) return;
          const moved = Math.hypot(event.clientX - current.x, event.clientY - current.y);
          if (moved > LONG_PRESS_SLOP) cancelPress();
        }}
        onPointerUp={cancelPress}
        onPointerCancel={cancelPress}
        className={cn(
          "group relative flex cursor-pointer gap-3 px-[13px] tracking-[-0.009em] transition-colors active:bg-surface-2",
          tight ? "py-[11px]" : "py-4",
        )}
      >
        <div className="relative mt-0.5 shrink-0 self-start">
          {unread && <span className="absolute top-[7px] -left-[11px] size-[7px] rounded-full bg-accent" />}
          <Avatar
            name={avatarName}
            tone={mail.tone}
            size={avatarSize}
            rounded="rounded-full"
            className={thread.count > 1 ? "shadow-[3px_0_var(--canvas),5px_0_var(--line)]" : undefined}
          />
        </div>
        <div className={cn("min-w-0 flex-1 space-y-[3px] text-ink", unread ? "font-[760]" : "font-[650]")}>
          <div className="flex items-center gap-1">
            <p className={cn("min-w-0 truncate", tight ? "text-[13.5px]" : "text-[14.5px]")}>
              {senderName}
            </p>
            {badges.length > 0 && (
              <div className="flex max-w-[46%] shrink-0 flex-wrap gap-1">
                {badges.map((badge) => (
                  <span
                    key={badge.label}
                    className={cn("truncate rounded-[5px] px-1 text-[9.5px] font-[680] leading-[1.55]", badge.className)}
                  >
                    {badge.label}
                  </span>
                ))}
              </div>
            )}
            <span className={cn("ml-auto flex min-h-[21px] shrink-0 items-center gap-1.5 text-[11.5px]", unread ? "font-bold text-accent dark:text-accent-ink" : "font-[550] text-ink-muted")}>
              {decision?.category === "calendar_invite" && <CalendarDays className="size-[13px]" />}
              {mail.pgp !== "none" ? (
                <PgpBadge state={mail.pgp} detail={mail.pgp_detail} compact className="size-4" />
              ) : null}
              {mail.answered || replyStatus?.kind === "self" ? (
                <span
                  role="img"
                  aria-label="Répondu"
                  title="Répondu"
                  className="grid shrink-0 place-items-center text-accent-ink"
                >
                  <CornerUpLeft className="size-3.5" strokeWidth={2.4} />
                </span>
              ) : null}
              {thread.time}
            </span>
          </div>
          <div className="relative">
            <p className={cn("mr-12 truncate", tight ? "text-[12.5px]" : "text-[13.5px]", !unread && "font-[570]")}>
              {thread.subject}
            </p>
            <button
              type="button"
              aria-label={thread.starred ? "Retirer l'étoile" : "Marquer d'une étoile"}
              aria-pressed={thread.starred}
              onClick={(event) => {
                event.stopPropagation();
                onToggleStar();
              }}
              className="focus-ring absolute -top-1.5 -right-3.5 grid size-11 place-items-center rounded-full"
            >
              <Star
                strokeWidth={1.8}
                className={cn("size-[17px]", thread.starred ? "fill-amber-400 text-amber-500" : "text-ink-muted/60 group-hover:text-ink-soft")}
              />
            </button>
            {thirdLine && <div className="mt-[3px] mr-6">{thirdLine}</div>}
          </div>
          {(showAccount && account) || (showFolder && mail.folder !== "inbox") ? (
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              {showAccount && account && (
                <span data-account-chip={account.id} className="flex items-center gap-[5px] text-[11px] font-[650] text-ink-muted">
                  <span aria-hidden className="size-1.5 shrink-0 rounded-full" style={{ backgroundColor: account.color }} />
                  <span className="truncate" title={account.label}>{account.label}</span>
                </span>
              )}
              {showFolder && mail.folder !== "inbox" && (
                <span
                  data-folder-chip={mail.source?.folderPath ?? mail.folder}
                  className="inline-flex max-w-[160px] items-center rounded-full bg-surface-2 px-1.5 py-0.5 text-[10px] font-semibold text-ink-muted"
                >
                  <span className="truncate">{mailFolderLabel(mail)}</span>
                </span>
              )}
            </div>
          ) : null}
        </div>
      </div>
      </SwipeAction>
    </div>
  );
}

function ThreadRowWithPrefs(
  props: ThreadRowProps & Pick<ThreadRowStore, "accountById" | "decisionReady"> & Partial<ThreadRowStore>,
) {
  const { swipeLeft, swipeRight, teamContext } = usePrefs();
  return (
    <ThreadRowView
      {...props}
      swipeLeft={props.swipeLeft ?? swipeLeft}
      swipeRight={props.swipeRight ?? swipeRight}
      teamContext={props.teamContext ?? teamContext}
    />
  );
}

function ThreadRowWithStore(props: ThreadRowProps & Partial<ThreadRowStore>) {
  const { accountById, isDecisionReady } = useMailStore();
  const { swipeLeft, swipeRight, teamContext } = usePrefs();
  return (
    <ThreadRowView
      {...props}
      accountById={props.accountById ?? accountById}
      decisionReady={props.decisionReady ?? isDecisionReady}
      swipeLeft={props.swipeLeft ?? swipeLeft}
      swipeRight={props.swipeRight ?? swipeRight}
      teamContext={props.teamContext ?? teamContext}
    />
  );
}

export function ThreadRow(props: ThreadRowProps & Partial<ThreadRowStore>) {
  if (props.accountById && props.decisionReady !== undefined) {
    if (
      props.swipeLeft !== undefined &&
      props.swipeRight !== undefined &&
      props.teamContext !== undefined
    ) {
      return (
        <ThreadRowView
          {...props}
          accountById={props.accountById}
          decisionReady={props.decisionReady}
          swipeLeft={props.swipeLeft}
          swipeRight={props.swipeRight}
          teamContext={props.teamContext}
        />
      );
    }
    return (
      <ThreadRowWithPrefs
        {...props}
        accountById={props.accountById}
        decisionReady={props.decisionReady}
      />
    );
  }
  return <ThreadRowWithStore {...props} />;
}
