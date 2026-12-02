# tpng in a container: the company's services under one process (tpng serve), for a Linux server.
# The company, its memory and its secrets live in the volume /data; the code stays in the image.
#
# Start it with container/compose.yaml: it carries the security options the agents' sandbox needs.
#   docker compose -f container/compose.yaml up -d --build
#   docker compose -f container/compose.yaml exec tpng tpng start      # a new company; tpng serve starts it
#   docker compose -f container/compose.yaml exec tpng tpng setup      # sign in the AI
#   docker compose -f container/compose.yaml exec tpng tpng zentrale   # the sign-in link of the Zentrale
FROM node:22-bookworm-slim

# git for the agents' work, bubblewrap for Codex' sandbox on Linux
RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates bubblewrap tini \
  && rm -rf /var/lib/apt/lists/*
ARG CODEX_VERSION=0.166.0
RUN npm install -g @openai/codex@${CODEX_VERSION} && npm cache clean --force

WORKDIR /opt/tpng
COPY . .
RUN npm ci && npm run build && npm prune --omit=dev && npm cache clean --force \
  && ln -s /opt/tpng/bin/avs /usr/local/bin/tpng

RUN mkdir -p /data && chown node:node /data
USER node
ENV HOME=/data/home \
    TPNG_HOME=/data/company \
    TPNG_SECRETS=files \
    TPNG_SUPERVISOR=1 \
    TPNG_HQ_HOST=0.0.0.0 \
    LANG=C.UTF-8
VOLUME /data
EXPOSE 8790
ENTRYPOINT ["/usr/bin/tini", "--", "/opt/tpng/bin/avs"]
CMD ["serve"]
