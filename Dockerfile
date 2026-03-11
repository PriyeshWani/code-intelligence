FROM node:22-alpine

WORKDIR /app

COPY package*.json ./
COPY packages ./packages
COPY config ./config

RUN npm install --production 2>/dev/null || true

ENV PORT=3001
ENV REPO_PATH=/app/repo

EXPOSE 3001

CMD ["node", "packages/orchestrator/src/server.js"]
