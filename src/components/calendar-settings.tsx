import { useRef, useState } from "react";
import { CalendarDays, Check, Link2, PenLine, PlugZap, Plus, RefreshCw, Trash2, Upload } from "lucide-react";
import {
  TONE_DOT,
  calendarSourceKind,
  icsUrlOf,
  isCaldavCalendar,
  isExternalCalendar,
  isGoogleCalendar,
  isIcsCalendar,
  type CalendarDef,
} from "@/lib/calendars";
import { useCalendarSources } from "@/lib/ics";
import { useCalendarDraft } from "@/components/calendar-settings-draft";
import { CaldavCollectionPicker } from "@/components/caldav-collection-picker";
import { useMailStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { Card, SectionTitle } from "@/components/ui/primitives";
import { BlurFade } from "@/components/ui/blur-fade";
import { Badge, DButton, Surface, TextInput } from "@/desktop/ui";

const MOBILE_FIELD =
  "focus-ring h-11 w-full rounded-xl border border-line bg-surface px-3 text-[13px] font-medium text-ink placeholder:font-medium placeholder:text-ink-muted";
const MOBILE_LABEL = "text-[10.5px] font-bold tracking-[0.16em] text-ink-muted uppercase";
const DESKTOP_LABEL = "text-[10px] font-bold tracking-[0.14em] text-ink-muted uppercase";
const SOURCE_ACTION =
  "focus-ring inline-flex min-h-10 items-center gap-1 rounded-full border border-line bg-surface px-2.5 text-[11.5px] font-bold text-ink-soft transition-colors hover:border-accent-ring hover:text-accent-ink disabled:pointer-events-none disabled:opacity-45";
const MOBILE_PRIMARY_BTN =
  "focus-ring inline-flex min-h-11 items-center justify-center gap-1.5 rounded-full bg-accent px-4 text-[12.5px] font-bold text-accent-contrast disabled:opacity-45";

const ADD_TABS = [
  { id: "ics", label: "ICS" },
  { id: "caldav", label: "CalDAV" },
  { id: "google", label: "Google" },
] as const;

type AddTab = (typeof ADD_TABS)[number]["id"];
type Variant = "desktop" | "mobile";

function sourceTone(def: CalendarDef) {
  if (isIcsCalendar(def)) return "sky" as const;
  if (isCaldavCalendar(def)) return "green" as const;
  if (isGoogleCalendar(def)) return "amber" as const;
  return "neutral" as const;
}

function TonePicker({
  label,
  value,
  onPick,
  variant,
}: {
  label: string;
  value: number;
  onPick: (tone: number) => void;
  variant: Variant;
}) {
  return (
    <div role="group" aria-label={label} className={cn("flex items-center", variant === "desktop" ? "gap-1.5" : "gap-0.5")}>
      {TONE_DOT.map((dot, index) => (
        <button
          key={dot}
          type="button"
          aria-label={`${label} · ton ${index + 1}`}
          aria-pressed={value === index}
          onClick={() => onPick(index)}
          className={cn(
            "focus-ring grid place-items-center rounded-full transition-opacity",
            variant === "desktop" ? "size-7 duration-200" : "size-10",
            value === index ? "ring-2 ring-accent-ring" : "opacity-55 hover:opacity-100",
          )}
        >
          <span className={cn("size-4 rounded-full", dot)} />
        </button>
      ))}
    </div>
  );
}

export function CalendarSettings({ variant }: { variant: Variant }) {
  const { notify, readOnly, openConnect } = useMailStore();
  const sources = useCalendarSources(notify);
  const { calendars } = sources;
  const {
    draftName, setDraftName, draftTone, setDraftTone, draftUrl, setDraftUrl,
    caldav, setCaldav, caldavHref, setCaldavHref, caldavAccount, setCaldavAccount, accountHref, setAccountHref,
    addCalendar, addIcsFromUrl, addIcsFromFile, addCaldav, addAccountCalendar, addGoogleCalendar,
  } = useCalendarDraft(sources);
  const [collectionEditing, setCollectionEditing] = useState<string | null>(null);
  const [tab, setTab] = useState<AddTab>("ics");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [removing, setRemoving] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const desktop = variant === "desktop";
  const labelCls = desktop ? DESKTOP_LABEL : MOBILE_LABEL;

  const startRename = (id: string, name: string) => {
    setRemoving(null);
    setRenaming(id);
    setRenameValue(name);
  };
  const commitRename = (id: string) => {
    if (sources.rename(id, renameValue)) setRenaming(null);
  };
  const removeCalendar = async (id: string) => {
    if (await sources.remove(id)) setRemoving(null);
  };

  const renderInput = (props: React.InputHTMLAttributes<HTMLInputElement>) =>
    desktop ? (
      <TextInput {...props} className={cn("h-9 text-[12px] font-semibold", props.className)} />
    ) : (
      <input {...props} className={cn(MOBILE_FIELD, "mt-1.5", props.className)} />
    );

  const icsBlock = (
    <div className={desktop ? "flex flex-wrap items-end gap-3 border-b border-line bg-surface-2/40 px-3.5 py-3" : "grid gap-2"}>
      <label className={desktop ? "grid min-w-[220px] flex-1 gap-1" : "block"}>
        <span className={labelCls}>Abonnement iCalendar · URL</span>
        {renderInput({
          "aria-label": "URL du calendrier ICS",
          placeholder: "https://exemple.tld/calendrier.ics",
          value: draftUrl,
          onChange: (event) => setDraftUrl(event.target.value),
          onKeyDown: (event) => {
            if (event.key === "Enter") void addIcsFromUrl();
          },
        })}
      </label>
      {desktop ? (
        <>
          <DButton variant="soft" size="sm" disabled={sources.busy} onClick={() => void addIcsFromUrl()}>
            <Link2 className="size-3.5" strokeWidth={2.6} />
            Abonner
          </DButton>
          <DButton variant="ghost" size="sm" disabled={sources.busy} onClick={() => fileInput.current?.click()}>
            <Upload className="size-3.5" strokeWidth={2.6} />
            Fichier .ics
          </DButton>
        </>
      ) : (
        <div className="flex gap-1.5">
          <button type="button" disabled={sources.busy} onClick={() => void addIcsFromUrl()} className={cn(MOBILE_PRIMARY_BTN, "flex-1")}>
            <Link2 className="size-4" />
            Abonner
          </button>
          <button
            type="button"
            disabled={sources.busy}
            onClick={() => fileInput.current?.click()}
            className={cn(SOURCE_ACTION, "min-h-11 flex-1 justify-center")}
          >
            <Upload className="size-4" />
            Fichier .ics
          </button>
        </div>
      )}
      <input
        ref={fileInput}
        type="file"
        accept=".ics,text/calendar"
        hidden
        data-testid="ics-file-input"
        aria-label="Fichier iCalendar"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void addIcsFromFile(file);
        }}
      />
    </div>
  );

  const zimbraBlock = sources.accounts.length > 0 ? (
    <div
      className={
        desktop
          ? "flex flex-wrap items-end gap-3 border-b border-line bg-surface-2/40 px-3.5 py-3"
          : "grid gap-2 rounded-2xl bg-surface-2/60 p-2.5"
      }
    >
      <label className={desktop ? "grid min-w-[220px] flex-1 gap-1" : "grid gap-2"}>
        <span className={labelCls}>Agenda d'un compte mail · Zimbra</span>
        <select
          aria-label="Compte mail pour l'agenda"
          value={caldavAccount}
          onChange={(event) => {
            setCaldavAccount(event.target.value);
            setAccountHref("");
          }}
          className={
            desktop
              ? "h-9 rounded-lg border border-line bg-surface px-2 text-[12px] font-semibold text-ink"
              : MOBILE_FIELD
          }
        >
          <option value="">Choisir un compte…</option>
          {sources.accounts.map((account) => (
            <option key={account.id} value={account.id}>
              {account.label} — {account.email}
            </option>
          ))}
        </select>
      </label>
      {desktop ? (
        <DButton
          variant="soft"
          size="sm"
          aria-label="Connecter l'agenda du compte sélectionné"
          disabled={sources.busy || !caldavAccount}
          onClick={() => void addAccountCalendar()}
        >
          <PlugZap className="size-3.5" strokeWidth={2.6} />
          Connecter l'agenda
        </DButton>
      ) : (
        <button
          type="button"
          aria-label="Connecter l'agenda du compte sélectionné"
          disabled={sources.busy || !caldavAccount}
          onClick={() => void addAccountCalendar()}
          className={MOBILE_PRIMARY_BTN}
        >
          <PlugZap className="size-4" />
          Connecter l'agenda
        </button>
      )}
      <div className={desktop ? "w-full" : undefined}>
        <CaldavCollectionPicker
          key={caldavAccount}
          load={() => (caldavAccount ? sources.accountCollections(caldavAccount) : Promise.resolve(null))}
          href={accountHref}
          onChoose={setAccountHref}
          label="Choisir le calendrier du compte"
          pathLabel="Chemin du calendrier du compte"
          disabled={sources.busy || !caldavAccount}
          readOnly={readOnly}
        />
      </div>
    </div>
  ) : null;

  const caldavInputs = (
    <>
      <label className={desktop ? "grid min-w-[200px] flex-1 gap-1" : "block"}>
        <span className={labelCls}>Serveur CalDAV · URL</span>
        {renderInput({
          "aria-label": "URL du serveur CalDAV",
          placeholder: "https://caldav.exemple.tld/",
          value: caldav.url,
          onChange: (event) => setCaldav((current) => ({ ...current, url: event.target.value })),
          onKeyDown: (event) => {
            if (event.key === "Enter") void addCaldav();
          },
        })}
      </label>
      <label className={desktop ? "grid min-w-[140px] flex-1 gap-1" : "block"}>
        <span className={labelCls}>Identifiant</span>
        {renderInput({
          "aria-label": "Identifiant CalDAV",
          placeholder: desktop ? "camille" : undefined,
          autoComplete: "username",
          autoCapitalize: "none",
          value: caldav.username,
          onChange: (event) => setCaldav((current) => ({ ...current, username: event.target.value })),
          onKeyDown: (event) => {
            if (event.key === "Enter") void addCaldav();
          },
        })}
      </label>
      <label className={desktop ? "grid min-w-[140px] flex-1 gap-1" : "block"}>
        <span className={labelCls}>Mot de passe</span>
        {renderInput({
          type: "password",
          "aria-label": "Mot de passe CalDAV",
          autoComplete: "new-password",
          value: caldav.password,
          onChange: (event) => setCaldav((current) => ({ ...current, password: event.target.value })),
          onKeyDown: (event) => {
            if (event.key === "Enter") void addCaldav();
          },
        })}
      </label>
    </>
  );

  const caldavPickerNote = (
    <>
      <CaldavCollectionPicker
        load={() => sources.discoverCollections(caldav)}
        href={caldavHref}
        onChoose={setCaldavHref}
        disabled={sources.busy}
        readOnly={readOnly}
      />
      <p className={desktop ? "mt-1 text-[10.5px] font-medium text-ink-muted" : "text-[11px] leading-relaxed font-medium text-ink-muted"}>
        Facultatif : un calendrier du serveur, ou le chemin de celui d'un collègue. Sans choix, le démon lit tous les
        calendriers découverts.
      </p>
    </>
  );

  const googleBlock =
    sources.googleConnected.length > 0 ? (
      <div className={desktop ? "border-b border-line bg-surface-2/40" : "grid gap-2"}>
        {sources.googleConnected.map((account) => {
          const list = sources.googleCalendars[account.id] ?? [];
          const error = sources.googleErrors[account.id];
          const busy = sources.googleBusy[account.id] === true;
          return (
            <div key={account.id} className={desktop ? "grid gap-1.5 px-3.5 py-2.5" : "grid gap-1.5 rounded-2xl bg-surface-2/60 p-2.5"}>
              <div className="flex flex-wrap items-center gap-2">
                {desktop ? <span className={DESKTOP_LABEL}>Compte Google</span> : null}
                <span className="truncate text-[11.5px] font-bold text-ink">
                  {account.label} · {account.email}
                </span>
                {desktop ? (
                  <DButton
                    variant="ghost"
                    size="sm"
                    className="ml-auto"
                    aria-label={`Actualiser les calendriers Google de ${account.email}`}
                    disabled={busy}
                    onClick={() => void sources.loadGoogleCalendars(account.id)}
                  >
                    <RefreshCw className={cn("size-3.5", busy && "animate-spin")} strokeWidth={2.4} />
                    Actualiser
                  </DButton>
                ) : (
                  <button
                    type="button"
                    aria-label={`Actualiser les calendriers Google de ${account.email}`}
                    disabled={busy}
                    onClick={() => void sources.loadGoogleCalendars(account.id)}
                    className={cn(SOURCE_ACTION, "ml-auto")}
                  >
                    <RefreshCw className={cn("size-3.5", busy && "animate-spin")} />
                    Relire
                  </button>
                )}
              </div>
              {error ? (
                <p role="alert" className="text-[11px] font-bold text-rose-700 dark:text-rose-300">
                  {error}
                </p>
              ) : null}
              {!error && list.length === 0 ? (
                <p className={desktop ? "text-[10.5px] font-semibold text-ink-muted" : "text-[11px] font-medium text-ink-muted"}>
                  {busy ? "Lecture des calendriers…" : "Aucun calendrier sur ce compte."}
                </p>
              ) : null}
              {list.length > 0 ? (
                <ul className="grid gap-1">
                  {list.map((calendar) => (
                    <li key={calendar.id} className="flex flex-wrap items-center gap-2">
                      <span className={cn("truncate text-[11.5px] font-semibold text-ink", !desktop && "min-w-0 flex-1")}>
                        {calendar.summary || calendar.id}
                      </span>
                      {desktop ? (
                        <span className="truncate text-[10.5px] font-medium text-ink-muted">{calendar.id}</span>
                      ) : null}
                      {sources.googleAttached(account.id, calendar.id) ? (
                        <span className={cn("text-[10.5px] font-semibold text-ink-muted", desktop && "ml-auto")}>
                          Dans l'agenda
                        </span>
                      ) : desktop ? (
                        <DButton
                          variant="soft"
                          size="sm"
                          className="ml-auto"
                          aria-label={`Ajouter le calendrier Google ${calendar.summary || calendar.id}`}
                          onClick={() => void addGoogleCalendar(account, calendar)}
                        >
                          <Plus className="size-3.5" strokeWidth={3} />
                          Ajouter
                        </DButton>
                      ) : (
                        <button
                          type="button"
                          aria-label={`Ajouter le calendrier Google ${calendar.summary || calendar.id}`}
                          onClick={() => void addGoogleCalendar(account, calendar)}
                          className={SOURCE_ACTION}
                        >
                          <Plus className="size-3.5" strokeWidth={3} />
                          Ajouter
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          );
        })}
      </div>
    ) : desktop ? (
      <div className="flex flex-wrap items-center gap-2 border-b border-line bg-surface-2/40 px-3.5 py-2.5">
        <span className={DESKTOP_LABEL}>Agenda Google</span>
        <span className="min-w-0 flex-1 text-[10.5px] font-semibold text-ink-muted">
          Aucun compte Google connecté : le consentement OAuth ouvre aussi l'agenda.
        </span>
        {readOnly ? null : (
          <DButton variant="ghost" size="sm" aria-label="Connecter un compte Google" onClick={openConnect}>
            <PlugZap className="size-3.5" strokeWidth={2.6} />
            Connecter
          </DButton>
        )}
      </div>
    ) : (
      <div className="grid gap-2">
        <p className="text-[12px] leading-relaxed font-medium text-ink-muted">
          Aucun compte Google connecté : le consentement OAuth du compte ouvre aussi l'agenda.
        </p>
        {readOnly ? null : (
          <button type="button" onClick={openConnect} className={cn(SOURCE_ACTION, "min-h-11 justify-center")}>
            <PlugZap className="size-4" />
            Connecter un compte Google
          </button>
        )}
      </div>
    );

  const renderRow = (entry: CalendarDef) => {
    const external = isExternalCalendar(entry);
    const reloadable = external && (!isIcsCalendar(entry) || Boolean(icsUrlOf(entry)));
    const count = sources.countOf(entry.id);
    const detail = sources.detailOf(entry);
    const paused = sources.paused(entry);
    const refreshing = sources.refreshing === entry.id;
    const isRenaming = renaming === entry.id;
    const isRemoving = removing === entry.id;
    const picker =
      collectionEditing === entry.id ? (
        <CaldavCollectionPicker
          load={() => sources.sourceCollections(entry)}
          href={sources.collectionOf(entry) ?? ""}
          onChoose={(href) => void sources.setCollection(entry, href.trim() || null)}
          label={`Calendrier de ${entry.name}`}
          pathLabel={`Chemin du calendrier de ${entry.name}`}
          disabled={sources.busy}
          readOnly={readOnly}
        />
      ) : null;

    if (desktop) {
      return (
        <div key={entry.id} className="flex flex-wrap items-center gap-2 px-3.5 py-2">
          <span className={cn("size-2 shrink-0 rounded-full", TONE_DOT[entry.tone % TONE_DOT.length])} />
          {isRenaming ? (
            <>
              <TextInput
                aria-label={`Nouveau nom pour ${entry.name}`}
                value={renameValue}
                autoFocus
                onChange={(event) => setRenameValue(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") commitRename(entry.id);
                  if (event.key === "Escape") setRenaming(null);
                }}
                className="h-8 max-w-[220px] text-[11.5px] font-semibold"
              />
              <DButton variant="primary" size="sm" onClick={() => commitRename(entry.id)}>
                <Check className="size-3.5" />
                Valider
              </DButton>
              <DButton variant="plain" size="sm" onClick={() => setRenaming(null)}>
                Annuler
              </DButton>
            </>
          ) : (
            <>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="truncate text-[12px] font-bold text-ink">{entry.name}</span>
                  <Badge tone={sourceTone(entry)}>{calendarSourceKind(entry)}</Badge>
                  {paused ? <Badge tone="amber">En pause</Badge> : null}
                </div>
                {external ? (
                  <span className="mt-0.5 flex items-center gap-1 text-[10.5px] font-semibold text-ink-muted">
                    <Link2 className="size-3 shrink-0" strokeWidth={2.2} />
                    <span className="truncate">{detail ?? "URL inconnue"}</span>
                    <span className="shrink-0 tabular-nums">
                      · {count} événement{count > 1 ? "s" : ""}
                    </span>
                    {paused ? <span className="shrink-0">· agenda du compte coupé</span> : null}
                  </span>
                ) : null}
              </div>
              <TonePicker
                variant="desktop"
                label={`Ton de ${entry.name}`}
                value={entry.tone % TONE_DOT.length}
                onPick={(tone) => sources.setTone(entry.id, tone)}
              />
              {isRemoving ? (
                <>
                  <span className="text-[10.5px] font-semibold text-ink-muted">Supprimer ?</span>
                  <DButton variant="danger" size="sm" onClick={() => void removeCalendar(entry.id)}>
                    <Trash2 className="size-3.5" />
                    Confirmer
                  </DButton>
                  <DButton variant="plain" size="sm" onClick={() => setRemoving(null)}>
                    Annuler
                  </DButton>
                </>
              ) : (
                <>
                  {reloadable ? (
                    <DButton
                      variant="ghost"
                      size="sm"
                      aria-label={`Actualiser le calendrier ${entry.name}`}
                      disabled={refreshing}
                      onClick={() => void sources.refresh(entry)}
                    >
                      <RefreshCw className={cn("size-3.5", refreshing && "animate-spin")} strokeWidth={2.4} />
                      Actualiser
                    </DButton>
                  ) : null}
                  <DButton
                    variant="ghost"
                    size="sm"
                    aria-label={`Renommer le calendrier ${entry.name}`}
                    onClick={() => startRename(entry.id, entry.name)}
                  >
                    <PenLine className="size-3.5" />
                    Renommer
                  </DButton>
                  <DButton
                    variant="danger"
                    size="sm"
                    aria-label={`Supprimer le calendrier ${entry.name}`}
                    onClick={() => setRemoving(entry.id)}
                  >
                    <Trash2 className="size-3.5" />
                    Supprimer
                  </DButton>
                </>
              )}
            </>
          )}
          {isCaldavCalendar(entry) ? (
            <div className="w-full">
              <button
                type="button"
                aria-label={`Changer de calendrier pour ${entry.name}`}
                aria-expanded={collectionEditing === entry.id}
                onClick={() => setCollectionEditing((current) => (current === entry.id ? null : entry.id))}
                className="focus-ring inline-flex h-7 items-center gap-1 rounded-lg px-1.5 text-[11px] font-bold text-ink-soft transition-colors hover:bg-surface-2 hover:text-ink"
              >
                <CalendarDays className="size-3.5" strokeWidth={2.4} />
                Changer de calendrier
              </button>
              {picker}
            </div>
          ) : null}
        </div>
      );
    }

    return (
      <div key={entry.id} className="px-3.5 py-2.5" data-testid={`calendar-source-${entry.id}`}>
        <div className="flex items-center gap-2">
          <span className={cn("size-2 shrink-0 rounded-full", TONE_DOT[entry.tone % TONE_DOT.length])} />
          <span className="min-w-0 flex-1 truncate text-[12.5px] font-bold text-ink">{entry.name}</span>
          <span className="shrink-0 rounded-md bg-surface-2 px-1.5 py-0.5 text-[10px] font-bold text-ink-muted">
            {calendarSourceKind(entry)}
          </span>
          {paused ? (
            <span className="shrink-0 rounded-md bg-amber-500/14 px-1.5 py-0.5 text-[10px] font-bold text-amber-700 dark:text-amber-300">
              En pause
            </span>
          ) : null}
        </div>
        {external ? (
          <p className="mt-0.5 truncate text-[11px] font-medium text-ink-muted">
            {detail ?? "URL inconnue"}
            <span className="tabular-nums">
              {" "}
              · {count} événement{count > 1 ? "s" : ""}
            </span>
            {paused ? " · agenda du compte coupé" : ""}
          </p>
        ) : null}
        {isRenaming ? (
          <div className="mt-1.5 flex items-center gap-1.5">
            <input
              aria-label={`Nouveau nom pour ${entry.name}`}
              value={renameValue}
              autoFocus
              onChange={(event) => setRenameValue(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") commitRename(entry.id);
                if (event.key === "Escape") setRenaming(null);
              }}
              className={cn(MOBILE_FIELD, "h-10")}
            />
            <button type="button" aria-label="Valider" onClick={() => commitRename(entry.id)} className={SOURCE_ACTION}>
              <Check className="size-3.5" strokeWidth={3} />
              Valider
            </button>
            <button type="button" aria-label="Annuler" onClick={() => setRenaming(null)} className={SOURCE_ACTION}>
              Annuler
            </button>
          </div>
        ) : (
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            <TonePicker
              variant="mobile"
              label={`Ton de ${entry.name}`}
              value={entry.tone % TONE_DOT.length}
              onPick={(tone) => sources.setTone(entry.id, tone)}
            />
            {reloadable ? (
              <button
                type="button"
                aria-label={`Actualiser le calendrier ${entry.name}`}
                disabled={refreshing}
                onClick={() => void sources.refresh(entry)}
                className={SOURCE_ACTION}
              >
                <RefreshCw className={cn("size-3.5", refreshing && "animate-spin")} />
                Actualiser
              </button>
            ) : null}
            {isCaldavCalendar(entry) ? (
              <button
                type="button"
                aria-label={`Changer de calendrier pour ${entry.name}`}
                aria-expanded={collectionEditing === entry.id}
                onClick={() => setCollectionEditing((current) => (current === entry.id ? null : entry.id))}
                className={SOURCE_ACTION}
              >
                <CalendarDays className="size-3.5" />
                Calendrier
              </button>
            ) : null}
            <button
              type="button"
              aria-label={`Renommer le calendrier ${entry.name}`}
              onClick={() => startRename(entry.id, entry.name)}
              className={SOURCE_ACTION}
            >
              <PenLine className="size-3.5" />
              Renommer
            </button>
            {isRemoving ? (
              <>
                <span className="text-[10.5px] font-semibold text-ink-muted">Supprimer ?</span>
                <button
                  type="button"
                  aria-label="Confirmer"
                  onClick={() => void removeCalendar(entry.id)}
                  className="focus-ring inline-flex min-h-10 items-center gap-1 rounded-full bg-rose-500/12 px-2.5 text-[11.5px] font-bold text-rose-700 dark:text-rose-300"
                >
                  <Trash2 className="size-3.5" />
                  Confirmer
                </button>
                <button type="button" aria-label="Annuler" onClick={() => setRemoving(null)} className={SOURCE_ACTION}>
                  Annuler
                </button>
              </>
            ) : (
              <button
                type="button"
                aria-label={`Supprimer le calendrier ${entry.name}`}
                onClick={() => setRemoving(entry.id)}
                className="focus-ring inline-flex min-h-10 items-center gap-1 rounded-full border border-line bg-surface px-2.5 text-[11.5px] font-bold text-rose-700 transition-colors hover:border-rose-500/40 dark:text-rose-300"
              >
                <Trash2 className="size-3.5" />
                Supprimer
              </button>
            )}
          </div>
        )}
        {picker}
      </div>
    );
  };

  if (desktop) {
    return (
      <Surface className="overflow-hidden">
        <div className="flex flex-wrap items-end gap-3 border-b border-line px-3.5 py-3">
          <label className="grid min-w-[150px] flex-1 gap-1">
            <span className={DESKTOP_LABEL}>Nom</span>
            {renderInput({
              "aria-label": "Nom du nouveau calendrier",
              placeholder: "Associatif",
              value: draftName,
              onChange: (event) => setDraftName(event.target.value),
              onKeyDown: (event) => {
                if (event.key === "Enter") addCalendar();
              },
            })}
          </label>
          <div className="grid gap-1">
            <span className={DESKTOP_LABEL}>Ton</span>
            <div className="flex h-9 items-center">
              <TonePicker variant="desktop" label="Ton du nouveau calendrier" value={draftTone} onPick={setDraftTone} />
            </div>
          </div>
          <DButton variant="primary" size="sm" onClick={addCalendar}>
            <Plus className="size-3.5" strokeWidth={3} />
            Ajouter
          </DButton>
        </div>

        {icsBlock}

        <div className="flex flex-wrap items-end gap-3 border-b border-line bg-surface-2/40 px-3.5 py-3">
          {caldavInputs}
          <DButton variant="soft" size="sm" disabled={sources.busy} onClick={() => void addCaldav()}>
            <PlugZap className="size-3.5" strokeWidth={2.6} />
            Connecter
          </DButton>
        </div>

        <div className="border-b border-line bg-surface-2/40 px-3.5 py-2.5">{caldavPickerNote}</div>

        {zimbraBlock}
        {googleBlock}

        <p className="border-b border-line/70 px-3.5 py-2 text-[10.5px] leading-relaxed font-semibold text-ink-muted">
          Le nom et le ton saisis ci-dessus s'appliquent aussi aux sources externes ; sans nom, l'URL, le fichier ou le
          calendrier fait foi. Les identifiants CalDAV partent une seule fois au démon, qui les garde dans son coffre :
          ils ne sont jamais enregistrés ici. Un agenda Google se lit avec le jeton du compte connecté, aucun
          identifiant ne passe par ici ; celui d'un compte mail{sources.accounts.length > 0 ? " (Zimbra)" : ""} avec le
          mot de passe du compte, sans le ressaisir. Aucun compte mail n'est requis pour CalDAV, ICS ou un agenda
          Google.
        </p>

        {sources.error ? (
          <p role="alert" className="border-b border-rose-500/30 bg-rose-500/10 px-3.5 py-2 text-[11px] font-bold text-rose-700 dark:text-rose-300">
            {sources.error}
          </p>
        ) : null}

        {calendars.length === 0 ? (
          <p className="px-3.5 py-4 text-[11px] font-medium text-ink-muted">
            Aucun calendrier : les événements gardent leur propre ton.
          </p>
        ) : (
          <div className="divide-y divide-line/70">{calendars.map(renderRow)}</div>
        )}

        <p className="border-t border-line/70 px-3.5 py-2 text-[10.5px] leading-relaxed font-semibold text-ink-muted">
          Enregistrés sur cet appareil : l'agenda les affiche aussitôt. Supprimer une source ICS, CalDAV ou Google
          retire ses événements de l'agenda ; une source CalDAV part aussi du démon.
        </p>
      </Surface>
    );
  }

  const count = calendars.length;
  return (
    <>
      <SectionTitle hint={`${count} source${count > 1 ? "s" : ""}`}>Calendriers</SectionTitle>
      <BlurFade delay={0.1}>
        <Card className="mx-5 overflow-hidden">
          <div className="grid gap-2.5 p-3.5">
            <label className="block">
              <span className={MOBILE_LABEL}>Nom</span>
              {renderInput({
                "aria-label": "Nom du nouveau calendrier",
                placeholder: "Associatif",
                value: draftName,
                onChange: (event) => setDraftName(event.target.value),
                onKeyDown: (event) => {
                  if (event.key === "Enter") addCalendar();
                },
              })}
            </label>
            <div className="flex items-center justify-between gap-2">
              <span className={MOBILE_LABEL}>Ton</span>
              <TonePicker variant="mobile" label="Ton du nouveau calendrier" value={draftTone} onPick={setDraftTone} />
            </div>
            <button type="button" onClick={addCalendar} className={MOBILE_PRIMARY_BTN}>
              Créer un calendrier local
            </button>

            <div className="mt-1 flex gap-1.5" role="group" aria-label="Type de source">
              {ADD_TABS.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  aria-pressed={tab === entry.id}
                  onClick={() => setTab(entry.id)}
                  className={cn(
                    "focus-ring min-h-10 flex-1 rounded-full text-[11.5px] font-bold transition-colors",
                    tab === entry.id
                      ? "bg-accent-soft text-accent-ink ring-1 ring-accent-ring/60"
                      : "border border-line bg-surface text-ink-soft",
                  )}
                >
                  {entry.label}
                </button>
              ))}
            </div>

            {tab === "ics" ? icsBlock : null}
            {tab === "caldav" ? (
              <div className="grid gap-2">
                {zimbraBlock}
                {caldavInputs}
                <button type="button" disabled={sources.busy} onClick={() => void addCaldav()} className={MOBILE_PRIMARY_BTN}>
                  <PlugZap className="size-4" />
                  Connecter
                </button>
                {caldavPickerNote}
              </div>
            ) : null}
            {tab === "google" ? googleBlock : null}

            {sources.error ? (
              <p role="alert" className="rounded-2xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-[11.5px] font-bold text-rose-700 dark:text-rose-300">
                {sources.error}
              </p>
            ) : null}
            <p className="text-[11.5px] leading-relaxed font-medium text-ink-muted">
              Aucun compte mail n'est requis. Les identifiants CalDAV partent au démon, qui les garde dans son coffre ;
              ils ne sont jamais rangés ici. L'agenda d'un compte mail{sources.accounts.length > 0 ? " (Zimbra)" : ""} se
              lit avec le mot de passe du compte, sans le ressaisir.
            </p>
          </div>
        </Card>
      </BlurFade>

      <SectionTitle hint="relire, renommer, supprimer">Sources</SectionTitle>
      <BlurFade delay={0.12}>
        <Card className="mx-5 divide-y divide-line/80 overflow-hidden">
          {calendars.map(renderRow)}
          {count === 0 ? (
            <p className="px-3.5 py-3 text-[12px] font-medium text-ink-muted">
              Aucun calendrier : les événements gardent leur propre ton.
            </p>
          ) : null}
        </Card>
        <p className="mt-2 px-5 text-[12px] leading-relaxed font-medium text-ink-muted">
          Supprimer une source ICS, CalDAV ou Google retire ses événements de l'agenda ; une source CalDAV part aussi du
          démon.
        </p>
      </BlurFade>
    </>
  );
}
