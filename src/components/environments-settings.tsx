import { useState } from "react";
import { CalendarDays, Clock, Layers, Mail, Plus, RotateCcw, Trash2 } from "lucide-react";
import { calendarAccountId, useCalendarDefinitions } from "@/lib/calendars";
import {
  ENVIRONMENT_TONES,
  WEEKDAYS_ORDERED,
  environmentToneStyle,
  formatTransitionTime,
  nextEnvironmentId,
  nextScheduleRuleId,
  type EnvironmentDef,
  type EnvironmentScheduleRule,
  type EnvironmentTone,
  type Weekday,
} from "@/lib/environments";
import { usePrefs } from "@/lib/prefs";
import { useMailStore } from "@/lib/store";
import { cn } from "@/lib/utils";

function Switch({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={cn(
        "focus-ring relative h-7 w-12 shrink-0 rounded-full p-1 transition-colors duration-200",
        checked ? "bg-accent" : "bg-surface-2 border border-line",
      )}
    >
      <span
        className={cn(
          "block size-5 rounded-full bg-white shadow transition-transform duration-200",
          checked ? "translate-x-5" : "translate-x-0",
        )}
      />
    </button>
  );
}

/**
 * Réglages complets des environnements (« Perso », « Travail », personnalisés) :
 * création/renommage/couleurs, affectation des boîtes mail et calendriers,
 * sourdine des notifications et plages de bascule automatique par jours/horaires.
 * Partagé entre PC et Mobile.
 */
export function EnvironmentsSettings() {
  const {
    environments,
    resolvedEnvironment,
    setEnvironments,
    resumeEnvironmentSchedule,
  } = usePrefs();
  const { accounts } = useMailStore();
  const [calendars] = useCalendarDefinitions();

  const [newName, setNewName] = useState("");
  const [newTone, setNewTone] = useState<EnvironmentTone>("amber");

  const addEnvironment = () => {
    const trimmed = newName.trim();
    if (!trimmed) return;
    setEnvironments((current) => {
      const id = nextEnvironmentId(trimmed, current.items);
      return {
        ...current,
        items: [...current.items, { id, name: trimmed.slice(0, 32), tone: newTone }],
      };
    });
    setNewName("");
  };

  const updateEnvironment = (id: string, patch: Partial<Pick<EnvironmentDef, "name" | "tone">>) => {
    setEnvironments((current) => ({
      ...current,
      items: current.items.map((item) => (item.id === id ? { ...item, ...patch } : item)),
    }));
  };

  const removeEnvironment = (id: string) => {
    setEnvironments((current) => {
      if (current.items.length <= 1) return current;
      const items = current.items.filter((item) => item.id !== id);
      const fallback = items[0].id;
      const cleanMap = (map: Record<string, string[]>) => {
        const next: Record<string, string[]> = {};
        for (const [key, list] of Object.entries(map)) {
          const kept = list.filter((entry) => entry !== id);
          if (kept.length > 0) next[key] = kept;
        }
        return next;
      };
      return {
        ...current,
        items,
        accounts: cleanMap(current.accounts),
        calendars: cleanMap(current.calendars),
        schedule: {
          ...current.schedule,
          fallbackId: current.schedule.fallbackId === id ? fallback : current.schedule.fallbackId,
          rules: current.schedule.rules.filter((rule) => rule.environmentId !== id),
        },
      };
    });
  };

  const toggleAssignment = (
    kind: "accounts" | "calendars",
    targetId: string,
    envId: string | null,
  ) => {
    setEnvironments((current) => {
      const nextMap = { ...current[kind] };
      if (envId === null) {
        delete nextMap[targetId];
        return { ...current, [kind]: nextMap };
      }
      const existing = nextMap[targetId] ?? [];
      const next = existing.includes(envId)
        ? existing.filter((entry) => entry !== envId)
        : [...existing, envId];
      if (next.length === 0) delete nextMap[targetId];
      else nextMap[targetId] = next;
      return { ...current, [kind]: nextMap };
    });
  };

  const addScheduleRule = () => {
    setEnvironments((current) => {
      const targetEnv =
        current.items.find((item) => item.id !== current.schedule.fallbackId)?.id ??
        current.items[0]?.id ??
        "work";
      const rule: EnvironmentScheduleRule = {
        id: nextScheduleRuleId(current.schedule.rules),
        environmentId: targetEnv,
        days: [1, 2, 3, 4, 5],
        start: "08:30",
        end: "18:00",
        enabled: true,
      };
      return {
        ...current,
        schedule: {
          ...current.schedule,
          rules: [...current.schedule.rules, rule],
        },
      };
    });
  };

  const updateScheduleRule = (id: string, patch: Partial<EnvironmentScheduleRule>) => {
    setEnvironments((current) => ({
      ...current,
      schedule: {
        ...current.schedule,
        rules: current.schedule.rules.map((rule) => (rule.id === id ? { ...rule, ...patch } : rule)),
      },
    }));
  };

  const toggleRuleDay = (rule: EnvironmentScheduleRule, day: Weekday) => {
    const nextDays = rule.days.includes(day)
      ? rule.days.filter((d) => d !== day)
      : [...rule.days, day];
    updateScheduleRule(rule.id, { days: nextDays });
  };

  const removeScheduleRule = (id: string) => {
    setEnvironments((current) => ({
      ...current,
      schedule: {
        ...current.schedule,
        rules: current.schedule.rules.filter((rule) => rule.id !== id),
      },
    }));
  };

  const scheduledEnvName =
    environments.items.find((e) => e.id === resolvedEnvironment.scheduledId)?.name ?? null;
  const nextLabel =
    resolvedEnvironment.nextTransitionAt !== null
      ? formatTransitionTime(resolvedEnvironment.nextTransitionAt)
      : null;

  return (
    <div className="space-y-4">
      {/* Interrupteur maître */}
      <div className="rounded-3xl border border-line bg-surface p-4">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[14px] font-bold text-ink">Activer les environnements</p>
            <p className="mt-0.5 text-[12px] font-medium text-ink-soft">
              Sépare tes boîtes mail, agendas et tâches (ex. Perso, Travail) avec bascule manuelle ou automatique. Désactivé, rien n'apparaît dans l'interface.
            </p>
          </div>
          <Switch
            checked={environments.enabled}
            onChange={(enabled) => setEnvironments((current) => ({ ...current, enabled }))}
            label="Activer les environnements"
          />
        </div>

        {environments.enabled ? (
          <div className="mt-3.5 flex items-center justify-between gap-3 border-t border-line pt-3.5">
            <div className="min-w-0">
              <p className="text-[13px] font-bold text-ink">
                Couper les notifications des environnements inactifs
              </p>
              <p className="mt-0.5 text-[11.5px] font-medium text-ink-muted">
                Met en sourdine les mails et rappels d'agenda des environnements qui ne sont pas actifs.
              </p>
            </div>
            <Switch
              checked={environments.muteInactiveNotifications}
              onChange={(muteInactiveNotifications) =>
                setEnvironments((current) => ({ ...current, muteInactiveNotifications }))
              }
              label="Couper les notifications des environnements inactifs"
            />
          </div>
        ) : null}
      </div>

      {environments.enabled ? (
        <>
          {/* Liste des environnements */}
          <div className="rounded-3xl border border-line bg-surface p-4">
            <div className="flex items-center gap-2">
              <Layers className="size-4 text-accent-ink" strokeWidth={2.2} />
              <h3 className="text-[13.5px] font-extrabold text-ink">Tes environnements</h3>
            </div>
            <p className="mt-0.5 text-[11.5px] font-medium text-ink-muted">
              Renomme-les, change leur couleur ou ajoute d'autres environnements (Asso, Freelance…).
            </p>

            <div className="mt-3 space-y-2">
              {environments.items.map((env) => {
                const style = environmentToneStyle(env.tone);
                return (
                  <div
                    key={env.id}
                    className="flex flex-wrap items-center gap-2 rounded-2xl border border-line bg-surface-2/50 px-3 py-2"
                  >
                    <span aria-hidden className={cn("size-2.5 shrink-0 rounded-full", style.dot)} />
                    <input
                      type="text"
                      aria-label={`Nom de l'environnement ${env.name}`}
                      value={env.name}
                      maxLength={32}
                      onChange={(event) => {
                        const value = event.target.value;
                        if (value.trim()) updateEnvironment(env.id, { name: value });
                      }}
                      className="min-w-[110px] flex-1 rounded-xl border border-line bg-surface px-2.5 py-1.5 text-[12.5px] font-bold text-ink outline-none focus:border-accent-ring"
                    />
                    <div className="flex items-center gap-1" role="group" aria-label={`Couleur de ${env.name}`}>
                      {ENVIRONMENT_TONES.map((tone) => (
                        <button
                          key={tone.id}
                          type="button"
                          title={tone.label}
                          aria-label={tone.label}
                          aria-pressed={env.tone === tone.id}
                          onClick={() => updateEnvironment(env.id, { tone: tone.id })}
                          className={cn(
                            "grid size-6 place-items-center rounded-full transition-transform",
                            env.tone === tone.id
                              ? "ring-2 ring-accent ring-offset-2 ring-offset-surface"
                              : "opacity-65 hover:opacity-100",
                          )}
                        >
                          <span className={cn("size-3.5 rounded-full", tone.dot)} />
                        </button>
                      ))}
                    </div>
                    {environments.items.length > 1 ? (
                      <button
                        type="button"
                        aria-label={`Supprimer ${env.name}`}
                        onClick={() => removeEnvironment(env.id)}
                        className="focus-ring grid size-8 place-items-center rounded-xl text-ink-muted transition-colors hover:bg-rose-500/12 hover:text-rose-700 dark:hover:text-rose-300"
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    ) : null}
                  </div>
                );
              })}
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-3">
              <input
                type="text"
                value={newName}
                maxLength={32}
                placeholder="Nouvel environnement (ex. Asso)"
                onChange={(event) => setNewName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") addEnvironment();
                }}
                className="min-w-[150px] flex-1 rounded-2xl border border-line bg-surface px-3 py-2 text-[12.5px] font-semibold text-ink outline-none placeholder:text-ink-muted focus:border-accent-ring"
              />
              <div className="flex items-center gap-1">
                {ENVIRONMENT_TONES.map((tone) => (
                  <button
                    key={tone.id}
                    type="button"
                    title={tone.label}
                    aria-label={`Couleur ${tone.label}`}
                    aria-pressed={newTone === tone.id}
                    onClick={() => setNewTone(tone.id)}
                    className={cn(
                      "grid size-6 place-items-center rounded-full",
                      newTone === tone.id
                        ? "ring-2 ring-accent ring-offset-2 ring-offset-surface"
                        : "opacity-60 hover:opacity-100",
                    )}
                  >
                    <span className={cn("size-3.5 rounded-full", tone.dot)} />
                  </button>
                ))}
              </div>
              <button
                type="button"
                disabled={!newName.trim()}
                onClick={addEnvironment}
                className="focus-ring inline-flex items-center gap-1.5 rounded-full bg-accent px-3.5 py-2 text-[12px] font-bold text-accent-contrast disabled:opacity-40"
              >
                <Plus className="size-3.5" strokeWidth={2.8} />
                Ajouter
              </button>
            </div>
          </div>

          {/* Affectation des boîtes mail */}
          <div className="rounded-3xl border border-line bg-surface p-4">
            <div className="flex items-center gap-2">
              <Mail className="size-4 text-accent-ink" strokeWidth={2.2} />
              <h3 className="text-[13.5px] font-extrabold text-ink">Boîtes mail</h3>
            </div>
            <p className="mt-0.5 text-[11.5px] font-medium text-ink-muted">
              Choisis dans quel(s) environnement(s) chaque compte apparaît. « Commun » l'affiche partout.
            </p>

            {accounts.length === 0 ? (
              <p className="mt-3 text-[12px] font-medium text-ink-muted">Aucun compte connecté.</p>
            ) : (
              <div className="mt-3 space-y-2">
                {accounts.map((account) => {
                  const assigned = environments.accounts[account.id] ?? [];
                  const isShared = assigned.length === 0;
                  return (
                    <div
                      key={account.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-line bg-surface-2/40 px-3 py-2.5"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-[12.5px] font-bold text-ink">{account.label}</p>
                        <p className="truncate text-[11px] font-medium text-ink-muted">{account.email}</p>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          aria-pressed={isShared}
                          onClick={() => toggleAssignment("accounts", account.id, null)}
                          className={cn(
                            "rounded-full border px-2.5 py-1 text-[11px] font-bold transition-colors",
                            isShared
                              ? "border-accent-ring bg-accent-soft text-accent-ink"
                              : "border-line bg-surface text-ink-soft hover:border-accent-ring",
                          )}
                        >
                          Commun
                        </button>
                        {environments.items.map((env) => {
                          const on = assigned.includes(env.id);
                          const style = environmentToneStyle(env.tone);
                          return (
                            <button
                              key={env.id}
                              type="button"
                              aria-pressed={on}
                              onClick={() => toggleAssignment("accounts", account.id, env.id)}
                              className={cn(
                                "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-bold transition-colors",
                                on
                                  ? style.chip
                                  : "border-line bg-surface text-ink-soft hover:border-accent-ring",
                              )}
                            >
                              <span aria-hidden className={cn("size-1.5 rounded-full", style.dot)} />
                              {env.name}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Affectation des calendriers */}
          <div className="rounded-3xl border border-line bg-surface p-4">
            <div className="flex items-center gap-2">
              <CalendarDays className="size-4 text-accent-ink" strokeWidth={2.2} />
              <h3 className="text-[13.5px] font-extrabold text-ink">Calendriers</h3>
            </div>
            <p className="mt-0.5 text-[11.5px] font-medium text-ink-muted">
              Les calendriers liés à un compte mail suivent automatiquement son environnement, sauf choix contraire ci-dessous.
            </p>

            {calendars.length === 0 ? (
              <p className="mt-3 text-[12px] font-medium text-ink-muted">Aucun calendrier configuré.</p>
            ) : (
              <div className="mt-3 space-y-2">
                {calendars.map((cal) => {
                  const assigned = environments.calendars[cal.id] ?? [];
                  const linkedId = calendarAccountId(cal);
                  const linkedAccount = linkedId ? accounts.find((a) => a.id === linkedId) : undefined;
                  const inherited = linkedId ? (environments.accounts[linkedId] ?? []) : [];
                  const isDefault = assigned.length === 0;
                  const defaultLabel =
                    linkedAccount && inherited.length > 0
                      ? `Suit ${linkedAccount.label}`
                      : "Commun";
                  return (
                    <div
                      key={cal.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-line bg-surface-2/40 px-3 py-2.5"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-[12.5px] font-bold text-ink">{cal.name}</p>
                        {linkedAccount ? (
                          <p className="truncate text-[11px] font-medium text-ink-muted">
                            Lié à {linkedAccount.label}
                          </p>
                        ) : null}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          aria-pressed={isDefault}
                          onClick={() => toggleAssignment("calendars", cal.id, null)}
                          className={cn(
                            "rounded-full border px-2.5 py-1 text-[11px] font-bold transition-colors",
                            isDefault
                              ? "border-accent-ring bg-accent-soft text-accent-ink"
                              : "border-line bg-surface text-ink-soft hover:border-accent-ring",
                          )}
                        >
                          {defaultLabel}
                        </button>
                        {environments.items.map((env) => {
                          const on = assigned.includes(env.id);
                          const style = environmentToneStyle(env.tone);
                          return (
                            <button
                              key={env.id}
                              type="button"
                              aria-pressed={on}
                              onClick={() => toggleAssignment("calendars", cal.id, env.id)}
                              className={cn(
                                "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-bold transition-colors",
                                on
                                  ? style.chip
                                  : "border-line bg-surface text-ink-soft hover:border-accent-ring",
                              )}
                            >
                              <span aria-hidden className={cn("size-1.5 rounded-full", style.dot)} />
                              {env.name}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Bascule automatique par jours et horaires */}
          <div className="rounded-3xl border border-line bg-surface p-4">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <Clock className="size-4 text-accent-ink" strokeWidth={2.2} />
                  <h3 className="text-[13.5px] font-extrabold text-ink">Bascule automatique</h3>
                </div>
                <p className="mt-0.5 text-[11.5px] font-medium text-ink-muted">
                  Change automatiquement d'environnement selon les jours et les horaires. Un clic manuel reste prioritaire jusqu'au prochain changement de plage.
                </p>
              </div>
              <Switch
                checked={environments.schedule.enabled}
                onChange={(enabled) =>
                  setEnvironments((current) => ({
                    ...current,
                    schedule: { ...current.schedule, enabled },
                  }))
                }
                label="Activer la bascule automatique"
              />
            </div>

            {environments.schedule.enabled ? (
              <div className="mt-4 space-y-3 border-t border-line pt-3.5">
                {resolvedEnvironment.auto ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-line bg-surface-2/60 px-3 py-2 text-[11.5px] font-semibold text-ink-soft">
                    <span>
                      {resolvedEnvironment.overridden
                        ? `Choix manuel actif (planning : ${scheduledEnvName ?? "—"})${nextLabel ? ` · reprise à ${nextLabel}` : ""}`
                        : `Actuellement sur ${scheduledEnvName ?? "—"}${nextLabel ? ` · prochain changement ${nextLabel}` : ""}`}
                    </span>
                    {resolvedEnvironment.overridden ? (
                      <button
                        type="button"
                        onClick={resumeEnvironmentSchedule}
                        className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/14 px-2.5 py-0.5 text-[11px] font-bold text-amber-800 dark:text-amber-300"
                      >
                        <RotateCcw className="size-3" />
                        Reprendre
                      </button>
                    ) : null}
                  </div>
                ) : null}

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[12px] font-bold text-ink">En dehors des plages</span>
                  <div className="flex flex-wrap gap-1.5">
                    {environments.items.map((env) => {
                      const active = environments.schedule.fallbackId === env.id;
                      const style = environmentToneStyle(env.tone);
                      return (
                        <button
                          key={env.id}
                          type="button"
                          aria-pressed={active}
                          onClick={() =>
                            setEnvironments((current) => ({
                              ...current,
                              schedule: { ...current.schedule, fallbackId: env.id },
                            }))
                          }
                          className={cn(
                            "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-bold transition-colors",
                            active
                              ? style.chip
                              : "border-line bg-surface text-ink-soft hover:border-accent-ring",
                          )}
                        >
                          <span aria-hidden className={cn("size-1.5 rounded-full", style.dot)} />
                          {env.name}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="space-y-2.5">
                  {environments.schedule.rules.map((rule) => (
                    <div
                      key={rule.id}
                      className="rounded-2xl border border-line bg-surface-2/40 p-3 space-y-2.5"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <select
                          aria-label="Environnement de la plage"
                          value={rule.environmentId}
                          onChange={(event) =>
                            updateScheduleRule(rule.id, { environmentId: event.target.value })
                          }
                          className="rounded-xl border border-line bg-surface px-2.5 py-1.5 text-[12px] font-bold text-ink outline-none focus:border-accent-ring"
                        >
                          {environments.items.map((env) => (
                            <option key={env.id} value={env.id}>
                              {env.name}
                            </option>
                          ))}
                        </select>

                        <div className="flex items-center gap-1.5">
                          <input
                            type="time"
                            aria-label="Heure de début"
                            value={rule.start}
                            onChange={(event) =>
                              updateScheduleRule(rule.id, { start: event.target.value })
                            }
                            className="rounded-xl border border-line bg-surface px-2 py-1 text-[12px] font-bold text-ink outline-none focus:border-accent-ring"
                          />
                          <span className="text-[11px] font-bold text-ink-muted">→</span>
                          <input
                            type="time"
                            aria-label="Heure de fin"
                            value={rule.end}
                            onChange={(event) =>
                              updateScheduleRule(rule.id, { end: event.target.value })
                            }
                            className="rounded-xl border border-line bg-surface px-2 py-1 text-[12px] font-bold text-ink outline-none focus:border-accent-ring"
                          />
                        </div>

                        <div className="ml-auto flex items-center gap-1.5">
                          <Switch
                            checked={rule.enabled}
                            onChange={(enabled) => updateScheduleRule(rule.id, { enabled })}
                            label="Activer cette plage"
                          />
                          <button
                            type="button"
                            aria-label="Supprimer cette plage"
                            onClick={() => removeScheduleRule(rule.id)}
                            className="focus-ring grid size-8 place-items-center rounded-xl text-ink-muted hover:bg-rose-500/12 hover:text-rose-700 dark:hover:text-rose-300"
                          >
                            <Trash2 className="size-3.5" />
                          </button>
                        </div>
                      </div>

                      <div className="flex flex-wrap gap-1" role="group" aria-label="Jours actifs">
                        {WEEKDAYS_ORDERED.map((day) => {
                          const on = rule.days.includes(day.id);
                          return (
                            <button
                              key={day.id}
                              type="button"
                              aria-label={day.label}
                              aria-pressed={on}
                              onClick={() => toggleRuleDay(rule, day.id)}
                              className={cn(
                                "grid size-8 place-items-center rounded-full border text-[11px] font-extrabold transition-colors",
                                on
                                  ? "border-accent-ring bg-accent text-accent-contrast"
                                  : "border-line bg-surface text-ink-soft hover:border-accent-ring",
                              )}
                            >
                              {day.short}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={addScheduleRule}
                  className="focus-ring inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-3.5 py-1.5 text-[12px] font-bold text-ink-soft transition-colors hover:border-accent-ring hover:text-ink"
                >
                  <Plus className="size-3.5" strokeWidth={2.6} />
                  Ajouter une plage horaire
                </button>
              </div>
            ) : null}
          </div>
        </>
      ) : null}
    </div>
  );
}
