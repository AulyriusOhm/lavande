/**
 * Client HTTP pour l'authentification locale intégrée du Webmail
 * (`GET /auth/status`, `POST /auth/setup`, `POST /auth/local/login`,
 * `POST /auth/logout` et `/api/server/auth/*`).
 */

export interface AuthStatus {
  authenticated: boolean;
  setup_required: boolean;
  local_enabled: boolean;
  oidc_enabled: boolean;
  totp_required: boolean;
  email?: string;
}

export interface LocalAuthInfo {
  configured: boolean;
  email?: string;
  totp_enabled: boolean;
}

export interface TotpSetupPayload {
  secret: string;
  otpauth_uri: string;
}

export class LocalAuthError extends Error {
  readonly status: number;
  readonly kind: string;

  constructor(status: number, kind: string, message: string) {
    super(message);
    this.status = status;
    this.kind = kind;
  }
}

function baseUrl(): string {
  return import.meta.env.BASE_URL.replace(/\/$/, "");
}

async function authFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${baseUrl()}${path}`, {
    credentials: "same-origin",
    headers: {
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...(init?.headers ?? {}),
    },
    ...init,
  });
  if (response.status === 204) return undefined as T;
  const text = await response.text();
  let parsed: Record<string, unknown> = {};
  if (text) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      parsed = { error: text };
    }
  }
  if (!response.ok) {
    const message =
      typeof parsed.error === "string" && parsed.error
        ? parsed.error
        : `Erreur HTTP ${response.status}`;
    const kind = typeof parsed.kind === "string" ? parsed.kind : "auth";
    throw new LocalAuthError(response.status, kind, message);
  }
  return parsed as T;
}

export function fetchAuthStatus(): Promise<AuthStatus> {
  return authFetch<AuthStatus>("/auth/status", { method: "GET" });
}

export function setupLocalAccount(
  email: string,
  password: string,
): Promise<{ email: string; totp_enabled: boolean }> {
  return authFetch("/auth/setup", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });
}

export function loginLocal(
  password: string,
  totpCode?: string,
): Promise<{ email: string; totp_enabled: boolean }> {
  return authFetch("/auth/local/login", {
    method: "POST",
    body: JSON.stringify({
      password,
      ...(totpCode ? { totp_code: totpCode } : {}),
    }),
  });
}

export async function logoutSession(): Promise<void> {
  await fetch(`${baseUrl()}/auth/logout`, {
    method: "POST",
    credentials: "same-origin",
  });
}

export function getLocalAuthInfo(): Promise<LocalAuthInfo> {
  return authFetch<LocalAuthInfo>("/api/server/auth/local", { method: "GET" });
}

export function changeLocalPassword(
  currentPassword: string,
  newPassword: string,
): Promise<void> {
  return authFetch<void>("/api/server/auth/password", {
    method: "POST",
    body: JSON.stringify({
      current_password: currentPassword,
      new_password: newPassword,
    }),
  });
}

export function startTotpSetup(): Promise<TotpSetupPayload> {
  return authFetch<TotpSetupPayload>("/api/server/auth/totp/setup", {
    method: "POST",
  });
}

export function enableTotp(code: string): Promise<{ totp_enabled: boolean }> {
  return authFetch("/api/server/auth/totp/enable", {
    method: "POST",
    body: JSON.stringify({ code }),
  });
}

export function disableTotp(password: string): Promise<{ totp_enabled: boolean }> {
  return authFetch("/api/server/auth/totp/disable", {
    method: "POST",
    body: JSON.stringify({ password }),
  });
}
