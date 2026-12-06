FROM node:22-alpine AS deps

ARG ALPINE_MIRROR=""
RUN if [ -n "$ALPINE_MIRROR" ]; then \
      sed -i "s|https://dl-cdn.alpinelinux.org/alpine|$ALPINE_MIRROR|g" /etc/apk/repositories; \
    fi \
    && apk add --no-cache openssl

WORKDIR /app

COPY package.json package-lock.json ./
ARG NPM_CONFIG_REGISTRY=""
RUN if [ -n "$NPM_CONFIG_REGISTRY" ]; then \
      npm config set registry "$NPM_CONFIG_REGISTRY"; \
    fi \
    && npm ci \
      --fetch-retries=5 \
      --fetch-retry-factor=2 \
      --fetch-retry-mintimeout=20000 \
      --fetch-retry-maxtimeout=120000

FROM deps AS build

COPY . .
RUN npm run build

FROM node:22-alpine AS runner

ARG ALPINE_MIRROR=""
RUN if [ -n "$ALPINE_MIRROR" ]; then \
      sed -i "s|https://dl-cdn.alpinelinux.org/alpine|$ALPINE_MIRROR|g" /etc/apk/repositories; \
    fi \
    && apk add --no-cache openssl

WORKDIR /app

ARG FACTORY_RELEASE_SHA=""
ARG FACTORY_RELEASE_SCHEMA_SHA=""
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV FACTORY_RELEASE_SHA=${FACTORY_RELEASE_SHA}
ENV FACTORY_RELEASE_SCHEMA_SHA=${FACTORY_RELEASE_SCHEMA_SHA}
LABEL org.opencontainers.image.revision=${FACTORY_RELEASE_SHA}

COPY package.json package-lock.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/.next ./.next
COPY --from=build /app/public ./public
COPY --from=build /app/prisma ./prisma
COPY --from=build /app/src ./src
COPY --from=build /app/tsconfig.json ./tsconfig.json
COPY docker-entrypoint.sh ./docker-entrypoint.sh

RUN chmod +x ./docker-entrypoint.sh

EXPOSE 3000

ENTRYPOINT ["./docker-entrypoint.sh"]
CMD ["npm", "run", "start"]
