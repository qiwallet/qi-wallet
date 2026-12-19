# One service: the API serves /api and the built web app.
FROM node:24-slim AS build
WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/extension/package.json apps/extension/package.json
COPY packages/core/package.json packages/core/package.json
COPY packages/pq-crypto/package.json packages/pq-crypto/package.json
COPY packages/risk-engine/package.json packages/risk-engine/package.json
COPY packages/radar/package.json packages/radar/package.json
COPY packages/keyring/package.json packages/keyring/package.json
RUN npm ci --no-audit --no-fund

COPY config ./config
COPY assets ./assets
COPY packages ./packages
COPY apps ./apps
RUN npm run build -w @qi/web && npm run build -w @qi/api

# sharp is kept out of the bundle (native library); install the exact version the api pins.
FROM node:24-slim AS native
WORKDIR /native
COPY apps/api/package.json api-package.json
RUN node -e "const v=require('./api-package.json').dependencies.sharp;require('fs').writeFileSync('package.json',JSON.stringify({private:true,dependencies:{sharp:v}}))"  && npm install --omit=dev --no-audit --no-fund

FROM node:24-slim AS runtime
ENV NODE_ENV=production \
    TRUST_PROXY=1
WORKDIR /app
COPY --from=build --chown=node:node /app/apps/api/dist/server.mjs apps/api/dist/server.mjs
COPY --from=build --chown=node:node /app/apps/web/dist apps/web/dist
COPY --from=native --chown=node:node /native/node_modules node_modules
EXPOSE 8787
# Starts as root only to hand a mounted data volume to the node user, then drops privileges.
CMD ["sh", "-c", "if [ -n \"$DATA_DIR\" ]; then mkdir -p \"$DATA_DIR\" && chown node:node \"$DATA_DIR\"; fi; exec setpriv --reuid=node --regid=node --init-groups node apps/api/dist/server.mjs"]
