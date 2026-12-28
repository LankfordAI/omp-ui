FROM node:22-alpine AS base
WORKDIR /app

COPY package.json package-lock.json ./
COPY packages/core/package.json ./packages/core/package.json
COPY packages/server/package.json ./packages/server/package.json
COPY packages/desktop/package.json ./packages/desktop/package.json
COPY packages/host-lite/package.json ./packages/host-lite/package.json
COPY packages/firefox-companion/package.json ./packages/firefox-companion/package.json
COPY packages/relay/package.json ./packages/relay/package.json
RUN npm ci --workspace @omp-ui/relay --omit=dev --ignore-scripts

COPY packages/relay/src ./packages/relay/src

ENV NODE_ENV=production
EXPOSE 8443

ENTRYPOINT ["node", "--experimental-strip-types", "packages/relay/src/cli.ts"]
CMD ["serve", "--port", "8443"]
