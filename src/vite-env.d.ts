/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_DISTRIBUTION?: "1";
  readonly VITE_DEMO_DECISIONS?: "1";
  readonly VITE_PLATFORM?: "android";
  readonly VITE_WEBMAIL?: "1";
  readonly VITE_MAIL_BACKEND?: "api" | "demo";
  readonly VITE_OAUTH_CLIENT_ID?: string;
  readonly VITE_MICROSOFT_CLIENT_ID?: string;
  readonly VITE_GOOGLE_CLIENT_ID?: string;
  readonly VITE_GOOGLE_CLIENT_SECRET?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
