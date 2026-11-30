# Cloud Run image for the invitation API.
#
# Firebase Hosting serves public/ from its CDN and forwards /api/** and /health to
# this container, so the container is the Express app from server.js. It keeps its
# own copy of public/ too, which makes the Cloud Run URL a complete working site -
# handy for checking a deploy before Hosting is wired up.
#
#   gcloud run deploy birthday-invite --source . --region asia-south1
#
FROM node:20-slim

ENV NODE_ENV=production
WORKDIR /app

# Only production dependencies; package-lock.json is committed.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY server.js ./
COPY lib ./lib
COPY public ./public
COPY scripts/seed.js ./scripts/seed.js

# Cloud Run's disk is ephemeral: JWT_SECRET must be set in production, so this
# folder normally stays empty. It exists so the "no JWT_SECRET" fallback can still
# write without crashing.
RUN mkdir -p /app/.data && chown -R node:node /app

USER node
EXPOSE 8080

# Cloud Run injects PORT=8080; server.js reads it.
CMD ["node", "server.js"]
