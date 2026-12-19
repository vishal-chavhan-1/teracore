FROM node:22-alpine

WORKDIR /app

# zero runtime dependencies — copy the app as-is
COPY package.json ./
COPY lib ./lib
COPY public ./public
COPY server.js ./
COPY api ./api

ENV NODE_ENV=production
ENV PORT=3000
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s \
  CMD wget -qO- "http://127.0.0.1:${PORT}/api/health" >/dev/null || exit 1

USER node
CMD ["node", "server.js"]
