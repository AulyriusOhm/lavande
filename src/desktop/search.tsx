import { useEffect, useId, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Archive, Search, Star, Trash2, X } from "lucide-react";
import { useMailStore } from "@/lib/store";
import { useEscapeLayer } from "@/desktop/escape";
import { SearchFilters } from "@/desktop/search-filters";
import { useFocusTrap } from "@/components/ui/modal-dialog";
import { useContacts } from "@/lib/contacts";
import { mailFolderLabel } from "@/lib/mail";
import type { Mail } from "@/lib/mail";
import { readRecentSearches, writeRecentSearches } from "@/lib/recent-searches";
import { parseSearchQuery, searchTerms } from "@/lib/search-query";
import { buildThreads } from "@/lib/threads";
import { cn } from "@/lib/utils";
import { Avatar } from "@/components/ui/primitives";
import { Badge, DIconButton, Kbd, SectionLabel } from "@/desktop/ui";

const escapeTerm = (term: string) => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function Highlight({ text, terms }: { text: string; terms: string[] }) {
  if (!terms.length) return <>{text}</>;
  const pattern = new RegExp(`(${terms.map(escapeTerm).join("|")})`, "gi");
  return (
    <>
      {text.split(pattern).map((part, index) =>
        index % 2 === 1 ? (
          <mark key={index} className="rounded-[3px] bg-accent-soft px-0.5 text-ink">
            {part}
          </mark>
        ) : (
          part
        ),
      )}
    </>
  );
}

function RowAction({
  label,
  tabIndex,
  onClick,
  children,
}: {
  label: string;
  tabIndex: number;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      tabIndex={tabIndex}
      title={label}
      onClick={onClick}
      className="focus-ring grid size-7 place-items-center rounded-full text-ink-muted transition-colors duration-200 hover:bg-surface hover:text-ink"
    >
      {children}
    </button>
  );
}

export function DesktopSearch({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { openMessage, toggleStar, mailAction, accountById, searchMails, loadMoreSearch, searchHasMore, readOnly } =
    useMailStore();
  const dialog = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const gridId = useId();
  const [query, setQuery] = useState("");
  const [recent, setRecent] = useState<string[]>(readRecentSearches);
  const [selectedId, setSelectedId] = useState<string>();
  const contacts = useContacts("", 6);
  const trimmed = query.trim();
  const criteria = useMemo(() => parseSearchQuery(trimmed), [trimmed]);
  const terms = useMemo(() => searchTerms(criteria.text ?? ""), [criteria]);

  // Une nouvelle identité dès le rendu, même pour A → B → A pendant les 250 ms.
  const request = useMemo(() => ({ query: open ? trimmed : "", searchMails }), [open, trimmed, searchMails]);
  const [page, setPage] = useState<{
    request: typeof request;
    mails: Mail[];
    removed: string[];
    loadingMore: boolean;
    error?: string;
  }>();
  const current = page?.request === request ? page : undefined;
  const results = useMemo(
    () => current?.mails.filter((mail) => !current.removed.includes(mail.id)) ?? [],
    [current?.mails, current?.removed],
  );
  const threads = useMemo(() => buildThreads(results), [results]);
  const selected = Math.max(0, threads.findIndex((thread) => thread.id === selectedId));
  const rowAt = (index: number) => document.getElementById(`${gridId}-${index}`);
  let status = `Recherche de « ${trimmed} »…`;
  if (threads.length) {
    status = `${threads.length} conversation${threads.length > 1 ? "s" : ""} · ${results.length} message${results.length > 1 ? "s" : ""}`;
  } else if (current) {
    status = current.error ? "" : `Aucun mail pour “${trimmed}”. Essaie un nom ou un mot de l’objet.`;
  }

  useFocusTrap(dialog, open);
  useEscapeLayer(open, onClose);

  useEffect(() => {
    setSelectedId(undefined);
    if (!request.query) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const mails = await request.searchMails(request.query);
        if (!cancelled) setPage({ request, mails, removed: [], loadingMore: false });
      } catch {
        if (cancelled) return;
        setPage({ request, mails: [], removed: [], loadingMore: false, error: "La recherche a échoué. Réessaie." });
      }
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [request]);

  const applyQuery = (value: string, start = value.length, end = value.length) => {
    setQuery(value);
    input.current?.focus();
    input.current?.setSelectionRange(start, end);
  };

  const commit = (value: string) => {
    const next = [value, ...recent.filter((entry) => entry !== value)].slice(0, 6);
    setRecent(next);
    writeRecentSearches(next);
  };

  const forget = (value: string) => {
    const next = recent.filter((entry) => entry !== value);
    setRecent(next);
    writeRecentSearches(next);
    input.current?.focus();
  };

  const loadMore = async () => {
    if (!current || current.loadingMore || !searchHasMore) return;
    const last = rowAt(threads.length - 1)?.querySelector("button");
    (last ?? input.current)?.focus();
    setPage({ ...current, loadingMore: true, error: undefined });
    try {
      const mails = await loadMoreSearch();
      setPage((prev) => prev?.request === request ? { ...prev, mails, loadingMore: false } : prev);
    } catch {
      setPage((prev) => prev?.request === request
        ? { ...prev, loadingMore: false, error: "Impossible de charger la suite. Réessaie." } : prev);
    }
  };

  const remove = (kind: "archive" | "delete", mail: Mail) => {
    mailAction(kind, mail);
    if (readOnly || !current) return;
    const index = threads.findIndex((thread) => thread.primary.id === mail.id);
    if (threads[index]?.count === 1) setSelectedId((threads[index + 1] ?? threads[index - 1])?.id);
    setPage({ ...current, removed: [...current.removed, mail.id] });
    input.current?.focus();
  };

  const openThread = (index: number) => {
    const thread = threads[index];
    if (!thread) return;
    commit(trimmed);
    openMessage(thread.primary);
    onClose();
  };

  const onPanelKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    const inInput = event.target === input.current;
    if (inInput && event.key === "Enter") {
      event.preventDefault();
      openThread(selected);
      return;
    }
    if (!threads.length || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;
    if (!inInput && !(event.target as Element).closest('[role="row"]')) return;
    event.preventDefault();
    const delta = event.key === "ArrowDown" ? 1 : -1;
    const next = (selected + delta + threads.length) % threads.length;
    setSelectedId(threads[next].id);
    const row = rowAt(next);
    if (inInput) row?.scrollIntoView?.({ block: "nearest" });
    else row?.querySelector("button")?.focus({ preventScroll: true });
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="search"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, pointerEvents: "none" }}
          transition={{ duration: 0.16 }}
          className="fixed inset-0 z-40 flex items-start justify-center bg-scrim px-3 pt-[12vh] backdrop-blur-[2px] sm:px-6"
        >
          <button
            type="button"
            tabIndex={-1}
            aria-hidden="true"
            onMouseDown={(event) => event.preventDefault()}
            onClick={onClose}
            className="absolute inset-0 cursor-default"
          />

          <motion.div
            ref={dialog}
            role="dialog"
            aria-modal="true"
            aria-label="Recherche globale"
            data-testid="desktop-search"
            onKeyDown={onPanelKeyDown}
            initial={{ opacity: 0, y: -14, scale: 0.985 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -10, scale: 0.985 }}
            transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
            className="relative flex max-h-[min(620px,82vh)] w-[min(760px,100%)] flex-col overflow-hidden rounded-[26px] border border-line bg-canvas shadow-[0_50px_120px_-50px_var(--accent)]"
          >
            <div className="flex shrink-0 items-center gap-3 px-4 py-3">
              <Search className="size-4.5 shrink-0 text-ink-muted" strokeWidth={2.2} />
              <input
                ref={input}
                data-initial-focus
                role="combobox"
                aria-autocomplete="list"
                aria-haspopup="grid"
                aria-expanded={threads.length > 0}
                aria-controls={threads.length ? gridId : undefined}
                aria-activedescendant={threads.length ? `${gridId}-${selected}` : undefined}
                autoComplete="off"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                aria-label="Rechercher dans tous les comptes"
                placeholder="Rechercher dans tous les comptes…"
                className="focus-ring min-w-0 flex-1 rounded-lg bg-transparent px-2 py-2 text-[13.5px] font-medium text-ink placeholder:font-medium placeholder:text-ink-muted"
              />
              {query ? (
                <button
                  type="button"
                  aria-label="Effacer la recherche"
                  onClick={() => applyQuery("")}
                  className="focus-ring grid size-6 place-items-center rounded-full bg-surface-2 text-ink-muted transition-colors hover:text-ink"
                >
                  <X className="size-3.5" />
                </button>
              ) : null}
              <Kbd>Échap</Kbd>
              <DIconButton label="Fermer la recherche" onClick={onClose}>
                <X className="size-4" strokeWidth={2.2} />
              </DIconButton>
            </div>

            <SearchFilters query={query} criteria={criteria} onApply={applyQuery} />

            <div
              className="min-h-0 flex-1 overflow-y-auto p-2"
              onFocus={(event) => {
                const target = event.target.closest('[role="row"]') ?? event.target;
                target.scrollIntoView?.({ block: "nearest" });
              }}
            >
              {trimmed === "" ? (
                <div className="space-y-5 px-1.5 pt-2 pb-3">
                  <section>
                    <div className="flex items-baseline justify-between gap-3">
                      <SectionLabel>Recherches récentes</SectionLabel>
                      {recent.length ? (
                        <button
                          type="button"
                          onClick={() => {
                            setRecent([]);
                            writeRecentSearches([]);
                            input.current?.focus();
                          }}
                          className="focus-ring rounded-full px-1 text-[11px] font-bold text-accent-ink"
                        >
                          Effacer l’historique
                        </button>
                      ) : null}
                    </div>
                    {recent.length ? (
                      <div className="mt-2.5 flex flex-wrap gap-1.5">
                        {recent.map((item) => (
                          <span
                            key={item}
                            className="inline-flex items-center rounded-full border border-line bg-surface"
                          >
                            <button
                              type="button"
                              onClick={() => applyQuery(item)}
                              className="focus-ring rounded-full py-1.5 pr-0.5 pl-3 text-[12px] font-semibold text-ink-soft transition-colors duration-200 hover:text-accent-ink"
                            >
                              {item}
                            </button>
                            <button
                              type="button"
                              aria-label={`Retirer « ${item} » des recherches récentes`}
                              onClick={() => forget(item)}
                              className="focus-ring mr-0.5 grid size-5 place-items-center rounded-full text-ink-muted transition-colors hover:bg-surface-2 hover:text-ink"
                            >
                              <X className="size-3" />
                            </button>
                          </span>
                        ))}
                      </div>
                    ) : (
                      <p className="mt-2.5 text-[11.5px] font-medium text-ink-muted">Aucune recherche récente.</p>
                    )}
                  </section>

                  <section>
                    <SectionLabel>Contacts fréquents</SectionLabel>
                    <div className="mt-2.5 grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
                      {contacts.map((contact) => (
                        <button
                          key={contact.email}
                          type="button"
                          onClick={() => applyQuery(contact.name ?? contact.email)}
                          className="focus-ring flex items-center gap-2.5 rounded-[16px] px-2 py-2 text-left transition-colors duration-200 hover:bg-surface-2"
                        >
                          <Avatar
                            name={contact.name ?? contact.email}
                            tone={contact.tone}
                            size={32}
                            rounded="rounded-full"
                          />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[12.5px] font-bold text-ink">
                              {contact.name ?? contact.email}
                            </span>
                            <span className="block truncate text-[11px] font-medium text-ink-muted">
                              {contact.count} message{contact.count > 1 ? "s" : ""}
                            </span>
                          </span>
                        </button>
                      ))}
                    </div>
                  </section>
                </div>
              ) : (
                <div className="pb-1">
                  <p role="status" className="px-2.5 pt-1.5 pb-2 text-[12px] font-semibold break-words text-ink-soft">
                    {status}
                  </p>
                  {current?.error && <p role="alert" className="px-2.5 text-[12px] text-ink">{current.error}</p>}
                  {current && !threads.length && (
                    <button
                      type="button"
                      onClick={() => applyQuery("")}
                      className="focus-ring mx-2.5 mb-3 rounded-lg bg-surface px-3 py-1.5 text-[12px] font-bold text-accent-ink"
                    >
                      Effacer
                    </button>
                  )}

                  <div id={gridId} role="grid" aria-label="Conversations" hidden={!threads.length} className="space-y-0.5">
                    {threads.map((thread, index) => {
                      const primary = thread.primary;
                      const isSelected = index === selected;
                      const tabIndex = isSelected ? 0 : -1;
                      const label =
                        thread.count > 1 && thread.participants.length
                          ? `${thread.participants.slice(0, 2).join(", ")}${
                              thread.participants.length > 2 ? ` +${thread.participants.length - 2}` : ""
                            }`
                          : primary.folder === "sent" && primary.to
                            ? `À ${primary.to}`
                            : primary.name;

                      return (
                        <div
                          key={thread.id}
                          id={`${gridId}-${index}`}
                          role="row"
                          aria-label={`${label}, ${thread.subject}`}
                          aria-selected={isSelected}
                          data-selected={isSelected}
                          onFocus={() => setSelectedId(thread.id)}
                          onMouseMove={() => {
                            if (!isSelected && document.activeElement === input.current) setSelectedId(thread.id);
                          }}
                          className={cn(
                            "group flex items-center gap-1.5 rounded-[16px] px-2 py-2 transition-colors duration-200",
                            isSelected ? "bg-accent-soft/60" : "hover:bg-surface-2",
                          )}
                        >
                          <div role="gridcell" className="min-w-0 flex-1">
                            <button
                              type="button"
                              tabIndex={tabIndex}
                              onClick={() => openThread(index)}
                              className="focus-row flex w-full min-w-0 items-center gap-2.5 rounded-xl text-left"
                            >
                              <Avatar name={label} tone={primary.tone} size={34} rounded="rounded-xl" />
                              <span className="min-w-0 flex-1">
                                <span className="flex items-baseline gap-2">
                                  <span className="min-w-0 flex-1 truncate text-[13px] font-bold text-ink">{label}</span>
                                  {thread.unread > 0 && <span className="size-1.5 shrink-0 rounded-full bg-accent" />}
                                  <span className="shrink-0 text-[10.5px] font-semibold text-ink-muted tabular-nums">
                                    {thread.time}
                                  </span>
                                </span>
                                <span className="mt-0.5 flex items-center gap-1.5">
                                  <span className="min-w-0 flex-1 truncate text-[12px] font-semibold text-ink-soft">
                                    <Highlight text={thread.subject} terms={terms} />
                                  </span>
                                  <Badge className="max-sm:sr-only" tone="accent">
                                    {accountById(primary.account)?.label ?? primary.account}
                                  </Badge>
                                  <Badge className="max-sm:sr-only">{mailFolderLabel(primary)}</Badge>
                                </span>
                                <span className="mt-0.5 block truncate text-[11.5px] font-medium text-ink-muted">
                                  <Highlight text={thread.preview} terms={terms} />
                                </span>
                              </span>
                            </button>
                          </div>

                          <span
                            role="gridcell"
                            className={cn(
                              "flex shrink-0 items-center gap-0.5 transition-opacity duration-200",
                              isSelected ? "opacity-100" : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100",
                            )}
                          >
                            <RowAction
                              tabIndex={tabIndex}
                              label={thread.starred ? "Retirer l'étoile" : "Étoiler"}
                              onClick={() => toggleStar(primary.id)}
                            >
                              <Star
                                className={cn(
                                  "size-3.5",
                                  thread.starred ? "fill-amber-400 text-amber-700 dark:text-amber-300" : undefined,
                                )}
                              />
                            </RowAction>
                            <RowAction tabIndex={tabIndex} label="Archiver" onClick={() => remove("archive", primary)}>
                              <Archive className="size-3.5" />
                            </RowAction>
                            <RowAction tabIndex={tabIndex} label="Supprimer" onClick={() => remove("delete", primary)}>
                              <Trash2 className="size-3.5" />
                            </RowAction>
                          </span>
                        </div>
                      );
                    })}
                  </div>

                  {current && searchHasMore && (threads.length > 0 || !current.error) ? (
                    <button
                      type="button"
                      onClick={loadMore}
                      disabled={current.loadingMore}
                      className="focus-ring mx-auto mt-2 block rounded-full border border-line bg-surface px-4 py-1.5 text-[12px] font-bold text-ink-soft transition-colors hover:border-accent-ring hover:text-accent-ink disabled:opacity-60"
                    >
                      {current.loadingMore ? "Chargement…" : "Charger plus"}
                    </button>
                  ) : null}
                </div>
              )}
            </div>
            <div className="flex shrink-0 flex-wrap gap-x-5 gap-y-1 border-t border-line bg-surface-2 px-4 py-3 text-[11.5px] font-semibold text-ink-soft sm:gap-x-10">
              <span>↑ ↓ Parcourir les résultats</span>
              <span>Entrée Ouvrir</span>
              <span>Échap Fermer</span>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
