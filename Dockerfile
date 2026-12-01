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
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:${PORT}/api/health || exit 1
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "src/server.js"]
