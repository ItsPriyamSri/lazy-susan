# Lazy Susan in a container: the API, the web page, and a headless Chromium for
# the agent to fill forms in. poppler-utils renders scanned PDFs for a model
# with vision.
#
# A container listens on the network, so it needs a token:
#   docker run -p 4757:4757 -e LS_TOKEN=$(openssl rand -hex 24) -v ls-data:/data lazy-susan
# then open http://localhost:4757/?token=<that token> once. Your documents,
# answers and key live in the /data volume. Add -e LS_DEMO=1 to start with the
# sample documents instead of your own.

FROM node:22-slim

ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    NODE_ENV=production

RUN corepack enable && corepack prepare pnpm@10.33.0 --activate

# Chromium and a font it can draw text with, so the agent has a browser to drive.
RUN apt-get update \
 && apt-get install -y --no-install-recommends chromium fonts-liberation poppler-utils \
 && rm -rf /var/lib/apt/lists/*

ENV CHROME_PATH=/usr/bin/chromium

WORKDIR /app

# One copy, then install: the workspace is a set of linked packages, and
# copying them one package.json at a time breaks that link on the first
# package anyone forgets to add here.
COPY . .

RUN pnpm install --frozen-lockfile --prod=false \
 && pnpm build \
 && pnpm store prune

# Bind every interface inside the container; the server refuses to start this
# way unless LS_TOKEN is set.
ENV PORT=4757 \
    HOST=0.0.0.0 \
    LS_HOME=/data
EXPOSE 4757

# Run as the image's unprivileged user, not root.
RUN mkdir -p /data && chown node:node /data && chmod 700 /data
USER node

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4757)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "apps/brain/dist/index.js"]
