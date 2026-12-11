# One image for every hosting plan (ADR-010): the API (serves the front end too) and the worker.
#   API:    node dist/server.js        (default)
#   Worker: node dist/worker.js
#   Admin:  node dist/create-admin.js <email> "<name>"   (password in ADMIN_PASSWORD)
# Settings come from the platform's environment, never from the image:
#   DATABASE_URL, ENCRYPTION_KEY_V1, DATA_REGION (eu), TRUST_PROXY=1, PORT

FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
# Tests need PostgreSQL and run before a push (npm test); the image build fails if the type check or a build fails
RUN npm run build

FROM node:22-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY --from=build /app/db/migrations ./db/migrations
COPY --from=build /app/web/dist-app ./web/dist-app
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "--enable-source-maps", "dist/server.js"]
