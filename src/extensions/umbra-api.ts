import type { Invoke } from "./sdk";

export type Alias = {
  id: string;
  email: string;
  active: boolean;
  description?: string | null;
  emails_forwarded?: number;
  emails_blocked?: number;
  emails_replied?: number;
  emails_sent?: number;
};
export type Connection = { destination: string; binding: string };
export type Capabilities = {
  llm_filter: boolean;
  quarantine: boolean;
  filter_logs: boolean;
  compose?: boolean;
};
export type Page = Connection & {
  provider: string;
  capabilities: Capabilities;
  aliases: Alias[];
  page: number;
  more: boolean;
  llm_configured?: boolean;
};
export type AliasFilter = {
  enabled: boolean;
  prompt: string;
  on_error: "forward" | "quarantine";
  threshold: number;
  bypass_replies: boolean;
};
export type LogEntry = {
  id: string;
  alias_id: string;
  alias_address: string | null;
  from: string;
  subject: string;
  received_at: string;
  decision: string;
  llm_reason: string;
  releasable: boolean;
  released_at: string | null;
};

type Bound = Pick<Connection, "binding">;
type Target = Bound & { id: string };
export type AliasActions = {
  status: { input: Record<string, never>; output: Connection | null };
  connect: { input: { url: string; token: string }; output: Page };
  disconnect: { input: Bound; output: null };
  list: { input: Bound & { page: number; search?: string }; output: Page };
  inspect_alias: { input: Target; output: { alias: Alias; capabilities: Capabilities; llm_configured?: boolean } };
  set_active: { input: Target & { active: boolean }; output: Pick<Alias, "id" | "active"> };
  domains: { input: Bound; output: { domains: string[]; default_domain: string } };
  create: { input: Bound & { domain: string; local_part?: string; description: string }; output: Alias };
  update: { input: Target & { description: string }; output: Alias };
  filter: { input: Target; output: AliasFilter };
  save_filter: { input: Target & { filter: AliasFilter }; output: AliasFilter };
  logs: { input: Bound & { cursor?: string; decision?: string; alias_id?: string }; output: { data: LogEntry[]; next_cursor: string | null } };
  release: { input: Target; output: { released: boolean; already_released: boolean } };
  send: { input: Target & { email: string; to: string; subject: string; body: string }; output: { sent: true } };
};
export type AliasInvoke = Invoke<AliasActions>;
export type UmbraSession = Connection & { invoke: AliasInvoke };
