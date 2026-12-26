import { createContext } from "react";
import { isPhishing, type DecisionConfig, type MailDecision } from "./decision";
import { decisionMailKey, normalizeMessageId } from "./decision-db";
import type { Mail } from "./mail";
import { isTrustedSender, senderDomain } from "./triage";

type Sources = {
  mails: Mail[];
  decisions: Record<string, MailDecision>;
  config: Pick<DecisionConfig, "trustedSenders" | "trustedDomains" | "thresholds">;
};
type Alias = Pick<NonNullable<Mail["umbra"]>, "id" | "email">;
type Signal = { total: number; suspicious: number; domains: Set<string> };
const keyFor = (alias: Alias, account?: string) => JSON.stringify([alias.id, alias.email.toLowerCase(), account]);

// Calcul à la demande, partagé par le gestionnaire et les détails, sans exposer de mails au paquet.
export function aliasAdvice(source: Sources | null) {
  let signals: ReturnType<typeof aliasDecisions> | undefined;
  return (alias: Alias, account?: string) => {
    if (!source) return;
    signals ??= aliasDecisions(source);
    return signals.get(keyFor(alias, account));
  };
}

export const AliasDecisionContext = createContext(aliasAdvice(null));

export function aliasDecisions({ config, decisions, mails }: Sources, now = Date.now()) {
  const groups = new Map<string, { alias: Alias; signal: Signal }>();
  const seen = new Set<string>();
  const since = now - 30 * 86_400_000;
  for (const mail of mails) {
    const alias = mail.umbra;
    if (!alias || !mail.source || mail.folder === "sent" || mail.folder === "drafts"
      || !mail.timestamp || mail.timestamp < since || mail.timestamp > now) continue;
    const { accountId, folderPath, uid } = mail.source;
    const key = decisionMailKey(accountId, folderPath, uid);
    const mid = normalizeMessageId(mail.messageId);
    const group = keyFor(alias, accountId);
    const unique = `${group}:${mid || key}`;
    if (seen.has(unique)) continue;
    seen.add(unique);
    const signal = groups.get(group)?.signal ?? { total: 0, suspicious: 0, domains: new Set<string>() };
    groups.set(group, { alias, signal });
    signal.total++;
    const decision = decisions[key];
    if (!decision || (decision.messageId && normalizeMessageId(decision.messageId) !== mid)) continue;
    if (isTrustedSender(alias.email, config.trustedSenders, config.trustedDomains)) continue;
    if (isPhishing(decision, config.thresholds)
      || (decision.category === "spam" && decision.categoryConf >= config.thresholds.category)) {
      signal.suspicious++;
      const domain = senderDomain(alias.replyTo);
      if (domain) signal.domains.add(domain);
    }
  }
  const signals = new Map<string, Signal>();
  for (const [group, { alias, signal }] of groups) {
    if (signal.suspicious < 3 || signal.suspicious * 2 < signal.total) continue;
    signals.set(group, signal);
    // Le gestionnaire n'est lié à aucune boîte : montrer un seul compte, sans cumuler les alertes.
    const key = keyFor(alias);
    if ((signals.get(key)?.suspicious ?? 0) < signal.suspicious) signals.set(key, signal);
  }
  return signals;
}
