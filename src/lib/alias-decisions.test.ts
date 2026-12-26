import { expect, it } from "vitest";
import { aliasAdvice, aliasDecisions } from "./alias-decisions";
import { DEFAULT_DECISION, type MailDecision } from "./decision";
import { MAILS, type Mail } from "./mail";

const now = Date.now();
const alias = { id: "shop", email: "shop@alias.example" };
function fixture() {
  const decisions: Record<string, MailDecision> = {};
  const mails: Mail[] = [1, 2, 3].map((uid) => {
    const source = { accountId: "work", folderPath: "INBOX", uid };
    const messageId = `${uid}@sender.test`;
    decisions[`work:INBOX:${uid}`] = {
      ...source, messageId, category: uid === 1 ? "info" : "spam", categoryConf: 0.99,
      categoryProbs: {}, source: "rspamd", model: "rspamd", decidedAt: now, contentHash: "", schemaVersion: 1,
      urgency: 0, needsReply: 0, hasTask: 0, hasEvent: 0, cleanupScore: 0,
      security: uid === 1 ? "phishing" : "safe", securityConf: 0.99,
    };
    return { ...MAILS[0], id: String(uid), messageId, source, timestamp: now - 60_000,
      email: alias.email, umbra: { ...alias, replyTo: `sender@store${uid}.test` } };
  });
  return { mails, decisions, config: DEFAULT_DECISION };
}

it("signale une diffusion possible seulement après trois alertes distinctes et au moins 50 % de messages suspects", () => {
  const source = fixture();
  const result = aliasAdvice(source)(alias);
  expect(result).toMatchObject({ total: 3, suspicious: 3 });
  expect(result?.domains.size).toBe(3);
  for (const uid of [4, 5, 6, 7]) source.mails.push({ ...source.mails[0], source: { ...source.mails[0].source!, uid }, messageId: String(uid) });
  expect(aliasDecisions(source, now).size).toBe(0);
});

it("isole les comptes et les adresses même avec des identifiants identiques", () => {
  const source = fixture();
  const first = source.mails[0];
  const other = { ...alias, email: "elsewhere@example.org" };
  source.mails.unshift({ ...first, umbra: other }, { ...first, source: { ...first.source!, accountId: "home" } });
  const advice = aliasAdvice(source);
  expect(advice(alias)).toBe(advice(alias, "work"));
  expect(advice(alias)?.total).toBe(3);
  expect(advice(alias, "home")).toBeUndefined();
  expect(advice(other)).toBeUndefined();
});

it("écarte les doublons, les anciens messages, les décisions périmées, les expéditeurs de confiance et les scores faibles", () => {
  for (const change of [
    (s: ReturnType<typeof fixture>) => { s.mails[2] = s.mails[0]; },
    (s: ReturnType<typeof fixture>) => { s.mails[0].timestamp = now - 31 * 86_400_000; },
    (s: ReturnType<typeof fixture>) => { s.decisions["work:INBOX:3"].messageId = "old"; },
    (s: ReturnType<typeof fixture>) => { s.config = { ...s.config, trustedSenders: [alias.email] }; },
    (s: ReturnType<typeof fixture>) => { s.decisions["work:INBOX:1"].securityConf = 0.1; },
    (s: ReturnType<typeof fixture>) => { s.mails[1].umbra = { ...alias, id: "other" }; },
  ]) {
    const source = fixture();
    change(source);
    expect(aliasDecisions(source, now).size).toBe(0);
  }
});
