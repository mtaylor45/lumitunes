ARG BASE_IMAGE=node:22-alpine
FROM ${BASE_IMAGE}

# ffmpeg is only needed for the experimental raw-PCM output; tini for clean signal handling.
# Optional build secret "ca" (an extra CA bundle) for builds behind a TLS-intercepting proxy;
# it's used only during these RUN steps and never stored in the image.
RUN --mount=type=secret,id=ca,required=false \
    if [ -f /run/secrets/ca ]; then export SSL_CERT_FILE=/run/secrets/ca; fi; \
    apk add --no-cache ffmpeg tini

WORKDIR /app
COPY package.json package-lock.json ./
RUN --mount=type=secret,id=ca,required=false \
    if [ -f /run/secrets/ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/ca; fi; \
    npm ci --omit=dev && npm cache clean --force
COPY src ./src
COPY public ./public
COPY sim ./sim
COPY docs/PROTOCOL.md ./docs/PROTOCOL.md

ENV NODE_ENV=production PORT=8080 DATA_DIR=/data MUSIC_DIR=/music
VOLUME ["/data", "/music"]
EXPOSE 8080
USER node
# The token header matters only when LUMITUNES_TOKEN is set (the API then answers 401 without it).
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- --header "Authorization: Bearer ${LUMITUNES_TOKEN:-}" http://127.0.0.1:${PORT}/api/health || exit 1
# The commit this image was built from, for About > version and the update check. scripts/update.sh passes both;
# a plain `docker compose build` leaves them empty and About shows "unknown build". Last, so they don't bust the cache.
ARG GIT_COMMIT=""
ARG BUILT_AT=""
ENV LUMITUNES_COMMIT=${GIT_COMMIT} LUMITUNES_BUILT_AT=${BUILT_AT}
LABEL org.opencontainers.image.revision=${GIT_COMMIT} org.opencontainers.image.source="https://github.com/mtaylor45/lumitunes"
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "src/server.js"]
