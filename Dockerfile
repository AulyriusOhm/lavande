# syntax=docker/dockerfile:1.7
# Image officielle Lavande Server (lavande-server + Webmail compilé).
# Multi-stage : Node 22 pour le bundle Webmail, Rust pour le binaire serveur,
# Debian bookworm-slim non-root pour l'exécution.

FROM node:22-bookworm-slim AS webmail-builder
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY index.html tsconfig.json vite.config.ts CHANGELOG.md app-icon.svg ./
COPY public ./public
COPY src ./src
RUN npm run build:webmail

FROM rust:1-bookworm AS server-builder
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY crates ./crates
# src-tauri fait partie du workspace Cargo : on ne compile que lavande-server.
COPY src-tauri/Cargo.toml ./src-tauri/Cargo.toml
RUN mkdir -p src-tauri/src && echo 'fn main() {}' > src-tauri/src/main.rs
RUN cargo build --release --locked -p lavande-server

FROM debian:bookworm-slim AS runtime
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl tzdata \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --system --uid 1000 --home-dir /data --shell /usr/sbin/nologin lavande \
    && mkdir -p /data /opt/lavande/webmail \
    && chown -R lavande:lavande /data /opt/lavande

COPY --from=server-builder /src/target/release/lavande-server /usr/local/bin/lavande-server
COPY --from=webmail-builder /src/dist /opt/lavande/webmail

ENV LAVANDE_SERVER_BIND=0.0.0.0:8795 \
    LAVANDE_SERVER_DATA_DIR=/data \
    LAVANDE_SERVER_WEBMAIL_DIR=/opt/lavande/webmail \
    LAVANDE_MAIL_SECRETS=file

USER lavande
WORKDIR /data
VOLUME ["/data"]
EXPOSE 8795

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD curl -fsS http://127.0.0.1:8795/api/health >/dev/null || exit 1

ENTRYPOINT ["/usr/local/bin/lavande-server"]
