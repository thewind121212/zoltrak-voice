# Zoltrak Voice: the Astro page + the Rust proxy in one small image.
# The TTS engine (VieNeu) runs in its own container, see compose.yaml.
FROM node:24-slim AS web
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

FROM rust:1-slim-bookworm AS server
WORKDIR /server
COPY server/ ./
RUN cargo build --release --locked

FROM debian:bookworm-slim
COPY --from=server /server/target/release/zoltrak-voice /usr/local/bin/zoltrak-voice
COPY --from=web /web/dist /app/web
# Empty VIENEU_CMD: never spawn the engine, only watch the vieneu container's health.
ENV PORT=8020 WEB_DIR=/app/web VIENEU_URL=http://vieneu:8010 VIENEU_CMD=""
EXPOSE 8020
USER nobody
CMD ["zoltrak-voice"]
