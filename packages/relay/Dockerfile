FROM node:22-alpine AS base
WORKDIR /app

COPY package.json package-lock.json ./
COPY packages/relay/package.json ./packages/relay/package.json
RUN npm ci --workspace @omp-ui/relay --omit=dev

COPY packages/relay/src ./packages/relay/src

ENV NODE_ENV=production
EXPOSE 8443

ENTRYPOINT ["node", "--experimental-strip-types", "packages/relay/src/cli.ts"]
CMD ["serve", "--port", "8443"]
