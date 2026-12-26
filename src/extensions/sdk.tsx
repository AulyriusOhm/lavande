import { Component, useMemo, type ComponentType, type ReactNode } from "react";
import { request } from "@/lib/api";

export class PanelBoundary extends Component<{ children: ReactNode }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    return this.state.failed ? <p role="alert">Impossible d’afficher cette extension.</p> : this.props.children;
  }
}

export const access = {
  settings: "Enregistrer ses propres réglages",
  credentials: "Utiliser son jeton dans le coffre de Lavande",
  network: "Consulter le service HTTPS public choisi",
  remote_write: "Modifier les données de ce service à votre demande",
};

export type Entry = {
  id: string;
  name: string;
  apiVersion: number;
  capabilities: (keyof typeof access)[];
  enabled: boolean;
};

type Actions = Record<string, { input: object; output: unknown }>;
export type Invoke<A extends Actions> = <K extends keyof A & string>(
  action: K,
  input: A[K]["input"],
) => Promise<A[K]["output"]>;

export type Contribution = {
  id: string;
  apiVersion: 1;
  description: string;
  Panel: ComponentType<{ signal: AbortSignal }>;
};

export function defineExtension<A extends Actions>(
  id: string,
  description: string,
  Settings: ComponentType<{ invoke: Invoke<A> }>,
): Contribution {
  return {
    id,
    apiVersion: 1,
    description,
    Panel({ signal }) {
      const invoke = useMemo<Invoke<A>>(() => (action, input) =>
        request(`/extensions/${id}/actions`, {
          method: "POST",
          body: { apiVersion: 1, request: { ...input, action } },
          timeout: 30_000,
          signal,
        }), [signal]);
      return <Settings invoke={invoke} />;
    },
  };
}

export function compatible(entry: Entry, panels: Contribution[]): Contribution | undefined {
  if (!Array.isArray(entry.capabilities) || !entry.capabilities.every((key) => Object.hasOwn(access, key))) {
    return undefined;
  }
  return panels.find((panel) => panel.id === entry.id && panel.apiVersion === entry.apiVersion);
}

export function setEnabled(entry: Entry, enabled: boolean, signal: AbortSignal): Promise<Entry> {
  return request(`/extensions/${entry.id}`, {
    method: "PUT",
    body: { enabled, apiVersion: entry.apiVersion, capabilities: entry.capabilities },
    signal,
  });
}
